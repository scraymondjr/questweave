// L7. The cause hub's request handling, without the HTTP wrapper. Every request
// that changes state is a signed envelope from a registered node key; the hub
// verifies it, applies it, and answers with an envelope signed by its own key.
// The hub only ever answers: it never calls a node and never calls another hub.
import type { Allocator } from "../allocation/index.ts";
import { type Checks, REVIEW_TYPE } from "../checks/index.ts";
import type { Evidence } from "../evidence/index.ts";
import { canonical, contentId, type Envelope, isKeyId, type KeyPair, open, seal, verifyText } from "../protocol/index.ts";
import type { LeaseQueue, WorkPacket } from "../queue/index.ts";
import type { Store } from "../store/index.ts";

export const API_VERSION = 1;
/** A request whose timestamp is further than this from the hub's clock is refused. */
export const MAX_SKEW_MS = 60_000;
const MAX_CLAIMS_PER_RESULT = 20;

export const ROUTES = {
  register: "Register",
  "lease/next": "LeaseRequest",
  "lease/heartbeat": "Heartbeat",
  "lease/release": "Release",
  result: "Result",
} as const;
export type Route = keyof typeof ROUTES;

export type RejectReason =
  | "malformed"
  | "bad_signature"
  | "wrong_hub"
  | "stale"
  | "replay"
  | "unregistered"
  | "not_enrolled";

const STATUS: Record<RejectReason, number> = {
  malformed: 400,
  bad_signature: 401,
  wrong_hub: 401,
  stale: 401,
  unregistered: 401,
  not_enrolled: 403,
  replay: 409,
};

export interface HubParts {
  store: Store;
  charter: import("../charter/index.ts").Charter;
  queue: LeaseQueue;
  evidence: Evidence;
  checks: Checks;
  allocator: Allocator;
  key: KeyPair;
  /** Node keys allowed to register, or "any". There is no open sign-up flow. */
  allow: string[] | "any";
}

export interface HubReply {
  status: number;
  reply: Envelope<Record<string, unknown>>;
}

export class Hub {
  readonly id: string;
  constructor(private readonly parts: HubParts) {
    this.id = parts.key.id;
    const owner = parts.store.hubId();
    if (owner !== this.id) throw new Error(`the database belongs to hub ${owner}, not ${this.id}`);
  }

  /** Signs a reply body with the hub key. */
  seal(now: number, body: Record<string, unknown>, inReplyTo: string | null = null): Envelope<Record<string, unknown>> {
    return seal(this.parts.key, "Reply", API_VERSION, { hub: this.id, ts: now, in_reply_to: inReplyTo, ...body });
  }

  info(): Envelope<Record<string, unknown>> {
    const { store, charter } = this.parts;
    return this.seal(store.clock(), {
      api: API_VERSION,
      causes: charter.causes().map((cause) => ({ uid: cause.uid, key: cause.key, charter_hash: cause.charter_hash })),
      log: store.head(),
    });
  }

  /** Verified and imported claims: the only claim state a hub shows the public. */
  claims(): Envelope<Record<string, unknown>> {
    const { store, charter, evidence } = this.parts;
    const claims = charter.causes().flatMap((cause) =>
      evidence.claims(cause.id, ["verified", "imported"]).map((claim) => ({
        id: claim.uid,
        cause: cause.key ?? cause.uid,
        status: claim.status,
        origin_hub: claim.origin_hub,
        snapshot: claim.snapshot,
      })),
    );
    return this.seal(store.clock(), { claims });
  }

  snapshot(id: string): Uint8Array | null {
    return this.parts.evidence.snapshotText(id);
  }

  /** Handles one signed request. Everything it does, including a refusal, is one transaction. */
  handle(route: Route, raw: unknown): HubReply {
    const { store } = this.parts;
    return store.write((now) => {
      const auth = this.authenticate(now, route, raw);
      if (!auth.ok) return { status: STATUS[auth.reason], reply: this.seal(now, { ok: false, error: auth.reason }) };
      const { node, body, id, sig, signed } = auth;
      const ok = (data: Record<string, unknown>): HubReply => ({ status: 200, reply: this.seal(now, { ok: true, ...data }, id) });
      switch (route) {
        case "register":
          return ok(this.register(now, node, body));
        case "lease/next":
          return ok(this.leaseNext(node, body));
        case "lease/heartbeat": {
          const reply = this.parts.queue.heartbeat({ leaseId: String(body.lease), nodeId: node });
          return ok(reply.action === "continue" ? { action: "continue", expires_at: reply.expiresAt, ttl_ms: reply.expiresAt - now } : { ...reply });
        }
        case "lease/release":
          return ok({ ...this.parts.queue.release({ leaseId: String(body.lease), nodeId: node, reason: String(body.reason ?? "") }) });
        case "result":
          return ok(this.result(node, body, sig, signed));
      }
    });
  }

  /**
   * Re-checks every stored result that came through the API: the stored
   * signature still verifies against the stored signed text for the node that
   * held the lease, and that text carries the stored payload.
   */
  auditResultSignatures(): { signed: number; unsigned: number; problems: string[] } {
    const rows = this.parts.store.db
      .query<{ uid: string; payload_hash: string; sig: string | null; signed: string | null; node_id: string }, []>(
        "SELECT r.uid, r.payload_hash, r.sig, r.signed, l.node_id FROM results r JOIN leases l ON l.id = r.lease_id ORDER BY r.id",
      )
      .all();
    const problems: string[] = [];
    let signed = 0;
    for (const row of rows) {
      if (row.sig === null || row.signed === null) continue;
      signed++;
      if (!verifyText(row.node_id, row.signed, row.sig)) problems.push(`result ${row.uid}: signature does not verify for ${row.node_id}`);
      const body = (JSON.parse(row.signed) as { body: { payload: unknown } }).body;
      if (contentId(canonical(body.payload)) !== row.payload_hash) problems.push(`result ${row.uid}: signed payload differs from the stored payload`);
    }
    return { signed, unsigned: rows.length - signed, problems };
  }

  // --- Authentication ---

  private authenticate(
    now: number,
    route: Route,
    raw: unknown,
  ): { ok: true; node: string; body: Record<string, unknown>; id: string; sig: string; signed: string } | { ok: false; reason: RejectReason } {
    const { store } = this.parts;
    const type = ROUTES[route];
    const reject = (reason: RejectReason, signer?: string, detail?: Record<string, unknown>) => {
      // Only a syntactically valid key is written to the log as an actor.
      const actor = isKeyId(signer) ? signer : "unknown";
      store.log(now, null, actor, "request.reject", `request:${type}`, null, { reason, ...detail });
      return { ok: false as const, reason };
    };
    const opened = open(raw);
    if (!opened.ok) return reject(opened.reason, opened.signer);
    const { envelope, id } = opened;
    const { body, signer } = envelope;
    if (envelope.type !== type || envelope.v !== API_VERSION) return reject("malformed", signer, { request: id });
    if (body.hub !== this.id) return reject("wrong_hub", signer, { request: id });
    if (typeof body.ts !== "number" || Math.abs(now - body.ts) > MAX_SKEW_MS) return reject("stale", signer, { request: id });
    if (typeof body.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(body.nonce)) return reject("malformed", signer, { request: id });
    const known = store.db.query("SELECT 1 FROM nodes WHERE node_id = ?").get(signer) !== null;
    if (route === "register") {
      if (this.parts.allow !== "any" && !this.parts.allow.includes(signer)) return reject("not_enrolled", signer, { request: id });
    } else if (!known) return reject("unregistered", signer, { request: id });
    // A nonce is good once. Old ones are dropped when no fresh request could reuse them.
    store.db.query("DELETE FROM nonces WHERE ts < ?").run(now - 2 * MAX_SKEW_MS);
    const fresh = store.db.query("INSERT OR IGNORE INTO nonces (node_id, nonce, ts) VALUES (?, ?, ?)").run(signer, body.nonce, body.ts).changes;
    if (!fresh) return reject("replay", signer, { request: id });
    const signed = canonical({ type: envelope.type, v: envelope.v, body });
    return { ok: true, node: signer, body, id, sig: envelope.sig, signed };
  }

  // --- Routes ---

  private register(now: number, node: string, body: Record<string, unknown>): Record<string, unknown> {
    const { store } = this.parts;
    const declared = typeof body.declared === "object" && body.declared !== null ? body.declared : {};
    const added = store.db
      .query("INSERT OR IGNORE INTO nodes (node_id, registered_at, declared) VALUES (?, ?, ?)")
      .run(node, now, JSON.stringify(declared)).changes;
    // Model, version and access kind are self-declared and unprovable; they are recorded, never trusted.
    if (added) store.log(now, null, node, "node.register", `node:${node}`, null, { declared, attestation: body.attestation ?? null });
    return { node, registered: true, new: added > 0 };
  }

  private leaseNext(node: string, body: Record<string, unknown>): Record<string, unknown> {
    const { charter, allocator, checks } = this.parts;
    const strings = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
    const causes = strings(body.causes);
    const causeIds = causes?.flatMap((key) => charter.causeByKey(key)?.id ?? []);
    const packet = allocator.leaseNext(node, { causeIds, types: strings(body.types) });
    if (!packet) return { lease: null };
    return { ...wire(packet, node, this.id), review: checks.packetForTask(packet.task.uid) ?? undefined };
  }

  /**
   * Accepts a signed result from the holder of a live lease, then hands on only
   * what each layer may see: claims go to evidence and the checkers, a review
   * answer goes to the review queue. Notes stay in the stored result.
   */
  private result(node: string, body: Record<string, unknown>, sig: string, signed: string): Record<string, unknown> {
    const { store, queue, evidence, checks, allocator } = this.parts;
    const leaseUid = String(body.lease);
    const submitted = queue.submit({
      leaseId: leaseUid,
      nodeId: node,
      payload: body.payload,
      model: body.model as string,
      modelVersion: body.model_version as string,
      sig,
      signed,
    });
    if (!submitted.accepted) return { accepted: false, reason: submitted.reason };
    const task = queue.leaseTask(leaseUid)!;
    const payload = (typeof body.payload === "object" && body.payload !== null ? body.payload : {}) as Record<string, unknown>;
    const receipt: Record<string, unknown> = { accepted: true, result: submitted.resultUid, payload_hash: submitted.payloadHash };
    if (task.type === REVIEW_TYPE) {
      const review = checks.recordReview({ taskId: task.taskId, taskUid: task.taskUid, nodeId: node, answer: payload.answer, reason: payload.reason });
      // A reviewer is not told whether the claim was seeded.
      receipt.review = { recorded: review.ok, problem: review.ok ? undefined : review.reason };
    } else {
      const proposed = Array.isArray(payload.claims) ? payload.claims.slice(0, MAX_CLAIMS_PER_RESULT) : [];
      const outcomes = proposed.map((claim: unknown) => {
        const made = evidence.proposeClaim({ causeId: task.causeId, body: claim, nodeId: node, resultUid: submitted.resultUid, partIds: task.partIds });
        if (!made.ok) return { ok: false, problem: made.reason };
        if (made.duplicate) return { ok: evidence.claim(task.causeId, made.uid)!.status !== "rejected", claim: made.uid, duplicate: true };
        const checked = checks.runChecks(task.causeId, made.uid);
        if (!checked.passed) return { ok: false, claim: made.uid, problem: checked.receipts.find((r) => r.body.outcome === "fail")?.body.reason };
        if (made.class === "S") checks.openReviews(task.causeId, made.uid, task.replicaGroup);
        else evidence.setStatus(task.causeId, made.uid, "verified", "engine", { by: "deterministic checks" });
        return { ok: true, claim: made.uid };
      });
      const good = outcomes.length > 0 && outcomes.every((outcome) => outcome.ok);
      const why = outcomes.length === 0 ? "the result carried no claim" : "a claim failed its deterministic checks";
      queue.closeTask(task.taskId, good ? "verified" : "rejected", good ? "all claims passed deterministic checks" : why, "engine");
      receipt.claims = outcomes;
    }
    allocator.plan(task.causeId);
    receipt.log = store.head();
    return receipt;
  }
}

/** A work packet as sent to a node: public uids only, no local integer ids. */
function wire(packet: WorkPacket, node: string, hub: string): Record<string, unknown> {
  return {
    lease: {
      uid: packet.leaseUid,
      task: packet.task.uid,
      spec_hash: packet.task.specHash,
      node,
      hub,
      ttl_ms: packet.ttlMs,
      expires_at: packet.expiresAt,
      hard_deadline: packet.hardDeadline,
      attempt: packet.attempt,
    },
    task: { uid: packet.task.uid, type: packet.task.type, branch: packet.task.branch, spec: packet.task.spec },
    parts: packet.parts.map((part) => ({ uid: part.uid, name: part.name })),
  };
}
