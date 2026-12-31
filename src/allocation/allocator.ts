// L5. Planner and allocator, in plain code. Both read verified state only:
// which parts have a verified claim, which tasks exist, and each node's trust
// (itself computed from known-answer outcomes). Nothing here reads what a node
// submitted, and nothing a node says can raise a weight.
import type { Charter, TaskTemplate } from "../charter/index.ts";
import { CANARY_PRIORITY, type Checks, isReview, REVIEW_PRIORITY_BONUS, REVIEW_TYPE, type Standing } from "../checks/index.ts";
import type { Evidence } from "../evidence/index.ts";
import { contentId, GOAL_TASK, isDesignWork, NORMALIZER, PROPOSE_TASK, READING_REVIEW_TASK, SCREEN_TASK } from "../protocol/index.ts";
import type { LeaseFilter, LeaseQueue, WorkPacket } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import type { Designs } from "./designs.ts";
import type { Direction } from "./direction.ts";

/** How many times the planner will issue the same template before leaving it to a human. */
export const MAX_TASKS_PER_TEMPLATE = 3;
const GAP_WEIGHT = 10;
const CROSS_DELIVERABLE_BONUS = 5;

export const templateGroup = (templateKey: string): string => `template:${templateKey}`;

export class Allocator {
  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    private readonly queue: LeaseQueue,
    private readonly evidence: Evidence,
    private readonly checks: Checks,
    private readonly standing: Standing,
    /** How long a review waits for each person drawn for it before the next may take it too. 0: anyone may take it at once. */
    private readonly reviewWaitMs: number,
    private readonly direction: Direction,
    private readonly designs: Designs,
  ) {}

  /**
   * Works backward from the deliverables: for every template whose parts still
   * lack a verified claim and that has no task in flight, issues a task. All
   * tasks of one template share a replica group, so a retry goes to a node that
   * has not tried it, and reviews of its claims go to nodes that did not work it.
   */
  plan(causeId: number): number[] {
    return this.store.write(() => {
      const config = this.charter.config(causeId);
      this.direction.advance(causeId);
      const set = (config?.templates ?? []).map((template) => ({ template, partIds: template.parts.map((key) => this.charter.partId(causeId, key)!) }));
      const grown = this.direction.templates(causeId).map((template) => ({ template, partIds: [template.partId] }));
      const made: number[] = [];
      for (const { template, partIds } of [...set, ...grown]) {
        if (partIds.every((id) => this.evidence.verifiedForPart(id).length > 0)) continue;
        const group = templateGroup(template.key);
        const tasks = this.store.db
          .query<{ state: string; type: string }, [number, string]>("SELECT state, type FROM tasks WHERE cause_id = ? AND replica_group = ?")
          .all(causeId, group);
        if (tasks.some((task) => ["open", "leased", "submitted", "parked"].includes(task.state))) continue;
        if (tasks.filter((task) => !isReview(task.type)).length >= MAX_TASKS_PER_TEMPLATE) continue;
        const source = this.evidence.sourceByKey(causeId, template.source);
        if (!source) continue; // not pinned here: nothing to work from
        const premises = this.evidence.premises((template.restsOn ?? []).map((key) => this.charter.partId(causeId, config!.templates!.find((t) => t.key === key)!.parts[0]!)!));
        if (!premises) continue; // what it builds on is not verified yet
        made.push(
          this.queue.createTask({
            causeId,
            type: template.type,
            partIds,
            branch: template.branch,
            replicaGroup: group,
            spec: {
              instruction: template.instruction,
              role: "work",
              inputs: [{ snapshot: source.snapshot }],
              params: { ...template.params, template: template.key, evidence_type: template.evidenceType, class: template.class, normalizer: NORMALIZER, premises: premises.length > 0 ? premises.map((claim) => claim.body) : undefined },
            },
          }),
        );
      }
      this.applyLinks(causeId, config?.templates ?? []);
      this.direction.link(causeId);
      this.reprioritize(causeId);
      return made;
    });
  }

  /**
   * weight = deliverable priority x 100, + 10 while a part the task feeds has no
   * verified claim, + 5 if it feeds parts of more than one deliverable, + 50 for
   * a review. Only verified claims move it.
   */
  reprioritize(causeId: number): void {
    const rows = this.store.db
      .query<{ task_id: number; type: string; priority: number; part_id: number; deliverable_id: number; weight: number }, [number]>(
        `SELECT t.id AS task_id, t.type, t.priority, p.id AS part_id, p.deliverable_id, d.priority AS weight
         FROM tasks t JOIN task_parts tp ON tp.task_id = t.id JOIN parts p ON p.id = tp.part_id
         JOIN deliverables d ON d.id = p.deliverable_id
         WHERE t.cause_id = ? AND t.state = 'open' ORDER BY t.id`,
      )
      .all(causeId);
    const tasks = new Map<number, typeof rows>();
    for (const row of rows) tasks.set(row.task_id, [...(tasks.get(row.task_id) ?? []), row]);
    for (const [taskId, parts] of tasks) {
      if (parts[0]!.priority >= CANARY_PRIORITY) continue;
      const gap = parts.some((part) => this.evidence.verifiedForPart(part.part_id).length === 0);
      const cross = new Set(parts.map((part) => part.deliverable_id)).size > 1;
      const weight =
        Math.max(...parts.map((part) => part.weight)) * 100 +
        (gap ? GAP_WEIGHT : 0) +
        (cross ? CROSS_DELIVERABLE_BONUS : 0) +
        (isReview(parts[0]!.type) || parts[0]!.type === SCREEN_TASK || parts[0]!.type === GOAL_TASK ? REVIEW_PRIORITY_BONUS : 0);
      this.queue.setPriority(taskId, weight);
    }
  }

  /**
   * The lease a node gets when it asks. The node never picks the task. A node
   * whose person may not review gets seeded claims only, which is how they earn
   * it back; a person due a seeded claim gets it first, looking like any other
   * review, and until they answer it no key of theirs gets a real one. Reviews of
   * readings follow the same rule with planted readings, and are kept apart.
   */
  leaseNext(nodeId: string, filter: LeaseFilter = {}): WorkPacket | null {
    return this.store.write(() => {
      // Lapsed leases first, so that a seeded task a node let run out counts as unanswered.
      this.queue.expireStale();
      const causeIds = filter.causeIds ?? this.charter.causes().map((cause) => cause.id);
      const wants = (type: string) => (!filter.types || filter.types.includes(type)) && !filter.excludeTypes?.includes(type);
      const person = this.store.personOf(nodeId);
      const rights = this.checks.trust(person).review;
      const seededOnly = new Set([...(rights.allowed ? [] : [REVIEW_TYPE]), ...(rights.readings ? [] : [READING_REVIEW_TASK, SCREEN_TASK])]);
      // Saying that a Quest is done is a say too. It also shows every answer, which could then no longer test a person who still has to pass.
      const passed = this.checks.exam(person).passed;
      if (!passed) seededOnly.add(GOAL_TASK);
      for (const causeId of causeIds) {
        this.checks.escalate(causeId);
        this.plan(causeId);
        if (wants(REVIEW_TYPE) && this.checks.seedCanaryIfDue(causeId, person)) seededOnly.add(REVIEW_TYPE);
        if (wants(READING_REVIEW_TASK) && this.checks.plantIfDue(causeId, person)) seededOnly.add(READING_REVIEW_TASK);
      }
      // Trusted people take turns between designs, which few may work on, and everything else.
      const design = () => !this.queue.full(nodeId) && causeIds.some((causeId) => this.designs.offer(causeId, person, wants));
      if (!this.lastWasDesign(person)) design();
      const next = () => this.queue.leaseNext(nodeId, { ...filter, causeIds, reservedOnly: [...seededOnly], excludeTasks: this.reviewsNotDrawnFor(person, causeIds) });
      const packet = next();
      if (packet || !rights.readings) return packet;
      if (design()) return next();
      // Nothing else to do: a say in what comes next, or a chance to earn one.
      if (!wants(passed ? PROPOSE_TASK : READING_REVIEW_TASK)) return null;
      for (const causeId of causeIds) {
        if (passed) this.direction.offer(causeId, person);
        else this.checks.plantIfDue(causeId, person, true);
      }
      return next();
    });
  }

  private lastWasDesign(person: string): boolean {
    const last = this.store.db.query<{ type: string }, [string]>("SELECT t.type FROM leases l JOIN tasks t ON t.id = l.task_id WHERE l.person = ? ORDER BY l.id DESC LIMIT 1").get(person);
    return last !== null && isDesignWork(last.type);
  }

  /**
   * Open reviews of real claims, screenings and questions about the goal that this person may not take yet. Each
   * draws its own order of the people who could do it, so that asking first does
   * not get anyone a friend's claim. The order comes from the task's uid, which
   * nobody sees until the review is handed out. The first in line may take it at
   * once, and one more person after each wait, so nobody absent holds it up.
   */
  private reviewsNotDrawnFor(person: string, causeIds: number[]): number[] {
    if (this.reviewWaitMs === 0) return [];
    const now = this.store.clock();
    const open = this.store.db
      .query<{ id: number; uid: string; type: string; cause_id: number; replica_group: string; at: number }, []>(
        `SELECT t.id, t.uid, t.type, t.cause_id, t.replica_group, e.at FROM tasks t JOIN events e ON e.op = 'task.create' AND e.object = 'task:' || t.uid
         WHERE t.state = 'open' AND t.uid IN (SELECT task_uid FROM review_tasks WHERE kind = 'claim' UNION SELECT task_uid FROM screenings UNION SELECT task_uid FROM goal_answers)`,
      )
      .all()
      .filter((task) => causeIds.includes(task.cause_id));
    if (open.length === 0) return [];
    const people = this.store.db
      .query<{ person: string }, []>("SELECT DISTINCT person FROM key_people")
      .all()
      .map((row) => row.person)
      .filter((id) => this.standing.status(id).state === "active" && this.checks.mayReview(id));
    const touched = this.store.db.query<{ person: string }, [number, string]>(
      "SELECT DISTINCT l.person FROM leases l JOIN tasks s ON s.id = l.task_id WHERE s.cause_id = ? AND s.replica_group = ?",
    );
    return open
      .filter((task) => {
        const out = new Set(touched.all(task.cause_id, task.replica_group).map((row) => row.person));
        const place = (id: string) => contentId(`${task.uid} ${id}`);
        const line = people.filter((id) => !out.has(id) && (task.type !== GOAL_TASK || this.checks.exam(id).passed)).sort((a, b) => (place(a) < place(b) ? -1 : 1));
        return line.indexOf(person) > Math.floor((now - task.at) / this.reviewWaitMs);
      })
      .map((task) => task.id);
  }

  /** Parts done over parts total, per deliverable: a part is done once it has a verified claim. */
  progress(causeId: number): { deliverable: string; kind: string; done: number; total: number }[] {
    return this.store.db
      .query<{ deliverable: string; kind: string; done: number; total: number }, [number]>(
        `SELECT coalesce(d.key, d.kind) AS deliverable, d.kind,
                count(DISTINCT CASE WHEN c.status = 'verified' THEN p.id END) AS done, count(DISTINCT p.id) AS total
         FROM deliverables d JOIN parts p ON p.deliverable_id = d.id
         LEFT JOIN part_claims pc ON pc.part_id = p.id LEFT JOIN claims c ON c.id = pc.claim_id
         WHERE d.cause_id = ? GROUP BY d.id ORDER BY d.priority DESC, d.id`,
      )
      .all(causeId);
  }

  /** Adds the links a template declares, between verified claims of its first part and of the target's. */
  private applyLinks(causeId: number, templates: TaskTemplate[]): void {
    const verified = (template: TaskTemplate) => this.evidence.verifiedForPart(this.charter.partId(causeId, template.parts[0]!)!);
    for (const template of templates) {
      for (const link of template.links ?? []) {
        const target = templates.find((other) => other.key === link.to)!;
        for (const from of verified(template)) {
          for (const to of verified(target)) if (from.uid !== to.uid) this.evidence.link(causeId, from.uid, to.uid, link.kind);
        }
      }
    }
  }
}
