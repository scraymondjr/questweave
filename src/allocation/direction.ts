// L5. How the swarm chooses its own next questions. People who pass the exam may
// propose one that grows out of somebody else's verified reading; other people
// screen it; this code picks among the approved. Nobody outside is asked, and no
// one person can set the direction.
import type { Charter, FollowUps, TaskTemplate } from "../charter/index.ts";
import { type Checks, MAX_CANNOT_TELL, type Standing } from "../checks/index.ts";
import type { ClaimRow, Evidence } from "../evidence/index.ts";
import {
  CANNOT_TELL, CLAIM, type Draw, FOLLOWS_UP, NOTHING_OPEN, objectId, type Proposal, type ProposalOffer, proposalProblem, PROPOSE_TASK, READING_TASK, SCREEN_QUESTIONS, SCREEN_TASK, type ScreenAnswers, screenOutcome, screenProblem,
} from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import { MAX_TASKS_PER_TEMPLATE } from "./allocator.ts";

/** Proposals a person may have that came to nothing yet. Every answered one allows one more. */
export const UNANSWERED_ALLOWED = 2;
/** How long a refused or stalled proposal counts against the person who made it. */
export const REFUSED_COUNTS_MS = 7 * 86_400_000;
/** No person's questions may be more than one in this many of all the cause can adopt. */
export const SHARE = 3;
const INSTRUCTION = "Answer the question from the pinned source alone, and quote every passage the answer depends on.";

export type ProposalState = "screening" | "approved" | "refused" | "adopted";
export interface ProposalRow {
  id: number;
  uid: string;
  cause_id: number;
  parent: string;
  person: string;
  body: Proposal;
  state: ProposalState;
  part_id: number | null;
  /** When it last changed state. */
  at: number;
}

export class Direction {
  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    private readonly queue: LeaseQueue,
    private readonly evidence: Evidence,
    private readonly checks: Checks,
    private readonly standing: Standing,
    private readonly draw: Draw,
  ) {}

  proposals(causeId: number): ProposalRow[] {
    return this.store.db
      .query<Omit<ProposalRow, "body"> & { body: string }, [number]>("SELECT id, uid, cause_id, parent, person, body, state, part_id, at FROM proposals WHERE cause_id = ? ORDER BY id")
      .all(causeId)
      .map((row) => ({ ...row, body: JSON.parse(row.body) as Proposal }));
  }

  /** The adopted questions, as the planner issues them. One whose parent has fallen is not asked. */
  templates(causeId: number): (TaskTemplate & { parent: string; partId: number })[] {
    return this.proposals(causeId).flatMap((row) => {
      const parent = this.evidence.claim(causeId, row.parent);
      if (row.state !== "adopted" || parent?.status !== "verified") return [];
      return [{
        key: `follow-up:${row.uid}`, type: READING_TASK, parts: [], partId: row.part_id!, parent: row.parent, instruction: INSTRUCTION,
        source: row.body.source, evidenceType: parent.body.evidence_type, class: "S" as const, branch: "follow-ups", params: { question: row.body.question },
      }];
    });
  }

  /**
   * Gives this person, who has nothing else to do, a chance to propose what comes
   * next: a task only they are offered, about one verified reading by somebody
   * else that leaves something open. Returns whether one is waiting for them.
   */
  offer(causeId: number, person: string): boolean {
    return this.store.write((now) => {
      const limits = this.limits(causeId);
      if (!limits || !this.mayPropose(causeId, person, limits, now)) return false;
      const out = this.store.db
        .query<{ id: number; state: string; attempts: number }, [number, string, string]>(
          "SELECT id, state, attempts FROM tasks WHERE cause_id = ? AND for_person = ? AND type = ? AND state IN ('open', 'leased', 'parked')",
        )
        .all(causeId, person, PROPOSE_TASK);
      if (out.some((task) => task.state === "leased" || (task.state === "open" && task.attempts === 0))) return true;
      for (const task of out) this.queue.closeTask(task.id, "cancelled", "proposal task left unanswered", "engine");
      // Each reading once, whatever they did with it.
      const seen = this.store.db.query("SELECT 1 FROM tasks WHERE cause_id = ? AND for_person = ? AND type = ? AND replica_group = ?");
      const parents = this.evidence
        .claims(causeId, ["verified"])
        .filter((claim) => claim.body.reading && claim.body.reading.leaves_open.trim().toLowerCase() !== NOTHING_OPEN)
        .filter((claim) => claim.node_id !== null && this.store.personOf(claim.node_id) !== person && !seen.get(causeId, person, PROPOSE_TASK, group(claim, person)));
      if (parents.length === 0) return false;
      const parent = parents[this.draw(`propose ${causeId} ${person} ${parents.map((claim) => claim.uid).join()}`, parents.length)]!;
      const taskId = this.queue.createTask({
        causeId,
        type: PROPOSE_TASK,
        partIds: this.evidence.partsOf(parent.id).map((part) => part.id),
        replicaGroup: group(parent, person),
        forPerson: person,
        spec: {
          instruction: "Propose one follow-up question that a pinned source can answer, or hand the task back if there is none worth asking.",
          role: PROPOSE_TASK,
          inputs: [{ snapshot: parent.snapshot }],
          params: { earlier: parent.body, ...this.offerOf(causeId) },
        },
      });
      this.store.log(now, causeId, "engine", "proposal.offer", `claim:${parent.uid}`, null, { for_person: person, task: this.taskUid(taskId) });
      return true;
    });
  }

  /** Records what a person proposed for the task they were given, and has others screen it. */
  propose(input: { causeId: number; taskId: number; nodeId: string; proposal: unknown }): { ok: boolean; problem?: string } {
    const { causeId, taskId, nodeId } = input;
    return this.store.write((now) => {
      const person = this.store.personOf(nodeId);
      const limits = this.limits(causeId);
      const task = this.store.db.query<{ spec: string }, [number]>("SELECT spec FROM tasks WHERE id = ?").get(taskId)!;
      const { earlier } = (JSON.parse(task.spec) as { params: { earlier: ClaimRow["body"] } }).params;
      const parent = this.evidence.claim(causeId, objectId(CLAIM, 1, earlier));
      const problem =
        // They may have failed a test since they were given the task.
        !limits || !this.mayPropose(causeId, person, limits, now) ? "you may not propose questions now"
        : parent?.status !== "verified" ? "the earlier result is no longer verified"
        : proposalProblem(input.proposal, this.offerOf(causeId));
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "proposal recorded", "engine");
      if (problem) {
        this.store.log(now, causeId, nodeId, "proposal.refuse", "proposal:none", null, { reason: problem });
        return { ok: false, problem };
      }
      const { question, source, why } = input.proposal as Proposal;
      const uid = this.store.uid(now);
      const id = this.store.insert(
        "INSERT INTO proposals (uid, cause_id, parent, person, body, state, at) VALUES (?, ?, ?, ?, ?, 'screening', ?)",
        uid, causeId, parent!.uid, person, JSON.stringify({ question, source, why }), now,
      );
      this.store.log(now, causeId, nodeId, "proposal.make", `proposal:${uid}`, null, { state: "screening", parent: parent!.uid, question, source, why });
      this.settle(causeId, id);
      return { ok: true };
    });
  }

  /** Records one screener's three answers, and settles the proposal if they decide it. */
  screen(input: { causeId: number; taskId: number; taskUid: string; nodeId: string; answers: unknown }): { ok: boolean; problem?: string } {
    const { causeId, taskId, taskUid, nodeId } = input;
    return this.store.write((now) => {
      const { proposal_id: id } = this.store.db.query<{ proposal_id: number }, [string]>("SELECT proposal_id FROM screenings WHERE task_uid = ?").get(taskUid)!;
      const person = this.store.personOf(nodeId);
      const problem = this.checks.trust(person).review.readings ? screenProblem(input.answers) : "you may not screen proposals now";
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "screening recorded", "engine");
      if (!problem) {
        const answers = Object.fromEntries(SCREEN_QUESTIONS.map(({ key }) => [key, (input.answers as ScreenAnswers)[key]])) as ScreenAnswers;
        const outcome = screenOutcome(answers);
        this.store.db.query("UPDATE screenings SET person = ?, outcome = ? WHERE task_uid = ?").run(person, outcome, taskUid);
        this.store.log(now, causeId, nodeId, "proposal.screen", `proposal:${this.row(causeId, id).uid}`, null, { task: taskUid, answers, outcome });
      }
      this.settle(causeId, id);
      return problem ? { ok: false, problem } : { ok: true };
    });
  }

  /**
   * Settles what can be settled, then adopts approved questions while the cause
   * has room. Which one is drawn with the hub's secret: each has the weight 1/(1 +
   * questions of that person adopted before), so that one voice does not set the
   * course and nobody can count on being picked.
   */
  advance(causeId: number): void {
    const limits = this.limits(causeId);
    if (!limits) return;
    this.store.write((now) => {
      for (const row of this.proposals(causeId)) if (row.state === "screening") this.settle(causeId, row.id);
      for (;;) {
        const all = this.proposals(causeId);
        const adopted = all.filter((row) => row.state === "adopted");
        const room = adopted.length < limits.max && adopted.filter((row) => !this.done(row)).length < limits.atOnce;
        const count = (person: string) => adopted.filter((row) => row.person === person).length;
        const free = all.filter(
          (row) => row.state === "approved" && count(row.person) < share(limits) && this.trusted(row.person) && this.evidence.claim(causeId, row.parent)?.status === "verified",
        );
        if (!room || free.length === 0) return;
        const weights = free.map((row) => 1 / (1 + count(row.person)));
        const steps = 1_000_000;
        let left = (this.draw(`adopt ${causeId} ${free.map((row) => row.uid).join()}`, steps) / steps) * weights.reduce((sum, weight) => sum + weight, 0);
        const chosen = free.find((_, i) => (left -= weights[i]!) < 0) ?? free.at(-1)!;
        const partId = this.charter.createPart({ deliverableId: this.charter.deliverableId(causeId, limits.deliverable)!, key: `follow-up/${chosen.uid}`, name: chosen.body.question });
        this.store.db.query("UPDATE proposals SET state = 'adopted', part_id = ?, at = ? WHERE id = ?").run(partId, now, chosen.id);
        this.store.log(now, causeId, "engine", "proposal.adopt", `proposal:${chosen.uid}`, { state: "approved" }, {
          state: "adopted", question: chosen.body.question, among: free.map((row, i) => ({ proposal: row.uid, weight: weights[i] })),
        });
      }
    });
  }

  /** Links each answer to the claim its question grew out of. */
  link(causeId: number): void {
    for (const { partId, parent } of this.templates(causeId)) {
      for (const claim of this.evidence.verifiedForPart(partId)) if (claim.uid !== parent) this.evidence.link(causeId, claim.uid, parent, FOLLOWS_UP);
    }
  }

  // --- Internals ---

  private limits(causeId: number): FollowUps | null {
    return this.charter.config(causeId)?.followUps ?? null;
  }

  private trusted(person: string): boolean {
    return this.standing.status(person).state === "active" && this.checks.exam(person).passed;
  }

  private mayPropose(causeId: number, person: string, limits: FollowUps, now: number): boolean {
    if (!this.trusted(person)) return false;
    const all = this.proposals(causeId);
    if (all.filter((row) => row.state === "adopted").length >= limits.max) return false;
    const own = all.filter((row) => row.person === person);
    if (own.filter((row) => row.state !== "refused").length >= share(limits)) return false;
    const answered = (row: ProposalRow) => row.part_id !== null && this.evidence.verifiedForPart(row.part_id).length > 0;
    const waiting = (row: ProposalRow) => row.state === "screening" || row.state === "approved" || (row.state === "adopted" && !this.done(row));
    const held = own.filter((row) => !answered(row) && (waiting(row) || now - row.at < REFUSED_COUNTS_MS)).length;
    return held < UNANSWERED_ALLOWED + own.filter(answered).length;
  }

  /** An adopted question that no longer holds a place: answered, out of tries, or its parent has fallen. */
  private done(row: ProposalRow): boolean {
    if (this.evidence.verifiedForPart(row.part_id!).length > 0) return true;
    if (this.evidence.claim(row.cause_id, row.parent)?.status !== "verified") return true;
    const tasks = this.store.db
      .query<{ state: string }, [number, string]>("SELECT state FROM tasks WHERE id IN (SELECT task_id FROM task_parts WHERE part_id = ?) AND type = ?")
      .all(row.part_id!, READING_TASK);
    const underReview = this.evidence.claims(row.cause_id, ["checked"]).some((claim) => this.evidence.partsOf(claim.id).some((part) => part.id === row.part_id));
    return !underReview && tasks.length >= MAX_TASKS_PER_TEMPLATE && !tasks.some((task) => ["open", "leased", "submitted"].includes(task.state));
  }

  /**
   * As many people as a claim needs must agree. A split or a "cannot tell" brings
   * in one more; a proposal nobody can settle, or nobody will screen, is refused.
   */
  private settle(causeId: number, id: number): void {
    const row = this.row(causeId, id);
    if (row.state !== "screening") return;
    const needed = this.charter.config(causeId)!.review!.reviewers;
    const screenings = this.store.db
      .query<{ outcome: string | null; state: string }, [number]>("SELECT s.outcome, t.state FROM screenings s JOIN tasks t ON t.uid = s.task_uid WHERE s.proposal_id = ?")
      .all(id);
    const said = (outcome: string) => screenings.filter((s) => s.outcome === outcome).length;
    const [approve, refuse, unsure] = [said("approve"), said("refuse"), said(CANNOT_TELL)];
    const stuck = screenings.some((s) => s.state === "parked");
    if (approve >= needed) return this.close(causeId, row, "approved", "screened");
    if (refuse >= needed || unsure >= MAX_CANNOT_TELL || stuck) return this.close(causeId, row, "refused", refuse >= needed ? "screened" : "no agreement");
    const wanted = needed + unsure + (approve > 0 && refuse > 0 ? 1 : 0);
    const parent = this.evidence.claim(causeId, row.parent)!;
    for (let i = approve + refuse + unsure + screenings.filter((s) => s.state === "open" || s.state === "leased").length; i < wanted; i++) {
      const taskId = this.queue.createTask({
        causeId,
        type: SCREEN_TASK,
        partIds: this.evidence.partsOf(parent.id).map((part) => part.id),
        // The proposer worked in this group, so neither they nor anyone twice screens it, with any key.
        replicaGroup: group(parent, row.person),
        spec: {
          instruction: "Answer the three questions about the proposed follow-up question.",
          role: SCREEN_TASK,
          inputs: [{ snapshot: this.evidence.sourceByKey(causeId, row.body.source)!.snapshot }],
          params: { proposal: row.body, earlier: parent.body, asked: this.offerOf(causeId, row.uid).asked, questions: SCREEN_QUESTIONS },
        },
      });
      this.store.db.query("INSERT INTO screenings (task_uid, proposal_id) VALUES (?, ?)").run(this.taskUid(taskId), id);
    }
  }

  private close(causeId: number, row: ProposalRow, state: "approved" | "refused", why: string): void {
    this.store.write((now) => {
      this.store.db.query("UPDATE proposals SET state = ?, at = ? WHERE id = ?").run(state, now, row.id);
      this.store.log(now, causeId, "engine", "proposal.close", `proposal:${row.uid}`, { state: row.state }, { state, why });
      const open = this.store.db.query<{ id: number }, [number]>("SELECT t.id FROM screenings s JOIN tasks t ON t.uid = s.task_uid WHERE s.proposal_id = ? AND t.state IN ('open', 'parked')").all(row.id);
      for (const { id } of open) this.queue.closeTask(id, "cancelled", "the proposal is settled", "engine");
    });
  }

  /** The sources that may be asked about, and every question asked or proposed and not refused, but `except`. */
  private offerOf(causeId: number, except?: string): ProposalOffer {
    const own = (this.charter.config(causeId)?.templates ?? []).flatMap((t) => (t.type === READING_TASK ? [String(t.params!.question)] : []));
    return {
      sources: this.evidence
        .sources(causeId)
        .filter((source) => source.origin_hub === null && !source.body.not_safe_to_quote && this.evidence.snapshotText(source.snapshot))
        .map((source) => ({ key: source.key, title: source.body.title })),
      asked: [...own, ...this.proposals(causeId).filter((row) => row.state !== "refused" && row.uid !== except).map((row) => row.body.question)],
    };
  }

  private row(causeId: number, id: number): ProposalRow {
    return this.proposals(causeId).find((row) => row.id === id)!;
  }

  private taskUid(taskId: number): string {
    return this.store.db.query<{ uid: string }, [number]>("SELECT uid FROM tasks WHERE id = ?").get(taskId)!.uid;
  }
}

const share = (limits: FollowUps): number => Math.max(1, Math.ceil(limits.max / SHARE));
const group = (parent: ClaimRow, person: string): string => `propose:${parent.uid}:${person}`;
