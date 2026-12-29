// Equal tuning for every design, on tuning seeds only. Writes tuned.json.
//   bun research/branching-swarm/tune.ts
//   bun research/branching-swarm/tune.ts --luck   repeats the search with other random configurations and
//                                                 writes tuning-luck.json: how much of a gap is search luck?
import { join } from "node:path";
import { BASE, DESIGNS, type DesignId, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { runAll } from "./pool.ts";
import type { Config } from "./sim.ts";

const SEED0 = 1_000_000;
const CONFIGS = 200;
const STAGES = [
  { keep: CONFIGS, seeds: 24 },
  { keep: 24, seeds: 120 },
  { keep: 5, seeds: 500 },
];

const GRID: Partial<Record<keyof Config, readonly (number | string)[]>> = {
  score: ["bayes", "survived"],
  k: [1, 3, 5, 7],
  auditRate: [0, 0.1, 0.2],
  targetErr: [0.03, 0.06, 0.1],
  reserve: [0, 0.05, 0.1, 0.2, 0.3],
  plantRate: [0, 0.1, 0.2],
  gate: [1, 2, 3],
  settle: [1, 2, 3],
  tau: [0.5, 1, 2, 4],
  R: [1, 2, 3],
  lambda: [0.7, 1, 1.5, 2.5],
  promiseW: [0, 0.5, 1],
  trustW: [0, 2, 6],
};

// The same configurations are offered to every design.
//   bun research/branching-swarm/tune.ts --flips  tunes again under changed assumptions and writes flips.json
const luck = process.argv.includes("--luck");
let state = 0;
const rand = () => (state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
const draw = (seed: number) => {
  state = seed;
  return Array.from({ length: CONFIGS }, () => {
    const c: Record<string, unknown> = {};
    for (const [key, values] of Object.entries(GRID)) c[key] = values[Math.floor(rand() * values.length)];
    c.adjust = c.auditRate !== 0 && rand() < 0.5;
    return c as Partial<Config>;
  });
};

const SCENARIOS: Partial<Config>[] = [WORLD_FIND, WORLD_MAP].flatMap((world) => [
  { ...world },
  { ...world, attack: "careless" as const, f: 0.2 },
  { ...world, attack: "push" as const, f: 0.2 },
  { ...world, attack: "kill" as const, f: 0.2 },
]);

async function search(id: DesignId, candidates: Partial<Config>[], world: Partial<Config> = {}) {
  const scoreFree = id === "fifo" || id === "central" || id === "central-draw";
  let pool = candidates.map((c) => (scoreFree ? c : { ...c, score: DESIGNS[id].score ?? BASE.score }));
  let best = 0;
  for (const stage of STAGES) {
    pool = pool.slice(0, stage.keep);
    const cells = pool.flatMap((c) => SCENARIOS.map((s) => ({ cfg: { ...BASE, ...c, ...DESIGNS[id], ...s, ...world }, seed0: SEED0, n: stage.seeds })));
    const results = await runAll(cells);
    const scored = pool.map((c, i) => ({
      c,
      v: SCENARIOS.reduce((sum, _, j) => sum + results[i * SCENARIOS.length + j]!.mean.right, 0) / SCENARIOS.length,
    }));
    scored.sort((x, y) => y.v - x.v);
    pool = scored.map((x) => x.c);
    best = scored[0]!.v;
  }
  return { config: pool[0]!, objective: +best.toFixed(3) };
}

if (luck) {
  const out: Record<string, unknown>[] = [];
  for (const id of ["fifo", "central", "self", "self-bayes", "self-votes"] as DesignId[])
    for (const seed of [12345, 777, 2024]) {
      const { config } = await search(id, draw(seed));
      const cells = SCENARIOS.map((s) => ({ cfg: { ...BASE, ...config, ...DESIGNS[id], ...s }, seed0: 2_000_000, n: 1000 }));
      const right = (await runAll(cells)).map((x) => +x.mean.right.toFixed(3));
      const mean = +(right.reduce((a, b) => a + b, 0) / right.length).toFixed(3);
      out.push({ design: id, search: seed, mean, right });
      console.log(id, seed, mean, right.join(" "));
    }
  await Bun.write(join(import.meta.dir, "tuning-luck.json"), `[\n${out.map((x) => JSON.stringify(x)).join(",\n")}\n]\n`);
} else if (process.argv.includes("--flips")) {
  // The slower record only touches the public designs; the others are there for reference.
  const PUBLIC: DesignId[] = ["self", "self-bayes"];
  const conditions: Record<string, (id: DesignId) => Partial<Config>> = {
    "a review costs 2": () => ({ reviewCost: 2 }),
    "a review costs 0.1": () => ({ reviewCost: 0.1 }),
    "double the budget": () => ({ budget: 2000 }),
    "half the budget": () => ({ budget: 500 }),
    "promise hint misleads": () => ({ promiseGap: -1 }),
    "errors 35% / 30%": () => ({ workerErr: 0.35, reviewerErr: 0.3 }),
    "12 paths per path": () => ({ b: 12 }),
    "60 reports between updates": (id) => (PUBLIC.includes(id) ? { batch: 60 } : {}),
  };
  const out: Record<string, unknown>[] = [];
  for (const [condition, over] of Object.entries(conditions))
    for (const id of ["fifo", "central", ...PUBLIC] as DesignId[]) {
      const { config } = await search(id, draw(12345), over(id));
      const cells = SCENARIOS.map((s) => ({ cfg: { ...BASE, ...config, ...DESIGNS[id], ...s, ...over(id) }, seed0: 2_000_000, n: 1000 }));
      const right = (await runAll(cells)).map((x) => +x.mean.right.toFixed(3));
      const mean = +(right.reduce((a, b) => a + b, 0) / right.length).toFixed(3);
      out.push({ condition, design: id, mean, right, config });
      console.log(condition, id, mean, right.join(" "), "k", config.k);
    }
  await Bun.write(join(import.meta.dir, "flips.json"), `[\n${out.map((x) => JSON.stringify(x)).join(",\n")}\n]\n`);
} else {
  const tuned: Record<string, unknown> = {};
  const candidates = draw(12345);
  for (const id of Object.keys(DESIGNS) as DesignId[]) {
    tuned[id] = await search(id, candidates);
    console.log(id, JSON.stringify(tuned[id]));
  }
  await Bun.write(join(import.meta.dir, "tuned.json"), `${JSON.stringify(tuned, null, 2)}\n`);
}
