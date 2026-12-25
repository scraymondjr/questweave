// L5. Planner and allocator, in plain code. Both read verified state only:
// which parts have a verified claim, which tasks exist, and each node's trust
// (itself computed from known-answer outcomes). Nothing here reads what a node
// submitted, and nothing a node says can raise a weight.
import type { Charter, TaskTemplate } from "../charter/index.ts";
import { CANARY_PRIORITY, type Checks, REVIEW_PRIORITY_BONUS, REVIEW_TYPE } from "../checks/index.ts";
import type { Evidence } from "../evidence/index.ts";
import { NORMALIZER } from "../protocol/index.ts";
import type { LeaseFilter, LeaseQueue, WorkPacket } from "../queue/index.ts";
import type { Store } from "../store/index.ts";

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
      const made: number[] = [];
      for (const template of config?.templates ?? []) {
        const partIds = template.parts.map((key) => this.charter.partId(causeId, key)!);
        if (partIds.every((id) => this.evidence.verifiedForPart(id).length > 0)) continue;
        const group = templateGroup(template.key);
        const tasks = this.store.db
          .query<{ state: string; type: string }, [number, string]>("SELECT state, type FROM tasks WHERE cause_id = ? AND replica_group = ?")
          .all(causeId, group);
        if (tasks.some((task) => ["open", "leased", "submitted", "parked"].includes(task.state))) continue;
        if (tasks.filter((task) => task.type !== REVIEW_TYPE).length >= MAX_TASKS_PER_TEMPLATE) continue;
        const source = this.evidence.sourceByKey(causeId, template.source);
        if (!source) continue; // not pinned here: nothing to work from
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
              params: { ...template.params, template: template.key, evidence_type: template.evidenceType, class: template.class, normalizer: NORMALIZER },
            },
          }),
        );
      }
      this.applyLinks(causeId, config?.templates ?? []);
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
        (parts[0]!.type === REVIEW_TYPE ? REVIEW_PRIORITY_BONUS : 0);
      this.queue.setPriority(taskId, weight);
    }
  }

  /**
   * The lease a node gets when it asks. The node never picks the task. A node
   * whose trust is too low gets no review; a node due a seeded claim gets it
   * first, looking like any other review.
   */
  leaseNext(nodeId: string, filter: LeaseFilter = {}): WorkPacket | null {
    return this.store.write(() => {
      // Lapsed leases first, so that a seeded task a node let run out counts as unanswered.
      this.queue.expireStale();
      const causeIds = filter.causeIds ?? this.charter.causes().map((cause) => cause.id);
      const wantsReview = !filter.types || filter.types.includes(REVIEW_TYPE);
      const mayReview = this.checks.mayReview(nodeId);
      for (const causeId of causeIds) {
        this.plan(causeId);
        if (wantsReview && mayReview) this.checks.seedCanaryIfDue(causeId, nodeId);
      }
      const excludeTypes = [...(filter.excludeTypes ?? []), ...(mayReview ? [] : [REVIEW_TYPE])];
      return this.queue.leaseNext(nodeId, { ...filter, causeIds, excludeTypes });
    });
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
