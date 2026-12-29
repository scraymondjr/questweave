// Runs the trust-level comparisons on reporting seeds and writes trust.json.
//   bun research/branching-swarm/trust-run.ts           full run
//   bun research/branching-swarm/trust-run.ts --quick   about a minute, wide intervals, writes trust.quick.json
import { join } from "node:path";
import { runAll } from "./pool.ts";
import { TRUST_BASE, type Threat, type TrustConfig, type TrustDesign } from "./trust.ts";
import tuned from "./trust-tuned.json";

const quick = process.argv.includes("--quick");
const SEED0 = 6_000_000;
const FRESH = 7_000_000; // presets were chosen after seeing the settings table, so they get new seeds
const size = (n: number) => (quick ? Math.max(8, Math.round(n / 8)) : n);
const ALL: TrustDesign[] = ["equal", "capacity", "auto", "vetted", "peer"];
const best = (design: TrustDesign): TrustConfig => ({ ...TRUST_BASE, ...(tuned[design].config as Partial<TrustConfig>), design });

interface Job {
  group: string;
  design: string;
  scenario: string;
  arm: string;
  trust: TrustConfig;
  n: number;
}
const jobs: Job[] = [];
const add = (group: string, scenario: string, arm: string, trust: TrustConfig, n: number) => jobs.push({ group, design: trust.design, scenario, arm, trust, n: size(n) });
const threat = (t: Threat, f = 0, more: Partial<TrustConfig> = {}): Partial<TrustConfig> => ({ threat: t, f, ...more });

// 1. The five designs, each at its own tuned settings.
const THREATS: Record<string, Partial<TrustConfig>> = {
  honest: {},
  "careless 20%": threat("careless", 0.2),
  "patient 10%": threat("patient", 0.1),
  "patient 20%": threat("patient", 0.2),
  "rare 20%": threat("rare", 0.2),
  "now 20%": threat("now", 0.2),
  star: threat("star"),
  flood: threat("flood"),
};
for (const rho of [0, 0.25]) for (const [name, t] of Object.entries(THREATS)) for (const d of ALL) add("main", name, `rho ${rho}`, { ...best(d), ...t, rho }, 120);

// 2. Work saved: the same comparison at other totals.
for (const rho of [0, 0.25]) for (const budget of [500, 700, 1000, 1400, 2000]) for (const d of ALL) add("budget", `rho ${rho}`, String(budget), { ...best(d), budget, rho }, 60);

// 3. How many patient attackers until levels do harm.
for (const rho of [0, 0.25]) for (const f of [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4]) for (const d of ALL) add("patient", `rho ${rho}`, String(f), { ...best(d), ...threat("patient", f), rho }, 120);

// 4. Cap on one person's share, also with a small authorised group and no limit on capacity.
for (const [name, t] of Object.entries({ honest: {}, star: threat("star"), "patient 10%": threat("patient", 0.1), "careless 20%": threat("careless", 0.2) }))
  for (const capShare of [0.05, 0.1, 0.2, 0.3, 0.5, 1]) {
    add("cap", name, `tuned|${capShare}`, { ...best("vetted"), ...t, capShare }, 60);
    add("cap", name, `3 people hold authority|${capShare}`, { ...best("vetted"), ...t, authFrac: 0.05, maxRatio: 1000, capShare }, 60);
    add("cap", name, `capacity unlimited|${capShare}`, { ...best("capacity"), ...t, maxRatio: 1000, steep: 40, capShare }, 60);
  }

// 5. Audits of people with authority.
for (const [name, t] of Object.entries({ honest: {}, "patient 10%": threat("patient", 0.1), "patient 20%": threat("patient", 0.2), "rare 20%": threat("rare", 0.2), "careless 20%": threat("careless", 0.2) }))
  for (const authorityAudit of [0, 0.05, 0.1, 0.2, 0.4]) for (const d of ["auto", "vetted"] as const) add("audit", name, String(authorityAudit), { ...best(d), ...t, authorityAudit }, 100);

// 6. Is a work record informative? Records made of code-checked tasks only, against judged answers, against chance.
for (const corr of [0, 0.3, 0.6, 0.9]) {
  add("record", String(corr), "equal", { ...best("equal"), corr }, 100);
  for (const d of ["capacity", "auto", "vetted"] as const) {
    add("record", String(corr), "code tasks only", { ...best(d), corr, codeOnly: true }, 100);
    add("record", String(corr), "judged answers", { ...best(d), corr }, 100);
  }
  add("record", String(corr), "random candidates", { ...best("vetted"), corr, candidatesBy: "random" }, 100);
}

// 7. What a sponsor and a decider add, and what a captured one costs.
for (const f of [0.1, 0.2]) {
  add("vetting", `patient ${f}`, "equal", { ...best("equal"), ...threat("patient", f) }, 100);
  for (const detect of [0, 0.1, 0.25, 0.5, 0.9]) for (const captured of [0, 0.25, 0.5, 1]) add("vetting", `patient ${f}`, `${detect}|${captured}`, { ...best("vetted"), ...threat("patient", f), detect, captured }, 100);
}

// 8. How much record a swarm needs.
for (const d of ALL) {
  for (const people of [15, 30, 60, 120, 240, 480]) add("scale", "people, same work", String(people), { ...best(d), people }, 60);
  for (const people of [15, 30, 120]) add("scale", "people, work grows with them", String(people), { ...best(d), people, budget: (1000 * people) / 60 }, 60);
  for (const questions of [2, 4, 10, 20, 40]) add("scale", "questions", String(questions), { ...best(d), questions }, 60);
}

// 9. One setting at a time around the plain defaults (TRUST_BASE), over a list of scenarios.
export const ROBUST: Record<string, Partial<TrustConfig>> = {
  honest: {},
  "honest, shared errors": { rho: 0.25 },
  "record says nothing": { corr: 0 },
  "careless 20%": threat("careless", 0.2),
  "patient 5%": threat("patient", 0.05),
  "patient 10%": threat("patient", 0.1),
  "patient 20%": threat("patient", 0.2),
  "patient 10%, half the deciders captured": threat("patient", 0.1, { captured: 0.5 }),
  "rare 20%": threat("rare", 0.2),
  "now 10%": threat("now", 0.1),
  star: threat("star"),
  flood: threat("flood"),
};
const VALUES: [string, Partial<TrustConfig>][] = [
  ["default", {}],
  ...[1, 5].map((k) => [`reviewers|${k}`, { k }] as [string, Partial<TrustConfig>]),
  ...[0, 0.05, 0.2].map((plantRate) => [`planted claims|${plantRate}`, { plantRate }] as [string, Partial<TrustConfig>]),
  ...[0, 0.2].map((auditRate) => [`report audits|${auditRate}`, { auditRate }] as [string, Partial<TrustConfig>]),
  ...[0, 0.05, 0.2, 0.4].map((authorityAudit) => [`review audits of authority|${authorityAudit}`, { authorityAudit }] as [string, Partial<TrustConfig>]),
  ...[0.05, 0.1, 0.5, 1].map((capShare) => [`share cap|${capShare}`, { capShare }] as [string, Partial<TrustConfig>]),
  ...[2, 16, 1000].map((maxRatio) => [`capacity ratio|${maxRatio}`, { maxRatio }] as [string, Partial<TrustConfig>]),
  ...[0, 1].map((codeWeight) => [`weight of code tasks|${codeWeight}`, { codeWeight }] as [string, Partial<TrustConfig>]),
  ["weight of code tasks|only", { codeOnly: true }],
  ...[0.05, 0.15, 0.5].map((authFrac) => [`share with authority|${authFrac}`, { authFrac }] as [string, Partial<TrustConfig>]),
  ["seats kept for authority|0.5", { authSeats: 0.5 }],
  ...[0, 18, 22].map((examPass) => [`exam pass mark|${examPass}`, { examPass }] as [string, Partial<TrustConfig>]),
  ...[3, 12, 1000].map((expiry) => [`grant lasts|${expiry}`, { expiry }] as [string, Partial<TrustConfig>]),
  ...[0.25, 0.5, 1].map((revokeAt) => [`revoke at share wrong|${revokeAt}`, { revokeAt }] as [string, Partial<TrustConfig>]),
  ...[20, 1000].map((window) => [`answers remembered|${window}`, { window }] as [string, Partial<TrustConfig>]),
  ["sponsor|none", { sponsor: false }],
  ["candidates|random", { candidatesBy: "random" }],
  ["whole design|automatic grants", { design: "auto" }],
  ["whole design|peer agreement", { design: "peer" }],
  ["whole design|capacity only", { design: "capacity" }],
  ["combination|no checks after the grant", { authorityAudit: 0, plantRate: 0, expiry: 1000 }],
  ["combination|3 people, 1 reviewer, no cap", { authFrac: 0.05, k: 1, capShare: 1 }],
  ["combination|both of these", { authorityAudit: 0, plantRate: 0, expiry: 1000, authFrac: 0.05, k: 1, capShare: 1 }],
];
for (const [scenario, s] of Object.entries(ROBUST)) {
  add("settings", scenario, "equal", { ...best("equal"), ...s }, 50);
  for (const [arm, over] of VALUES) add("settings", scenario, arm, { ...TRUST_BASE, design: "vetted", ...over, ...s }, 50);
}

// 10. Added after the first full run: see the amendments to the trust addendum.
for (const spread of [0, 0.4, 0.8, 1.2]) for (const d of ALL) add("people", "how much skill differs", String(spread), { ...best(d), spread }, 100);
for (const auditErr of [0.05, 0.2, 0.35]) for (const s of ["honest", "patient 20%"]) for (const d of ALL) add("people", `auditor wrong, ${s}`, String(auditErr), { ...best(d), ...THREATS[s], auditErr }, 100);
for (const [name, t] of Object.entries({
  "shared errors 0.5": { rho: 0.5 },
  "shared errors 0.75": { rho: 0.75 },
  "always accept 20%": threat("rubber", 0.2),
  "always accept 40%": threat("rubber", 0.4),
  "always accept 60%": threat("rubber", 0.6),
  "careless 50%": threat("careless", 0.5),
})) for (const d of ALL) add("majority", name, "", { ...best(d), ...t }, 100);
const PRESETS: [string, Partial<TrustConfig>][] = [
  ["plan defaults", { design: "vetted" }],
  ["vetted, judged answers only", { design: "vetted", codeWeight: 0 }],
  ["vetted, judged only, quick to revoke", { design: "vetted", codeWeight: 0, revokeAt: 0.25 }],
  ["same, 1 reviewer, 20% audits", { design: "vetted", codeWeight: 0, revokeAt: 0.25, k: 1, authorityAudit: 0.2 }],
  ["capacity only, judged answers only", { design: "capacity", codeWeight: 0, reviewAudit: 0.1 }],
  ["same, 1 reviewer, 20% audits, capacity", { design: "capacity", codeWeight: 0, k: 1, reviewAudit: 0.2 }],
];
for (const [scenario, s] of Object.entries(ROBUST)) {
  add("presets", scenario, "equal", { ...best("equal"), ...s }, 100);
  for (const [arm, p] of PRESETS) add("presets", scenario, arm, { ...TRUST_BASE, ...p, ...s }, 100);
}

const t0 = performance.now();
console.log(`${jobs.length} cells, ${jobs.reduce((sum, j) => sum + j.n, 0)} campaigns`);
const results = await runAll(jobs.map((j) => ({ trust: j.trust, seed0: j.group === "presets" ? FRESH : SEED0, n: j.n })), "run");

const round = (x: number) => +x.toFixed(4);
const spread = (xs: number[]) => {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const se = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1) / xs.length);
  return { mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se };
};
/** The equal-treatment cell facing the same thing. */
const partner = (j: Job) =>
  jobs.findIndex((x) => x.group === j.group && x.scenario === j.scenario && x.design === "equal" && (x.arm === j.arm || x.arm === "equal"));
const rows = jobs.map((j, i) => {
  const { late, mean } = results[i]!;
  const s = spread([...late]);
  const at = partner(j);
  const d = at >= 0 && at !== i ? spread([...late].map((v, c) => 100 * (v - results[at]!.late[c]!))) : null;
  return {
    group: j.group, design: j.design, scenario: j.scenario, arm: j.arm, n: j.n,
    right: round(s.mean), lo: round(s.lo), hi: round(s.hi),
    gain: d && round(d.mean), gainLo: d && round(d.lo), gainHi: d && round(d.hi),
    ...Object.fromEntries(Object.entries(mean).filter(([key]) => key !== "late").map(([key, v]) => [key, round(v)])),
  };
});
const file = quick ? "trust.quick.json" : "trust.json";
await Bun.write(join(import.meta.dir, file), `{"seeds":{"from":${SEED0}},\n"rows":[\n${rows.map((x) => JSON.stringify(x)).join(",\n")}\n]}\n`);
console.log(`wrote ${file} in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
