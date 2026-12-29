// The dated addendum in PLAN.md: invitation tree, model families, and how many planted checks are enough.
//   bun research/branching-swarm/addendum.ts      writes addendum.json
import { join } from "node:path";
import { BASE, DESIGNS, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { runAll } from "./pool.ts";
import type { Attack, Config } from "./sim.ts";
import tuned from "./tuned.json";

const N = 1000;
const self: Config = { ...BASE, ...(tuned.self.config as Partial<Config>), ...DESIGNS.self };
const jobs: { group: string; world: string; layout: string; rule: string; cfg: Config }[] = [];
const add = (group: string, layout: string, rule: string, attack: Attack, f: number, over: Partial<Config>) => {
  for (const [world, w] of [["find", WORLD_FIND], ["map", WORLD_MAP]] as const) jobs.push({ group, world, layout, rule, cfg: { ...self, ...w, attack, f, ...over } });
};

const BEDS: [Attack, number][] = [["none", 0], ["careless", 0.3], ["push", 0.4], ["kill", 0.2]];
const LAYOUTS: [string, Partial<Config>][] = [
  ["own branch", { badBranches: 0 }],
  ["spread over 3", { badBranches: 3 }],
  ["spread over 8", { badBranches: 8 }],
  ["own branch, one big honest branch", { badBranches: 0, bigBranch: true }],
];
const BRANCH_RULES: [string, Partial<Config>][] = [
  ["neither", {}],
  ["exclusion", { excludeBranch: true }],
  ["branch audit", { auditBranch: true }],
  ["both", { excludeBranch: true, auditBranch: true }],
];
for (const [attack, f] of BEDS) for (const [layout, l] of LAYOUTS) for (const [rule, r] of BRANCH_RULES) add("invite", layout, rule, attack, f, { branches: 8, ...l, ...r });

for (const rho of [0, 0.25, 0.5, 0.75, 0.95]) {
  for (const [rule, r] of [["any", {}], ["different families", { excludeFamily: true }]] as [string, Partial<Config>][]) {
    add("family", String(rho), rule, "none", 0, { rho, ...r });
    for (const [attack, f] of [["push", 0.2], ["kill", 0.1]] as [Attack, number][])
      for (const [lie, lieFamilies] of [["truthful", 0], ["claim the smallest", 1], ["claim the two smallest", 2]] as const) {
        if (rule === "any" && lieFamilies > 0) continue; // a claim nobody reads changes nothing
        add("family", String(rho), rule === "any" ? rule : `${rule}, attackers ${lie}`, attack, f, { rho, lieFamilies, ...r });
      }
  }
}

const results = await runAll(jobs.map((j) => ({ cfg: j.cfg, seed0: 2_000_000, n: N })));
const round = (x: number) => +x.toFixed(4);
const rows = jobs.map((j, i) => {
  const { mean, right } = results[i]!;
  const at = jobs.findIndex((x) => x.group === j.group && x.world === j.world && x.layout === j.layout && x.cfg.attack === j.cfg.attack && (x.rule === "neither" || x.rule === "any"));
  let sum = 0;
  let sq = 0;
  for (let s = 0; s < N; s++) {
    const d = right[s]! - results[at]!.right[s]!;
    sum += d;
    sq += d * d;
  }
  const diff = sum / N;
  const se = Math.sqrt((sq / N - diff * diff) / N);
  const k = j.cfg.k;
  return {
    group: j.group, world: j.world, layout: j.layout, rule: j.rule, attack: j.cfg.attack, f: j.cfg.f, n: N, right: round(mean.right),
    gain: round(100 * diff), gainLo: round(100 * (diff - 1.96 * se)), gainHi: round(100 * (diff + 1.96 * se)),
    emptySeats: round(mean.emptySeats), loadBig: round(mean.loadBig), checksEach: round(mean.checksEach), removedHonest: round(mean.removedHonest), removedBad: round(mean.removedBad),
    sameFamily: round(mean.sameFamily), effective: j.group === "family" ? round(k / (1 + (k - 1) * j.cfg.rho * mean.sameFamily)) : null, recordErr: round(mean.recordErr),
  };
});

/** P(at most x wrong in n checks) for a reviewer who is wrong with chance q. */
const atMost = (x: number, n: number, q: number) => {
  let term = (1 - q) ** n;
  let sum = term;
  for (let i = 1; i <= x; i++) sum += term *= ((n - i + 1) / i) * (q / (1 - q));
  return sum;
};
/** Fewest checks for which some cut-off keeps both mistakes at or below `risk`. */
const checksNeeded = (good: number, poor: number, risk: number) => {
  for (let n = 1; ; n++) for (let cut = 0; cut < n; cut++) if (1 - atMost(cut, n, 1 - good) <= risk && atMost(cut, n, 1 - poor) <= risk) return { good, poor, risk, checks: n, removeAbove: cut };
};
const needed = [checksNeeded(0.9, 0.7, 0.05), checksNeeded(0.9, 0.7, 0.1), checksNeeded(0.9, 0.7, 0.2), checksNeeded(0.8, 0.5, 0.05), checksNeeded(0.8, 0.5, 0.1)];
// The rule in use removes at 2 or more wrong and at least half wrong, checked after every answer.
const caught = (wrong: number, checks: number) => {
  let live = new Map([["0,0", 1]]);
  let out = 0;
  for (let i = 0; i < checks; i++) {
    const next = new Map<string, number>();
    for (const [at, p] of live) {
      const [a, b] = at.split(",").map(Number) as [number, number];
      next.set(`${a + 1},${b}`, (next.get(`${a + 1},${b}`) ?? 0) + p * (1 - wrong));
      if (b + 1 >= 2 && b + 1 >= a) out += p * wrong;
      else next.set(`${a},${b + 1}`, (next.get(`${a},${b + 1}`) ?? 0) + p * wrong);
    }
    live = next;
  }
  return round(out);
};
const ruleInUse = [2, 5, 10, 20, 40].map((checks) => ({ checks, removes90: caught(0.1, checks), removes80: caught(0.2, checks), removes70: caught(0.3, checks), removes50: caught(0.5, checks) }));

const list = (xs: unknown[]) => `[\n${xs.map((x) => JSON.stringify(x)).join(",\n")}\n]`;
await Bun.write(join(import.meta.dir, "addendum.json"), `{"rows":${list(rows)},\n"needed":${list(needed)},\n"ruleInUse":${list(ruleInUse)}}\n`);
for (const x of rows) console.log(x.group, x.world, x.attack, x.layout, "|", x.rule, "|", Math.round(x.right * 100), `${x.gain.toFixed(0)}(${x.gainLo.toFixed(0)},${x.gainHi.toFixed(0)})`, "empty", x.emptySeats, "big", x.loadBig, "chk", x.checksEach, "remH", x.removedHonest, "remB", x.removedBad, "eff", x.effective, "same", x.sameFamily);
console.log(needed, ruleInUse);
