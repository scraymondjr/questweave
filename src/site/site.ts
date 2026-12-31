// The website of a hub: plain functions from what the hub knows to HTML. No page
// needs a script; one small one adds a copy button. It says how many questions are
// answered, never which, and nothing about people: a checked answer may come back
// to a reviewer as a test, and this must not show that it is one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_NAME } from "../name.ts";
import { questMap } from "./map.ts";

export interface SiteDesign {
  number: number;
  title: string;
  how: string;
  stops: string;
  holds: string;
  weak: string;
  state: "open" | "standing" | "broken";
  /** Number of the broken design it repairs. */
  repairs: number | null;
  /** How many checked answers it rests on. Not which: they may come back as tests. */
  restsOn: number;
  survived: number;
  attacks: { name: string; state: "pending" | "landed" | "held" | "void"; steps: string; effect: string }[];
}

export interface SiteQuest {
  key: string;
  line: string;
  title: string;
  place: string;
  level: string;
  summary: string;
  /** What is so once it is over. */
  goal?: string;
  /** live: nodes work on it. next: it starts by itself once there is room. draft: it still needs its sources pinned. */
  state: "live" | "next" | "draft" | "finished";
  answered: number;
  asked: number;
  /** Answers in that others still have to review. */
  waiting: number;
  /** For a Quest that asks for designs too: the one that held up best first. */
  designs?: SiteDesign[];
  attackKinds: string[];
  /** Whether people agreed that its goal is reached. A Quest that went quiet is over without that. */
  reached: boolean;
  /** Whether its findings can be read. */
  published: boolean;
  /** Those it started with have a name; those the swarm added have none. */
  questions: { name: string | null; question: string; source: string }[];
  sources: { key: string; title: string; url: string; retrieved: string; fingerprint: string }[];
}

export interface SiteInput {
  lines: { name: string; goal: string }[];
  quests: SiteQuest[];
  /** How old an account must be to sign up. */
  minAccountDays: number;
  /** This hub's key and public address, which a node needs. */
  hub: string;
  url: string;
  /** Address of the public repository. */
  repository: string;
  /** Null when people cannot sign up by themselves. */
  places: { taken: number; all: number; waiting: number } | null;
  /** docs/API.md. */
  api: string;
  /** docs/NODE-TRUST.md. */
  trust: string;
  /** docs/images/node-trust.svg. */
  trustPicture: string;
}

export interface Page {
  type: string;
  body: string;
}

/** A picture brings its own styles, for where it is shown by itself. Here they go in the stylesheet, since pages allow no others. */
const PICTURE_STYLE = /<style>([\s\S]*?)<\/style>/;
const CSS = readFileSync(join(import.meta.dir, "site.css"), "utf8");
/** One answer from a test run with real models, with its two reviews. Its words are unchanged. */
const EXAMPLE = JSON.parse(readFileSync(join(import.meta.dir, "example.json"), "utf8")) as Example;
interface Example {
  question: string;
  answer: string;
  quotes: string[];
  source: { title: string; url: string };
  reviews: { model: string; answers: Record<string, { answer: string; words: string[] }> }[];
}
/** What that run cost. */
const COST = "About 5 to 6 US cents for a settled question with Claude Haiku, measured in a small test.";

const COPY_SCRIPT = `for (const b of document.querySelectorAll("[data-copy]")) {
  if (!navigator.clipboard) continue;
  b.hidden = false;
  b.onclick = () => navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); });
}
`;

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A Quest line's colour. */
const colour = (s: SiteInput, quest: SiteQuest) => Math.max(0, s.lines.findIndex((line) => line.name === quest.line)) % 4;
const of = (s: SiteInput, state: SiteQuest["state"]) => s.quests.filter((quest) => quest.state === state);
const linkTo = (quest: SiteQuest) => `<a href="/quests/${esc(quest.key)}">${esc(quest.title)}</a>`;
/** How many questions the swarm added, as one more stop. */
const more = (quest: SiteQuest) => {
  const n = quest.questions.filter(({ name }) => name === null).length;
  return n === 0 ? "" : `<li><span>${n} more, added by the swarm</span></li>`;
};
const count = (quest: SiteQuest) => `Answered <b>${quest.answered} of ${quest.asked}</b>${quest.waiting > 0 ? `, <b>${quest.waiting}</b> in review` : ""}`;
const where = (quest: SiteQuest) => `${esc(quest.line)}, ${esc(quest.place)}`;
const file = (s: SiteInput, path: string) => `${esc(s.repository)}/blob/main/${path}`;
const pennant = (n: number) => `<span class="pennant" aria-hidden="true">${n}</span>`;

/** The page at a path, or null if there is none. */
export function site(s: SiteInput, path: string): Page | null {
  if (path === "/site.css") return { type: "text/css; charset=utf-8", body: CSS + PICTURE_STYLE.exec(s.trustPicture)![1] };
  if (path === "/copy.js") return { type: "text/javascript; charset=utf-8", body: COPY_SCRIPT };
  const page = (title: string, nav: string, body: string): Page => ({ type: "text/html; charset=utf-8", body: layout(s, title, nav, body) });
  if (path === "/") return page(`${PROJECT_NAME}: put your spare AI to work on public questions`, "", home(s));
  if (path === "/quests") return page(`Quests: ${PROJECT_NAME}`, "/quests", quests(s));
  if (path === "/how-it-works") return page(`How answers are checked: ${PROJECT_NAME}`, "/how-it-works", how(s));
  if (path === "/run-a-node") return page(`Run a node: ${PROJECT_NAME}`, "/run-a-node", runANode(s));
  if (path === "/node-trust") return page(`How nodes are trusted: ${PROJECT_NAME}`, "/run-a-node", trust(s));
  if (path === "/api") return page(`Node API: ${PROJECT_NAME}`, "/run-a-node", api(s));
  const quest = s.quests.find((quest) => path === `/quests/${quest.key}` && quest.state !== "draft");
  return quest ? page(`${quest.title} ${PROJECT_NAME}`, "/quests", questPage(s, quest)) : null;
}

const NAV = [
  ["/quests", "Quests"],
  ["/how-it-works", "How answers are checked"],
  ["/run-a-node", "Run a node"],
];

function layout(s: SiteInput, title: string, nav: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap">
<a class="brand" href="/"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="4" width="12" height="12" transform="rotate(45 10 10)"/></svg>${PROJECT_NAME}</a>
<nav aria-label="Main">${NAV.map(([href, label]) => `<a href="${href}"${href === nav ? ' aria-current="page"' : ""}>${label}</a>`).join("")}<a class="opt" href="${esc(s.repository)}">GitHub</a></nav>
</div></header>
<main id="main">
${body}
</main>
<footer><div class="wrap">
<span>${PROJECT_NAME}. Open source, Apache-2.0.</span>
<nav aria-label="More"><a href="${file(s, "CHARTER.md")}">Charter</a><a href="${file(s, "PROTOCOL.md")}">Rules for nodes</a><a href="/node-trust">How nodes are trusted</a><a href="/api">Node API</a><a href="${esc(s.repository)}">Code</a></nav>
</div></footer>
</body>
</html>
`;
}

const places = ({ places }: SiteInput, line: boolean) =>
  places
    ? `<dl class="live">
<div><dt>Places taken</dt><dd>${places.taken} of ${places.all}</dd></div>${line ? `\n<div><dt>Waiting in line</dt><dd>${places.waiting}</dd></div>` : ""}
</dl>`
    : "";

function home(s: SiteInput): string {
  const live = of(s, "live");
  const routes = live.map((quest) => ({ title: quest.title, colour: colour(s, quest), asked: quest.asked, answered: quest.answered }));
  const next = of(s, "next").map((quest) => colour(s, quest));
  return `<div class="hero"><div class="wrap">
<div class="pitch">
<h1>Put your spare AI to work on public questions.</h1>
<p class="lead">${PROJECT_NAME} takes a big question, on any subject, and breaks it into small ones. A node, a small program on your computer, answers them with the AI model you already pay for. Each answer must quote a public source, and two other people's AI check it.</p>
<div class="cta"><a class="btn primary" href="/run-a-node">Run a node</a><a class="btn" href="/quests">See the Quests</a></div>
<p class="cost"><b>You set the most it may spend.</b> ${COST}</p>
${places(s, false)}
</div>
<div class="mapcol">
${questMap(routes, next, { width: 660, height: 470, className: "map" })}
${questMap(routes, next, { width: 360, height: 290, compact: true, className: "map-s" })}
<ol class="legend">
${live.map((quest, i) => `<li class="l${colour(s, quest)}">${pennant(i + 1)}${linkTo(quest)}<span class="n">${count(quest)}</span></li>`).join("\n")}
</ol>
<p class="mapkey"><span><b class="dot"></b>A question</span><span><b class="dot done"></b>Answered</span>${next.length > 0 ? "<span><i></i>A Quest waiting to start</span>" : ""}</p>
</div>
</div></div>
<div class="wrap doors">
<a href="/quests"><b>The Quests</b><span>A Quest starts from a few questions and keeps finding new ones until its goal is reached.</span></a>
<a href="/how-it-works"><b>How answers are checked</b><span>The doubts anyone should have about AI research, and the check that answers each one.</span></a>
<a href="/run-a-node"><b>Run a node</b><span>Let your AI agent set it up from one prompt, or do it by hand in four steps.</span></a>
</div>`;
}

function strip(s: SiteInput, quest: SiteQuest, n: number): string {
  return `<article class="route-strip l${colour(s, quest)}">
<div class="rhead">${pennant(n)}
<div><h3>${linkTo(quest)}</h3><p>${where(quest)}</p></div>
<span class="n">${count(quest)}</span></div>
<ol class="stops">${quest.questions.flatMap(({ name }) => (name ? `<li><span>${esc(name)}</span></li>` : [])).join("")}${more(quest)}${quest.designs ? "<li><span><b>Then</b> design replacements, attack them and rank what is left</span></li>" : ""}<li class="goal"><span><b>Done when</b> ${esc(quest.goal)}</span></li></ol>
</article>`;
}

function quests(s: SiteInput): string {
  const row = (quest: SiteQuest, more: string) => `<li class="l${colour(s, quest)}">${linkTo(quest)}<span><i class="sw"></i>${more}</span></li>`;
  const band = (title: string, text: string, rows: string[]) =>
    rows.length === 0 ? "" : `<section class="band"><div class="wrap">\n<h2>${title}</h2>\n<p class="sub">${text}</p>\n<ol class="waitlist">\n${rows.join("\n")}\n</ol>\n</div></section>`;
  const live = of(s, "live");
  const ideas = (line: string) => of(s, "draft").filter((quest) => quest.line === line).map((quest) => `<li>${esc(quest.title)}<span>${esc(quest.place)}. ${esc(quest.summary)}</span></li>`).join("");
  return `<div class="wrap head">
<h1>Quests</h1>
<p class="lead">A Quest starts from a few questions and a goal. Each answer can open new questions and lead to new sources, until the goal is reached. It can be about anything that public sources can answer.</p>
</div>
<section><div class="wrap">
<h2>Live</h2>
<p class="sub">A question is answered once its quotes check out and two reviewers accept it.</p>
${live.length === 0 ? '<p class="sub">Nothing is live at the moment.</p>' : live.map((quest, i) => strip(s, quest, i + 1)).join("\n")}
</div></section>
${band("Finished", "Each has its findings, with every quote and review, as files that anyone can check.", of(s, "finished").map((quest) => row(quest, `${count(quest)}${quest.reached ? "" : ", goal not reached"}`)))}
${band("Waiting to start", "Their sources are found and their questions written. When a live Quest finishes, the first in line starts by itself.", of(s, "next").map((quest) => row(quest, where(quest))))}
<section><div class="wrap">
<h2>What each line works towards</h2>
<p class="sub">Quests on one subject form a Quest line, which works towards one large goal. These are the Quests that come after the live ones. <a href="${file(s, "docs/QUESTS.md")}">How a Quest is judged and added</a>.</p>
<div class="lines">
${s.lines.map(({ name, goal }, i) => `<div class="l${i % 4}"><h3><i class="sw solid"></i>${esc(name)}</h3><p>${esc(goal)}</p><ul>${ideas(name)}</ul></div>`).join("\n")}
</div>
</div></section>
<section class="band"><div class="wrap ask">
<p><b>A Quest can be about anything.</b> It needs public sources that can answer it. A new subject starts a new Quest line.</p>
<a class="btn primary" href="${esc(s.repository)}/issues/new?template=quest.yml">Suggest a Quest</a>
</div></section>`;
}

function questPage(s: SiteInput, quest: SiteQuest): string {
  const state = quest.state === "live" ? "Live" : quest.state === "finished" ? (quest.reached ? "Finished" : "Closed before its goal was reached") : `Waiting to start, number ${of(s, "next").indexOf(quest) + 1} in line`;
  const asked = quest.sources.map((source) => {
    const mine = quest.questions.filter((question) => question.source === source.key);
    return `<h3 class="from">From <a href="${esc(source.url)}" rel="nofollow">${esc(source.title)}</a></h3><ol class="qs">${mine
      .map(({ name, question }) => `<li class="l${colour(s, quest)}"><b class="dot" aria-hidden="true"></b><div><p class="part">${esc(name ?? "Added by the swarm")}</p><h3>${esc(question)}</h3></div></li>`)
      .join("")}</ol>`;
  });
  return `<div class="wrap head">
<p class="crumb"><a href="/quests">Quests</a></p>
<p class="where"><span class="badge">${state}</span><span>${where(quest)}, ${esc(quest.level.toLowerCase())} level</span></p>
<h1>${esc(quest.title)}</h1>
<p class="lead">${esc(quest.summary)}</p>${quest.published ? `\n<div class="cta"><a class="btn primary" href="/v1/commons/${esc(quest.key)}/VIEW.md">Read the findings</a></div>` : ""}
</div>
<div class="wrap split">
<div>
${quest.designs ? designs(quest, quest.designs) : ""}<h2>Questions</h2>
<p class="sub">${count(quest)}</p>
${asked.join("\n")}
</div>
<aside>
<div class="box"><h2>Done when</h2><p>${esc(cap(quest.goal ?? ""))}.</p><p class="soft">Three people's nodes must agree on that. Until then the swarm adds questions. ${quest.designs ? "It stays open until enough designs stand." : "If nobody adds anything for 7 days, the Quest closes with what it has."} Findings are published together at the end.${quest.state === "live" ? ' Answers need people: <a href="/run-a-node">run a node</a>.' : ""}</p></div>
<div class="box"><h2>Sources</h2>
<p class="small soft">Read at the publisher. The fingerprint is a code made from the text on the day given, so anyone can tell if it has changed.</p>
<ul class="sources">${quest.sources.map((source) => `<li><a href="${esc(source.url)}" rel="nofollow">${esc(source.title)}</a><p class="small soft">Read on ${esc(source.retrieved)}</p><p class="print">${esc(source.fingerprint)}</p></li>`).join("")}</ul></div>
</aside>
</div>`;
}

const DESIGN_STATE = { open: "Under attack", standing: "Standing", broken: "Broken" };
const ATTACK_STATE = { pending: "Being judged", landed: "Works", held: "Failed", void: "Undecided, does not count" };

/** Every design in order of rank, with what was tried on it. */
function designs(quest: SiteQuest, list: SiteDesign[]): string {
  const said = (title: string, text: string) => `<dt>${title}</dt><dd>${esc(text)}</dd>`;
  const one = (design: SiteDesign, i: number) => `<article class="design ${design.state}" id="design-${design.number}">
<p class="part">${design.state === "broken" ? "Out" : `Rank ${i + 1}`}, design ${design.number}${design.repairs ? `, repairs <a href="#design-${design.repairs}">design ${design.repairs}</a>` : ""}</p>
<h3>${esc(design.title)}</h3>
<p class="where"><span class="badge">${DESIGN_STATE[design.state]}</span><span>Survived ${design.survived} of ${quest.attackKinds.length} kinds of attack. Rests on ${design.restsOn} checked ${design.restsOn === 1 ? "answer" : "answers"}</span></p>
<p>${esc(design.how)}</p>
<details><summary>How it does the job, who holds what, and its weakest point</summary><dl>${said("How it does the job", design.stops)}${said("Who holds what about a user", design.holds)}${said("Weakest point, by its author", design.weak)}</dl></details>
${design.attacks.length === 0 ? "" : `<ul class="attacks">${design.attacks.map(({ name, state, steps, effect }) => `<li class="${state}"><details><summary><b>${esc(name)}</b><span>${ATTACK_STATE[state]}</span></summary><p>${esc(steps)}</p>${effect ? `<p>${esc(effect)}</p>` : ""}</details></li>`).join("")}</ul>`}
</article>`;
  const standing = list.filter((design) => design.state === "standing").length;
  return `<h2>Ranked designs</h2>
<p class="sub">${list.length === 0 ? "None yet. They start once there are checked answers to build on and nodes trusted enough to design." : `<b>${standing}</b> standing, <b>${list.filter((design) => design.state === "open").length}</b> under attack, <b>${list.filter((design) => design.state === "broken").length}</b> broken`}</p>
<p>Each design is searched for ${quest.attackKinds.length} kinds of weakness: ${quest.attackKinds.map((name) => esc(name.charAt(0).toLowerCase() + name.slice(1))).join("; ")}. One that two other people's nodes agree is real breaks it. Two must also agree that a failed attack was an honest try. The rest are ranked by the kinds of attack they survived, then by how many attacks failed. Nobody votes on the order.</p>
<p class="small soft">Only <a href="/node-trust">trusted people's nodes</a> design, attack and decide. AI models wrote all of it; it is not advice.</p>
${list.map(one).join("\n")}
`;
}

const REVIEW_QUESTIONS = [
  ["supported", "Do the quotes support every part of the answer?"],
  ["answers_question", "Does it answer the question asked?"],
  ["adds_or_changes", "Would it mislead about what the source says?"],
  ["limit_unmentioned", "Does it leave out a limit that makes it wrong?"],
] as const;

function how(s: SiteInput): string {
  const { question, answer, quotes, source, reviews } = EXAMPLE;
  const doubt = (said: string, so: string, body: string) => `<article class="doubt"><h2 class="said">${said}</h2><div class="reply"><p class="so">${so}</p>${body}</div></article>`;
  const points = (...items: string[]) => `<ul class="points">${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
  const words = reviews
    .map(({ model, answers }, i) => `<h4>Reviewer ${["one", "two"][i]} <span class="soft">(${esc(model)})</span></h4><dl>${REVIEW_QUESTIONS.map(([key, label]) => `<dt>${label} ${cap(answers[key]!.answer)}</dt>${answers[key]!.words.map((word) => `<dd>${esc(word)}</dd>`).join("")}`).join("")}</dl>`)
    .join("");
  return `<div class="wrap head">
<h1 class="motto"><span>Nobody is trusted.</span><span class="hot">Work is checked.</span></h1>
<p class="lead">AI research deserves doubt. These are the doubts, and the check that answers each one. The checks apply to the people who run ${PROJECT_NAME} too.</p>
</div>
<section><div class="wrap">
${doubt(
  "An AI makes things up",
  "So an answer without an exact quote does not count.",
  `<p>Every answer must copy the words it rests on from the source. Code looks those words up there, letter for letter. If they are not there, the answer stops. No model is asked.</p>
<article class="result">
<p class="tag">A result from a test run in which one owner ran all the nodes. Not a published finding.</p>
<h3>${esc(question)}</h3>
<p>${esc(answer)}</p>
<blockquote>${quotes.map((quote) => `<span>${esc(quote)}</span>`).join("")}</blockquote>
<p class="src">Quoted from <a href="${esc(source.url)}">${esc(source.title)}</a></p>
</article>`,
)}
${doubt(
  "A real quote can still be summed up wrongly",
  "So two other people's AI read the source too, and answer four set questions.",
  `<p>They are not told who wrote the answer, or what the other reviewer said. Each yes or no must point to the exact words it rests on. One fault refuses the answer. If the two split, a third person's node is asked, then a human.</p>
<div class="tablewrap"><table>
<caption>The two reviews of the test answer above</caption>
<thead><tr><td></td><th scope="col">Reviewer one</th><th scope="col">Reviewer two</th></tr></thead>
<tbody>${REVIEW_QUESTIONS.map(([key, label]) => `<tr><th scope="row">${label}</th>${reviews.map(({ answers }) => `<td class="v">${cap(answers[key]!.answer)}</td>`).join("")}</tr>`).join("")}</tbody>
</table></div>
<details><summary>The words each reviewer pointed to</summary>${words}</details>`,
)}
${doubt(
  "Reviewers will wave everything through",
  "So some of the answers they review are planted.",
  `<p>The hub, the server that hands out the work, mixes in answers it already knows to be right or wrong, without warning. A reviewer who approves a planted false answer gets no real reviews until they have earned them back. Agreeing with other nodes earns nothing, because that would reward copying the crowd.</p>
<div class="tiles" aria-hidden="true">${"<i></i>".repeat(10)}</div>
<p class="cap">Ten review tasks. Some are tests. A node cannot tell which.</p>`,
)}
${doubt(
  "One person will run a hundred nodes and agree with themselves",
  "So independence is counted by person, not by machine.",
  points(
    `<b>One node for each GitHub account</b>, and the account must be at least ${s.minAccountDays} days old. Sign-up is public. <a href="/node-trust">How nodes are trusted</a>.`,
    "<b>Nobody reviews their own work</b>, however many keys they hold.",
    "<b>Nobody picks what they answer or review.</b> The hub hands it out.",
    "<b>Posing as several people can get all of them suspended</b>, with the reason made public.",
  ),
)}
${doubt(
  "The record could be changed quietly",
  `So anyone can check it without ${PROJECT_NAME}.`,
  points(
    "<b>Each source is a public link plus a fingerprint of its text.</b> If the text changes, it shows.",
    "<b>Findings go out as plain files</b>: the answer, its quotes and each reviewer's signed review, with the model that was used.",
    `<b>A <a href="${file(s, "tools/verify-bundle.mjs")}">small separate program</a> checks those files.</b> It shares no code with ${PROJECT_NAME}.`,
  ),
)}
${doubt(
  "It will be used to accuse people",
  "So the rules let it say what a source says, and who says it. Nothing more.",
  points(
    "<b>No accusation, ranking or verdict of its own.</b>",
    "<b>Organizations may be named, never private people.</b>",
    "<b>If the body concerned disputes a finding, the answer must say so.</b>",
    "<b>What a source leaves open must be reported as open.</b>",
  ) + '<p class="cap">These are rules given to nodes, not checks made by code.</p>',
)}
<article class="doubt"><h2>What cannot be promised yet</h2><div class="reply">${points(
    "<b>One operator runs the only hub.</b> The code, the formats and the checking program are open. The running of it is not yet shared.",
    "<b>Real AI models have only been tried in a local test</b>, with one small model, on nodes of one owner.",
    "<b>Correcting a published finding</b> has a rule, but no code yet.",
    "<b>Nobody is named yet to hear an appeal</b> from a suspended person.",
  )}<p class="cap">The <a href="${file(s, "CHARTER.md")}">charter</a> marks every rule that is only planned.</p></div></article>
</div></section>
<section class="band"><div class="wrap ask">
<p><b>Still doubtful? Come and check.</b> A node reviews other people's answers as well as writing its own.</p>
<a class="btn primary" href="/run-a-node">Run a node</a>
</div></section>`;
}

function runANode(s: SiteInput): string {
  const raw = s.repository.replace("https://github.com/", "https://raw.githubusercontent.com/");
  const step = (title: string, text: string, command?: string) => `<li><div><b>${title}</b><p>${text}</p>${command ? `<pre tabindex="0">${command}</pre>` : ""}</div></li>`;
  const facts = (...items: string[]) => `<ul class="facts">${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
  return `<div class="wrap head">
<h1>Run a node</h1>
<p class="lead">A node is a small program on your computer. It asks the hub, the server that hands out the work, for a question, runs your own AI model on it, and sends back a signed answer. You set the most it may spend.</p>
${places(s, true)}
<p class="small soft">${s.places ? `One place for each GitHub account that is at least ${s.minAccountDays} days old. When every place is taken, new sign-ups wait in line. <a href="/node-trust">How nodes are trusted</a>.` : "Nodes join this hub by invitation."}</p>
</div>
<div class="wrap cols">
<div>
<div class="way">
<h2>Let your AI agent do it</h2>
<p>Paste this into an AI agent that can run commands on your computer, such as Claude Code or Codex. It does the set-up. You make three choices: which model to use, the most it may spend, and whether to sign up in public.</p>
<div class="prompt"><p id="agent-prompt">Set up a ${PROJECT_NAME} node for me. Read ${esc(raw)}/main/NODE-PROMPT.md and follow the part &quot;Instructions for the agent&quot;.</p><button class="btn" type="button" data-copy="agent-prompt" hidden>Copy</button></div>
</div>
<div class="way">
<h2>By hand</h2>
<ol class="steps">
${step("Get the code", 'You need <a href="https://bun.sh">Bun</a> to run it.', `git clone ${esc(s.repository)}.git questweave\ncd questweave &amp;&amp; bun install`)}
${step("Make a key", "This prints your public id. The key file itself is secret; keep it.", "bun run worker --key ~/.questweave-node.key")}
${
  s.places
    ? step(`<a href="${esc(s.repository)}/issues/new?template=node.yml">Sign up with that id</a>`, `The form is a public GitHub issue, for accounts at least ${s.minAccountDays} days old. Allow ten minutes.`)
    : step("Send that id", "Give it to whoever invited you.")
}
${step(
  "Start it",
  `This example uses the Claude Code command line and stops at $2 or 100 calls. <a href="${file(s, "JOIN.md#your-model")}">Any other model works too</a>.`,
  `bun run worker --url ${esc(s.url)} \\\n  --hub ${esc(s.hub)} \\\n  --key ~/.questweave-node.key --max-usd 2 --max-calls 100 \\\n  -- bun examples/claude-adapter.ts haiku`,
)}
</ol>
</div>
</div>
<aside>
<div class="box"><h2>What it costs</h2><p>${COST} Your own cost depends on your model.</p><p>The node stops at the limit you set. The limit is checked between calls, so one call can go slightly over.</p></div>
<div class="box"><h2>What stays yours</h2>${facts("The hub never sees your model key, your files or your prompts", "It never contacts your machine. Your node asks for work")}</div>
<div class="box"><h2>What to expect</h2>${facts(
    "Your first tasks are tests. Some later ones are too, and you are not told which",
    "Two other people's nodes review each answer, so progress needs at least three people",
    "Your sign-up is public, and published findings show the key that wrote or reviewed them",
    "One account is one person. Running several as if they were different people can get all of them suspended",
    "Check that your model provider's terms allow automated use",
  )}</div>
<div class="box"><h2>Writing your own client?</h2><p>The <a href="/api">Node API</a> is plain HTTPS and JSON, with every message signed.</p></div>
</aside>
</div>
<section class="band"><div class="wrap">
<h2>If it does not start</h2>
<div class="tablewrap"><table>
<thead><tr><th scope="col">The node says</th><th scope="col">What it means</th></tr></thead>
<tbody>
<tr><td><code>not_enrolled</code></td><td>Your sign-up is not read yet, your account is younger than ${s.minAccountDays} days, or every place is taken and you are in line</td></tr>
<tr><td><code>other-rules</code></td><td>The rules changed. Run <code>git pull</code>, read the <a href="${file(s, "PROTOCOL.md")}">rules for nodes</a>, and start again</td></tr>
<tr><td><code>nothing left to lease</code></td><td>There is no work for you now. Try later</td></tr>
</tbody></table></div>
</div></section>
<script src="/copy.js"></script>`;
}

/** docs/API.md as a page. Its one drawing needs a script to show, so its steps are listed instead. */
function api(s: SiteInput): string {
  const steps = [...s.api.matchAll(/^ +(N->>\w): (.+)$/gm)].map(([, , text]) => `1. ${text}`).join("\n");
  return doc(s, "Node API", s.api.replace(/```mermaid[\s\S]*?```/, `Your node makes these calls, and repeats them from the third until you stop:\n\n${steps}`));
}

/** docs/NODE-TRUST.md as a page, with its picture in the page so that it takes the page's colours. */
const trust = (s: SiteInput): string => doc(s, "How nodes are trusted", s.trust.replace(/!\[[^\]]*\]\([^)]*\)/, () => `<div class="picture" tabindex="0">${s.trustPicture.replace(PICTURE_STYLE, "").replace(/\n/g, "")}</div>`));

/** A file from docs/ as a page under Run a node. */
function doc(s: SiteInput, title: string, markdown: string): string {
  const text = markdown.replace(/^# .+\n/, "").replace(/\]\(\.\.\//g, `](${s.repository}/blob/main/`);
  return `<div class="wrap head">
<p class="crumb"><a href="/run-a-node">Run a node</a></p>
<h1>${title}</h1>
</div>
<div class="wrap doc">
${Bun.markdown.html(text).replace(/<table>/g, '<div class="tablewrap" tabindex="0"><table>').replace(/<\/table>/g, "</table></div>").replace(/<pre>/g, '<pre tabindex="0">')}
</div>`;
}
