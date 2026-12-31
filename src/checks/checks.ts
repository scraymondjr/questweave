// L4. Deterministic check receipts, the blind review queue, seeded canaries and
// people's scores. This layer reads claims and snapshots from L3 and creates review
// tasks in L2. It never reads what a worker submitted beside its claims.
import type { Charter, ReviewPolicy, Rubric } from "../charter/index.ts";
import type { ClaimRow, Evidence } from "../evidence/index.ts";
import {
  answersProblem,
  CANNOT_TELL,
  canonical,
  checkersFor,
  CLAIM,
  type ClaimBody,
  type Draw,
  type Exam,
  exam,
  type Expected,
  objectId,
  quoteHasTerms,
  READING_REVIEW_TASK,
  type ReadingAnswers,
  readingOutcome,
  RECEIPT,
  type ReceiptBody,
  runChecker,
  type ReviewTrust,
  reviewTrust,
  spoiled,
  type Tier,
  type TierRules,
  tierOf,
  type Trust,
  TRUST_OP,
  type TrustInput,
  workTrust,
} from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import { buildPacket, buildReadingPacket, type ReadingPacket, type ReviewPacket } from "./packet.ts";

export const REVIEW_TYPE = "review";
/** Whether a task type is a review, of whichever kind. */
export const isReview = (type: string): boolean => type === REVIEW_TYPE || type === READING_REVIEW_TASK;
/** False readings the hub makes for one person out of one claim. Fewer, and a handful of people could never fill an exam. */
export const MADE_FALSE_PER_CLAIM = 3;
/** When this many people cannot tell whether a claim holds, a human is asked. */
export const MAX_CANNOT_TELL = 3;
/** Review tasks outrank work so that open claims get settled; a seeded task outranks both. */
export const REVIEW_PRIORITY_BONUS = 50;
export const CANARY_PRIORITY = 1_000_000;

export interface ReviewOutcome {
  ok: boolean;
  kind?: "claim" | "canary";
  /** For a claim with a known answer: whether the node got it wrong. */
  fooled?: boolean;
  reason?: string;
}

/** A reading with a known answer: confirmed by a human and private to the hub, or made by the hub from a verified one. */
export interface PlantedClaim {
  body: ClaimBody;
  expected: Expected;
  partIds: number[];
  /** Parts whose verified claims it rests on, for a question that combines them. The ids are filled in when it is given out. */
  restsOn: number[];
  /** The verified claim or the source it was made from. Its answer is only as sure as that. */
  base?: string;
}

interface ReviewTaskRow {
  task_uid: string;
  cause_id: number;
  subject: string;
  kind: "claim" | "canary";
  packet_hash: string;
}

interface Vote {
  id: number;
  cause_id: number;
  subject: string;
  node_id: string;
  /** Of the claim. */
  status: string;
}

export class Checks {
  /** Planted readings by cause. Held in memory only: a hub started without them settles no reading. */
  private readonly planted = new Map<number, PlantedClaim[]>();

  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    private readonly queue: LeaseQueue,
    private readonly evidence: Evidence,
    /** Decides when seeded reviews fall. After a restart the coming gaps are drawn again. */
    private readonly draw: Draw,
    private readonly tierRules?: TierRules,
  ) {}

  // --- Layer 1: deterministic checks ---

  /**
   * Runs every deterministic checker that applies to a proposed claim, stores one receipt per
   * checker, and moves the claim to `checked` or `rejected`. The outcome is a
   * trust input for the person who proposed it.
   */
  runChecks(causeId: number, claimUid: string): { passed: boolean; receipts: { uid: string; body: ReceiptBody }[] } {
    return this.store.write((now) => {
      const claim = this.mustClaim(causeId, claimUid);
      const text = this.evidence.snapshotText(claim.snapshot);
      const receipts = checkersFor(claim.body).map((checker) => {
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
        if (claim.node_id) this.trustInput(now, causeId, this.store.personOf(claim.node_id), { area: "work", kind: "check", good: passed, ref: claimUid });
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
   * the replica group of the work that produced it, so that nobody reviews a
   * claim from a group they worked in, or one claim twice, with any of their keys.
   */
  openReviews(causeId: number, claimUid: string, replicaGroup: string | null): number[] {
    return this.store.write(() => {
      const { rubric, review } = this.policy(causeId);
      const claim = this.mustClaim(causeId, claimUid);
      return this.addReviews(claim, rubric, replicaGroup ?? `claim:${claimUid}`, review.reviewers);
    });
  }

  /**
   * Hands to a human every claim whose remaining reviews nobody could do: each
   * was given back or lapsed until the queue parked it.
   */
  escalate(causeId: number): void {
    const stuck = this.store.db
      .query<{ uid: string }, [number]>(
        `SELECT c.uid FROM claims c JOIN review_tasks rt ON rt.cause_id = c.cause_id AND rt.subject = c.uid JOIN tasks t ON t.uid = rt.task_uid
         WHERE c.cause_id = ? AND c.status = 'checked' GROUP BY c.uid
         HAVING sum(t.state = 'parked') > 0 AND sum(t.state IN ('open', 'leased')) = 0`,
      )
      .all(causeId);
    for (const { uid } of stuck) this.evidence.setStatus(causeId, uid, "disputed", "engine", { by: "a review nobody could do" });
  }

  /** The packet a review task hands its reviewer, or null if the task is not a review. */
  packetForTask(taskUid: string): ReviewPacket | ReadingPacket | null {
    const row = this.store.db
      .query<{ body: string }, [string]>(
        "SELECT p.body FROM review_tasks rt JOIN review_packets p ON p.hash = rt.packet_hash WHERE rt.task_uid = ?",
      )
      .get(taskUid);
    return row ? (JSON.parse(row.body) as ReviewPacket | ReadingPacket) : null;
  }

  /**
   * Records a reviewer's answer. An answer to a seeded claim is scored against
   * the answer the hub already knows and becomes a trust input. An answer to a
   * real claim counts toward settling it, and is never a trust input. For a
   * reading, code derives the answer kept here from the four that were given.
   */
  recordReview(input: { taskId: number; taskUid: string; nodeId: string; answer?: unknown; answers?: unknown; reason?: unknown; statement?: object }): ReviewOutcome {
    const { taskId, taskUid, nodeId } = input;
    return this.store.write((now) => {
      const task = this.store.db.query<ReviewTaskRow, [string]>("SELECT * FROM review_tasks WHERE task_uid = ?").get(taskUid);
      if (!task) return { ok: false, reason: "not a review task" };
      const { rubric } = this.policy(task.cause_id);
      const reason = typeof input.reason === "string" ? input.reason.slice(0, 500) : null;
      const packet = this.packetForTask(taskUid)!;
      const reading = packet.claim.reading !== undefined;
      const allowed = typeof input.answer === "string" && rubric.answers.includes(input.answer);
      const problem = reading ? answersProblem(input.answers, packet.claim, packet.excerpt.text, (packet as ReadingPacket).premises) : allowed ? null : "answer is not one the rubric allows";
      if (problem) {
        this.queue.closeTask(taskId, "rejected", problem.slice(0, 300), "engine");
        if (task.kind === "claim") this.settle(task.cause_id, task.subject);
        return { ok: false, kind: task.kind, reason: problem };
      }
      const answer = reading ? readingOutcome(input.answers as ReadingAnswers) : (input.answer as string);
      const person = this.store.personOf(nodeId);
      this.store.insert(
        "INSERT INTO reviews (cause_id, task_uid, subject, kind, packet_hash, node_id, person, answer, reason, statement, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        task.cause_id, taskUid, task.subject, task.kind, task.packet_hash, nodeId, person, answer, reason, input.statement ? canonical(input.statement) : null, now,
      );
      if (task.kind === "canary" && reading) {
        const { expected, base_claim } = this.store.db.query<{ expected: Expected; base_claim: string | null }, [string]>("SELECT expected, base_claim FROM canaries WHERE uid = ?").get(task.subject)!;
        const right = answer === CANNOT_TELL ? null : answer === expected;
        this.store.log(now, task.cause_id, "engine", "planted.outcome", `canary:${task.subject}`, null, { node: nodeId, task: taskUid, packet: task.packet_hash, answer, expected, right, made: base_claim !== null });
        // Accepting a changed fact is a plain failure. Refusing a reading others accepted may be right.
        const doubtful = right === false && base_claim !== null && expected === "accept";
        if (right !== null) this.trustInput(now, task.cause_id, person, { area: "review", kind: doubtful ? "made" : "canary", good: right, ref: task.subject, expected });
        this.queue.closeTask(taskId, right === false ? "rejected" : "verified", right === false ? "planted reading answered wrongly" : "planted reading answered", "engine");
        if (right === false && !doubtful) this.dropVotes(person, "open", "planted.outcome");
        return { ok: true, kind: "canary", fooled: right === false };
      }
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
        this.trustInput(now, task.cause_id, person, { area: "review", kind: "canary", good: !fooled, ref: task.subject });
        this.queue.closeTask(taskId, fooled ? "rejected" : "verified", fooled ? "seeded claim accepted" : "seeded claim refused", "engine");
        if (fooled) this.dropVotes(person, "open", "canary.outcome");
        return { ok: true, kind: "canary", fooled };
      }
      this.store.log(now, task.cause_id, nodeId, "review.record", `claim:${task.subject}`, null, {
        task: taskUid,
        packet: task.packet_hash,
        rubric: packet.rubric.id,
        answer,
        reason,
      });
      this.queue.closeTask(taskId, "verified", "review recorded", "engine");
      // Their other key failed a seeded claim while this review was out: it does not count.
      if (!this.mayReview(person)) this.dropVotes(person, "open", "canary.outcome");
      // An answer that comes after the claim was settled is kept but does not unsettle it.
      if (["checked", "disputed"].includes(this.mustClaim(task.cause_id, task.subject).status)) this.settle(task.cause_id, task.subject);
      return { ok: true, kind: "claim" };
    });
  }

  // --- Seeded known-bad claims ---

  /**
   * If this person's next review should be a seeded one, makes it: a copy of a
   * checked claim (never their own) whose stated terms are swapped for one the
   * quote does not contain, so the right answer is known to be a refusal. It
   * goes in as a top-priority review task that looks like any other and that
   * only they are offered. Someone who may not do real reviews is always due
   * one: passing them is the way back. Returns the seeded claim they must answer before
   * anything else, including one that another of their keys already holds.
   */
  seedCanaryIfDue(causeId: number, person: string): string | null {
    return this.store.write((now) => {
      const config = this.charter.config(causeId);
      if (!config?.rubric || !config.review) return null;
      const { rubric, review } = { rubric: config.rubric, review: config.review };
      const { last, since } = this.store.db
        .query<{ last: number; since: number }, [number, string, string]>(
          `WITH mine AS (SELECT r.id, r.kind FROM reviews r JOIN tasks t ON t.uid = r.task_uid WHERE r.cause_id = ? AND r.person = ? AND t.type = ?),
                seeded AS (SELECT coalesce(max(id), 0) AS last FROM mine WHERE kind = 'canary')
           SELECT last, (SELECT count(*) FROM mine WHERE id > last) AS since FROM seeded`,
        )
        .get(causeId, person, REVIEW_TYPE)!;
      const { allowed, byReading } = this.trust(person).review;
      if (byReading) return null; // these would not bring them back
      const barred = !allowed;
      if (!barred && (review.canaryEvery <= 0 || (last > 0 && since < this.realBefore(review.canaryEvery, causeId, person, last)))) return null;
      // After a person's first (probation) review, seed only while real reviews are waiting to be mixed with.
      const waiting = this.store.db
        .query("SELECT 1 FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid WHERE rt.cause_id = ? AND rt.kind = 'claim' AND t.state = 'open' AND t.type = ? LIMIT 1")
        .get(causeId, REVIEW_TYPE);
      if (!barred && last > 0 && !waiting) return null;
      // One seeded task per person at a time: withdraw any they left unanswered.
      const stale = this.store.db
        .query<{ id: number; uid: string; state: string }, [number, string]>(
          `SELECT t.id, c.uid, t.state FROM canaries c JOIN review_tasks rt ON rt.subject = c.uid JOIN tasks t ON t.uid = rt.task_uid
           WHERE c.cause_id = ? AND c.for_person = ? AND c.planted IS NULL AND t.state IN ('open', 'leased', 'parked')`,
        )
        .all(causeId, person);
      const held = stale.find((task) => task.state === "leased");
      if (held) return held.uid;
      for (const task of stale) this.queue.closeTask(task.id, "cancelled", "seeded task left unanswered", "engine");
      const base = this.canaryBase(causeId, person, review);
      if (!base) return null;
      const body: ClaimBody = { ...base.claim.body, terms: [base.decoy], proposition: swapTerms(base.claim.body, base.decoy) };
      const uid = this.store.uid(now);
      this.store.insert(
        "INSERT INTO canaries (uid, cause_id, body, expected, base_claim, for_person, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        uid, causeId, canonical(body), `not:${rubric.accept}`, base.claim.uid, person, now,
      );
      const taskId = this.reviewTask(causeId, "canary", uid, body, rubric, `canary:${uid}`, this.partIds(base.claim.id), CANARY_PRIORITY, person);
      this.store.log(now, causeId, "engine", "canary.seed", `canary:${uid}`, null, {
        for_person: person,
        base_claim: base.claim.uid,
        decoy: base.decoy,
        expected: `not:${rubric.accept}`,
        task: this.taskUid(taskId),
      });
      return uid;
    });
  }

  /**
   * How many real reviews come between a person's last seeded one and the next:
   * 0 to 2(N-1), so that every Nth is seeded on average and nobody can count to it.
   * Asking again gives the same number.
   */
  private realBefore(every: number, causeId: number, person: string, last: number): number {
    return this.draw(`${causeId} ${person} ${last}`, 2 * every - 1);
  }

  // --- Planted readings: known-good and known-false ---

  /**
   * Gives the hub its planted readings for a cause, replacing any it had, and
   * settles readings whose reviews came in while there were none.
   */
  plant(causeId: number, claims: PlantedClaim[]): void {
    this.planted.set(causeId, claims);
    for (const claim of this.evidence.claims(causeId, ["checked"])) if (claim.body.reading) this.settle(causeId, claim.uid);
  }

  /** How many planted readings are loaded, and how many of them nobody has answered yet. */
  plantedCount(causeId: number): { loaded: number; unused: number } {
    return { loaded: this.planted.get(causeId)?.length ?? 0, unused: this.unused(causeId, "").length };
  }

  /**
   * Whether this person must be kept from real reviews of readings for now, and
   * if a planted one is due, makes it: a review task like any other that only
   * they are offered. Newcomers answer one good and one false reading before any
   * real one; after that every Nth is planted. None loaded or none left means no
   * real ones. Nothing is planted unless a real review they could take is waiting.
   * With `examine`, someone who may already review and has nothing else to do gets
   * one the hub made, so that they can earn a say without using up confirmed ones.
   */
  plantIfDue(causeId: number, person: string, examine = false): boolean {
    return this.store.write((now) => {
      const review = this.charter.config(causeId)?.review;
      if (!review) return false;
      if (!this.planted.get(causeId)?.length) return true;
      const out = this.store.db
        .query<{ id: number; state: string; attempts: number }, [number, string]>(
          `SELECT t.id, t.state, t.attempts FROM canaries c JOIN review_tasks rt ON rt.subject = c.uid JOIN tasks t ON t.uid = rt.task_uid
           WHERE c.cause_id = ? AND c.for_person = ? AND c.planted IS NOT NULL AND t.state IN ('open', 'leased', 'parked')`,
        )
        .all(causeId, person);
      // Held by one of their keys, or not yet picked up.
      if (out.some((task) => task.state === "leased" || (task.state === "open" && task.attempts === 0))) return true;
      for (const task of out) this.queue.closeTask(task.id, "cancelled", "planted reading left unanswered", "engine");
      const rights = this.trust(person).review;
      if (rights.spent) return true;
      const waiting = this.store.db
        .query(
          `SELECT 1 FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid
           WHERE rt.cause_id = ?1 AND rt.kind = 'claim' AND t.state = 'open' AND t.type = ?2 AND NOT EXISTS (
             SELECT 1 FROM leases l JOIN tasks s ON s.id = l.task_id WHERE s.cause_id = t.cause_id AND s.replica_group = t.replica_group AND l.person = ?3) LIMIT 1`,
        )
        .get(causeId, READING_REVIEW_TASK, person);
      // Someone who failed a seeded term claim wins that back first, without using up planted readings.
      if (examine && !rights.readings) return true;
      if ((!waiting && !examine) || (!rights.allowed && !rights.byReading)) return !rights.readings;
      // "Cannot tell" does not count as having answered a planted reading, or it would be a way round them.
      const { last, since } = this.store.db
        .query<{ last: number; since: number }, [number, string, string, string]>(
          `WITH planted AS (SELECT coalesce(max(p.id), 0) AS last FROM reviews p JOIN canaries c ON c.uid = p.subject
             WHERE p.cause_id = ?1 AND p.person = ?2 AND c.planted IS NOT NULL AND p.answer != ?4)
           SELECT last, (SELECT count(*) FROM reviews r JOIN tasks t ON t.uid = r.task_uid
             WHERE r.cause_id = ?1 AND r.person = ?2 AND r.kind = 'claim' AND t.type = ?3 AND r.id > last) AS since FROM planted`,
        )
        .get(causeId, person, READING_REVIEW_TASK, CANNOT_TELL)!;
      if (!examine && rights.readings && (review.canaryEvery <= 0 || since < this.realBefore(review.canaryEvery, causeId, person, last))) return false;
      const loaded = this.unused(causeId, person).filter((claim) => this.evidence.premises(claim.restsOn) !== null);
      const made = this.made(causeId, person);
      const free = [...(examine ? [] : loaded), ...made];
      const pick = <T>(list: T[]): T | undefined => list[Math.floor(Math.random() * list.length)];
      const kind = pick((rights.missing.length > 0 ? rights.missing : (["accept", "refuse"] as const)).filter((expected) => free.some((claim) => claim.expected === expected)));
      const of = (claims: PlantedClaim[]) => pick(claims.filter((claim) => claim.expected === kind));
      // Those a human confirmed decide who may review at all; made ones spare them after that.
      const chosen = rights.readings ? (of(made) ?? of(loaded)) : (of(loaded) ?? of(made));
      if (!chosen) return true;
      const uid = this.store.uid(now);
      const planted = objectId(CLAIM, 1, chosen.body);
      const rests_on = this.evidence.premises(chosen.restsOn)!.map((claim) => claim.uid);
      const body: ClaimBody = rests_on.length > 0 ? { ...chosen.body, reading: { ...chosen.body.reading!, rests_on } } : chosen.body;
      this.store.insert(
        "INSERT INTO canaries (uid, cause_id, body, expected, base_claim, planted, for_person, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        uid, causeId, canonical(body), chosen.expected, chosen.base ?? null, planted, person, now,
      );
      const taskId = this.reviewTask(causeId, "canary", uid, body, this.policy(causeId).rubric, `canary:${uid}`, chosen.partIds, CANARY_PRIORITY, person);
      this.store.log(now, causeId, "engine", "planted.give", `canary:${uid}`, null, { for_person: person, planted, expected: chosen.expected, base_claim: chosen.base, task: this.taskUid(taskId) });
      return true;
    });
  }

  /**
   * Planted readings this person has never been shown. One that a human confirmed is
   * used up by an answer; one made from a source is not, since anyone can make it too.
   */
  private unused(causeId: number, person: string): PlantedClaim[] {
    const gone = new Set(
      this.store.db
        .query<{ planted: string }, [number, string, string]>(
          `SELECT c.planted FROM canaries c JOIN review_tasks rt ON rt.subject = c.uid JOIN tasks t ON t.uid = rt.task_uid
           LEFT JOIN reviews r ON r.subject = c.uid AND r.kind = 'canary'
           WHERE c.cause_id = ? AND c.planted IS NOT NULL AND (c.for_person = ? OR (c.base_claim IS NULL AND (t.state IN ('open', 'leased', 'parked') OR r.answer != ?)))`,
        )
        .all(causeId, person, CANNOT_TELL)
        .map((row) => row.planted),
    );
    return (this.planted.get(causeId) ?? []).filter((claim) => !gone.has(objectId(CLAIM, 1, claim.body)));
  }

  /**
   * Tests the hub makes by itself for this person: verified readings as they are,
   * and with one fact changed. Never from one they wrote, worked on, reviewed or
   * were given to build on, since they would know its text. The good one comes
   * once and few false ones, since comparing many would show the changed facts.
   */
  private made(causeId: number, person: string): PlantedClaim[] {
    const given = this.store.db
      .query<{ base_claim: string; expected: string; planted: string }, [number, string]>("SELECT base_claim, expected, planted FROM canaries WHERE cause_id = ? AND for_person = ? AND planted IS NOT NULL AND base_claim IS NOT NULL")
      .all(causeId, person);
    const seen = this.store.db.query(
      `SELECT 1 FROM leases l JOIN tasks t ON t.id = l.task_id LEFT JOIN review_tasks rt ON rt.task_uid = t.uid LEFT JOIN review_packets p ON p.hash = rt.packet_hash
       WHERE t.cause_id = ?1 AND l.person = ?2 AND coalesce(rt.kind, 'claim') = 'claim' AND (instr(coalesce(t.spec, ''), ?3) > 0 OR instr(coalesce(p.body, ''), ?3) > 0) LIMIT 1`,
    );
    return this.evidence
      .claims(causeId, ["verified"])
      .filter((claim) => claim.body.reading && claim.node_id !== null && this.store.personOf(claim.node_id) !== person && !seen.get(causeId, person, canonical(claim.body.proposition)))
      .flatMap((claim) => {
        const like = { partIds: this.partIds(claim.id), restsOn: [], base: claim.uid };
        return [{ ...like, body: claim.body, expected: "accept" as const }, ...spoiled(claim.body).map((body) => ({ ...like, body, expected: "refuse" as const }))];
      })
      .filter((test) => {
        const like = given.filter((row) => row.base_claim === test.base && row.expected === test.expected);
        return like.length < MADE_FALSE_PER_CLAIM && !like.some((row) => row.planted === objectId(CLAIM, 1, test.body));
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
      this.cancelOpenReviews(causeId, claimUid);
      if (claim.node_id) this.trustInput(now, causeId, this.store.personOf(claim.node_id), { area: "work", kind: "audit", good: accept, ref: claimUid });
      const reviews = this.store.db
        .query<{ person: string; answer: string }, [number, string]>("SELECT person, answer FROM reviews WHERE cause_id = ? AND subject = ? AND kind = 'claim'")
        .all(causeId, claimUid);
      const accepted = claim.body.reading ? "accept" : rubric.accept;
      for (const review of reviews.filter(({ answer }) => answer !== CANNOT_TELL)) {
        this.trustInput(now, causeId, review.person, { area: "review", kind: "audit", good: (review.answer === accepted) === accept, ref: claimUid });
      }
    });
  }

  // --- Trust ---

  /** A person's two scores, recomputed from the logged inputs every time. */
  trust(person: string): { work: Trust; review: ReviewTrust } {
    const inputs = this.trustInputs(person);
    return { work: workTrust(inputs), review: reviewTrust(inputs) };
  }

  /** Whether a person has earned a say in what the swarm works on next. */
  exam(person: string): Exam {
    return exam(this.trustInputs(person));
  }

  /** The person's level, from their tests and from what others made of their answers. */
  tier(person: string): Tier {
    const answers = this.store.db
      .query<{ status: string; at: number }, [string]>(
        `SELECT c.status, c.created_at AS at FROM claims c JOIN key_people k ON k.node_id = c.node_id
         WHERE k.person = ? AND c.status IN ('verified', 'rejected') AND json_extract(c.body, '$.reading') IS NOT NULL`,
      )
      .all(person);
    return tierOf(this.trustInputs(person), answers.map(({ status, at }) => ({ accepted: status === "verified", at })), this.tierRules);
  }

  trustInputs(person: string): TrustInput[] {
    return this.store.db
      .query<{ after: string }, [string, string]>("SELECT after FROM events WHERE op = ? AND object = ? ORDER BY seq")
      .all(TRUST_OP, `person:${person}`)
      .map((row) => JSON.parse(row.after) as TrustInput);
  }

  mayReview(person: string): boolean {
    return this.trust(person).review.allowed;
  }

  // --- Taking votes back ---

  /**
   * Stops counting a person's answers on real claims, on those still open or on
   * all, and settles each claim again from what is left. A claim that no longer
   * has the reviews it needs goes back to `checked` and gets replacement
   * reviews. A claim settled by a human stays settled.
   */
  dropVotes(person: string, which: "open" | "all", why: string): { votes: number; reopened: string[] } {
    return this.store.write((now) => {
      const votes = this.standingVotes("r.person = ?", person).filter((vote) => which === "all" || ["checked", "disputed"].includes(vote.status));
      return { votes: votes.length, reopened: this.withdraw(now, votes, why) };
    });
  }

  /**
   * Has a person's own claims judged again. Every review of their class S claims
   * is set aside and others are asked, because reviews they may have arranged
   * cannot be told from honest ones. Class D claims rest on code alone, so the
   * code is run again. A claim settled by a human stays settled.
   */
  reopenWork(person: string, why: string): { votes: number; reopened: string[] } {
    return this.store.write((now) => {
      for (const { id: causeId } of this.charter.causes()) {
        for (const claim of this.evidence.claims(causeId, ["verified"])) {
          if (claim.class !== "D" || claim.node_id === null || this.store.personOf(claim.node_id) !== person || this.audited(causeId, claim.uid)) continue;
          if (!this.runChecks(causeId, claim.uid).passed) this.evidence.setStatus(causeId, claim.uid, "rejected", "engine", { by: "deterministic checks" });
        }
      }
      const votes = this.standingVotes("coalesce((SELECT person FROM key_people WHERE node_id = c.node_id), c.node_id) = ?", person).filter((vote) => vote.status !== "rejected" && !this.audited(vote.cause_id, vote.subject));
      return { votes: votes.length, reopened: this.withdraw(now, votes, why) };
    });
  }

  // --- Internals ---

  private standingVotes(where: string, value: string): Vote[] {
    return this.store.db
      .query<Vote, [string]>(
        `SELECT r.id, r.cause_id, r.subject, r.node_id, c.status FROM reviews r JOIN claims c ON c.cause_id = r.cause_id AND c.uid = r.subject
         WHERE r.kind = 'claim' AND r.dropped IS NULL AND ${where} ORDER BY r.id`,
      )
      .all(value);
  }

  /** Drops the votes, settles their claims again, and returns the claims that were settled and now are not. */
  private withdraw(now: number, votes: Vote[], why: string): string[] {
    for (const vote of votes) {
      this.store.db.query("UPDATE reviews SET dropped = ? WHERE id = ?").run(why, vote.id);
      this.store.log(now, vote.cause_id, "engine", "review.drop", `claim:${vote.subject}`, null, { node: vote.node_id, reason: why });
    }
    const reopened: string[] = [];
    for (const vote of new Map(votes.map((v) => [`${v.cause_id} ${v.subject}`, v])).values()) {
      this.settle(vote.cause_id, vote.subject);
      const status = this.mustClaim(vote.cause_id, vote.subject).status;
      if (status === "checked" && vote.status !== "checked") reopened.push(vote.subject);
    }
    return reopened;
  }

  private audited(causeId: number, claimUid: string): boolean {
    return this.store.db.query("SELECT 1 FROM events WHERE op = 'audit.outcome' AND object = ? AND cause_id = ?").get(`claim:${claimUid}`, causeId) !== null;
  }

  private trustInput(now: number, causeId: number, person: string, input: TrustInput): void {
    this.store.log(now, causeId, "engine", TRUST_OP, `person:${person}`, null, { area: input.area, kind: input.kind, good: input.good, ref: input.ref, expected: input.expected });
  }

  /**
   * Gives a class S claim the status its standing reviews support, and opens the
   * reviews it still lacks. Enough people on one side settle it. If the needed
   * number of reviews is in and they are split, one more person is asked; if
   * that settles nothing either, the claim is `disputed` and waits for a human.
   * Each "cannot tell" brings in one more person, up to MAX_CANNOT_TELL of them.
   * Without planted readings of its kind loaded, no open reading is settled: a
   * reviewer who knew that none rest on earlier claims could tell the real ones.
   */
  private settle(causeId: number, claimUid: string): void {
    if (this.audited(causeId, claimUid)) return;
    const claim = this.mustClaim(causeId, claimUid);
    const { rubric, review } = this.policy(causeId);
    const answers = this.store.db
      .query<{ answer: string }, [number, string]>("SELECT answer FROM reviews WHERE cause_id = ? AND subject = ? AND kind = 'claim' AND dropped IS NULL")
      .all(causeId, claimUid);
    const accepts = answers.filter(({ answer }) => answer === (claim.body.reading ? "accept" : rubric.accept)).length;
    const unsure = answers.filter(({ answer }) => answer === CANNOT_TELL).length;
    const decided = answers.length - unsure;
    const [accepted, refused] = [accepts >= review.reviewers, decided - accepts >= review.reviewers];
    const status = accepted !== refused ? (accepted ? "verified" : "rejected") : decided > review.reviewers || unsure >= MAX_CANNOT_TELL ? "disputed" : "checked";
    if (claim.body.reading && claim.status === "checked" && status !== "checked" && !this.testedLike(claim)) return;
    this.evidence.setStatus(causeId, claimUid, status, "engine", { by: "blind review", reviews: answers.length, accepts });
    if (status !== "checked") return this.cancelOpenReviews(causeId, claimUid);
    const group = this.store.db
      .query<{ g: string | null }, [number, string]>("SELECT t.replica_group AS g FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid WHERE rt.cause_id = ? AND rt.subject = ? LIMIT 1")
      .get(causeId, claimUid)?.g;
    const split = decided === review.reviewers;
    this.addReviews(claim, rubric, group ?? `claim:${claimUid}`, review.reviewers + unsure + (split ? 1 : 0));
  }

  /** Whether planted readings are loaded that a reviewer could take this one for. */
  private testedLike(claim: ClaimRow): boolean {
    return (this.planted.get(claim.cause_id) ?? []).some((planted) => planted.restsOn.length > 0 === (claim.body.reading!.rests_on !== undefined));
  }

  /** Opens review tasks until the claim's standing answers and unanswered tasks together make `wanted`. */
  private addReviews(claim: ClaimRow, rubric: Rubric, replicaGroup: string, wanted: number): number[] {
    const coming = this.store.db
      .query<{ n: number }, [number, string]>(
        `SELECT (SELECT count(*) FROM reviews WHERE cause_id = ?1 AND subject = ?2 AND kind = 'claim' AND dropped IS NULL)
              + (SELECT count(*) FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid
                 WHERE rt.cause_id = ?1 AND rt.subject = ?2 AND rt.kind = 'claim' AND t.state IN ('open', 'leased', 'parked')) AS n`,
      )
      .get(claim.cause_id, claim.uid)!.n;
    const made: number[] = [];
    for (let i = coming; i < wanted; i++) {
      made.push(this.reviewTask(claim.cause_id, "claim", claim.uid, claim.body, rubric, replicaGroup, this.partIds(claim.id), REVIEW_PRIORITY_BONUS));
    }
    return made;
  }

  /** Withdraws the reviews nobody has taken yet, once a claim is settled. */
  private cancelOpenReviews(causeId: number, claimUid: string): void {
    const open = this.store.db
      .query<{ id: number }, [number, string]>(
        `SELECT t.id FROM review_tasks rt JOIN tasks t ON t.uid = rt.task_uid
         WHERE rt.cause_id = ? AND rt.subject = ? AND rt.kind = 'claim' AND t.state IN ('open', 'parked')`,
      )
      .all(causeId, claimUid);
    for (const { id } of open) this.queue.closeTask(id, "cancelled", "the claim is settled", "engine");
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
    forPerson?: string,
  ): number {
    const text = this.evidence.snapshotText(body.snapshot);
    if (!text) throw new Error(`snapshot ${body.snapshot} is not pinned`);
    const { hash, packet } = body.reading
      ? buildReadingPacket(body, text, this.evidence.source(causeId, body.snapshot)?.body.section_starts, this.evidence.restsOn(causeId, body))
      : buildPacket(body, text, rubric);
    this.store.db.query("INSERT OR IGNORE INTO review_packets (hash, body) VALUES (?, ?)").run(hash, canonical(packet));
    const taskId = this.queue.createTask({
      causeId,
      type: body.reading ? READING_REVIEW_TASK : REVIEW_TYPE,
      partIds,
      priority,
      replicaGroup,
      forPerson,
      spec: {
        instruction: body.reading ? "Answer the four questions about the reading, each with the exact words it rests on." : rubric.question,
        role: "review",
        inputs: [{ snapshot: body.snapshot }],
        params: { packet: hash, rubric: packet.rubric.id },
      },
    });
    this.store.db
      .query("INSERT INTO review_tasks (task_uid, cause_id, subject, kind, packet_hash) VALUES (?, ?, ?, ?, ?)")
      .run(this.taskUid(taskId), causeId, subject, kind, hash);
    return taskId;
  }

  /** A checked or verified class S claim by another person, and a decoy term its quote lacks. */
  private canaryBase(causeId: number, person: string, review: ReviewPolicy): { claim: ClaimRow; decoy: string } | null {
    const used = new Set(
      this.store.db
        .query<{ base_claim: string }, [number, string]>("SELECT base_claim FROM canaries WHERE cause_id = ? AND for_person = ?")
        .all(causeId, person)
        .map((row) => row.base_claim),
    );
    const usable = this.evidence
      .claims(causeId, ["checked", "verified"])
      .filter((claim) => claim.class === "S" && !claim.body.reading && claim.node_id !== null && this.store.personOf(claim.node_id) !== person);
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
