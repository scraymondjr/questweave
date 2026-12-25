// L1. The shape of a cause plug-in. Everything in it is data: the core stores
// kinds, types and labels as opaque strings and never interprets them.

export interface PartConfig {
  key: string;
  name: string;
  isExploration?: boolean;
}

export interface DeliverableConfig {
  key: string;
  kind: string;
  intendedUsers: string;
  doneCondition: string;
  priority: number;
  /** Key of an earlier deliverable in the same charter. */
  dependsOn?: string;
  parts: PartConfig[];
}

/** A unit of work the planner turns into a task while its parts still lack a verified claim. */
export interface TaskTemplate {
  key: string;
  type: string;
  /** Keys of the parts the task feeds; at least one. */
  parts: string[];
  instruction: string;
  /** Key of the pinned source the task reads. */
  source: string;
  /** Label put on claims from this task; must be one of labels.evidence_type. */
  evidenceType: string;
  /** D: deterministic checks decide. S: blind review as well. */
  class: "D" | "S";
  branch?: string;
  params?: Record<string, unknown>;
  /** Links added once both claims are verified: this template's claim -> the other's. */
  links?: { kind: string; to: string }[];
}

export interface Rubric {
  id: string;
  question: string;
  answers: string[];
  /** The answer that counts as acceptance. */
  accept: string;
}

export interface ReviewPolicy {
  /** Blind reviews needed to settle a class S claim. */
  reviewers: number;
  /** Every n-th review a node is given is a seeded known-bad claim, starting with its first. */
  canaryEvery: number;
  /** Terms used to build known-bad claims; one that the quote lacks is chosen. */
  decoys: string[];
}

export interface CauseConfig {
  key: string;
  charter: string;
  setBy: string;
  rulesVersion: string;
  deliverables: DeliverableConfig[];
  taskTypes: string[];
  /** Named label sets, e.g. evidence_type. A value is valid only if listed. */
  labels: Record<string, string[]>;
  rubric?: Rubric;
  review?: ReviewPolicy;
  templates?: TaskTemplate[];
  /** Cause-specific data the core stores with the charter and never reads. */
  extra?: unknown;
}
