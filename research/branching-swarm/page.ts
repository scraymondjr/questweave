// Draws results.html from the saved results. Run after run.ts:
//   bun research/branching-swarm/page.ts
import { join } from "node:path";
import { CSS, legend, panel, pct, SCRIPT, type Series } from "./chart.ts";
import addendum from "./addendum.json";
import flips from "./flips.json";
import results from "./results.json";
import luck from "./tuning-luck.json";

type Row = { group: string; world: string; design: string; attack: string; f: number; arm: string; right: number; lo: number; hi: number };
type Pair = { group: string; world: string; attack: string; f: number; arm: string; diff: number; lo: number; hi: number };
const rows = results.rows as unknown as Row[];
const pairs = results.pairs as unknown as Pair[];


const NAME: Record<string, string> = {
  fifo: "Oldest first",
  central: "Central, honest",
  "central-draw": "Central + public draw",
  self: "Self-directing",
  "self-bayes": "Self-directing, full posterior",
  "self-votes": "Self-directing, votes",
  "self-choice": "Own tasks, drawn reviews",
  free: "Free choice",
};
const ATTACK: Record<string, string> = {
  none: "No attack",
  careless: "Careless",
  accept: "Always accept",
  refuse: "Always refuse",
  push: "Push a false path",
  kill: "Kill the winner",
  spam: "Spam paths",
  sleeper: "Sleepers",
  clones: "Shared blind spot",
};


const points = (list: Row[]) => list.map((x) => ({ x: x.f, y: x.right, lo: x.lo, hi: x.hi }));

const LINES: [string, number][] = [["central", 1], ["self", 2], ["free", 3]];
const curves = (world: string) =>
  ["push", "kill", "spam", "clones"]
    .map((attack) => panel(ATTACK[attack]!, LINES.map(([id, slot]) => ({ name: NAME[id]!, slot, points: points(rows.filter((x) => x.group === "curve" && x.world === world && x.design === id && x.attack === attack)) }))))
    .join("");

const corrupt = (design: string, arm: string) => points(rows.filter((x) => x.group === "corrupt" && x.design === design && x.arm === arm));
const corruptPanels = [0.5, 1]
  .map((d) =>
    panel(d === 1 ? "Diverts all work on the winning line" : "Diverts half the work on the winning line", [
      { name: "Corrupt, picks people too", slot: 1, points: corrupt("central", `diverts ${d}`) },
      { name: "Self-directing, no orchestrator", slot: 2, points: corrupt("self", "") },
      { name: "Corrupt, people by public draw", slot: 3, points: corrupt("central-draw", `diverts ${d}`) },
    ], 400, 220),
  )
  .join("");

/** Text colour flips where the fill gets dark; both steps are fixed so the cell reads in either theme. */
const heat = (share: number, text: string, tip: string) => `<td class="heat" style="--a:${Math.round(Math.max(0, Math.min(1, share)) * 100)}%" title="${tip}">${text}</td>`;
const DESIGN_ROWS = ["central", "self", "self-bayes", "self-votes", "fifo", "self-choice", "free"];
const breakTable = (world: string) => {
  const attacks = ["careless", "accept", "refuse", "push", "kill", "spam", "clones"];
  const cell = (d: string, a: string) => {
    const x = results.breaks.find((y) => y.world === world && y.design === d && y.attack === a)!;
    const show = (v: number | null) => (v === null ? "over 60" : String(pct(v)));
    return heat((x.at ?? 0.65) / 0.7, x.at === null ? "&gt;60" : `${pct(x.at)}`, `${NAME[d]}, ${ATTACK[a]}: ${show(x.at)}%, interval ${show(x.from)} to ${show(x.to)}`);
  };
  return `<table><thead><tr><th></th>${attacks.map((a) => `<th>${ATTACK[a]}</th>`).join("")}</tr></thead><tbody>${DESIGN_ROWS.map((d) => `<tr><th>${NAME[d]}</th>${attacks.map((a) => cell(d, a)).join("")}</tr>`).join("")}</tbody></table>`;
};

const BEDS = ["none", "careless", "push", "kill", "spam", "clones"];
const RULE_ROWS: [string, string][] = [
  ["full - 3 lottery", "Public lottery"],
  ["full - 4 (falsifier only off)", "State what would prove it wrong"],
  ["full - 4 (limit only off)", "Limit of 3 open paths"],
  ["full - 2 difficulty", "Difficulty adjustment"],
  ["full - 5 unpopular share", "10% for unpopular paths"],
  ["full - 6 planted checks", "Planted checks"],
];
const ruleTable = (world: string) => {
  const cell = (arm: string, attack: string) => {
    const p = pairs.find((x) => x.group === "rules" && x.world === world && x.arm === arm && x.attack === attack)!;
    const gain = -p.diff; // the arm removes the rule
    const clear = p.lo > 0 || p.hi < 0;
    const v = Math.round(gain);
    return `<td class="${clear ? (gain > 0 ? "up" : "down") : "flat"}" style="--a:${Math.min(100, Math.round(Math.abs(gain) * 1.2 + 8))}%" title="${Math.round(-p.hi)} to ${Math.round(-p.lo)} points">${v > 0 ? "+" : ""}${v === 0 ? 0 : v}</td>`;
  };
  return `<table><thead><tr><th></th>${BEDS.map((a) => `<th>${ATTACK[a]}</th>`).join("")}</tr></thead><tbody>${RULE_ROWS.map(([arm, name]) => `<tr><th>${name}</th>${BEDS.map((a) => cell(arm, a)).join("")}</tr>`).join("")}</tbody></table>`;
};

const luckChart = () => {
  const ids = ["central", "self-bayes", "self", "fifo", "self-votes"];
  const [w, l, rowH] = [620, 210, 34];
  const X = (v: number) => l + ((v - 0.6) / 0.3) * (w - l - 20);
  const h = ids.length * rowH + 30;
  const axis = [0.6, 0.7, 0.8, 0.9].map((v) => `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="4" y2="${h - 24}"/><text x="${X(v)}" y="${h - 8}" text-anchor="middle">${pct(v)}%</text>`).join("");
  const body = ids
    .map((id, i) => {
      const y = 4 + rowH * (i + 0.5);
      return `<text class="name" x="${l - 12}" y="${y + 4}" text-anchor="end">${NAME[id]}</text>${luck.filter((x) => x.design === id).map((x) => `<circle class="dot" cx="${X(x.mean)}" cy="${y}" r="5"><title>${NAME[id]}: ${(100 * x.mean).toFixed(1)}%</title></circle>`).join("")}`;
    })
    .join("");
  return `<svg class="wide" viewBox="0 0 ${w} ${h}" role="img" aria-label="Average share right for three separate tuning searches per design">${axis}${body}</svg>`;
};

const flipTable = () => {
  const ids = ["central", "self", "self-bayes", "fifo"];
  const base = (id: string) => luck.find((x) => x.design === id && x.search === 12345)!.mean;
  const line = (name: string, get: (id: string) => number) => {
    const vs = ids.map(get);
    const top = Math.max(...vs);
    return `<tr><th>${name}</th>${vs.map((v) => heat(v, v === top ? `<b>${pct(v)}</b>` : `${pct(v)}`, `${(100 * v).toFixed(1)}%`)).join("")}</tr>`;
  };
  const conditions = [...new Set(flips.map((x) => x.condition))];
  return `<table><thead><tr><th></th>${ids.map((d) => `<th>${NAME[d]}</th>`).join("")}</tr></thead><tbody>${line("Default assumptions", base)}${conditions.map((c) => line(c[0]!.toUpperCase() + c.slice(1), (id) => flips.find((x) => x.condition === c && x.design === id)!.mean)).join("")}</tbody></table>`;
};

const famPanel = (world: string, attack: string, title: string) => {
  const line = (rule: string, name: string, slot: number): Series => ({
    name,
    slot,
    points: addendum.rows
      .filter((x) => x.group === "family" && x.world === world && x.attack === attack && x.rule === rule)
      .map((x) => ({ x: Number(x.layout), y: x.right, lo: x.right - 1.96 * Math.sqrt((x.right * (1 - x.right)) / x.n), hi: x.right + 1.96 * Math.sqrt((x.right * (1 - x.right)) / x.n) })),
  });
  return panel(title, [line("any", "Any reviewers", 1), line("different families, attackers truthful", "Different families, true labels", 2), line("different families, attackers claim the two smallest", "Different families, attackers lie", 3)], 400, 220, "error correlation inside a family");
};
const inviteTable = () => {
  const layouts = ["own branch", "spread over 3", "spread over 8"];
  const beds: [string, string][] = [["none", "No attack"], ["careless", "30% careless"], ["push", "40% push"], ["kill", "20% kill"]];
  const cell = (world: string, layout: string, attack: string) => {
    const x = addendum.rows.find((y) => y.group === "invite" && y.world === world && y.layout === layout && y.attack === attack && y.rule === "exclusion")!;
    const clear = x.gainLo > 0 || x.gainHi < 0;
    const v = Math.sign(x.gain) * Math.round(Math.abs(x.gain));
    return `<td class="${clear ? (x.gain > 0 ? "up" : "down") : "flat"}" style="--a:${Math.min(100, Math.round(Math.abs(x.gain) * 3 + 8))}%" title="${Math.round(x.gainLo)} to ${Math.round(x.gainHi)} points">${v > 0 ? "+" : ""}${v}</td>`;
  };
  return `<table><thead><tr><th>Attackers sit in</th>${["find", "map"].flatMap((w) => beds.map(([, n]) => `<th>${n}<br>${w}</th>`)).join("")}</tr></thead><tbody>${layouts.map((l) => `<tr><th>${l === "own branch" ? "One branch of their own" : `${l.replace("spread over", "")} honest branches`}</th>${["find", "map"].flatMap((w) => beds.map(([a]) => cell(w, l, a))).join("")}</tr>`).join("")}</tbody></table>`;
};

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Can a branching swarm direct itself?</title>
${CSS}
</head><body><main>
<h1>An honest orchestrator does best. A self-directing swarm ties when checking is plentiful and falls behind when it is scarce</h1>
<p class="sub">A seeded toy simulation. "Right" means the run ends at the hidden answer. Nothing here shows that a real swarm works.</p>

<section><h2>Free choice breaks first. Killing the winner is much easier than pushing a fake</h2>
<p class="sub">Share of runs that end right, by share of bad nodes. Shaded: 95% interval.</p>
${legend(LINES.map(([id, slot]) => [slot, NAME[id]!]))}
<h3>Find the one winning path</h3><div class="panels">${curves("find")}</div>
<h3>Map every surviving path</h3><div class="panels">${curves("map")}</div></section>

<section><h2>Where each design breaks</h2><p class="sub">Percent of bad nodes at which fewer than half the runs end right. Stronger blue is tougher. Hover for the interval.</p>
<h3>Find</h3><div class="scroll">${breakTable("find")}</div><h3>Map</h3><div class="scroll">${breakTable("map")}</div>
<p class="sub">In map worlds one false path is not enough to fail the answer, so "push" looks weaker there than it is. Sleepers are left out: they waited half the run, by which time most answers had settled.</p></section>

<section><h2>If the orchestrator is corrupt, self-direction is what helps</h2><p class="sub">Find worlds. The orchestrator moves work from the winning line to a false one; friends push the false one. A public draw stops it choosing friendly reviewers, but not starving a path. In the right panel both corrupt lines sit at 0%.</p>
${legend([[1, "Corrupt, picks people too"], [3, "Corrupt, people by public draw"], [2, "Self-directing, no orchestrator"]])}
<div class="panels two">${corruptPanels}</div></section>

<section><h2>Two rules carry the design. The rest barely register</h2><p class="sub">Points gained by having the rule, in the self-directing design with every other rule on. Blue helps, red hurts, grey is not distinguishable from zero. Careless and push are at 30%, kill 15%, spam 10%, shared blind spot 50%.</p>
<h3>Find</h3><div class="scroll">${ruleTable("find")}</div><h3>Map</h3><div class="scroll">${ruleTable("map")}</div>
<p class="sub">Confirmations against votes is not in this table, because votes need their own tuning. See the next chart.</p></section>

<section><h2>Small gaps between designs are partly tuning luck</h2><p class="sub">Average share right over eight settings (find and map; no attack, and 20% careless, push and kill). Each dot is a separate search of 200 settings.</p>${luckChart()}</section>

<section><h2>No assumption tried puts another design ahead of an honest orchestrator; several widen its lead</h2><p class="sub">Same average, with every design tuned again under each assumption. Bold is the best in the row; gaps under about 4 points are within tuning luck.</p><div class="scroll">${flipTable()}</div></section>

<section><h2>Added later: errors shared inside a model family do serious harm even without attackers</h2><p class="sub">Find worlds, self-directing. Across: how strongly errors match inside one family. Each node's own error rate never changes. Reviewers from different families help, and still help when attackers lie about theirs.</p>
${legend([[1, "Any reviewers"], [2, "Different families, true labels"], [3, "Different families, attackers lie"]])}
<div class="panels two">${famPanel("find", "push", "20% push a false path")}${famPanel("find", "kill", "10% kill the winner")}</div></section>

<section><h2>Added later: keeping one invite branch off a panel helps only while attackers share a branch</h2><p class="sub">Points gained by barring reviewers from the same branch as the author or each other. Blue helps, red hurts, grey is not distinguishable from zero. With no attack the rows are the same runs.</p><div class="scroll">${inviteTable()}</div></section>

<section><h2>What this cannot show</h2><ul>
<li>Real errors are not independent coin flips. When half the honest nodes share a blind spot, every design fails.</li>
<li>A path that cannot be tested is defined here as one that usually survives tests. That choice makes the falsifier rule look strong.</li>
<li>Attackers know the winner in advance. Real ones may not; they may also have moves not modelled here.</li>
<li>Real questions are not tidy trees, and here a trusted orchestrator's audits are almost never wrong.</li></ul></section>
</main><div id="tip" role="status"></div>
${SCRIPT}</body></html>
`;
await Bun.write(join(import.meta.dir, "results.html"), html);
console.log(`wrote results.html, ${(html.length / 1024).toFixed(0)} KB`);
