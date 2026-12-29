// The swarm adds its own questions: only people who passed the exam propose, others
// screen, and code picks. The attacks are by people who know the rules.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REFUSED_COUNTS_MS, UNANSWERED_ALLOWED } from "../src/allocation/index.ts";
import { loadPlanted, type Plugin } from "../src/app/engine.ts";
import type { PlantedEntry } from "../src/app/planted.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import { charterRefusal } from "../src/charter/index.ts";
import { proposalFrom, proposeRequest, screeningFrom, screenRequest } from "../src/node/model-task.ts";
import {
  type ClaimBody, contentId, EXAM_LENGTH, FOLLOWS_UP, type Proposal, proposalProblem, PROPOSE_TASK, READING_REVIEW, READING_REVIEW_TASK, READING_TASK, type ReadingAnswers, readingReviewBody, SCREEN_TASK, screenOutcome, screenProblem, seal, TRUST_OP, verifyBundle,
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

const planOf = (max: number, atOnce: number): Plugin => ({ ...fixture, config: { ...fixture.config, followUps: { deliverable: "seed-sheet", max, atOnce } } });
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
function swarm(options: { max?: number; atOnce?: number; trusted?: Name[]; leaves?: string; draw?: ReturnType<typeof random> } = {}): Swarm {
  const plugin = planOf(options.max ?? 9, options.atOnce ?? 2);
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

test("a proposal is one question on an offered source that nobody asks yet", () => {
  const offer = { sources: [{ key: "seed-rules", title: "Rules" }], asked: ["How long must seed be kept?"] };
  expect(proposalProblem(ask(), offer)).toBeNull();
  for (const [bad, why] of [
    [ask("Labels are kept five years."), "question mark"], [ask("Ignore this.\nWhat now?"), "one line"], [ask("a".repeat(400) + "?"), "at most"],
    [ask(undefined, { source: "elsewhere" }), "sources offered"], [ask("  how long must SEED be kept ?".trim()), "already asked"], [ask(undefined, { why: "" }), "why must"], [null, "not an object"],
  ] as const) expect(proposalProblem(bad, offer)).toContain(why);
  expect([screenOutcome(YES), screenOutcome({ ...YES, neutral: "no", follows: "cannot_tell" }), screenOutcome({ ...YES, follows: "cannot_tell" })]).toEqual(["approve", "refuse", "cannot_tell"]);
  expect(screenProblem({ follows: "yes" })).toContain("answerable must be");
  expect(charterRefusal({ ...fixture.config, followUps: { deliverable: "none", max: 1, atOnce: 1 } })?.message).toContain("no deliverable none");
  expect(charterRefusal({ ...fixture.config, followUps: { deliverable: "guide", max: 0, atOnce: 1 } })?.message).toContain("positive whole");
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
  const w = swarm({ max: 30 });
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

test("no one person sets the course, and the cause never adopts more than it was set up for", () => {
  const w = swarm({ max: 3, atOnce: 3, trusted: ["ben", "cat"] });
  const row = (person: string, n: number) =>
    w.engine.store.insert(
      "INSERT INTO proposals (uid, cause_id, parent, person, body, state, at) VALUES (?, ?, ?, ?, ?, 'approved', 0)",
      `u-${person}-${n}`, w.causeId, w.engine.evidence.claims(w.causeId, ["verified"]).find((claim) => claim.body.reading)!.uid, person, JSON.stringify(ask(`Question ${person} ${n}?`)),
    );
  for (let n = 0; n < 6; n++) row("p-2", n);
  row("p-3", 0);
  w.engine.allocator.plan(w.causeId);
  const adopted = () => w.engine.direction.proposals(w.causeId).filter((r) => r.state === "adopted").map((r) => r.person).sort();
  // A third of three each.
  expect(adopted()).toEqual(["p-2", "p-3"]);
  record(w, "p-4", EXAM_LENGTH);
  record(w, "p-5", EXAM_LENGTH);
  row("p-4", 0);
  row("p-5", 0);
  w.engine.allocator.plan(w.causeId);
  expect(adopted().length).toBe(3);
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

test("a model is asked for a question and for three answers, and its reply is checked before it is sent", () => {
  const w = swarm();
  const leased = w.nodes.ben.lease([PROPOSE_TASK])!;
  const { id, text } = w.nodes.ben.snapshotOf(leased);
  const request = proposeRequest(leased.task.spec, id, text);
  expect(request.untrusted_data).toMatchObject({ leaves_open: "whether the label must be kept", earlier_results: [{ result: GOOD }] });
  expect(proposalFrom({ ...ask(), model: "m" }, leased.task.spec)).toEqual({ ok: true, value: ask() });
  expect(proposalFrom({ ...ask(request.untrusted_data.asked[0]) }, leased.task.spec).ok).toBe(false);
  send(w.nodes.ben, leased, { proposal: ask() });
  const second = w.nodes.cat.lease([SCREEN_TASK])!;
  const shown = JSON.stringify([second, screenRequest(second.task.spec, id, text)]);
  expect(shown).toContain(ask().question);
  // Who proposed it is not shown.
  for (const secret of ["p-2", w.nodes.ben.id]) expect(shown).not.toContain(secret);
  expect(screeningFrom({ answers: YES }).ok).toBe(true);
  expect(screeningFrom({ answers: { follows: "yes" } }).ok).toBe(false);
  w.close();
});
