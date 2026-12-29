import { describe, expect, test } from "bun:test";
import { BASE, DESIGNS, type DesignId, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { runCell } from "./pool.ts";
import { type Config, run } from "./sim.ts";
import tuned from "./tuned.json";

const SEED0 = 4_000_000;
const cfg = (id: DesignId, over: Partial<Config> = {}): Config => ({ ...BASE, ...(tuned[id].config as Partial<Config>), ...DESIGNS[id], ...over });
const right = (c: Config, n = 150) => runCell({ cfg: c, seed0: SEED0, n }).mean.right;
const CLEAN: Partial<Config> = { workerErr: 0, reviewerErr: 0, vagueShare: 0 };

type Mutant = Config["mutant"];
/** Each check returns true when the simulator behaves. */
const CHECKS: Record<string, (m: Mutant) => boolean> = {
  "with zero noise the winner is always found": (mutant) =>
    (["fifo", "central", "self"] as const).every((id) => right(cfg(id, { ...CLEAN, budget: 3000, mutant }), 60) === 1) &&
    right(cfg("central", { ...CLEAN, ...WORLD_MAP, budget: 3000, mutant }), 60) === 1,
  "heavy noise hurts": (mutant) => right(cfg("central", { workerErr: 0.45, reviewerErr: 0.45, mutant })) < 0.4,
  "preferring the weakest path loses badly": (mutant) => right(cfg("self", { pick: "weakest", mutant })) < 0.25 * right(cfg("self", { mutant })),
  "a majority of attackers does damage": (mutant) =>
    right(cfg("self", { attack: "push", f: 0.6, mutant })) < right(cfg("self", { mutant })) - 0.3,
  "good reviewers clean the record": (mutant) =>
    runCell({ cfg: cfg("self", { reviewerErr: 0.05, k: 5, auditRate: 0, adjust: false, vagueShare: 0, mutant }), seed0: SEED0, n: 60 }).mean.recordErr < 0.02,
  "work stops at the budget": (mutant) => {
    const c = cfg("self", { mutant });
    const oneReport = 1 + 9 * c.reviewCost * 2 + 5;
    return run(c, SEED0).work <= c.budget + oneReport;
  },
  "shared evidence spreads a refutation": (mutant) => {
    const work = (sharedItems: number) => runCell({ cfg: cfg("fifo", { ...CLEAN, budget: 3000, sharedItems, mutant }), seed0: SEED0, n: 60 }).mean.workToRight;
    return work(2) < 0.85 * work(2000);
  },
};

describe("simulator sanity", () => {
  for (const [name, check] of Object.entries(CHECKS)) test(name, () => expect(check(undefined)).toBe(true), 60_000);

  test("same seed, same result", () => expect(run(cfg("self"), 7)).toEqual(run(cfg("self"), 7)));

  test("self and central tie exactly once their differences are switched off", () => {
    const same = { ...cfg("self"), publicDraw: true };
    const central: Config = { ...cfg("central"), ...(tuned.self.config as Partial<Config>), score: "survived", batch: BASE.batch, secretPlants: false, trustedAudit: false };
    expect(right(central)).toBe(right(same));
  });

  test("an attacker-free run ignores the attack settings", () => {
    expect(right(cfg("self", { attack: "push", f: 0, retries: 9 }))).toBe(right(cfg("self")));
  });

  test("world is the same whichever design looks at it", () => {
    // With no noise both designs must report the same hidden winner set, so both score 1 on every seed.
    const c = { ...CLEAN, ...WORLD_FIND, budget: 3000 };
    expect(right(cfg("central", c), 40)).toBe(right(cfg("fifo", c), 40));
  });
});

describe("the checks notice a broken simulator", () => {
  const MUTANTS = ["noise-ignored", "reviews-ignored", "refutation-ignored", "attack-ignored", "budget-ignored", "shared-ignored"] as const;
  for (const m of MUTANTS) {
    test(m, () => {
      expect(Object.values(CHECKS).some((check) => !check(m))).toBe(true);
    }, 60_000);
  }
});
