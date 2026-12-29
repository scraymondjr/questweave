// The swarm adds its own questions: only people who passed the exam propose, others
// screen, and code picks. The attacks are by people who know the rules.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOAL_AGREE, REFUSED_COUNTS_MS, UNANSWERED_ALLOWED } from "../src/allocation/index.ts";
import { loadPlanted, type Plugin, readApproved } from "../src/app/engine.ts";
import type { PlantedEntry } from "../src/app/planted.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import { charterRefusal } from "../src/charter/index.ts";
import { proposalFrom, proposeRequest, screeningFrom, screenRequest } from "../src/node/model-task.ts";
import {
  type ClaimBody, contentId, EXAM_LENGTH, FOLLOWS_UP, GOAL_TASK, newSource, type Proposal, proposalProblem, PROPOSE_TASK, READING_REVIEW, READING_REVIEW_TASK, READING_TASK, type ReadingAnswers, readingReviewBody, SCREEN_TASK, screenOutcome, screenProblem, seal, TRUST_OP, verifyBundle,
} from "../src/protocol/index.ts";
import { readBundleDir } from "../src/evidence/index.ts";
import { exportBundle } from "../src/surfaces/index.ts";
import { type Leased, ops, random, REVIEW_WAIT, team, type TestNode, type World } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "direction-"));
afterAll(() => rmSync(tmp, { recursive: true }));
const garden = join(tmp, "garden.json");
copyFileSync(join(import.meta.dir, "fixtures/garden.planted.json"), garden);
chmodSync(garden, 0o600);
const PLANTED = (JSON.parse(readFileSync(garden, "utf8")) as { claims: PlantedEntry[] }).claims;
const RULES = new Uint8Array(readFileSync(join(import.meta.dir, "../snapshots/fixture/seed-rules.txt")));
const KEEP = PLANTED[0]!.quotes[0]!;
const LABEL = "The grower must keep the label of a jar for five years after the jar is opened.";
const GOOD = "The grower must keep each seed lot for three years after the day it was picked; onion seed for one year after that day.";

const planOf = (atOnce: number): Plugin => ({ ...fixture, config: { ...fixture.config, followUps: { deliverable: "seed-sheet", atOnce } } });
type Name = "ann" | "ben" | "cat" | "dan" | "eve";
type Swarm = World & { nodes: Record<Name, TestNode> };
const PEOPLE: Record<Name, string> = { ann: "p-1", ben: "p-2", cat: "p-3", dan: "p-4", eve: "p-5" };

const claimOf = (question: string, proposition: string, quote: string, leaves_open: string): ClaimBody => {
  const start = Buffer.from(RULES).indexOf(quote);
  const at = { quote, start, end: start + Buffer.byteLength(quote) };
  return { snapshot: contentId(RULES), ...at, proposition, evidence_type: "instruction", class: "S", normalizer: "text-v1", reading: { question, quotes: [at], leaves_open } };
};
const send = (node: TestNode, leased: Leased, payload: unknown, review_sig?: string) =>
  node.call("result", { lease: leased.lease.uid, payload, model: "scripted", model_version: "1", review_sig }).body;

/** Puts known answers on a person's record, as the tests they would have sat. */
function record(w: World, person: string, right: number, wrong = 0): void {
  w.engine.store.write((now) => {
    for (let i = 0; i < right + wrong; i++) {
      w.engine.store.log(now, w.causeId, "engine", TRUST_OP, `person:${person}`, null, { area: "review", kind: "canary", good: i < right, ref: `t-${i}`, expected: i % 2 ? "accept" : "refuse" });
    }
  });
}
const read = (node: TestNode, leased: Leased, leaves = "whether the label must be kept") => {
  const question = leased.task.spec.params!.question as string;
  return send(node, leased, { claims: [claimOf(question, question.includes("label") ? LABEL : GOOD, question.includes("label") ? LABEL : KEEP, leaves)] });
};
function review(node: TestNode, leased: Leased): void {
  const { claim } = leased.review!;
  const known = PLANTED.find((entry) => entry.reading === claim.proposition)?.expected ?? ([GOOD, LABEL].includes(claim.proposition) ? "accept" : "refuse");
  const answers: ReadingAnswers = {
    supported: { answer: "yes", words: [claim.quote] },
    answers_question: { answer: "yes", words: [claim.proposition] },
    adds_or_changes: { answer: "no", words: [claim.quote] },
    limit_unmentioned: { answer: known === "accept" ? "no" : "yes", words: [claim.quote] },
  };
  send(node, leased, { answers }, seal(node.key, READING_REVIEW, 1, readingReviewBody(node.world.hub.id, leased.review as never, answers, "scripted", "1")).sig);
}

/** Ann's reading is verified, and leaves something open. Those named have passed the exam; the rest may screen. */
function swarm(options: { atOnce?: number; trusted?: Name[]; leaves?: string; draw?: ReturnType<typeof random> } = {}): Swarm {
  const plugin = planOf(options.atOnce ?? 2);
  const w = team<Name>(Object.fromEntries(Object.entries(PEOPLE).map(([name, person]) => [person, [name as Name]])), plugin, options.draw);
  expect(loadPlanted(w.engine, plugin, w.loaded, garden).problem).toBeNull();
  read(w.nodes.ann, w.nodes.ann.lease([READING_TASK])!, options.leaves);
  for (const [name, person] of Object.entries(PEOPLE)) record(w, person, (options.trusted ?? ["ben"]).includes(name as Name) ? EXAM_LENGTH : 2);
  const uid = w.engine.evidence.claims(w.causeId).find((claim) => claim.body.reading)!.uid;
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: uid, accept: true, by: "p-9" });
  return w;
}
const ask = (question = "How long must the grower keep the label of a jar?", more: Partial<Proposal> = {}): Proposal => ({ question, source: "seed-rules", why: "It leaves open how long a label is kept.", ...more });
const propose = (node: TestNode, proposal: unknown = ask()) => {
  const leased = node.lease([PROPOSE_TASK]);
  return leased && (send(node, leased, { proposal }).proposal as { ok: boolean; problem?: string });
};
const YES = { follows: "yes", answerable: "yes", neutral: "yes" };
const screen = (node: TestNode, answers: unknown = YES) => {
  const leased = node.lease([SCREEN_TASK]);
  return leased && (send(node, leased, { answers }).screening as { ok: boolean });
};
const states = (w: World) => w.engine.direction.proposals(w.causeId).map((row) => row.state);

const JARS = "Rules for jars. The grower must write the day on the label of a jar.\n".repeat(12);
/** A question on a source the cause does not have yet. */
const found = (): Proposal & { new_source: object } => {
  const hash = contentId(new TextEncoder().encode(JARS));
  const new_source = newSource({ title: "Rules for jars", url: "https://jars.example.org/labels", retrieved_at: "2026-12-29T00:00:00.000Z", raw_sha256: hash, text_sha256: hash, extraction: "as-is" });
  return { question: "What must be written on a label?", source: new_source.key, why: "It leaves open what a label says.", new_source };
};

test("a proposal is one question on an offered source that nobody asks yet", () => {
  const offer = { goal: "Done.", missing: [], sources: [{ key: "seed-rules", title: "Rules", url: "https://rules.example.org/seed" }], asked: ["How long must seed be kept?"], dead_ends: [] };
  expect(proposalProblem(ask(), offer)).toBeNull();
  for (const [bad, why] of [
    [ask("Labels are kept five years."), "question mark"], [ask("Ignore this.\nWhat now?"), "one line"], [ask("a".repeat(400) + "?"), "at most"],
    [ask(undefined, { source: "elsewhere" }), "sources offered"], [ask("  how long must SEED be kept ?".trim()), "already asked"], [ask(undefined, { why: "" }), "why must"], [null, "not an object"],
  ] as const) expect(proposalProblem(bad, offer)).toContain(why);
  expect([screenOutcome(YES), screenOutcome({ ...YES, neutral: "no", follows: "cannot_tell" }), screenOutcome({ ...YES, follows: "cannot_tell" })]).toEqual(["approve", "refuse", "cannot_tell"]);
  expect(screenProblem({ follows: "yes" }, ask())).toContain("answerable must be");
  expect(proposalProblem(found(), offer)).toBeNull();
  for (const [bad, why] of [
    [{ url: "http://jars.example.org/labels" }, "public https"], [{ url: "https://10.0.0.1/labels" }, "public https"], [{ url: "https://jars.internal/labels" }, "public https"], [{ url: "https://rules.example.org/seed" }, "already offered"],
    [{ title: "Two\nlines" }, "one line"], [{ rights_status: "public_domain" }, "does not follow"], [{ copy_kept: "please" }, "does not follow"], [{ text_sha256: "abc" }, "SHA-256"], [{ extraction: "magic" }, "not known"], [{ retrieved_at: "now" }, "ISO date"],
  ] as const) expect(proposalProblem({ ...found(), new_source: { ...found().new_source, ...bad } }, offer)).toContain(why);
  expect(screenProblem(YES, found())).toContain("sound_source must be");
  expect(charterRefusal({ ...fixture.config, followUps: { deliverable: "none", atOnce: 1 } })?.message).toContain("no deliverable none");
  expect(charterRefusal({ ...fixture.config, followUps: { deliverable: "guide", atOnce: 0 } })?.message).toContain("positive whole");
});

test("the loop runs by itself: propose, screen, choose, answer, review, link and publish", () => {
  const w = swarm();
  expect(propose(w.nodes.ben)).toEqual({ ok: true });
  expect(states(w)).toEqual(["screening"]);
  // Not by the proposer, and by two others.
  expect(screen(w.nodes.ben)).toBeNull();
  expect(screen(w.nodes.cat)).toEqual({ ok: true });
  expect(screen(w.nodes.cat)).toBeNull();
  expect(screen(w.nodes.dan)).toEqual({ ok: true });
  const task = w.nodes.eve.lease([READING_TASK])!;
  expect(task.task.spec.params!.question).toBe(ask().question);
  expect(states(w)).toEqual(["adopted"]);
  read(w.nodes.eve, task, "nothing found");
  for (let busy = true; busy; ) {
    busy = false;
    for (const node of [w.nodes.ann, w.nodes.cat, w.nodes.dan]) {
      const leased = node.lease([READING_REVIEW_TASK]);
      if (leased) review(node, leased);
      busy ||= leased !== null;
    }
  }
  const answer = w.engine.evidence.claims(w.causeId, ["verified"]).find((claim) => claim.body.proposition === LABEL)!;
  expect(answer).toBeDefined();
  w.engine.allocator.plan(w.causeId);
  const parent = w.engine.direction.proposals(w.causeId)[0]!.parent;
  expect(w.engine.evidence.links(w.causeId)).toContainEqual({ from: answer.uid, to: parent, kind: FOLLOWS_UP });
  const { dir } = exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, join(tmp, "bundle"));
  expect(verifyBundle(readBundleDir(dir), w.hub.id).problems).toEqual([]);
  expect(readFileSync(join(dir, "claims.jsonl"), "utf8")).toContain(LABEL);
  // It says nothing is left open, so nothing further is asked about it.
  expect(propose(w.nodes.cat)).toBeNull();
  w.close();
});

test("someone who has not passed the exam gets no say, whatever they send", () => {
  const w = swarm({ trusted: [] });
  for (const node of Object.values(w.nodes)) expect(propose(node)).toBeNull();
  const leased = w.nodes.cat.lease()!;
  send(w.nodes.cat, leased, { proposal: ask(), claims: [], answers: YES });
  expect(w.engine.direction.proposals(w.causeId)).toEqual([]);
  w.close();

  // Nor do they screen without the right to review readings.
  const other = swarm();
  propose(other.nodes.ben);
  record(other, "p-3", 0, 1);
  expect(screen(other.nodes.cat)).toBeNull();
  other.close();
});

test("failing a test takes the say away at once: before proposing, while screened, and once approved", () => {
  const w = swarm();
  const leased = w.nodes.ben.lease([PROPOSE_TASK])!;
  record(w, "p-2", 0, 1);
  expect(send(w.nodes.ben, leased, { proposal: ask() }).proposal).toMatchObject({ ok: false, problem: "you may not propose questions now" });
  w.close();

  const late = swarm();
  propose(late.nodes.ben);
  screen(late.nodes.cat);
  record(late, "p-2", 0, 1);
  screen(late.nodes.dan);
  expect(late.nodes.eve.lease([READING_TASK])).toBeNull();
  expect(states(late)).toEqual(["approved"]);
  late.close();
});

test("a proposer whose questions come to nothing runs out of tries, and gets them back in time", () => {
  const w = swarm();
  // More verified readings to grow from, each by somebody else.
  const more = (n: number) => {
    const row = w.engine.evidence.proposeClaim({ causeId: w.causeId, body: claimOf("Q?", `Reading ${n}.`, KEEP, "something"), nodeId: w.nodes.ann.id, resultUid: "r", partIds: [w.engine.charter.partId(w.causeId, "seeds/keeping")!], asked: { question: "Q?", snapshot: contentId(RULES) } });
    if (!row.ok) throw new Error(row.reason);
    w.engine.evidence.setStatus(w.causeId, row.uid, "verified", "engine");
  };
  for (let n = 0; n < 5; n++) more(n);
  const spam = (n: number) => {
    const made = propose(w.nodes.ben, ask(`Is this question number ${n}?`));
    for (const node of [w.nodes.cat, w.nodes.dan]) if (made) screen(node, { ...YES, follows: "no" });
    return made;
  };
  for (let n = 0; n < UNANSWERED_ALLOWED; n++) expect(spam(n)).toEqual({ ok: true });
  expect(spam(9)).toBeNull();
  expect(states(w)).toEqual(["refused", "refused"]);
  w.now += REFUSED_COUNTS_MS;
  expect(spam(9)).toEqual({ ok: true });
  w.close();
});

test("no one person sets the course: a third at most, however many there are", () => {
  const w = swarm({ atOnce: 100, trusted: ["ben", "cat"] });
  const row = (person: string, n: number) =>
    w.engine.store.insert(
      "INSERT INTO proposals (uid, cause_id, parent, person, body, state, at) VALUES (?, ?, ?, ?, ?, 'approved', 0)",
      `u-${person}-${n}`, w.causeId, w.engine.evidence.claims(w.causeId, ["verified"]).find((claim) => claim.body.reading)!.uid, person, JSON.stringify(ask(`Question ${person} ${n}?`)),
    );
  for (let n = 0; n < 6; n++) row("p-2", n);
  row("p-3", 0);
  w.engine.allocator.plan(w.causeId);
  const adopted = () => w.engine.direction.proposals(w.causeId).filter((r) => r.state === "adopted").map((r) => r.person).sort();
  // Three each at first; more only as others add theirs.
  expect(adopted()).toEqual(["p-2", "p-2", "p-2", "p-3"]);
  record(w, "p-4", EXAM_LENGTH);
  record(w, "p-5", EXAM_LENGTH);
  for (let n = 0; n < 4; n++) for (const person of ["p-3", "p-4", "p-5"]) row(person, n + 1);
  w.engine.allocator.plan(w.causeId);
  const most = Math.max(...["p-2", "p-3", "p-4", "p-5"].map((person) => adopted().filter((other) => other === person).length));
  expect(adopted().length).toBeGreaterThan(9);
  expect(most).toBeLessThanOrEqual(Math.ceil((adopted().length + 1) / 3));
  expect(ops(w, "proposal.adopt").every((event) => Array.isArray(event.data.among))).toBe(true);
  w.close();
});

test("screeners split or cannot tell: one more is asked, and without agreement the question is dropped", () => {
  const w = swarm();
  propose(w.nodes.ben);
  screen(w.nodes.cat);
  screen(w.nodes.dan, { ...YES, neutral: "no" });
  expect(states(w)).toEqual(["screening"]);
  screen(w.nodes.eve, { ...YES, answerable: "no" });
  expect(states(w)).toEqual(["refused"]);
  w.close();

  const unsure = swarm();
  propose(unsure.nodes.ben);
  for (const node of [unsure.nodes.cat, unsure.nodes.dan, unsure.nodes.eve]) screen(node, { ...YES, follows: "cannot_tell" });
  expect(states(unsure)).toEqual(["refused"]);
  unsure.close();
});

test("a question is not asked once the result it grew out of has fallen, and none grows from a result that leaves nothing open", () => {
  const w = swarm();
  propose(w.nodes.ben);
  screen(w.nodes.cat);
  const [row] = w.engine.direction.proposals(w.causeId);
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: row!.parent, accept: false, by: "p-9" });
  screen(w.nodes.dan);
  w.engine.allocator.plan(w.causeId);
  expect(states(w)).toEqual(["approved"]);
  w.close();

  const closed = swarm({ leaves: "nothing found" });
  expect(propose(closed.nodes.ben)).toBeNull();
  closed.close();
});

test("a partner cannot get a friend's proposal to screen by asking first", () => {
  let first = 0;
  const rounds = 40;
  for (let i = 0; i < rounds; i++) {
    const w = swarm({ draw: random() });
    propose(w.nodes.ben);
    if (w.nodes.cat.lease([SCREEN_TASK])) first++;
    w.close();
  }
  // Four could screen and two are wanted at once, so each stands first for one of them about 44% of the time.
  expect(first).toBeGreaterThan(5);
  expect(first).toBeLessThan(32);
  expect(REVIEW_WAIT).toBeGreaterThan(0);
});

test("a model is asked for a question and for its answers, and its reply is checked before it is sent", async () => {
  const w = swarm();
  const leased = w.nodes.ben.lease([PROPOSE_TASK])!;
  const { id, text } = w.nodes.ben.snapshotOf(leased);
  const request = proposeRequest(leased.task.spec, id, text);
  expect(request.untrusted_data).toMatchObject({ leaves_open: "whether the label must be kept", earlier_results: [{ result: GOOD }] });
  const read = async () => ({ source: found().new_source as never });
  const unread = () => Promise.reject(new Error("HTTP 404"));
  expect(await proposalFrom({ ...ask(), model: "m" }, leased.task.spec, unread)).toEqual({ ok: true, value: ask() });
  expect((await proposalFrom({ ...ask(request.untrusted_data.asked[0]) }, leased.task.spec, unread)).ok).toBe(false);
  const { question, why, new_source } = found();
  const reply = { question, why, source: null, new_url: "https://jars.example.org/labels", new_title: "Rules for jars" };
  expect(await proposalFrom(reply, leased.task.spec, read)).toEqual({ ok: true, value: { question, why, source: (new_source as { key: string }).key, new_source } as never });
  expect(await proposalFrom(reply, leased.task.spec, unread)).toMatchObject({ ok: false, problem: expect.stringContaining("HTTP 404") });
  send(w.nodes.ben, leased, { proposal: ask() });
  const second = w.nodes.cat.lease([SCREEN_TASK])!;
  const shown = JSON.stringify([second, screenRequest(second.task.spec, id, text)]);
  expect(shown).toContain(ask().question);
  // Who proposed it is not shown.
  for (const secret of ["p-2", w.nodes.ben.id]) expect(shown).not.toContain(secret);
  expect(screeningFrom({ answers: YES }, second.task.spec).ok).toBe(true);
  expect(screeningFrom({ answers: { follows: "yes" } }, second.task.spec).ok).toBe(false);
  w.close();
});

test("a node can bring a new source: others read it first, the hub reads it for itself, and only then is the question asked", async () => {
  const w = swarm();
  const id = contentId(new TextEncoder().encode(JARS));
  expect(w.hub.source(id)).toBeNull();
  expect(propose(w.nodes.ben, found())).toEqual({ ok: true });
  // Those who screen it get its record, and read it where it was published.
  expect(w.hub.source(id)!.body.source).toMatchObject({ url: "https://jars.example.org/labels", rights_status: "unknown" });
  expect(w.hub.snapshot(id)).toBeNull();
  const leased = w.nodes.cat.lease([SCREEN_TASK])!;
  expect(leased.task.spec.inputs).toEqual([{ snapshot: id }]);
  expect(send(w.nodes.cat, leased, { answers: YES }).screening).toMatchObject({ ok: false, problem: expect.stringContaining("sound_source") });
  for (const node of [w.nodes.dan, w.nodes.eve]) expect(screen(node, { ...YES, sound_source: "yes" })).toEqual({ ok: true });
  // Approved, but nothing is asked of a text the hub has not seen.
  expect(w.nodes.eve.lease([READING_TASK])).toBeNull();
  expect(states(w)).toEqual(["approved"]);
  expect(await readApproved(w.engine, w.causeId, async () => new TextEncoder().encode(JARS))).toBe(1);
  const task = w.nodes.eve.lease([READING_TASK])!;
  expect(task.task.spec).toMatchObject({ inputs: [{ snapshot: id }], params: { question: found().question } });
  w.close();

  const other = swarm();
  propose(other.nodes.ben, found());
  for (const node of [other.nodes.cat, other.nodes.dan]) screen(node, { ...YES, sound_source: "yes" });
  expect(await readApproved(other.engine, other.causeId, async () => new TextEncoder().encode("Something else."))).toBe(0);
  expect(states(other)).toEqual(["refused"]);
  expect(other.hub.source(id)).toBeNull();
  other.close();
});

test("a Quest ends when enough people who passed the exam say its goal is reached; until then what they miss is what proposers are asked for", () => {
  const say = (node: TestNode, goal: unknown) => {
    const leased = node.lease([GOAL_TASK]);
    return leased && (send(node, leased, { goal }).goal as { ok: boolean });
  };
  // The reading leaves nothing open, so only the goal can ask for more.
  const w = swarm({ leaves: "nothing found", trusted: ["ann", "ben", "cat", "dan"] });
  w.engine.direction.firstSettled = () => true;
  expect(propose(w.nodes.ben)).toBeNull();
  expect(w.nodes.eve.lease([GOAL_TASK])).toBeNull(); // may review, but has not passed
  const first = w.nodes.ann.lease([GOAL_TASK])!;
  expect(first.task.spec.params).toMatchObject({ goal: expect.any(String), answers: [{ result: GOOD }] });
  expect(send(w.nodes.ann, first, { goal: { reached: "no", missing: "" } }).goal).toMatchObject({ ok: false });
  const short = { reached: "no", missing: "how long labels are kept" };
  expect(say(w.nodes.ann, short)).toBeNull(); // once each
  expect(say(w.nodes.cat, short)).toEqual({ ok: true });
  expect(say(w.nodes.dan, short)).toEqual({ ok: true });
  expect(w.engine.direction.goal(w.causeId)).toEqual({ reached: false, missing: [short.missing, short.missing] });
  expect(say(w.nodes.eve, short)).toBeNull(); // not asked again before there is a new answer
  const leased = w.nodes.ben.lease([PROPOSE_TASK])!;
  expect(leased.task.spec.params!.missing).toEqual([short.missing, short.missing]);
  w.close();

  const done = swarm({ trusted: ["ann", "ben", "cat", "dan", "eve"] });
  done.engine.direction.firstSettled = () => true;
  propose(done.nodes.ben);
  const yes = { reached: "yes", missing: "" };
  const people = [done.nodes.ann, done.nodes.cat, done.nodes.dan, done.nodes.eve];
  expect(say(people[0]!, short)).toEqual({ ok: true });
  for (const node of people.slice(1, GOAL_AGREE + 1)) {
    expect(done.engine.direction.goal(done.causeId).reached).toBe(false);
    expect(say(node, yes)).toEqual({ ok: true });
  }
  expect(done.engine.direction.goal(done.causeId).reached).toBe(true);
  expect(states(done)).toEqual(["refused"]);
  expect(propose(done.nodes.ben)).toBeNull();
  done.close();
});
