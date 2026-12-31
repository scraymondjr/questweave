// L5. How the swarm chooses its own next questions, and when it is done. People who
// pass the exam may propose one that grows out of somebody else's verified reading,
// if need be on a source of their own finding; other people screen it; this code
// picks among the approved. That goes on until enough people say the goal is
// reached. Nobody outside is asked, and no one person can set the direction.
import type { Charter, FollowUps, TaskTemplate } from "../charter/index.ts";
import { type Checks, isReview, MAX_CANNOT_TELL, type Standing } from "../checks/index.ts";
import type { ClaimRow, Evidence } from "../evidence/index.ts";
import {
  CANNOT_TELL, CLAIM, type Draw, FOLLOWS_UP, GOAL_TASK, type GoalAnswer, goalProblem, NOT_ANSWERED, NOTHING_OPEN, objectId, type Proposal, type ProposalOffer, proposalProblem, PROPOSE_TASK, READING_TASK, SCREEN_TASK, type ScreenAnswers, screenOutcome, screenProblem, screenQuestions,
  type SnapshotBody,
} from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import { MAX_TASKS_PER_TEMPLATE, templateGroup } from "./allocator.ts";
import type { Designs } from "./designs.ts";

/** Proposals a person may have that came to nothing yet. Every answered one allows one more. */
export const UNANSWERED_ALLOWED = 2;
/** How long a refused or stalled proposal counts against the person who made it. */
export const REFUSED_COUNTS_MS = 7 * 86_400_000;
/** Beyond the first few, no person's questions may be more than one in this many of all that were adopted. */
export const SHARE = 3;
/** People who must agree that the goal is reached, and how many new answers are worth asking them again. */
export const GOAL_AGREE = 3;
export const GOAL_STEP = 5;
/** Questions and answers shown in one task, the latest first to stay. */
const SHOWN = 300;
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
    private readonly designs: Designs,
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
      if (!limits || !this.mayPropose(causeId, person, now)) return false;
      const out = this.store.db
        .query<{ id: number; state: string; attempts: number }, [number, string, string]>(
          "SELECT id, state, attempts FROM tasks WHERE cause_id = ? AND for_person = ? AND type = ? AND state IN ('open', 'leased', 'parked')",
        )
        .all(causeId, person, PROPOSE_TASK);
      if (out.some((task) => task.state === "leased" || (task.state === "open" && task.attempts === 0))) return true;
      for (const task of out) this.queue.closeTask(task.id, "cancelled", "proposal task left unanswered", "engine");
      const missing = this.goal(causeId).missing.length > 0;
      // Each reading once, whatever they did with it.
      const seen = this.store.db.query("SELECT 1 FROM tasks WHERE cause_id = ? AND for_person = ? AND type = ? AND replica_group = ?");
      const parents = this.evidence
        .claims(causeId, ["verified"])
        .filter((claim) => claim.body.reading && (missing || claim.body.reading.leaves_open.trim().toLowerCase() !== NOTHING_OPEN))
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
          instruction: "Propose one follow-up question that a source can answer and that brings the goal nearer, or hand the task back if there is none worth asking.",
          role: PROPOSE_TASK,
          inputs: [{ snapshot: parent.snapshot }],
          params: { earlier: parent.body, ...shown(this.offerOf(causeId)) },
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
        !limits || !this.mayPropose(causeId, person, now) ? "you may not propose questions now"
        : parent?.status !== "verified" ? "the earlier result is no longer verified"
        : proposalProblem(input.proposal, this.offerOf(causeId));
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "proposal recorded", "engine");
      if (problem) {
        this.store.log(now, causeId, nodeId, "proposal.refuse", "proposal:none", null, { reason: problem });
        return { ok: false, problem };
      }
      const { question, why, new_source } = input.proposal as Proposal;
      // The same text may be pinned already, from another address.
      const held = new_source && this.evidence.source(causeId, new_source.text_sha256);
      const body: Proposal = { question, source: held ? held.key : (input.proposal as Proposal).source, why, ...(new_source && !held ? { new_source } : {}) };
      const uid = this.store.uid(now);
      const id = this.store.insert(
        "INSERT INTO proposals (uid, cause_id, parent, person, body, state, at) VALUES (?, ?, ?, ?, ?, 'screening', ?)",
        uid, causeId, parent!.uid, person, JSON.stringify(body), now,
      );
      this.store.log(now, causeId, nodeId, "proposal.make", `proposal:${uid}`, null, { state: "screening", parent: parent!.uid, ...body });
      this.settle(causeId, id);
      return { ok: true };
    });
  }

  /** Records one screener's answers, and settles the proposal if they decide it. */
  screen(input: { causeId: number; taskId: number; taskUid: string; nodeId: string; answers: unknown }): { ok: boolean; problem?: string } {
    const { causeId, taskId, taskUid, nodeId } = input;
    return this.store.write((now) => {
      const { proposal_id: id } = this.store.db.query<{ proposal_id: number }, [string]>("SELECT proposal_id FROM screenings WHERE task_uid = ?").get(taskUid)!;
      const person = this.store.personOf(nodeId);
      const { uid, body } = this.row(causeId, id);
      const problem = this.checks.trust(person).review.readings ? screenProblem(input.answers, body) : "you may not screen proposals now";
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "screening recorded", "engine");
      if (!problem) {
        const answers = Object.fromEntries(screenQuestions(body).map(({ key }) => [key, (input.answers as ScreenAnswers)[key]!]));
        const outcome = screenOutcome(answers);
        this.store.db.query("UPDATE screenings SET person = ?, outcome = ? WHERE task_uid = ?").run(person, outcome, taskUid);
        this.store.log(now, causeId, nodeId, "proposal.screen", `proposal:${uid}`, null, { task: taskUid, answers, outcome });
      }
      this.settle(causeId, id);
      return problem ? { ok: false, problem } : { ok: true };
    });
  }

  /** Records what one person says about the goal, and settles the round if that decides it. */
  sayGoal(input: { causeId: number; taskId: number; taskUid: string; nodeId: string; answer: unknown }): { ok: boolean; problem?: string } {
    const { causeId, taskId, taskUid, nodeId } = input;
    return this.store.write((now) => {
      const { check_id: id } = this.store.db.query<{ check_id: number }, [string]>("SELECT check_id FROM goal_answers WHERE task_uid = ?").get(taskUid)!;
      const person = this.store.personOf(nodeId);
      const problem = this.checks.trust(person).review.readings ? goalProblem(input.answer) : "you may not say so now";
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "answer recorded", "engine");
      if (!problem) {
        const { reached, missing } = input.answer as GoalAnswer;
        this.store.db.query("UPDATE goal_answers SET person = ?, reached = ?, missing = ? WHERE task_uid = ?").run(person, reached, missing, taskUid);
        this.store.log(now, causeId, nodeId, "goal.answer", `goal:${id}`, null, { task: taskUid, reached, missing });
      }
      this.settleGoal(causeId, id);
      return problem ? { ok: false, problem } : { ok: true };
    });
  }

  /** Whether enough people said the goal is reached, and if not, what the last round found missing. */
  goal(causeId: number): { reached: boolean; missing: string[] } {
    const last = this.store.db.query<{ id: number; state: string }, [number]>("SELECT id, state FROM goal_checks WHERE cause_id = ? AND state != 'open' ORDER BY id DESC LIMIT 1").get(causeId);
    const missing = last?.state !== "short" ? [] : this.store.db.query<{ missing: string }, [number]>("SELECT missing FROM goal_answers WHERE check_id = ? AND reached = 'no'").all(last.id).map((row) => row.missing);
    return { reached: last?.state === "reached", missing };
  }

  /** Whether each question the cause started with is answered or was given up on. */
  firstSettled(causeId: number): boolean {
    const tries = this.store.db.query<{ state: string; type: string }, [number, string]>("SELECT state, type FROM tasks WHERE cause_id = ? AND replica_group = ?");
    return (this.charter.config(causeId)?.templates ?? []).every((template) => {
      if (template.parts.every((part) => this.evidence.verifiedForPart(this.charter.partId(causeId, part)!).length > 0)) return true;
      const tasks = tries.all(causeId, templateGroup(template.key));
      if (tasks.some((task) => ["open", "leased", "submitted"].includes(task.state))) return false;
      return tasks.some((task) => task.state === "parked") || tasks.filter((task) => !isReview(task.type)).length >= MAX_TASKS_PER_TEMPLATE;
    });
  }

  /** The record of a source somebody proposed that is not pinned yet, for those who screen it. */
  proposedSource(snapshot: string): SnapshotBody | null {
    const row = this.store.db
      .query<{ body: string }, [string]>("SELECT body FROM proposals WHERE state IN ('screening', 'approved') AND json_extract(body, '$.new_source.text_sha256') = ? LIMIT 1")
      .get(snapshot);
    return row ? (JSON.parse(row.body) as Proposal).new_source! : null;
  }

  /** Sources that people approved and the hub has to read for itself before anybody may quote them. */
  toRead(causeId: number): { id: number; source: SnapshotBody }[] {
    if (this.goal(causeId).reached) return [];
    return this.proposals(causeId).flatMap(({ id, state, body }) => (state === "approved" && body.new_source && !this.pinned(causeId, body) ? [{ id, source: body.new_source }] : []));
  }

  /** Turns down an approved question whose source the hub could not read. */
  unreadable(causeId: number, id: number, why: string): void {
    this.close(causeId, this.row(causeId, id), "refused", `the hub could not read its source: ${why}`);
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
      this.checkGoal(causeId);
      if (this.goal(causeId).reached) return;
      for (;;) {
        const all = this.proposals(causeId);
        const adopted = all.filter((row) => row.state === "adopted");
        const room = adopted.filter((row) => !this.done(row)).length < limits.atOnce;
        const count = (person: string) => adopted.filter((row) => row.person === person).length;
        const free = all.filter(
          (row) => row.state === "approved" && this.pinned(causeId, row.body) && count(row.person) < share(adopted.length) && this.trusted(row.person) && this.evidence.claim(causeId, row.parent)?.status === "verified",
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

  private mayPropose(causeId: number, person: string, now: number): boolean {
    if (!this.trusted(person) || this.goal(causeId).reached) return false;
    const all = this.proposals(causeId);
    const own = all.filter((row) => row.person === person);
    if (own.filter((row) => row.state !== "refused").length >= share(all.filter((row) => row.state === "adopted").length)) return false;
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
          instruction: "Answer each question about the proposed follow-up question.",
          role: SCREEN_TASK,
          inputs: [{ snapshot: row.body.new_source?.text_sha256 ?? this.evidence.sourceByKey(causeId, row.body.source)!.snapshot }],
          params: { proposal: row.body, earlier: parent.body, ...screened(shown(this.offerOf(causeId, row.uid))), questions: screenQuestions(row.body) },
        },
      });
      this.store.db.query("INSERT INTO screenings (task_uid, proposal_id) VALUES (?, ?)").run(this.taskUid(taskId), id);
    }
  }

  /**
   * Starts a round about the goal once the first questions are settled: after every
   * few new answers, or after any if nothing else is under way. Everyone is asked
   * apart, and shown the answers alone.
   */
  private checkGoal(causeId: number): void {
    const last = this.store.db.query<{ id: number; answers: number; state: string }, [number]>("SELECT id, answers, state FROM goal_checks WHERE cause_id = ? ORDER BY id DESC LIMIT 1").get(causeId);
    if (last?.state === "open") return this.settleGoal(causeId, last.id);
    if (last?.state === "reached" || !this.firstSettled(causeId) || !this.designs.enough(causeId)) return;
    // A new design is news as a new answer is.
    const answers = this.evidence.claims(causeId, ["verified"]).filter((claim) => claim.body.reading).length + this.designs.list(causeId).length;
    const more = answers - (last?.answers ?? 0);
    const idle = () => this.proposals(causeId).every((row) => row.state === "refused" || (row.state === "adopted" && this.done(row)));
    if (more < 1 || (more < GOAL_STEP && !idle())) return;
    const id = this.store.insert("INSERT INTO goal_checks (cause_id, answers, state) VALUES (?, ?, 'open')", causeId, answers);
    this.settleGoal(causeId, id);
  }

  /** Enough who say yes end the Quest; as many who say no as refuse a claim do not. Each other answer brings in one more person. */
  private settleGoal(causeId: number, id: number): void {
    this.store.write((now) => {
      if (this.store.db.query<{ state: string }, [number]>("SELECT state FROM goal_checks WHERE id = ?").get(id)!.state !== "open") return;
      const asked = this.store.db
        .query<{ task: number; reached: string | null; state: string }, [number]>("SELECT t.id AS task, g.reached, t.state FROM goal_answers g JOIN tasks t ON t.uid = g.task_uid WHERE g.check_id = ?")
        .all(id);
      const said = (reached: string) => asked.filter((row) => row.reached === reached).length;
      const [yes, no, unsure] = [said("yes"), said("no"), said(CANNOT_TELL)];
      const stuck = asked.some((row) => row.state === "parked");
      const config = this.charter.config(causeId)!;
      if (yes >= GOAL_AGREE || no >= config.review!.reviewers || unsure >= MAX_CANNOT_TELL || stuck || !this.designs.enough(causeId)) {
        // A design may have fallen since they were asked.
        const state = yes >= GOAL_AGREE && this.designs.enough(causeId) ? "reached" : "short";
        this.store.db.query("UPDATE goal_checks SET state = ? WHERE id = ?").run(state, id);
        this.store.log(now, causeId, "engine", "goal.close", `goal:${id}`, { state: "open" }, { state, yes, no, cannot_tell: unsure });
        for (const row of asked) if (row.state === "open" || row.state === "parked") this.queue.closeTask(row.task, "cancelled", "the round is settled", "engine");
        if (state === "reached") for (const row of this.proposals(causeId)) if (row.state === "screening") this.close(causeId, row, "refused", "the goal is reached");
        return;
      }
      const readings = this.evidence.claims(causeId, ["verified"]).flatMap(({ body }) => (body.reading ? [{ question: body.reading.question, result: body.proposition }] : []));
      for (let i = yes + no + unsure + asked.filter((row) => row.state === "open" || row.state === "leased").length; i < GOAL_AGREE + no + unsure; i++) {
        const taskId = this.queue.createTask({
          causeId,
          type: GOAL_TASK,
          partIds: [this.charter.partId(causeId, config.templates![0]!.parts[0]!)!],
          replicaGroup: `goal:${id}`,
          spec: {
            instruction: "Say whether the answers so far, taken together, reach the goal. If not, say in one line what is missing.",
            role: GOAL_TASK,
            params: { goal: this.goalText(causeId), answers: readings.slice(-SHOWN), designs: this.rankedDesigns(causeId) },
          },
        });
        this.store.db.query("INSERT INTO goal_answers (task_uid, check_id) VALUES (?, ?)").run(this.taskUid(taskId), id);
      }
    });
  }

  private close(causeId: number, row: ProposalRow, state: "approved" | "refused", why: string): void {
    this.store.write((now) => {
      this.store.db.query("UPDATE proposals SET state = ?, at = ? WHERE id = ?").run(state, now, row.id);
      this.store.log(now, causeId, "engine", "proposal.close", `proposal:${row.uid}`, { state: row.state }, { state, why });
      const open = this.store.db.query<{ id: number }, [number]>("SELECT t.id FROM screenings s JOIN tasks t ON t.uid = s.task_uid WHERE s.proposal_id = ? AND t.state IN ('open', 'parked')").all(row.id);
      for (const { id } of open) this.queue.closeTask(id, "cancelled", "the proposal is settled", "engine");
    });
  }

  /** Those that stand, the best first; undefined if the Quest asks for none. */
  private rankedDesigns(causeId: number): { title: string; how: string }[] | undefined {
    if (!this.charter.config(causeId)!.designs) return undefined;
    return this.designs.ranked(causeId).filter((design) => design.state === "standing").map(({ body }) => ({ title: body.title, how: body.how }));
  }

  private goalText(causeId: number): string {
    const config = this.charter.config(causeId)!;
    return config.deliverables.find((deliverable) => deliverable.key === config.followUps!.deliverable)!.doneCondition;
  }

  /** Whether this hub holds the source a question is about. */
  private pinned(causeId: number, { new_source }: Proposal): boolean {
    return !new_source || this.evidence.source(causeId, new_source.text_sha256) !== null;
  }

  /** The goal, the sources that may be asked about, every question asked or proposed and not refused, but `except`, and those that led nowhere. */
  private offerOf(causeId: number, except?: string): ProposalOffer {
    const own = (this.charter.config(causeId)?.templates ?? []).flatMap((t) => (t.type === READING_TASK ? [String(t.params!.question)] : []));
    const rows = this.proposals(causeId).filter((row) => row.uid !== except);
    const nowhere = (row: ProposalRow) => {
      if (row.state !== "adopted" || !this.done(row)) return row.state === "refused";
      return this.evidence.verifiedForPart(row.part_id!).every((claim) => claim.body.proposition === NOT_ANSWERED);
    };
    return {
      goal: this.goalText(causeId),
      missing: this.goal(causeId).missing,
      sources: this.evidence
        .sources(causeId)
        .filter((source) => source.origin_hub === null && !source.body.not_safe_to_quote && this.evidence.snapshotText(source.snapshot))
        .map((source) => ({ key: source.key, title: source.body.title, url: source.body.url })),
      asked: [...own, ...rows.filter((row) => row.state !== "refused").map((row) => row.body.question)],
      dead_ends: rows.filter(nowhere).map((row) => row.body.question),
    };
  }

  private row(causeId: number, id: number): ProposalRow {
    return this.proposals(causeId).find((row) => row.id === id)!;
  }

  private taskUid(taskId: number): string {
    return this.store.db.query<{ uid: string }, [number]>("SELECT uid FROM tasks WHERE id = ?").get(taskId)!.uid;
  }
}

/** How many of a cause's questions one person may have, once so many were adopted. With three or more who propose, it can go on for ever. */
const share = (adopted: number): number => Math.max(SHARE, Math.ceil((adopted + 1) / SHARE));
/** What goes into a task: a long list is cut to its latest. What is handed in is checked against all of it. */
const shown = (offer: ProposalOffer): ProposalOffer => ({ ...offer, asked: offer.asked.slice(-SHOWN), dead_ends: offer.dead_ends.slice(-SHOWN) });
const screened = ({ goal, missing, asked }: ProposalOffer) => ({ goal, missing, asked });
const group = (parent: ClaimRow, person: string): string => `propose:${parent.uid}:${person}`;
