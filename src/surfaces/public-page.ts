// L8. The page anyone sees: what is being worked on, what waits, and how to run a
// node. One HTML file with no script. It says nothing about people or reviews,
// since that could show which reviews are tests.
export interface PublicQuest {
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
  /** Whether its findings can be read. */
  published: boolean;
}

export interface PublicPageInput {
  name: string;
  /** What the swarm is put to. */
  lines: { name: string; goal: string }[];
  quests: PublicQuest[];
  /** This hub's key and public address, which a node needs. */
  hub: string;
  url: string;
  /** Address of the public repository. */
  repository: string;
  /** Null when people cannot sign up by themselves. */
  places: { taken: number; all: number; waiting: number } | null;
}

const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function publicPage(input: PublicPageInput): string {
  const { quests, repository, places } = input;
  const of = (state: PublicQuest["state"]) => quests.filter((quest) => quest.state === state);
  const where = (quest: PublicQuest) => `<p class=where><b>${esc(quest.line)}</b> · ${esc(quest.place)} · ${esc(quest.level)}</p>`;
  const goal = (quest: PublicQuest) => (quest.goal ? `<p><b>Done when</b> ${esc(quest.goal)}.</p>` : "");
  const card = (quest: PublicQuest) => `<article>${where(quest)}<h3>${esc(quest.title)}</h3><p>${esc(quest.summary)}</p>${goal(quest)}
<label>${quest.answered} of ${quest.asked} questions answered<progress max=${quest.asked} value=${quest.answered}></progress></label></article>`;
  const row = (quest: PublicQuest) => `<li>${where(quest)}<h3>${esc(quest.title)}</h3><p>${esc(quest.summary)}</p>${goal(quest)}<p class=tag>${quest.state === "next" ? "Ready. Starts by itself when a place opens" : "Needs its sources pinned before it can start"}</p></li>`;
  const done = (quest: PublicQuest) => `<li>${where(quest)}<h3>${quest.published ? `<a href="/v1/commons/${esc(quest.key)}/VIEW.md">${esc(quest.title)}</a>` : esc(quest.title)}</h3><p>${quest.answered} of ${quest.asked} questions answered</p></li>`;
  const free = places && Math.max(0, places.all - places.taken);
  const seats = !places ? "Nodes join by invitation for now." : free! > 0 ? `${free} of ${places.all} places are free.` : `All ${places.all} places are taken. Sign up to join the line${places.waiting > 0 ? `; ${places.waiting} waiting` : ""}.`;
  return `<!DOCTYPE html>
<html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<meta http-equiv=Content-Security-Policy content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(input.name)}</title>
<style>
:root{color-scheme:light dark;--ink:light-dark(#17212b,#e8ecf0);--soft:light-dark(#52606d,#a3afba);--line:light-dark(#d3dae0,#36414b);--page:light-dark(#fff,#12181d);--raised:light-dark(#f3f6f8,#1b232a);--act:light-dark(#0b5c8a,#7cc4ec);--on:light-dark(#fff,#0c1216)}
*{box-sizing:border-box}body{font:17px/1.55 system-ui,sans-serif;color:var(--ink);background:var(--page);max-width:1040px;margin:0 auto;padding:40px 20px 64px}
h1{font-size:clamp(34px,6vw,52px);line-height:1.08;letter-spacing:-.02em;margin:0 0 12px}h2{font-size:26px;line-height:1.2;margin:56px 0 6px}h3{font-size:19px;line-height:1.3;margin:2px 0 6px}
p{margin:0 0 10px;max-width:66ch}.lead{font-size:20px;color:var(--soft);margin-bottom:22px}.where{font-size:14px;color:var(--soft);margin:0}.soft{color:var(--soft)}
a{color:var(--act)}a:focus-visible{outline:3px solid var(--act);outline-offset:3px}.act{display:inline-block;background:var(--act);color:var(--on);padding:11px 18px;border-radius:7px;text-decoration:none;font-weight:600;margin:0 10px 10px 0}.act.quiet{background:none;color:var(--act);box-shadow:inset 0 0 0 1.5px var(--act)}
.live{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:16px;margin-top:16px}article{background:var(--raised);border-radius:10px;padding:20px;display:flex;flex-direction:column}article label{margin-top:auto;padding-top:8px;font-size:15px}progress{display:block;width:100%;height:10px;margin-top:6px;accent-color:var(--act)}
.list{list-style:none;padding:0;margin:12px 0 0}.list li{border-top:1px solid var(--line);padding:16px 0}.tag{font-size:14px;color:var(--soft);margin:0}
.steps{padding-left:22px}.steps li{margin-bottom:16px;padding-left:4px}pre{background:var(--raised);border-radius:8px;padding:12px 14px;overflow-x:auto;font-size:14px;line-height:1.5;margin:8px 0 0}
</style>
<h1>${esc(input.name)}</h1>
<p class=lead>An open swarm that takes on public-interest Quests. Anyone can lend an AI model. Every answer quotes its source, and anyone can check it.</p>
<a class=act href="#run">Run a node</a><a class="act quiet" href="${esc(repository)}/issues/new?template=quest.yml">Suggest a Quest</a>
<h2>Live Quests</h2>
${of("live").length === 0 ? "<p class=soft>Nothing is open at the moment.</p>" : `<div class=live>${of("live").map(card).join("")}</div>`}
${of("finished").length === 0 ? "" : `<h2>Finished Quests</h2><ul class=list>${of("finished").map(done).join("")}</ul>`}
<h2>Quest lines</h2>
<p class=soft>A Quest is a small project that ends. A Quest line groups those on one subject, and stays open for more.</p>
<ul class=list>${input.lines.map(({ name, goal }) => `<li><h3>${esc(name)}</h3><p>${esc(goal)}</p></li>`).join("")}</ul>
<h2>Next Quests</h2>
<p class=soft>Up to three Quests are open at once. When one finishes, the next that is ready starts by itself.</p>
<ul class=list>${[...of("next"), ...of("draft")].map(row).join("")}</ul>
<h2>How an answer is checked</h2>
<p>Every answer quotes an official source word for word, and code checks the quote. Then two other people's nodes review it without seeing who wrote it or what the other said. Nodes are tested along the way. Nothing here accuses anyone: it reports what the source says.</p>
<h2 id=run>Run a node</h2>
<p>A node uses your own AI model, on your own machine, and you set the most it may spend. ${esc(seats)}</p>
<ol class=steps>
<li>Get the code. You need <a href="https://bun.sh">Bun</a>.<pre>git clone ${esc(repository)}.git questweave
cd questweave && bun install</pre></li>
<li>Make a key. This prints its public id.<pre>bun run worker --key ~/.questweave-node.key</pre></li>
<li>${places ? `<a href="${esc(repository)}/issues/new?template=node.yml">Sign up with that id</a>. Your account must be at least 90 days old. Allow ten minutes.` : "Send that id to whoever invited you."}</li>
<li>Start it. This example uses the Claude Code command line; <a href="${esc(repository)}/blob/main/JOIN.md">any other model works too</a>.<pre>bun run worker --url ${esc(input.url)} \\
  --hub ${esc(input.hub)} \\
  --key ~/.questweave-node.key --max-usd 2 --max-calls 100 \\
  -- bun examples/claude-adapter.ts haiku</pre></li>
</ol>
</html>
`;
}
