import type { Config } from "./sim.ts";

export const WORLD_FIND = { map: false, b: 8, D: 4 } as const;
export const WORLD_MAP = { map: true, b: 6, D: 3 } as const;

/** Defaults from PLAN.md. Budgets are set by `bun run.ts calibrate`. */
export const BASE: Config = {
  ...WORLD_FIND,
  sharedItems: 30,
  vagueShare: 0.3,
  vagueSurvives: 0.8,
  extraTrue: 0.15,
  promiseGap: 1,
  nodes: 60,
  workerErr: 0.25,
  reviewerErr: 0.2,
  reviewCost: 0.5,
  budget: 1000,
  pick: "tree",
  score: "survived",
  drawWork: true,
  drawReview: true,
  publicDraw: true,
  batch: 24,
  secretPlants: false,
  trustedAudit: false,
  corrupt: 0,
  corruptPeople: false,
  volunteer: 0.6,
  k: 3,
  adjust: true,
  auditRate: 0.1,
  targetErr: 0.05,
  limit: 3,
  falsifier: true,
  screeners: 1,
  countRejects: false,
  reserve: 0.1,
  plantRate: 0.1,
  gate: 1,
  settle: 1,
  tau: 1,
  R: 1,
  lambda: 1.5,
  promiseW: 0.5,
  trustW: 0,
  attack: "none",
  f: 0,
  retries: 0,
  wake: 0.5,
  branches: 0,
  bigBranch: false,
  badBranches: 0,
  excludeBranch: false,
  auditBranch: false,
  rho: -1,
  excludeFamily: false,
  lieFamilies: 0,
};

export type DesignId = "fifo" | "central" | "central-draw" | "self" | "self-bayes" | "self-votes" | "self-choice" | "free";

const TRUSTED: Partial<Config> = { batch: 4, secretPlants: true, trustedAudit: true };

/** What makes each design itself. Tuning may not touch these. */
export const DESIGNS: Record<DesignId, Partial<Config>> = {
  fifo: { ...TRUSTED, publicDraw: false, pick: "fifo" },
  central: { ...TRUSTED, publicDraw: false },
  "central-draw": { ...TRUSTED },
  self: { score: "survived" },
  "self-bayes": { score: "bayes" },
  "self-votes": { score: "votes" },
  "self-choice": { drawWork: false },
  free: { drawWork: false, drawReview: false },
};
