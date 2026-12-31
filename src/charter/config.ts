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
  /** Earlier templates whose verified claims this reading task offers to build on. It waits until each has one. */
  restsOn?: string[];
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

/** Lets the swarm add its own follow-up questions, for as long as the goal is not reached. */
export interface FollowUps {
  /** Key of the deliverable that adopted questions become parts of. */
  deliverable: string;
  /** Adopted questions that may be waiting for an answer at one time. */
  atOnce: number;
}

/**
 * Makes a Quest ask for designs too: trusted people propose them, built on its checked
 * answers, others attack them, and referees say whether an attack works. One stands once
 * every kind was tried in vain. They are ranked by how they held up.
 */
export interface Designs {
  /** Designs that must stand before the goal can be reached. */
  wanted: number;
  /** Level a person needs to propose, attack and referee. */
  tier: 1 | 2 | 3 | 4;
  /** Designs under attack at one time. */
  atOnce: number;
  /** People who must fail with each kind of attack. */
  tries: number;
  attacks: { key: string; name: string; aim: string }[];
}

/** One project with an end, on something worth asking. It is ready to be worked on once it has a plug-in; until then it is only listed. */
export interface Quest {
  key: string;
  /** The name of the Quest line it belongs to. */
  line: string;
  title: string;
  /** Where it applies, in words, e.g. a country, or a city in one. */
  place: string;
  /** Which level of government or organization, in words. */
  level: string;
  /** What an answer would tell people, in one or two sentences. */
  summary: string;
  /** What is so once it is over, as the end of "Done when". Needed to be worked on. */
  goal?: string;
  /** Its charter, the folder of its pinned snapshots, relative to the repository root, and which of them it uses. */
  plugin?: { config: CauseConfig; snapshots: string; sources: string[] };
}

/** A Quest as its line lists it. With questions it can be worked on; without, it waits for somebody to write them. */
export interface QuestDraft extends Omit<Quest, "line" | "plugin"> {
  /** Folder of its pinned sources, relative to the repository root. */
  snapshots?: string;
  /** [part key, what the part is about, source key, question] */
  questions?: [key: string, name: string, source: string, question: string][];
  designs?: Designs;
}

/** A group of quests on one subject, in the order they should start. Unlike a quest it has no end: more can always be added. */
export interface QuestLine {
  name: string;
  /** What it works towards. */
  goal: string;
  /** What each task tells its worker. */
  instruction: string;
  /** What its findings promise, and what they leave out. Part of every charter. */
  promise: string;
  evidenceType: string;
  intendedUsers: string;
  quests: QuestDraft[];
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
  /** Left out, the cause asks only what its templates ask. */
  followUps?: FollowUps;
  designs?: Designs;
  /** Cause-specific data the core stores with the charter and never reads. */
  extra?: unknown;
}
