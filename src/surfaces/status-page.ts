// L8. The operator's status page: one HTML file with no script. For the operator
// only, because it shows how each person did on reviews whose answer was known.
import type { ChainReport, ReviewTrust, Trust } from "../protocol/index.ts";

export interface PageInput {
  at: number;
  /** Reload the page this often, or null for a page written once. */
  everySeconds: number | null;
  log: Pick<ChainReport, "ok">;
  signatureProblems: number;
  causes: { key: string | null; progress: { deliverable: string; done: number; total: number }[]; claims: PageClaim[]; followUps?: { person: string; state: string; question: string }[] }[];
  tasks: { type: string; state: string; n: number }[];
  people: { person: string; standing: { state: string }; work: Trust; review: ReviewTrust; may_propose?: { passed: boolean; right: number; wrong: number } }[];
  models: { model: string; model_version: string; n: number }[];
  canaries: { refused: number; fooled: number };
  planted: { right: number; wrong: number; cannot_tell: number };
}

export interface PageClaim {
  uid: string;
  status: string;
  question: string | null;
  proposition: string;
  rests_on: number;
  /** Reviews that still count. */
  reviews: number;
}

/** Everything a node wrote goes through here: a claim's text must never become markup. */
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const percent = (n: number, of: number) => (of === 0 ? 0 : Math.round((100 * n) / of));
const table = (head: string[], rows: string[][]) =>
  rows.length === 0 ? "<p class=quiet>None yet.</p>" : `<div class=wide><table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table></div>`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Most pressing first. */
const ORDER = ["disputed", "checked", "proposed", "verified", "imported", "rejected"];

function mayReview({ allowed, readings, spent }: ReviewTrust): string {
  if (spent) return "None: failed too many tests";
  if (!allowed) return "Tests only";
  return readings ? "Yes" : "Quotes only";
}

export function statusPage(input: PageInput): string {
  const claims = input.causes.flatMap((cause) => cause.claims);
  const having = (status: string) => claims.filter((claim) => claim.status === status).length;
  const tasks = (state: string) => input.tasks.filter((task) => task.state === state).reduce((sum, task) => sum + task.n, 0);
  const attention = [
    ...(input.log.ok ? [] : ["The event log does not verify"]),
    ...(input.signatureProblems > 0 ? [`${plural(input.signatureProblems, "stored result")} with a signature problem`] : []),
    ...(having("disputed") > 0 ? [`${plural(having("disputed"), "disputed claim")} for a person to decide`] : []),
    ...(tasks("parked") > 0 ? [`${plural(tasks("parked"), "parked task")}: every allowed attempt was used`] : []),
    ...input.people.filter((p) => p.standing.state !== "active").map((p) => `${p.person} is ${p.standing.state}`),
    ...input.people.filter((p) => !p.review.allowed && p.review.inputs > 0).map((p) => `${p.person} failed a test and gets no real reviews`),
  ];
  const tile = (n: number, label: string) => `<div class=tile><b>${n}</b>${label}</div>`;
  const { canaries, planted } = input;
  const right = canaries.refused + planted.right;
  const wrong = canaries.fooled + planted.wrong;
  return `<!DOCTYPE html>
<html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<meta http-equiv=Content-Security-Policy content="default-src 'none'; style-src 'unsafe-inline'">
${input.everySeconds === null ? "" : `<meta http-equiv=refresh content=${input.everySeconds}>\n`}<title>Hub status</title>
<style>
:root{color-scheme:light dark;--line:light-dark(#d5dae2,#3a4150);--quiet:light-dark(#5c6675,#9aa4b5);--card:light-dark(#f5f7fa,#1d222c);--good:light-dark(#176b40,#5fce96);--bad:light-dark(#a3231b,#ff8f85)}
body{font:15px/1.5 system-ui;max-width:1000px;margin:24px auto;padding:0 16px;color:light-dark(#1c2330,#e6e9ef);background:light-dark(#fff,#13161c)}
h1{font-size:22px;margin:0}h2{font-size:17px;margin:32px 0 8px}.quiet{color:var(--quiet)}.wide{overflow-x:auto}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:16px 0}.tile{background:var(--card);border-radius:8px;padding:12px}.tile b{display:block;font-size:26px;line-height:1.2}
.alert{border-left:4px solid var(--bad);background:var(--card);padding:10px 16px}.fine{border-color:var(--good)}.alert ul{margin:4px 0;padding-left:20px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:7px 12px 7px 0;border-bottom:1px solid var(--line)}th{color:var(--quiet);font-weight:500}
progress{width:100%;min-width:120px;accent-color:var(--good)}.verified{color:var(--good)}.disputed,.rejected{color:var(--bad)}
</style>
<h1>Hub status</h1><div class=quiet>${esc(new Date(input.at).toISOString().replace("T", " ").slice(0, 19))} UTC. For the operator only: do not serve or share it.</div>
<div class=tiles>${tile(having("verified"), "claims verified")}${tile(having("checked"), "awaiting review")}${tile(having("disputed"), "disputed")}${tile(having("rejected"), "rejected")}${tile(tasks("open"), "tasks open")}${tile(tasks("leased"), "tasks in progress")}</div>
${attention.length === 0 ? "<div class='alert fine'>Nothing needs you.</div>" : `<div class=alert><b>Needs you</b><ul>${attention.map((line) => `<li>${esc(line)}</li>`).join("")}</ul></div>`}
<h2>Progress</h2>
${table(["Quest", "Deliverable", "", "Parts done"], input.causes.flatMap((cause) => cause.progress.map((p) => [esc(cause.key ?? ""), esc(p.deliverable), `<progress max=${p.total} value=${p.done}></progress>`, `${p.done} of ${p.total}`])))}
<h2>Claims</h2>
${table(["Status", "Claim", "Reviews"], [...claims].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)).map((claim) => [
    `<span class="${esc(claim.status)}">${esc(claim.status)}</span>`,
    `${claim.question === null ? "" : `<b>${esc(claim.question)}</b><br>`}${esc(claim.proposition)}<br><small class=quiet>${esc(claim.uid.slice(0, 19))}${claim.rests_on > 0 ? `, rests on ${plural(claim.rests_on, "result")}` : ""}</small>`,
    String(claim.reviews),
  ]))}
<h2>Follow-up questions</h2>
${table(["State", "Question", "Proposed by"], input.causes.flatMap((cause) => (cause.followUps ?? []).map((f) => [esc(f.state), esc(f.question), esc(f.person)])))}
<h2>People</h2>
<p class=quiet>Reviews with a known answer: ${right} right, ${wrong} wrong${right + wrong === 0 ? "" : ` (${percent(right, right + wrong)}% right)`}, ${planted.cannot_tell} could not tell.</p>
${table(["Person", "Standing", "Work score", "Review score", "Reviews known right / wrong", "Gets real reviews", "May propose questions"], input.people.map((p) => [esc(p.person), esc(p.standing.state), p.work.score.toFixed(2), p.review.score.toFixed(2), `${p.review.good} / ${p.review.inputs - p.review.good}`, mayReview(p.review), p.may_propose?.passed ? "Yes" : `No: ${p.may_propose?.right ?? 0} right, ${p.may_propose?.wrong ?? 0} wrong lately`]))}
<h2>Models</h2>
${table(["Model, as its node states it", "Version", "Results"], input.models.map((m) => [esc(m.model), esc(m.model_version), String(m.n)]))}
<h2>Tasks</h2>
${table(["Type", "State", "Tasks"], input.tasks.map((task) => [esc(task.type), esc(task.state), String(task.n)]))}
</html>
`;
}
