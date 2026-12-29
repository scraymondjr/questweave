import { describe, expect, test } from "bun:test";
import results from "./results.json";
import { BASE, DESIGNS, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { runCell } from "./pool.ts";
import type { Config } from "./sim.ts";
import { runTrustCell, TRUST_BASE, type TrustConfig } from "./trust.ts";
import tuned from "./tuned.json";

const cell = (over: Partial<TrustConfig>, n = 25) => runTrustCell({ trust: { ...TRUST_BASE, ...over }, seed0: 4_500_000, n }).mean;

type Mutant = TrustConfig["mutant"];
const CHECKS: Record<string, (m: Mutant) => boolean> = {
  "authority goes to better reviewers": (mutant) => cell({ design: "vetted", mutant }).meanErrAuthorised < 0.16,
  "an exam filters people picked at random": (mutant) => cell({ design: "vetted", candidatesBy: "random", mutant }).meanErrAuthorised < 0.165,
  "nobody exceeds the cap": (mutant) => cell({ design: "vetted", authFrac: 0.05, capShare: 0.1, mutant }).topShare < 0.13,
  "vetting is paid for": (mutant) => cell({ design: "vetted", mutant }).vetting > 10,
  "bad judgment costs authority": (mutant) => cell({ design: "vetted", examPass: 0, candidatesBy: "random", mutant }).honestRevoked > 0.2,
};

describe("trust levels", () => {
  test("without a crew the simulator still gives the published results", () => {
    for (const [world, w] of [["find", WORLD_FIND], ["map", WORLD_MAP]] as const) {
      for (const attack of ["push", "kill", "careless"] as const) {
        const cfg: Config = { ...BASE, ...(tuned.self.config as Partial<Config>), ...DESIGNS.self, ...w, attack, f: 0.2 };
        const row = results.rows.find((x) => x.group === "curve" && x.design === "self" && x.world === world && x.attack === attack && x.f === 0.2)!;
        expect(runCell({ cfg, seed0: results.seeds.from, n: row.n }).mean.right).toBeCloseTo(row.right, 4);
      }
    }
  }, 60_000);

  test("every design spends the same total", () => {
    for (const design of ["equal", "capacity", "auto", "vetted", "peer"] as const) expect(Math.abs(cell({ design }, 8).spent / TRUST_BASE.budget - 1)).toBeLessThan(0.02);
  }, 60_000);

  test("with identical people levels gain nothing much", () => {
    const equal = cell({ spread: 0 }, 60).late;
    for (const design of ["capacity", "vetted"] as const) expect(cell({ design, spread: 0 }, 60).late - equal).toBeLessThan(0.05);
  }, 60_000);

  for (const [name, check] of Object.entries(CHECKS)) test(name, () => expect(check(undefined)).toBe(true), 60_000);
  for (const m of ["promotes-worst", "ignores-cap", "free-vetting", "never-revokes", "exam-ignored"] as const)
    test(`a broken version is noticed: ${m}`, () => expect(Object.values(CHECKS).some((check) => !check(m))).toBe(true), 60_000);
});
