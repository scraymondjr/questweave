// Quests: tests made from the sources, at most three quests live, the
// next one starting by itself, and people signing up without an operator.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Hub, REFUSED_PER_MINUTE, REQUESTS_PER_MINUTE, serveHub } from "../src/api/index.ts";
import { Board, LIVE_QUESTS, QUIET_MS, RETRY_MS } from "../src/app/board.ts";
import { ROOT } from "../src/app/engine.ts";
import { KEYS_EACH, loadEnrolment, readSignUps } from "../src/app/enrol.ts";
import { lineUp } from "../src/app/quests.ts";
import { QUEST_LINES } from "../src/app/plugins.ts";
import type { Quest } from "../src/charter/index.ts";
import { readManifest } from "../src/evidence/index.ts";
import { checkersFor, claimProblem, contentId, generateKeyPair, EXAM_LENGTH, GOAL_TASK, PROPOSE_TASK, TRUST_OP, READING_REVIEW, type ReadingAnswers, readingReviewBody, runChecker, seal, starters } from "../src/protocol/index.ts";
import { HubClient } from "../src/node/client.ts";
import { site } from "../src/site/index.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import { type Leased, ops, type TestNode, type World, world } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "quests-"));
afterAll(() => rmSync(tmp, { recursive: true }));
const line = lineUp(Object.values(QUEST_LINES));
const ready = line.filter((quest) => quest.plugin);

test("every ready Quest has a verified source for each question, no line takes every place, and they reach beyond one country and one level", () => {
  expect(ready.length).toBeGreaterThan(LIVE_QUESTS);
  for (const { plugin, goal } of ready) {
    expect(goal).toBeTruthy();
    expect(plugin!.config.deliverables[0]!.doneCondition).toContain(goal!);
    const { snapshots } = readManifest(join(ROOT, plugin!.snapshots));
    for (const template of plugin!.config.templates!) expect(snapshots.map((s) => s.key)).toContain(template.source);
  }
  expect(new Set(ready.slice(0, LIVE_QUESTS).map((quest) => quest.line)).size).toBe(Object.keys(QUEST_LINES).length);
  expect(new Set(ready.map((quest) => quest.level)).size).toBeGreaterThan(2);
  expect(ready.some((quest) => !quest.place.includes("United States"))).toBe(true);
});

test("tests made from each real source pass the checkers, and a false one differs from its quote in one fact", () => {
  for (const { plugin } of ready) {
    const dir = join(ROOT, plugin!.snapshots);
    let count = 0;
    for (const { key, text_file, extraction } of readManifest(dir).snapshots) {
      // The lines of a page scan or slip opinion are cut mid-sentence, so few tests come from those.
      if (extraction.startsWith("pdf") || !plugin!.config.templates!.some((template) => template.source === key)) continue;
      const source = new Uint8Array(readFileSync(join(dir, text_file)));
      const made = starters(source, "official_finding");
      count += made.length;
      for (const { body, expected } of made) {
        expect(claimProblem(body)).toBeNull();
        for (const checker of checkersFor(body)) expect(runChecker(checker, source, body)!.outcome).toBe("pass");
        const [said, quoted] = [body.proposition.split(" "), body.quote.split(" ")];
        expect(said.length).toBe(quoted.length);
        expect(said.filter((word, i) => word !== quoted[i]).length).toBe(expected === "accept" ? 0 : 1);
      }
    }
    expect(count).toBeGreaterThanOrEqual(8);
  }
});

// --- A few small quests with invented rules ---

const WORDS = ["two", "three", "four", "five", "six", "seven", "eight", "nine"];
const sentence = (quest: number, i: number) => `Every grower in garden ${"ABCDEFGH"[quest]} must rest the bed called ${"Ash Birch Cedar Elm Fir Hazel Larch Maple Oak Pine".split(" ")[i]} for ${WORDS[(quest + i) % 8]} weeks each year.`;
const small = (n: number): Quest => {
  const dir = join(tmp, `quest-${n}`);
  if (!existsSync(dir)) {
    mkdirSync(dir);
    const text = `${Array.from({ length: 10 }, (_, i) => sentence(n, i)).join("\n")}\n`;
    writeFileSync(join(dir, "rules.txt"), text);
    const hash = contentId(new TextEncoder().encode(text));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ snapshots: [{ key: "rules", title: "Rules", url: "file:rules.txt", retrieved_at: "2026-12-27T00:00:00.000Z", raw_sha256: hash, text_sha256: hash, extraction: "as-is", normalizer: "text-v1", rights_status: "open_license", raw_file: "rules.txt", text_file: "rules.txt" }] }));
  }
  const config = {
    ...fixture.config,
    key: `quest-${n}`,
    deliverables: [{ key: "beds", kind: "guide", intendedUsers: "Growers", doneCondition: "Answered", priority: 1, parts: [{ key: "ash", name: "Ash" }] }],
    templates: [{ key: "ash", type: "reading", parts: ["ash"], source: "rules", evidenceType: "instruction", class: "S" as const, instruction: "Answer.", params: { question: "How long must the bed called Ash rest?" } }],
    followUps: { deliverable: "beds", atOnce: 1 },
  };
  return { key: `quest-${n}`, line: "Gardens", title: `Quest ${n}`, place: "Nowhere", level: "Garden", summary: "Made up.", plugin: { config, snapshots: relative(ROOT, dir), sources: ["rules"] } };
};
const gardens: Quest[] = [0, 1, 2, 3, 4].map(small).concat({ key: "later", line: "Gardens", title: "Later <b>", place: "x", level: "x", summary: "Not ready." });

/** Does whatever it is given, rightly: a reading is right if it is a sentence of the source. The goal is reached if `done` says so. */
function act(w: World, hub: Hub, node: TestNode, leased: Leased, done = false): void {
  const send = (payload: unknown, review_sig?: string) => node.call("result", { lease: leased.lease.uid, payload, model: "scripted", model_version: "1", review_sig });
  if (leased.review) {
    const { claim } = leased.review;
    const right = claim.proposition === claim.quote;
    const answers: ReadingAnswers = {
      supported: { answer: "yes", words: [claim.quote] },
      answers_question: { answer: "yes", words: [claim.proposition] },
      adds_or_changes: right ? { answer: "no", words: [claim.quote] } : { answer: "yes", words: [claim.proposition] },
      limit_unmentioned: { answer: "no", words: [claim.quote] },
    };
    send({ answers }, seal(node.key, READING_REVIEW, 1, readingReviewBody(hub.id, leased.review as never, answers, "scripted", "1")).sig);
    return;
  }
  if (leased.task.type === PROPOSE_TASK) return void node.call("lease/release", { lease: leased.lease.uid, reason: "nothing to ask" });
  if (leased.task.type === GOAL_TASK) return void send({ goal: { reached: done ? "yes" : "no", missing: done ? "" : "the other beds" } });
  const snapshot = leased.task.spec.inputs![0]!.snapshot;
  const text = new TextDecoder().decode(w.engine.evidence.snapshotText(snapshot)!);
  const quote = text.split("\n")[0]!;
  const at = { quote, start: 0, end: Buffer.byteLength(quote) };
  send({ claims: [{ snapshot, ...at, proposition: quote, evidence_type: "instruction", class: "S", normalizer: "text-v1", reading: { question: leased.task.spec.params!.question, quotes: [at], leaves_open: "nothing found" } }] });
}

async function garden(commons: string, quests = gardens) {
  const w = world(fixture, { load: false });
  const board = new Board(w.engine, quests, w.key, commons);
  await board.refresh();
  w.hub = new Hub({ ...w.engine, key: w.key, allow: "any", live: () => board.live(), rules: new Uint8Array(readFileSync(join(ROOT, "PROTOCOL.md"))) });
  const nodes = ["a", "b", "c", "d"].map((name) => w.node(name));
  for (const node of nodes) node.register();
  const work = (done = false) => {
    for (let quiet = 0; quiet < nodes.length; ) {
      for (const node of nodes) {
        const leased = node.lease();
        if (leased) act(w, w.hub, node, leased, done);
        quiet = leased ? 0 : quiet + 1;
        w.now += 10;
      }
    }
  };
  const states = () => board.view().map((quest) => quest.state);
  return { w, board, nodes, work, states };
}

test("three Quests are live; their questions are settled with no test written by a person; when they finish they are published and the next start", async () => {
  const commons = join(tmp, "commons");
  const { w, board, work, states } = await garden(commons);
  expect(states()).toEqual(["live", "live", "live", "next", "next", "draft"]);
  work();
  expect(board.view().slice(0, 3).map((quest) => quest.answered)).toEqual([1, 1, 1]);
  expect(ops(w, "planted.outcome").length).toBeGreaterThanOrEqual(8);
  expect(ops(w, "planted.outcome").every((event) => event.data.right === true)).toBe(true);
  await board.refresh();
  expect(states().slice(0, 3)).toEqual(["live", "live", "live"]); // still open for follow-up questions
  w.now += QUIET_MS;
  await board.refresh();
  expect(states()).toEqual(["finished", "finished", "finished", "live", "live", "draft"]);
  expect(readFileSync(join(commons, "quest-0", "VIEW.md"), "utf8")).toContain(sentence(0, 0));
  // Only the live ones are worked on now, and a restart sees the same.
  work();
  expect(board.view()[3]!.answered).toBe(1);
  const restarted = new Board(w.engine, gardens, w.key, commons);
  await restarted.refresh();
  expect(restarted.view()).toEqual(board.view());
  w.close();
});

test("a Quest is over as soon as its goal is reached, and says so; one that went quiet does not", async () => {
  const { w, board, nodes, work, states } = await garden(join(tmp, "goal"));
  // Everyone has passed the exam: only they are asked about the goal.
  w.engine.store.write((now) => {
    for (const node of nodes) for (let i = 0; i < EXAM_LENGTH; i++) w.engine.store.log(now, board.live()[0]!, "engine", TRUST_OP, `person:${w.engine.store.personOf(node.id)}`, null, { area: "review", kind: "canary", good: true, ref: `t-${i}`, expected: i % 2 ? "accept" : "refuse" });
  });
  work(true);
  await board.refresh();
  expect(states()).toEqual(["finished", "finished", "finished", "live", "live", "draft"]);
  expect(board.view().map((quest) => quest.reached)).toEqual([true, true, true, false, false, false]);
  work();
  w.now += QUIET_MS;
  await board.refresh();
  expect(board.view()[3]).toMatchObject({ state: "finished", reached: false });
  w.close();
});

test("a Quest whose source cannot be read waits, says why and holds up no other; it starts once the source can be read", async () => {
  const quest = small(5);
  const path = join(ROOT, quest.plugin!.snapshots, "rules.txt");
  const text = readFileSync(path);
  rmSync(path); // only a link is left, and here it leads nowhere
  const { w, board, states } = await garden(join(tmp, "waits"), [quest, ...gardens]);
  expect(states()).toEqual(["next", "live", "live", "live", "next", "next", "draft"]);
  expect(w.engine.charter.causeByKey(quest.key)).toBeNull();
  writeFileSync(path, text);
  await board.refresh();
  expect(states()[0]).toBe("next"); // not asked again at once, and every place is taken
  w.now += RETRY_MS;
  const alone = new Board(w.engine, [quest], w.key, join(tmp, "waits"));
  await alone.refresh();
  expect(alone.view()[0]!.state).toBe("live");
  // Once read, the text is in the database, and a restart does not need the link.
  rmSync(path);
  const restarted = new Board(w.engine, [quest], w.key, join(tmp, "waits"));
  await restarted.refresh();
  expect(restarted.view()[0]!.state).toBe("live");
  writeFileSync(path, text);
  w.close();
});

test("a node that accepts everything settles nothing", async () => {
  const { w, board } = await garden(join(tmp, "none"));
  const lazy = w.node("lazy");
  lazy.register();
  for (let i = 0; i < 40; i++) {
    const leased = lazy.lease();
    w.now += 10;
    if (!leased) continue;
    if (!leased.review) act(w, w.hub, lazy, leased);
    else {
      const { claim } = leased.review;
      const answers: ReadingAnswers = { supported: { answer: "yes", words: [claim.quote] }, answers_question: { answer: "yes", words: [claim.proposition] }, adds_or_changes: { answer: "no", words: [claim.quote] }, limit_unmentioned: { answer: "no", words: [claim.quote] } };
      lazy.call("result", { lease: leased.lease.uid, payload: { answers }, model: "scripted", model_version: "1", review_sig: seal(lazy.key, READING_REVIEW, 1, readingReviewBody(w.hub.id, leased.review as never, answers, "scripted", "1")).sig });
    }
  }
  expect(w.engine.checks.trust(w.engine.store.personOf(lazy.id)).review.readings).toBe(false);
  expect(board.view().every((quest) => quest.answered === 0)).toBe(true);
  w.close();
});

// --- Sign-up ---

const NOW = Date.parse("2026-12-27T00:00:00Z");
const issue = (id: number, keys: string[], more: object = {}) => ({ user: { id, login: `account-${id}`, type: "User" }, body: `### Key\n\n${keys.join("\n")}\n`, ...more });
async function signUps(path: string, issues: object[], options: { young?: number[]; places?: number } = {}) {
  const admitted: [string, string][] = [];
  const read = async (at: string) => (at.startsWith("/users/") ? { created_at: options.young?.includes(Number(at.split("-")[1])) ? "2026-12-01T00:00:00Z" : "2020-01-01T00:00:00Z" } : issues);
  // Few accounts are looked up in one round, so go round until nothing changes.
  for (let round = 0; round < 5; round++) await readSignUps({ repo: "o/r", path, read, now: NOW, places: options.places, known: (key) => admitted.some(([other]) => other === key), admit: (key, person) => admitted.push([key, person]) });
  return admitted;
}
const key = () => generateKeyPair().id;

test("each account is one person, however many issues it opens; young accounts, bots and taken keys are refused; the rest wait in line", async () => {
  const [a, b, c, d, e] = [key(), key(), key(), key(), key()];
  const path = join(tmp, "sign-ups.json");
  const issues = [issue(1, [a]), issue(2, [b]), issue(3, [c]), issue(1, [d]), issue(4, [a]), issue(5, [e], { user: { id: 5, login: "account-5", type: "Bot" } }), issue(6, ["ed25519:short"])];
  expect(await signUps(path, issues, { young: [2], places: 2 })).toEqual([[a, "p-101"], [c, "p-102"]]);
  const { accounts } = loadEnrolment(path);
  expect(accounts["4"]).toMatchObject({ person: null, keys: [] });
  expect(statSync(path).mode & 0o077).toBe(0);
  expect(readFileSync(path, "utf8")).not.toContain("account-");
});

test("one account can bring only one node", async () => {
  expect(await signUps(join(tmp, "many.json"), [issue(1, Array.from({ length: 20 }, key))])).toHaveLength(KEYS_EACH);
});

// --- What strangers can reach ---

test("a worker told that there are too many requests waits, signs afresh and gets through", async () => {
  const { w } = await garden(join(tmp, "busy"));
  const nonces: string[] = [];
  let asked = 0;
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      if (request.method === "GET") return ++asked < 3 ? Response.json({ error: "too_many_requests" }, { status: 429 }) : Response.json(w.hub.info());
      const raw = (await request.json()) as { body: { nonce: string } };
      nonces.push(raw.body.nonce);
      if (nonces.length < 3) return Response.json({ error: "too_many_requests" }, { status: 429 });
      w.now = Date.now();
      return Response.json(w.hub.handle("register", raw).reply);
    },
  });
  const client = new HubClient(`http://127.0.0.1:${server.port}`, w.key.id, generateKeyPair(), 1);
  expect(await client.info()).toMatchObject({ hub: w.key.id });
  const reply = await client.register({});
  expect(reply.body.registered).toBe(true);
  expect(new Set(nonces).size).toBe(3);
  await server.stop(true);
  w.close();
});


test("the website shows quests as text and its links work, and strangers cannot fill the log or flood the hub", async () => {
  const { w, board } = await garden(join(tmp, "page"));
  const api = readFileSync(join(ROOT, "docs/API.md"), "utf8");
  const trust = readFileSync(join(ROOT, "docs/NODE-TRUST.md"), "utf8");
  const trustPicture = readFileSync(join(ROOT, "docs/images/node-trust.svg"), "utf8");
  const page = (path: string) =>
    site({ lines: [{ name: "Gardens", goal: "Grow" }], quests: board.view(), minAccountDays: 90, hub: w.key.id, url: "http://x", repository: "https://github.com/a/r", places: { taken: 1, all: 25, waiting: 0 }, api, trust, trustPicture }, path);
  const server = serveHub(w.hub, { port: 0, callerHeader: "x-caller", page });
  try {
    const at = `http://127.0.0.1:${server.port}`;
    const seen = new Map<string, string>();
    const visit = async (path: string): Promise<void> => {
      if (seen.has(path)) return;
      seen.set(path, "");
      const response = await fetch(at + path);
      if (response.status !== 200) throw new Error(`${path}: ${response.status}`);
      seen.set(path, await response.text());
      for (const [, next] of seen.get(path)!.matchAll(/(?:href|src)="(\/[^"]*)"/g)) await visit(next!);
    };
    await visit("/");
    expect(seen.size).toBeGreaterThan(9);
    expect(seen.get("/")).toContain("1 of 25");
    expect([...seen.values()].join("")).not.toContain("Later <b>");
    expect(seen.get("/api")).toContain("POST /v1/lease/next");
    expect(seen.get("/node-trust")).toContain("One account is not proof of one human");
    // The pages allow no styles but those in the stylesheet.
    expect([...seen].filter(([path, body]) => path !== "/site.css" && /<style|style="/.test(body))).toEqual([]);
    expect(seen.get("/site.css")).toContain(".nt-box");
    expect((await fetch(`${at}/nowhere`)).status).toBe(404);
    const post = (i: number) => fetch(`${at}/v1/register`, { method: "POST", body: "{}", headers: { "x-caller": `c-${i}` } });
    const before = w.engine.store.events().length;
    const answers = await Promise.all(Array.from({ length: REFUSED_PER_MINUTE + 80 }, (_, i) => post(i)));
    expect(answers.filter((r) => r.status === 429).length).toBeGreaterThan(0);
    expect(w.engine.store.events().length - before).toBeLessThanOrEqual(2 * REFUSED_PER_MINUTE);
    const same = await Promise.all(Array.from({ length: REQUESTS_PER_MINUTE * 2 + 5 }, () => fetch(`${at}/v1/hub`, { headers: { "x-caller": "one" } })));
    expect(same.filter((r) => r.status === 429).length).toBeGreaterThan(0);
  } finally {
    await server.stop(true);
    w.close();
  }
});
