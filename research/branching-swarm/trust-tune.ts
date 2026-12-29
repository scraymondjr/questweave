// Equal tuning for the five trust designs, on tuning seeds only. Writes trust-tuned.json.
//   bun research/branching-swarm/trust-tune.ts
import { join } from "node:path";
import { runAll } from "./pool.ts";
import { rng } from "./sim.ts";
import { TRUST_BASE, type TrustConfig, type TrustDesign } from "./trust.ts";

const SEED0 = 5_000_000;
const STAGES = [
  { keep: 120, campaigns: 8 },
  { keep: 14, campaigns: 40 },
  { keep: 4, campaigns: 120 },
];
const GRID: Partial<Record<keyof TrustConfig, readonly number[]>> = {
  k: [1, 3, 5],
  plantRate: [0.05, 0.1, 0.2],
  auditRate: [0, 0.1, 0.2],
  reviewAudit: [0, 0.05, 0.1, 0.2, 0.4],
  dropAt: [0.25, 0.35, 0.45],
  window: [20, 50],
  capShare: [0.05, 0.1, 0.2, 1],
  maxRatio: [2, 4, 16],
  steep: [5, 10, 20],
  codeWeight: [0, 0.1, 0.25, 1],
  authFrac: [0.15, 0.3, 0.5],
  authSeats: [0.5, 1],
  authorityAudit: [0, 0.05, 0.1, 0.2, 0.4],
  revokeAt: [0.25, 0.35],
  examPass: [18, 20, 22],
  expiry: [3, 6, 12],
};
export const SCENARIOS: Partial<TrustConfig>[] = [{}, { rho: 0.25 }, { threat: "careless", f: 0.2 }, { threat: "patient", f: 0.15 }];

const u = rng(4242);
const candidates = Array.from({ length: STAGES[0]!.keep }, () => Object.fromEntries(Object.entries(GRID).map(([key, values]) => [key, values[Math.floor(u() * values.length)]])) as Partial<TrustConfig>);

const tuned: Record<string, unknown> = {};
for (const design of ["equal", "capacity", "auto", "vetted", "peer"] as TrustDesign[]) {
  let pool = candidates;
  let best = 0;
  for (const stage of STAGES) {
    pool = pool.slice(0, stage.keep);
    const results = await runAll(pool.flatMap((c) => SCENARIOS.map((s) => ({ trust: { ...TRUST_BASE, ...c, ...s, design }, seed0: SEED0, n: stage.campaigns }))));
    const scored = pool.map((c, i) => ({ c, v: SCENARIOS.reduce((sum, _, j) => sum + results[i * SCENARIOS.length + j]!.mean.late, 0) / SCENARIOS.length }));
    scored.sort((x, y) => y.v - x.v);
    pool = scored.map((x) => x.c);
    best = scored[0]!.v;
  }
  tuned[design] = { config: pool[0], objective: +best.toFixed(3), runnersUp: pool.slice(1, 3) };
  console.log(design, best.toFixed(3), JSON.stringify(pool[0]));
}
await Bun.write(join(import.meta.dir, "trust-tuned.json"), `${JSON.stringify(tuned, null, 2)}\n`);
