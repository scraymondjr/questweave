// L4. Deterministic check receipts, the blind review queue, seeded canaries and
// node trust. This layer reads claims and snapshots from L3 and creates review
// tasks in L2. It never reads what a worker submitted beside its claims.
import type { Charter, ReviewPolicy, Rubric } from "../charter/index.ts";
import type { ClaimRow, Evidence } from "../evidence/index.ts";
import {
  canonical,
  CHECK_QUOTE_OFFSET,
  CHECK_SNAPSHOT_HASH,
  type ClaimBody,
  objectId,
  quoteHasTerms,
  RECEIPT,
  type ReceiptBody,
  runChecker,
  type Trust,
  TRUST_OP,
  type TrustInput,
  trustScore,
} from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import { buildPacket, type ReviewPacket } from "./packet.ts";

export const REVIEW_TYPE = "review";
/** Review tasks outrank work so that open claims get settled; a seeded task outranks both. */
export const REVIEW_PRIORITY_BONUS = 50;
export const CANARY_PRIORITY = 1_000_000;
/** Below this score a node is given no review tasks. */
export const MIN_REVIEW_TRUST = 0.4;

const CHECKERS = [CHECK_SNAPSHOT_HASH, CHECK_QUOTE_OFFSET];

export interface ReviewOutcome {
  ok: boolean;
  kind?: "claim" | "canary";
  /** For a seeded claim: whether the node accepted what it should have refused. */
  fooled?: boolean;
  reason?: string;
}

interface ReviewTaskRow {
  task_uid: string;
  cause_id: number;
  subject: string;
  kind: "claim" | "canary";
  packet_hash: string;
}

export class Checks {
  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    private readonly queue: LeaseQueue,
    private readonly evidence: Evidence,
  ) {}

  // --- Layer 1: deterministic checks ---

  /**
   * Runs every deterministic checker on a proposed claim, stores one receipt per
   * checker, and moves the claim to `checked` or `rejected`. The outcome is a
   * trust input for the node that proposed it.
   */
  runChecks(causeId: number, claimUid: string): { passed: boolean; receipts: { uid: string; body: ReceiptBody }[] } {
    return this.store.write((now) => {
      const claim = this.mustClaim(causeId, claimUid);
      const text = this.evidence.snapshotText(claim.snapshot);
      const receipts = CHECKERS.map((checker) => {
        const result = runChecker(checker, text, claim.body)!;
        const body: ReceiptBody = { claim: claimUid, checker, inputs: [claim.snapshot], outcome: result.outcome, reason: result.reason };
        const uid = objectId(RECEIPT, 1, body);
        this.store.db
          .query("INSERT OR IGNORE INTO checks (uid, cause_id, claim_uid, body, outcome, at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(uid, causeId, claimUid, canonical(body), body.outcome, now);
        this.store.log(now, causeId, "engine", "check.receipt", `claim:${claimUid}`, null, { receipt: uid, ...body });
        return { uid, body };
      });
      const passed = receipts.every((receipt) => receipt.body.outcome === "pass");
      if (claim.status === "proposed") {
        this.evidence.setStatus(causeId, claimUid, passed ? "checked" : "rejected", "engine", { by: "deterministic checks" });
        if (claim.node_id) this.trustInput(now, causeId, claim.node_id, { kind: "check", good: passed, ref: claimUid });
      }
      return { passed, receipts };
    });
  }

  receipts(causeId: number, claimUid: string): { uid: string; body: ReceiptBody }[] {
    return this.store.db
      .query<{ uid: string; body: string }, [number, string]>("SELECT uid, body FROM checks WHERE cause_id = ? AND claim_uid = ? ORDER BY id")
      .all(causeId, claimUid)
      .map((row) => ({ uid: row.uid, body: JSON.parse(row.body) as ReceiptBody }));
  }

  // --- Layer 2: blind review ---

  /**
   * Opens the blind reviews a checked class S claim needs, as sibling tasks in
   * the replica group of the work that produced it, so that no node reviews a
   * claim from a group it worked in, and no node reviews one claim twice.
   */
  openReviews(causeId: number, claimUid: string, replicaGroup: string | null): number[] {
    return this.store.write(() => {
      const { rubric, review } = this.policy(causeId);
      const claim = this.mustClaim(causeId, claimUid);
      const open = this.store.db
        .query<{ n: number }, [string]>("SELECT count(*) AS n FROM review_tasks WHERE subject = ? AND kind = 'claim'")
        .get(claimUid)!.n;
      const made: number[] = [];
      for (let i = open; i < review.reviewers; i++) {
        made.push(this.reviewTask(causeId, "claim", claimUid, claim.body, rubric, replicaGroup ?? `claim:${claimUid}`, this.partIds(claim.id), REVIEW_PRIORITY_BONUS));
      }
      return made;
    });
  }

  /** The packet a review task hands its reviewer, or null if the task is not a review. */
  packetForTask(taskUid: string): ReviewPacket | null {
    const row = this.store.db
      .query<{ body: string }, [string]>(
        "SELECT p.body FROM review_tasks rt JOIN review_packets p ON p.hash = rt.packet_hash WHERE rt.task_uid = ?",
      )
      .get(taskUid);
    return row ? (JSON.parse(row.body) as ReviewPacket) : null;
  }

  /**
   * Records a reviewer's answer. An answer to a seeded claim is scored against
   * the answer the hub already knows and becomes a trust input. An answer to a
   * real claim counts toward settling it, and is never a trust input.
   */
  recordReview(input: { taskId: number; taskUid: string; nodeId: string; answer: unknown; reason?: unknown }): ReviewOutcome {
    const { taskId, taskUid, nodeId } = input;
    return this.store.write((now) => {
      const task = this.store.db.query<ReviewTaskRow, [string]>("SELECT * FROM review_tasks WHERE task_uid = ?").get(taskUid);
      if (!task) return { ok: false, reason: "not a review task" };
      const { rubric, review } = this.policy(task.cause_id);
      const reason = typeof input.reason === "string" ? input.reason.slice(0, 500) : null;
      if (typeof input.answer !== "string" || !rubric.answers.includes(input.answer)) {
        this.queue.closeTask(taskId, "rejected", "answer is not one the rubric allows", "engine");
        if (task.kind === "claim") this.replaceReview(task);
        return { ok: false, kind: task.kind, reason: "answer is not one the rubric allows" };
      }
      const answer = input.answer;
      this.store.insert(
        "INSERT INTO reviews (cause_id, task_uid, subject, kind, packet_hash, node_id, answer, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        task.cause_id, taskUid, task.subject, task.kind, task.packet_hash, nodeId, answer, reason, now,
      );
      if (task.kind === "canary") {
        const fooled = answer === rubric.accept;
        this.store.log(now, task.cause_id, "engine", "canary.outcome", `canary:${task.subject}`, null, {
          node: nodeId,
          task: taskUid,
          packet: task.packet_hash,
          answer,
          accept_is_wrong: true,
          fooled,
        });
        this.trustInput(now, task.cause_id, nodeId, { kind: "canary", good: !fooled, ref: task.subject });
        this.queue.closeTask(taskId, fooled ? "rejected" : "verified", fooled ? "seeded claim accepted" : "seeded claim refused", "engine");
        return { ok: true, kind: "canary", fooled };
      }
      this.store.log(now, task.cause_id, nodeId, "review.record", `claim:${task.subject}`, null, {
        task: taskUid,
        packet: task.packet_hash,
        rubric: rubric.id,
        answer,
        reason,
      });
      this.queue.closeTask(taskId, "verified", "review recorded", "engine");
      this.settle(task.cause_id, task.subject, rubric, review);
      return { ok: true, kind: "claim" };
    });
  }

  // --- Seeded known-bad claims ---

  /**
   * If this node's next review should be a seeded one, makes it: a copy of a
   * checked claim (never the node's own) whose stated terms are swapped for one
   * the quote does not contain, so the right answer is known to be a refusal.
   * It goes in as a top-priority review task that looks like any other.
   */
  seedCanaryIfDue(causeId: number, nodeId: string): string | null {
    return this.store.write((now) => {
      const config = this.charter.config(causeId);
      if (!config?.rubric || !config.review) return null;
      const { rubric, review } = { rubric: config.rubric, review: config.review };
      const answered = this.store.db
        .query<{ n: number }, [number, string]>("SELECT count(*) AS n FROM reviews WHERE cause_id = ? AND node_id = ?")
        .get(causeId, nodeId)!.n;
      if (review.canaryEvery <= 0 || answered % review.canaryEvery !== 0) return null;
      // After a node's first (probation) review, seed only while real reviews are waiting to be mixed with.
      const waiting = this.store.db
        .query("SELECT 1 FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid WHERE rt.cause_id = ? AND rt.kind = 'claim' AND t.state = 'open' LIMIT 1")
        .get(causeId);
      if (answered > 0 && !waiting) return null;
      // One seeded task per node at a time: withdraw any it left unanswered.
      const stale = this.store.db
        .query<{ id: number; state: string }, [number, string]>(
          `SELECT t.id, t.state FROM canaries c JOIN review_tasks rt ON rt.subject = c.uid JOIN tasks t ON t.uid = rt.task_uid
           WHERE c.cause_id = ? AND c.for_node = ? AND t.state IN ('open', 'leased', 'parked')`,
        )
        .all(causeId, nodeId);
      if (stale.some((task) => task.state === "leased")) return null;
      for (const task of stale) this.queue.closeTask(task.id, "cancelled", "seeded task left unanswered", "engine");
      const base = this.canaryBase(causeId, nodeId, review);
      if (!base) return null;
      const body: ClaimBody = { ...base.claim.body, terms: [base.decoy], proposition: swapTerms(base.claim.body, base.decoy) };
      const uid = this.store.uid(now);
      this.store.insert(
        "INSERT INTO canaries (uid, cause_id, body, expected, base_claim, for_node, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        uid, causeId, canonical(body), `not:${rubric.accept}`, base.claim.uid, nodeId, now,
      );
      const taskId = this.reviewTask(causeId, "canary", uid, body, rubric, `canary:${uid}`, this.partIds(base.claim.id), CANARY_PRIORITY);
      this.store.log(now, causeId, "engine", "canary.seed", `canary:${uid}`, null, {
        for_node: nodeId,
        base_claim: base.claim.uid,
        decoy: base.decoy,
        expected: `not:${rubric.accept}`,
        task: this.taskUid(taskId),
      });
      return uid;
    });
  }

  // --- Layer 3: a human's outcome ---

  /**
   * Records a named human's decision on a claim. It settles the claim whatever
   * reviewers said, and is a trust input for the proposer and for each reviewer,
   * judged against the human's answer rather than against each other.
   */
  recordAudit(input: { causeId: number; claimUid: string; accept: boolean; by: string; reason?: string }): void {
    const { causeId, claimUid, accept, by } = input;
    this.store.write((now) => {
      const claim = this.mustClaim(causeId, claimUid);
      const { rubric } = this.policy(causeId);
      this.store.log(now, causeId, by, "audit.outcome", `claim:${claimUid}`, null, { accept, reason: input.reason });
      this.evidence.setStatus(causeId, claimUid, accept ? "verified" : "rejected", by, { by: "human audit" });
      if (claim.node_id) this.trustInput(now, causeId, claim.node_id, { kind: "audit", good: accept, ref: claimUid });
      const reviews = this.store.db
        .query<{ node_id: string; answer: string }, [number, string]>("SELECT node_id, answer FROM reviews WHERE cause_id = ? AND subject = ? AND kind = 'claim'")
        .all(causeId, claimUid);
      for (const review of reviews) {
        this.trustInput(now, causeId, review.node_id, { kind: "audit", good: (review.answer === rubric.accept) === accept, ref: claimUid });
      }
    });
  }

  // --- Trust ---

  /** A node's trust, recomputed from the logged inputs every time. */
  trust(nodeId: string): Trust {
    return trustScore(this.trustInputs(nodeId));
  }

  trustInputs(nodeId: string): TrustInput[] {
    return this.store.db
      .query<{ after: string }, [string, string]>("SELECT after FROM events WHERE op = ? AND object = ? ORDER BY seq")
      .all(TRUST_OP, `node:${nodeId}`)
      .map((row) => JSON.parse(row.after) as TrustInput);
  }

  mayReview(nodeId: string): boolean {
    return this.trust(nodeId).score >= MIN_REVIEW_TRUST;
  }

  // --- Internals ---

  private trustInput(now: number, causeId: number, nodeId: string, input: TrustInput): void {
    this.store.log(now, causeId, "engine", TRUST_OP, `node:${nodeId}`, null, { kind: input.kind, good: input.good, ref: input.ref });
  }

  /** Settles a claim once it has the reviews it needs: all accept, none accept, or a split left for a human. */
  private settle(causeId: number, claimUid: string, rubric: Rubric, review: ReviewPolicy): void {
    const claim = this.mustClaim(causeId, claimUid);
    if (claim.status !== "checked") return;
    const answers = this.store.db
      .query<{ answer: string }, [number, string]>("SELECT answer FROM reviews WHERE cause_id = ? AND subject = ? AND kind = 'claim' ORDER BY id")
      .all(causeId, claimUid)
      .map((row) => row.answer);
    if (answers.length < review.reviewers) return;
    const accepts = answers.filter((answer) => answer === rubric.accept).length;
    const status = accepts === answers.length ? "verified" : accepts === 0 ? "rejected" : "disputed";
    this.evidence.setStatus(causeId, claimUid, status, "engine", { by: "blind review", reviews: answers.length, accepts });
  }

  private replaceReview(task: ReviewTaskRow): void {
    const claim = this.mustClaim(task.cause_id, task.subject);
    const group = this.store.db.query<{ g: string | null }, [string]>("SELECT replica_group AS g FROM tasks WHERE uid = ?").get(task.task_uid)!.g;
    this.reviewTask(task.cause_id, "claim", task.subject, claim.body, this.policy(task.cause_id).rubric, group ?? `claim:${task.subject}`, this.partIds(claim.id), REVIEW_PRIORITY_BONUS);
  }

  private reviewTask(
    causeId: number,
    kind: "claim" | "canary",
    subject: string,
    body: ClaimBody,
    rubric: Rubric,
    replicaGroup: string,
    partIds: number[],
    priority: number,
  ): number {
    const text = this.evidence.snapshotText(body.snapshot);
    if (!text) throw new Error(`snapshot ${body.snapshot} is not pinned`);
    const { hash, packet } = buildPacket(body, text, rubric);
    this.store.db.query("INSERT OR IGNORE INTO review_packets (hash, body) VALUES (?, ?)").run(hash, canonical(packet));
    const taskId = this.queue.createTask({
      causeId,
      type: REVIEW_TYPE,
      partIds,
      priority,
      replicaGroup,
      spec: { instruction: rubric.question, role: "review", inputs: [{ snapshot: body.snapshot }], params: { packet: hash, rubric: rubric.id } },
    });
    this.store.db
      .query("INSERT INTO review_tasks (task_uid, cause_id, subject, kind, packet_hash) VALUES (?, ?, ?, ?, ?)")
      .run(this.taskUid(taskId), causeId, subject, kind, hash);
    return taskId;
  }

  /** A checked or verified class S claim by another node, and a decoy term its quote lacks. */
  private canaryBase(causeId: number, nodeId: string, review: ReviewPolicy): { claim: ClaimRow; decoy: string } | null {
    const used = new Set(
      this.store.db
        .query<{ base_claim: string }, [number, string]>("SELECT base_claim FROM canaries WHERE cause_id = ? AND for_node = ?")
        .all(causeId, nodeId)
        .map((row) => row.base_claim),
    );
    const usable = this.evidence
      .claims(causeId, ["checked", "verified"])
      .filter((claim) => claim.class === "S" && claim.node_id !== null && claim.node_id !== nodeId);
    for (const claim of [...usable.filter((c) => !used.has(c.uid)), ...usable]) {
      const decoy = review.decoys.find((term) => !quoteHasTerms(claim.body.quote, [term]));
      if (decoy) return { claim, decoy };
    }
    return null;
  }

  private policy(causeId: number): { rubric: Rubric; review: ReviewPolicy } {
    const config = this.charter.config(causeId);
    if (!config?.rubric || !config.review) throw new Error("this cause has no rubric or review policy");
    return { rubric: config.rubric, review: config.review };
  }

  private mustClaim(causeId: number, uid: string): ClaimRow {
    const claim = this.evidence.claim(causeId, uid);
    if (!claim) throw new Error(`no claim ${uid}`);
    return claim;
  }

  private partIds(claimId: number): number[] {
    return this.evidence.partsOf(claimId).map((part) => part.id);
  }

  private taskUid(taskId: number): string {
    return this.store.db.query<{ uid: string }, [number]>("SELECT uid FROM tasks WHERE id = ?").get(taskId)!.uid;
  }
}

/** The proposition with each stated term replaced by the decoy. */
function swapTerms(body: ClaimBody, decoy: string): string {
  let text = body.proposition;
  for (const term of body.terms ?? []) text = text.split(term).join(decoy);
  return text === body.proposition ? `${text} [${decoy}]` : text;
}
