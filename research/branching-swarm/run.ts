// Runs every comparison on reporting seeds and writes results.json.
//   bun research/branching-swarm/run.ts          full run, a few minutes
//   bun research/branching-swarm/run.ts --quick  under a minute, wide intervals, writes results.quick.json
import { join } from "node:path";
import { BASE, DESIGNS, type DesignId, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { type CellResult, runAll } from "./pool.ts";
import type { Attack, Config } from "./sim.ts";
import flips from "./flips.json";
import tuned from "./tuned.json";

const quick = process.argv.includes("--quick");
const SEED0 = 2_000_000;
const SEEDS = quick ? 50 : 400;
const HEADLINE_SEEDS = quick ? 150 : 2000;

export type Row = {
  group: string;
  world: "find" | "map";
  design: string;
  attack: Attack;
  f: number;
  arm: string;
  n: number;
  right: number;
  lo: number;
  hi: number;
} & Record<string, string | number>;

const ids = Object.keys(DESIGNS) as DesignId[];
const worlds = { find: WORLD_FIND, map: WORLD_MAP } as const;
const design = (id: DesignId): Config => ({ ...BASE, ...(tuned[id].config as Partial<Config>), ...DESIGNS[id] });

interface Job {
  group: string;
  world: "find" | "map";
  design: string;
  arm: string;
  cfg: Config;
  n: number;
}
const jobs: Job[] = [];
const add = (group: string, name: string, base: Config, attack: Attack, f: number, arm = "", over: Partial<Config> = {}, n = SEEDS, only?: "find" | "map") => {
  for (const world of ["find", "map"] as const) {
    if (only && only !== world) continue;
    jobs.push({ group, world, design: name, arm, cfg: { ...base, ...worlds[world], attack, f, ...over }, n });
  }
};

// 1. Headline comparison with narrow intervals.
const MIX: [Attack, number][] = [["none", 0], ["careless", 0.2], ["push", 0.2], ["kill", 0.2]];
for (const id of ids) for (const [attack, f] of MIX) add("headline", id, design(id), attack, f, "", {}, HEADLINE_SEEDS);

// 2. Attack curves, for breaking points.
const ATTACKS: Attack[] = ["careless", "accept", "refuse", "push", "kill", "spam", "sleeper", "clones"];
const SHARES = quick ? [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6] : [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
for (const id of ids) for (const attack of ATTACKS) for (const f of SHARES) add("curve", id, design(id), attack, f);

// 3. Corrupt orchestrator with a share of friends, against `self` facing the same friends.
for (const f of [0, 0.05, 0.1, 0.2, 0.3]) {
  for (const corrupt of [0, 0.5, 1]) {
    add("corrupt", "central", design("central"), "push", f, `diverts ${corrupt}`, { corrupt, corruptPeople: corrupt > 0 }, SEEDS, "find");
    add("corrupt", "central-draw", design("central-draw"), "push", f, `diverts ${corrupt}`, { corrupt }, SEEDS, "find");
  }
  add("corrupt", "self", design("self"), "push", f, "", {}, SEEDS, "find");
}

// 4. Rules, one at a time.
const TEST_BEDS: [Attack, number][] = [["none", 0], ["careless", 0.3], ["push", 0.3], ["kill", 0.15], ["spam", 0.1], ["clones", 0.5]];
const full: Config = { ...design("self"), adjust: true };
const RULES: Record<string, { off: Partial<Config>; on: Partial<Config> }> = {
  "1 confirmations": { off: { score: "votes", settle: tuned["self-votes"].config.settle }, on: { score: "survived", settle: tuned.self.config.settle } },
  "2 difficulty": { off: { adjust: false, auditRate: 0 }, on: { adjust: true, auditRate: 0.1 } },
  "3 lottery": { off: { drawWork: false, drawReview: false }, on: { drawWork: true, drawReview: true } },
  "4 limit and falsifier": { off: { limit: 0, falsifier: false }, on: { limit: 3, falsifier: true } },
  "5 unpopular share": { off: { reserve: 0 }, on: { reserve: 0.1 } },
  "6 planted checks": { off: { plantRate: 0 }, on: { plantRate: 0.1 } },
};
const bare = Object.values(RULES).reduce<Config>((c, r) => ({ ...c, ...r.off }), full);
for (const [attack, f] of TEST_BEDS) {
  add("rules", "self", full, attack, f, "full", {}, SEEDS * 2);
  add("rules", "self", bare, attack, f, "bare", {}, SEEDS * 2);
  for (const [name, { off, on }] of Object.entries(RULES)) {
    add("rules", "self", full, attack, f, `full - ${name}`, off, SEEDS * 2);
    add("rules", "self", bare, attack, f, `bare + ${name}`, on, SEEDS * 2);
  }
  add("rules", "self", full, attack, f, "full - 4 (limit only off)", { limit: 0 }, SEEDS * 2);
  add("rules", "self", full, attack, f, "full - 4 (falsifier only off)", { falsifier: false }, SEEDS * 2);
  add("rules", "self", full, attack, f, "full + rejects use up the limit", { countRejects: true }, SEEDS * 2);
  for (const k of [1, 3, 5, 7]) {
    add("reviewers", "self", full, attack, f, `fixed ${k}`, { k, adjust: false, auditRate: 0 });
    add("reviewers", "self", full, attack, f, `fixed ${k}, audited`, { k, adjust: false });
  }
  for (const targetErr of [0.03, 0.06, 0.1]) add("reviewers", "self", full, attack, f, `adjusts to ${targetErr}`, { targetErr });
  for (const reserve of [0, 0.05, 0.1, 0.2, 0.3, 0.4]) add("unpopular", "self", design("self"), attack, f, String(reserve), { reserve }, SEEDS * 2);
}
for (const f of [0.05, 0.1, 0.2, 0.4]) {
  add("spam", "self", design("self"), "spam", f, "as planned");
  add("spam", "self", design("self"), "spam", f, "rejects use up the limit", { countRejects: true });
  add("spam", "self", design("self"), "spam", f, "no limit, no falsifier", { limit: 0, falsifier: false });
}

// 5. One person with many identities. `share` is the share of identities they hold.
const HONEST = Math.round(BASE.nodes);
for (const share of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
  const held = Math.round((share / (1 - share)) * HONEST);
  for (const [arm, counted] of [["no limit", held], ["limit misses half", 1 + Math.round((held - 1) / 2)], ["perfect limit", 1]] as const) {
    const nodes = HONEST + counted;
    for (const attack of ["push", "kill"] as const) add("sybil", "self", design("self"), attack, counted / nodes, `${arm}|${share}`, { nodes });
  }
}

// 6. A draw the attacker can retry.
for (const attack of ["push", "kill"] as const)
  for (const f of [0.05, 0.1, 0.2, 0.3, 0.4]) for (const retries of [0, 1, 3, 10]) add("biased draw", "self", design("self"), attack, f, String(retries), { retries });

// 7. Assumptions. Designs keep the settings tuned for the defaults.
const SWEEPS: Record<string, [string, Partial<Config>][]> = {
  "error rates (worker / reviewer)": [["10% / 8%", { workerErr: 0.1, reviewerErr: 0.08 }], ["25% / 20%", {}], ["35% / 30%", { workerErr: 0.35, reviewerErr: 0.3 }], ["42% / 40%", { workerErr: 0.42, reviewerErr: 0.4 }]],
  "paths opened per path": [["4", { b: 4 }], ["default", {}], ["12", { b: 12 }]],
  "cost of a review": [["0.1", { reviewCost: 0.1 }], ["0.5", {}], ["1", { reviewCost: 1 }], ["2", { reviewCost: 2 }]],
  "budget": [["300", { budget: 300 }], ["600", { budget: 600 }], ["1000", {}], ["2000", { budget: 2000 }]],
  "promise hint": [["misleads (-1)", { promiseGap: -1 }], ["none (0)", { promiseGap: 0 }], ["1", {}], ["strong (2)", { promiseGap: 2 }]],
  "vague false path survives a test": [["50%", { vagueSurvives: 0.5 }], ["65%", { vagueSurvives: 0.65 }], ["80%", {}], ["95%", { vagueSurvives: 0.95 }]],
  "same-model share": [["0%", {}], ["25%", { attack: "clones", f: 0.25 }], ["50%", { attack: "clones", f: 0.5 }], ["75%", { attack: "clones", f: 0.75 }]],
};
for (const [name, values] of Object.entries(SWEEPS))
  for (const [arm, over] of values)
    for (const id of ["fifo", "central", "self", "self-bayes", "free"] as DesignId[])
      for (const [attack, f] of name === "same-model share" ? MIX.slice(0, 1) : ([MIX[0], MIX[2], MIX[3]] as typeof MIX)) add(`sweep: ${name}`, id, design(id), attack, f, arm, over);
for (const batch of [4, 12, 24, 60, 120]) for (const id of ["self", "self-bayes"] as DesignId[]) for (const [attack, f] of MIX) add("sweep: reports between record updates", id, design(id), attack, f, String(batch), { batch });
for (const volunteer of [0.3, 0.6, 1]) for (const [attack, f] of MIX) add("sweep: free-choice reviewers who turn up", "free", design("free"), attack, f, String(volunteer), { volunteer });

// 8. Why `central` differs from `self`: give `self` its advantages one at a time.
for (const [attack, f] of MIX) {
  const s = design("self");
  add("gap", "self", s, attack, f, "self", {}, HEADLINE_SEEDS);
  add("gap", "self", s, attack, f, "fresh record", { batch: 4 }, HEADLINE_SEEDS);
  add("gap", "self", s, attack, f, "secret planted checks", { secretPlants: true }, HEADLINE_SEEDS);
  add("gap", "self", s, attack, f, "trusted auditor", { trustedAudit: true }, HEADLINE_SEEDS);
  add("gap", "self", s, attack, f, "all three", { batch: 4, secretPlants: true, trustedAudit: true }, HEADLINE_SEEDS);
  add("gap", "self", design("central"), attack, f, "central's settings, public draw, no trusted party", { batch: 24, secretPlants: false, trustedAudit: false }, HEADLINE_SEEDS);
}

// 9. Follow-ups added after the first full run. Exploratory: see the second amendment table in PLAN.md.
{
  const s = design("self");
  const after = (name: string, attack: Attack, f: number, arm: string, over: Partial<Config>, base = s, who = "self") => add(`after: ${name}`, who, base, attack, f, arm, over);
  for (const promiseGap of [-1, 0, 1]) for (const reserve of [0, 0.1, 0.2, 0.4]) for (const [attack, f] of [MIX[0]!, MIX[3]!]) after("unpopular share by hint", attack, f, `hint ${promiseGap}|${reserve}`, { promiseGap, reserve });
  for (const budget of [1000, 4000]) for (const plantRate of [0, 0.1, 0.3, 0.6]) for (const [attack, f] of [["none", 0], ["careless", 0.4], ["accept", 0.4], ["push", 0.4], ["kill", 0.3]] as [Attack, number][]) after("planted checks", attack, f, `budget ${budget}|${plantRate}`, { budget, plantRate });
  for (const f of [0.1, 0.2, 0.4])
    for (const [arm, over] of Object.entries<Partial<Config>>({
      "as planned": {},
      "limit 1": { limit: 1 },
      "rejects use up the limit": { countRejects: true },
      "3 screeners": { screeners: 3 },
      "3 screeners, rejects use up the limit": { screeners: 3, countRejects: true },
    }))
      after("spam fixes", "spam", f, arm, over);
  for (const vagueShare of [0, 0.1, 0.3]) for (const falsifier of [true, false]) after("falsifier by vague share", "none", 0, `falsifier ${falsifier ? "on" : "off"}|${vagueShare}`, { vagueShare, falsifier });
  for (const wake of [0, 0.1, 0.25, 0.5]) for (const f of [0.3, 0.5]) after("sleepers", "sleeper", f, String(wake), { wake });
  for (const R of [1, 2, 3, 5]) for (const f of [0, 0.2, 0.3]) after("reports needed to refute", "kill", f, String(R), { R });
  for (const retries of [0, 1, 3]) for (const attack of ["push", "kill"] as const) after("biased draw, central-draw", attack, 0.1, String(retries), { retries }, design("central-draw"), "central-draw");
  for (const [arm, over] of Object.entries<Partial<Config>>({ "fixed 1": { k: 1, auditRate: 0 }, "fixed 3": { k: 3, auditRate: 0 }, "fixed 5": { k: 5, auditRate: 0 }, "adjusts to 0.06": { adjust: true, targetErr: 0.06 }, "adjusts to 0.1": { adjust: true, targetErr: 0.1 } }))
    for (const [attack, f] of [["none", 0], ["careless", 0.4], ["kill", 0.2]] as [Attack, number][]) after("difficulty with 4x budget", attack, f, arm, { ...over, budget: 4000 });
}

// 10. The orchestrator's lead grows when work is tight. Take its advantages away one at a time.
for (const [condition, over] of [["a review costs 2", { reviewCost: 2 }], ["half the budget", { budget: 500 }]] as [string, Partial<Config>][]) {
  const config = flips.find((x) => x.condition === condition && x.design === "central")!.config as Partial<Config>;
  const c: Config = { ...BASE, ...config, ...DESIGNS.central, ...over };
  for (const [attack, f] of MIX)
    for (const [arm, less] of Object.entries<Partial<Config>>({
      "central": {},
      "stale record": { batch: 24 },
      "drawn audit panel": { trustedAudit: false },
      "leaky planted checks": { secretPlants: false },
      "all three": { batch: 24, trustedAudit: false, secretPlants: false },
    }))
      add(`after: lead when ${condition}`, "central", c, attack, f, arm, less, quick ? SEEDS : 1000);
}

const t0 = performance.now();
console.log(`${jobs.length} cells, ${jobs.reduce((s, j) => s + j.n, 0)} runs`);
const results = await runAll(jobs.map((j) => ({ cfg: j.cfg, seed0: SEED0, n: j.n })), "run");

const wilson = (p: number, n: number) => {
  const z = 1.96;
  const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z / (1 + (z * z) / n)) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [mid - half, mid + half] as const;
};
const round = (x: number) => +x.toFixed(4);
const rows: Row[] = jobs.map((j, i) => {
  const { mean } = results[i]!;
  const [lo, hi] = wilson(mean.right, j.n);
  const m = Object.fromEntries(Object.entries(mean).map(([key, v]) => [key, round(v)]));
  return { group: j.group, world: j.world, design: j.design, attack: j.cfg.attack, f: round(j.cfg.f), arm: j.arm, n: j.n, ...m, right: round(mean.right), lo: round(lo), hi: round(hi) } as Row;
});

/** Paired difference in *right* on the same seeds, in points, with a 95% interval. */
const paired = (a: CellResult, b: CellResult) => {
  const n = Math.min(a.right.length, b.right.length);
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = a.right[i]! - b.right[i]!;
    sum += d;
    sq += d * d;
  }
  const mean = sum / n;
  const se = Math.sqrt((sq / n - mean * mean) / n);
  return { diff: round(100 * mean), lo: round(100 * (mean - 1.96 * se)), hi: round(100 * (mean + 1.96 * se)) };
};
const pairs: Record<string, unknown>[] = [];
const compare = (group: string, isBase: (j: Job) => boolean, inScope: (j: Job) => boolean = () => true) => {
  jobs.forEach((j, i) => {
    if (j.group !== group || !inScope(j) || isBase(j)) return;
    const at = jobs.findIndex((x) => x.group === group && x.world === j.world && x.cfg.attack === j.cfg.attack && x.cfg.f === j.cfg.f && isBase(x));
    pairs.push({ group, world: j.world, attack: j.cfg.attack, f: j.cfg.f, design: j.design, arm: j.arm, against: jobs[at]!.arm || jobs[at]!.design, ...paired(results[i]!, results[at]!) });
  });
};
compare("headline", (j) => j.design === "central");
compare("rules", (j) => j.arm === "full", (j) => j.arm.startsWith("full"));
compare("rules", (j) => j.arm === "bare", (j) => j.arm.startsWith("bare"));
compare("unpopular", (j) => j.arm === "0");
compare("reviewers", (j) => j.arm === "fixed 3");
compare("gap", (j) => j.arm === "self");

/** Attacker share where *right* first falls below 50%; null if it never does. The range uses the interval ends. */
const breaks: Record<string, unknown>[] = [];
for (const world of ["find", "map"] as const)
  for (const id of ids)
    for (const attack of ATTACKS) {
      const line = rows.filter((x) => x.group === "curve" && x.world === world && x.design === id && x.attack === attack);
      const cross = (key: "right" | "lo" | "hi") => {
        for (let i = 0; i < line.length; i++) {
          if (line[i]![key] >= 0.5) continue;
          if (i === 0) return 0;
          const [a, b] = [line[i - 1]!, line[i]!];
          return round(a.f + ((a[key] - 0.5) / (a[key] - b[key])) * (b.f - a.f));
        }
        return null;
      };
      breaks.push({ world, design: id, attack, at: cross("right"), from: cross("lo"), to: cross("hi") });
    }

const file = quick ? "results.quick.json" : "results.json";
const list = (xs: unknown[]) => `[\n${xs.map((x) => JSON.stringify(x)).join(",\n")}\n]`;
await Bun.write(join(import.meta.dir, file), `{"seeds":{"from":${SEED0},"perCell":${SEEDS},"headline":${HEADLINE_SEEDS}},\n"rows":${list(rows)},\n"pairs":${list(pairs)},\n"breaks":${list(breaks)}}\n`);
console.log(`wrote ${file} in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
