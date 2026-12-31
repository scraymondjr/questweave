// L7. The cause hub's request handling, without the HTTP wrapper. Every request
// that changes state is a signed envelope from a registered node key; the hub
// verifies it, applies it, and answers with an envelope signed by its own key.
// The hub only ever answers: it never calls a node and never calls another hub.
import type { Allocator, Designs, Direction } from "../allocation/index.ts";
import { type Checks, isReview, type PersonStatus, type Standing } from "../checks/index.ts";
import type { Evidence } from "../evidence/index.ts";
import { asRulebook, canonical, CLAIM, type ClaimBody, contentId, type Envelope, GOAL_TASK, isDesignWork, isKeyId, type KeyPair, objectId, open, PROPOSE_TASK, type ReadingAnswers, READING_REVIEW, readingReviewBody, REVIEW, reviewBody, type Rulebook, rulebook, SCREEN_TASK, seal, type SnapshotBody, verifyText } from "../protocol/index.ts";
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
  | "not_enrolled"
  | "paused"
  | "suspended";

const STATUS: Record<RejectReason, number> = {
  malformed: 400,
  bad_signature: 401,
  wrong_hub: 401,
  stale: 401,
  unregistered: 401,
  not_enrolled: 403,
  paused: 403,
  suspended: 403,
  replay: 409,
};

export interface HubParts {
  store: Store;
  charter: import("../charter/index.ts").Charter;
  queue: LeaseQueue;
  evidence: Evidence;
  checks: Checks;
  standing: Standing;
  direction: Direction;
  designs: Designs;
  allocator: Allocator;
  key: KeyPair;
  /**
   * The keys that may take part, each with the person who runs it. "any" is for
   * development: every key may register and counts as its own person, so nothing
   * shows that two reviewers are two people.
   */
  allow: Map<string, string> | "any";
  /** The causes that nodes are given work from now. Left out, all of them. */
  live?: () => number[];
  /** The rulebook file for nodes, as published. */
  rules: Uint8Array;
}

export interface HubReply {
  status: number;
  reply: Envelope<Record<string, unknown>>;
}

export class Hub {
  readonly id: string;
  readonly rulebook: Rulebook;
  constructor(private readonly parts: HubParts) {
    this.id = parts.key.id;
    this.rulebook = rulebook(parts.rules);
    const owner = parts.store.hubId();
    if (owner !== this.id) throw new Error(`the database belongs to hub ${owner}, not ${this.id}`);
    if (parts.allow !== "any") for (const [key, person] of parts.allow) parts.store.bindPerson(key, person);
  }

  /** Whether a request is truly signed by a key that may take part. */
  knows(raw: unknown): boolean {
    const opened = open(raw);
    if (!opened.ok) return false;
    const { signer } = opened.envelope;
    return this.parts.allow === "any" ? this.parts.store.db.query("SELECT 1 FROM nodes WHERE node_id = ?").get(signer) !== null : this.parts.allow.has(signer);
  }

  /** Lets one more key take part, as this person's, while the hub runs. */
  enrol(key: string, person: string): void {
    if (this.parts.allow === "any") throw new Error("an open hub has no list to add to");
    this.parts.store.bindPerson(key, person);
    this.parts.allow.set(key, person);
  }

  /** Signs a reply body with the hub key. */
  seal(now: number, body: Record<string, unknown>, inReplyTo: string | null = null): Envelope<Record<string, unknown>> {
    return seal(this.parts.key, "Reply", API_VERSION, { hub: this.id, ts: now, in_reply_to: inReplyTo, ...body });
  }

  info(): Envelope<Record<string, unknown>> {
    const { store, charter } = this.parts;
    return this.seal(store.clock(), {
      api: API_VERSION,
      protocol: this.rulebook,
      causes: charter.causes().map((cause) => ({ uid: cause.uid, key: cause.key, charter_hash: cause.charter_hash })),
      registration: this.parts.allow === "any" ? "open-development" : "allow-list",
      log: store.head(),
    });
  }

  /**
   * Verified and imported claims: the only claim state a hub shows the public.
   * Readings are left to the bundle: a verified one may come back as a test, and
   * its id here would tell the reviewer so.
   */
  claims(): Envelope<Record<string, unknown>> {
    const { store, charter, evidence } = this.parts;
    const claims = charter.causes().flatMap((cause) =>
      evidence.claims(cause.id, ["verified", "imported"]).filter((claim) => !claim.body.reading).map((claim) => ({
        id: claim.uid,
        cause: cause.key ?? cause.uid,
        status: claim.status,
        origin_hub: claim.origin_hub,
        snapshot: claim.snapshot,
      })),
    );
    return this.seal(store.clock(), { claims });
  }

  rules(): Uint8Array {
    return this.parts.rules;
  }

  /** Every pause, suspension, appeal and reinstatement, with its reason and its place in the log. */
  decisions(): Envelope<Record<string, unknown>> {
    return this.seal(this.parts.store.clock(), { decisions: this.parts.standing.records() });
  }

  /** The record of a source, pinned or proposed: its link, its fingerprints and whether this hub hands out a copy. */
  source(id: string): Envelope<Record<string, unknown>> | null {
    const body = this.sourceBody(id);
    return body && this.seal(this.parts.store.clock(), { source: body });
  }

  /** The text of a source, only if a copy is kept to be handed out. Any other is read where it was published. */
  snapshot(id: string): Uint8Array | null {
    return this.sourceBody(id)?.copy_kept ? this.parts.evidence.snapshotText(id) : null;
  }

  private sourceBody(id: string): SnapshotBody | null {
    for (const cause of this.parts.charter.causes()) {
      const source = this.parts.evidence.source(cause.id, id);
      if (source) return source.body;
    }
    return this.parts.direction.proposedSource(id);
  }

  /** Handles one signed request. Everything it does, including a refusal, is one transaction. */
  handle(route: Route, raw: unknown): HubReply {
    const { store } = this.parts;
    return store.write((now) => {
      const auth = this.authenticate(now, route, raw);
      if (!auth.ok) return { status: STATUS[auth.reason], reply: this.seal(now, { ok: false, error: auth.reason, why: auth.why }) };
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
  ): { ok: true; node: string; body: Record<string, unknown>; id: string; sig: string; signed: string } | { ok: false; reason: RejectReason; why?: PersonStatus } {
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
    if (route !== "register" && !known) return reject("unregistered", signer, { request: id });
    // Asked on every request, so that taking a key off the list also stops a key that had registered.
    if (this.parts.allow !== "any" && !this.parts.allow.has(signer)) return reject("not_enrolled", signer, { request: id });
    // Every key of a paused or suspended person is refused, and told the public reason.
    const why = this.parts.standing.status(store.personOf(signer), now);
    if (why.state !== "active") return { ...reject(why.state, signer, { request: id }), why };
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
    store.bindPerson(node, store.personOf(node));
    const declared = typeof body.declared === "object" && body.declared !== null ? body.declared : {};
    const added = store.db
      .query("INSERT OR IGNORE INTO nodes (node_id, registered_at, declared) VALUES (?, ?, ?)")
      .run(node, now, JSON.stringify(declared)).changes;
    // Model, version and access kind are self-declared and unprovable; they are recorded, never trusted.
    if (added) store.log(now, null, node, "node.register", `node:${node}`, null, { declared, attestation: body.attestation ?? null });
    const said = asRulebook(body.follows);
    const follows = said && canonical(said);
    const changed = store.db.query("UPDATE nodes SET follows = ? WHERE node_id = ? AND follows IS NOT ?1").run(follows, node).changes;
    if (changed) store.log(now, null, node, "node.follow", `node:${node}`, null, { protocol: said });
    return { node, registered: true, new: added > 0, tier: this.parts.checks.tier(store.personOf(node)) };
  }

  private leaseNext(node: string, body: Record<string, unknown>): Record<string, unknown> {
    const { charter, allocator, checks } = this.parts;
    const strings = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
    const causes = strings(body.causes);
    const live = this.parts.live?.();
    const causeIds = causes?.flatMap((key) => charter.causeByKey(key)?.id ?? []).filter((id) => live?.includes(id) ?? true) ?? live;
    const packet = allocator.leaseNext(node, { causeIds, types: strings(body.types), excludeTypes: strings(body.exclude) });
    if (!packet) return { lease: null };
    return { ...wire(packet, node, this.id), review: checks.packetForTask(packet.task.uid) ?? undefined };
  }

  /**
   * Accepts a signed result from the holder of a live lease, then hands on only
   * what each layer may see: claims go to evidence and the checkers, a review
   * answer goes to the review queue. Notes stay in the stored result.
   */
  private result(node: string, body: Record<string, unknown>, sig: string, signed: string): Record<string, unknown> {
    const { store, queue, evidence, checks, allocator, direction, designs } = this.parts;
    const leaseUid = String(body.lease);
    const payload = (typeof body.payload === "object" && body.payload !== null ? body.payload : {}) as Record<string, unknown>;
    // A review also carries a signature over the short statement that a bundle publishes.
    const leased = queue.leaseTask(leaseUid);
    const packet = leased && checks.packetForTask(leased.taskUid);
    const { model, model_version: version } = body;
    let statement: Envelope | undefined;
    const reading = packet?.claim.reading !== undefined;
    const answered = reading ? typeof payload.answers === "object" && payload.answers !== null : typeof payload.answer === "string";
    if (packet && answered && typeof model === "string" && typeof version === "string") {
      const [type, review] = reading
        ? [READING_REVIEW, readingReviewBody(this.id, packet, payload.answers as ReadingAnswers, model, version)]
        : [REVIEW, reviewBody(this.id, packet, payload.answer as string, model, version)];
      const envelope = { type, v: 1, body: { ...review }, signer: node, sig: String(body.review_sig) };
      statement = open(envelope).ok ? envelope : undefined;
    }
    const submitted = queue.submit({
      leaseId: leaseUid,
      nodeId: node,
      payload: body.payload,
      model: body.model as string,
      modelVersion: body.model_version as string,
      sig,
      signed,
      refuse: packet && answered && !statement ? "bad_review_signature" : undefined,
    });
    if (!submitted.accepted) return { accepted: false, reason: submitted.reason };
    const task = leased!;
    const receipt: Record<string, unknown> = { accepted: true, result: submitted.resultUid, payload_hash: submitted.payloadHash };
    if (isReview(task.type)) {
      const review = checks.recordReview({ taskId: task.taskId, taskUid: task.taskUid, nodeId: node, answer: payload.answer, answers: payload.answers, reason: payload.reason, statement });
      // A reviewer is not told whether the claim was seeded.
      receipt.review = { recorded: review.ok, problem: review.ok ? undefined : review.reason };
    } else if (task.type === PROPOSE_TASK) {
      receipt.proposal = direction.propose({ causeId: task.causeId, taskId: task.taskId, nodeId: node, proposal: payload.proposal });
    } else if (task.type === SCREEN_TASK) {
      receipt.screening = direction.screen({ causeId: task.causeId, taskId: task.taskId, taskUid: task.taskUid, nodeId: node, answers: payload.answers });
    } else if (task.type === GOAL_TASK) {
      receipt.goal = direction.sayGoal({ causeId: task.causeId, taskId: task.taskId, taskUid: task.taskUid, nodeId: node, answer: payload.goal });
    } else if (isDesignWork(task.type)) {
      receipt[task.type] = designs.record({ causeId: task.causeId, taskId: task.taskId, type: task.type, group: task.replicaGroup!, nodeId: node, given: payload });
    } else {
      const proposed = Array.isArray(payload.claims) ? payload.claims.slice(0, MAX_CLAIMS_PER_RESULT) : [];
      const params = task.spec?.params;
      const asked = { table: params?.table, question: params?.question, snapshot: task.spec?.inputs?.[0]?.snapshot, premises: (params?.premises as ClaimBody[] | undefined)?.map((body) => objectId(CLAIM, 1, body)) };
      const outcomes = proposed.map((claim: unknown, index: number) => {
        // One question has one reading: more would each cost other people two reviews.
        if (asked.question !== undefined && index > 0) return { ok: false, problem: "a reading task takes one reading" };
        const made = evidence.proposeClaim({ causeId: task.causeId, body: claim, nodeId: node, resultUid: submitted.resultUid, partIds: task.partIds, asked });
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
