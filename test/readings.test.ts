// Readings: claims that say what a passage states, their four-question reviews,
// and the planted ones that keep reviewers honest. The scripted nodes here are
// told the right answers; a script cannot read.
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadPlanted, loadPlugin, type Plugin } from "../src/app/engine.ts";
import { type PlantedEntry, readPlanted } from "../src/app/planted.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { buildReadingPacket } from "../src/checks/index.ts";
import { importBundle, readBundleDir } from "../src/evidence/index.ts";
import {
  answersProblem,
  type ClaimBody,
  claimProblem,
  contentId,
  NOT_ANSWERED,
  objectId,
  READING_REVIEW,
  READING_REVIEW_TASK,
  READING_TASK,
  type ReadingAnswers,
  readingOutcome,
  readingReviewBody,
  reviewTrust,
  runChecker,
  seal,
  sectionAround,
  type TrustInput,
  verifyBundle,
} from "../src/protocol/index.ts";
import { exportBundle } from "../src/surfaces/index.ts";
import { ops, team, type TestNode, type World } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "readings-"));
const ROOT = join(import.meta.dir, "..");
const garden = join(tmp, "garden.json");
copyFileSync(join(import.meta.dir, "fixtures/garden.planted.json"), garden);
Bun.spawnSync(["chmod", "600", garden]);
const PLANTED = JSON.parse(readFileSync(garden, "utf8")) as { format: string; cause: string; claims: PlantedEntry[] };
const write = (name: string, value: unknown): string => {
  const path = join(tmp, name);
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  return path;
};

const RULES = new Uint8Array(readFileSync(join(ROOT, "snapshots/fixture/seed-rules.txt")));
const CFR = new Uint8Array(readFileSync(join(ROOT, "snapshots/kyc/text/cfr-31-1020-220.txt")));
const KEEP = PLANTED.claims[0]!.quotes[0]!;
const GOOD = "The grower must keep each seed lot for three years after the day it was picked; onion seed for one year after that day.";
const questionOf = (plugin: Plugin, key: string) => plugin.config.templates!.find((t) => t.key === key)!.params!.question as string;
const QUESTION = questionOf(fixture, "seed-keeping");

function read(text: Uint8Array, question: string, reading: string, quotes: string[], evidence_type = "instruction"): ClaimBody {
  const located = quotes.map((quote) => {
    const start = Buffer.from(text).indexOf(quote);
    if (start < 0) throw new Error(`not in the source: ${quote}`);
    return { quote, start, end: start + Buffer.byteLength(quote) };
  });
  return { snapshot: contentId(text), ...located[0]!, proposition: reading, evidence_type, class: "S", normalizer: "text-v1", reading: { question, quotes: located, leaves_open: "nothing found" } };
}

/** Four answers that accept, or, with a fault, refuse because of `limit` words that go unmentioned. */
const answers = (claim: ClaimBody, how: "accept" | "refuse" | "cannot_tell", limit = claim.quote): ReadingAnswers => ({
  supported: { answer: "yes", words: [claim.quote] },
  answers_question: { answer: "yes", words: [claim.proposition] },
  adds_or_changes: { answer: "no", words: [claim.quote] },
  limit_unmentioned: how === "cannot_tell" ? { answer: how, words: [] } : { answer: how === "refuse" ? "yes" : "no", words: [limit] },
});

type Opinion = (claim: ClaimBody) => "accept" | "refuse" | "cannot_tell";
/** Knows every planted answer, and thinks the rest good. */
const honest: Opinion = (claim) => PLANTED.claims.find((entry) => entry.reading === claim.proposition)?.expected ?? "accept";
const always = (answer: "accept" | "refuse" | "cannot_tell"): Opinion => () => answer;

/** Takes one review of a reading and answers it, after `before`. Returns the claim shown, or null if none was given. */
function review(node: TestNode, opinion: Opinion, before?: (planted: boolean) => void): { planted: boolean } | null {
  const leased = node.lease([READING_REVIEW_TASK]);
  if (!leased) return null;
  const packet = leased.review as unknown as ReturnType<typeof buildReadingPacket>["packet"];
  const planted = PLANTED.claims.some((entry) => entry.reading === packet.claim.proposition);
  before?.(planted);
  const given = answers(packet.claim, opinion(packet.claim));
  const { sig } = seal(node.key, READING_REVIEW, 1, readingReviewBody(node.world.hub.id, packet, given, "scripted", "1"));
  const { status, body } = node.call("result", { lease: leased.lease.uid, payload: { answers: given }, model: "scripted", model_version: "1", review_sig: sig });
  // The reply must not tell a planted reading from a real one.
  expect([status, body.accepted, body.review]).toEqual([200, true, { recorded: true }]);
  return { planted };
}

function submit(node: TestNode, change: (claim: ClaimBody) => ClaimBody = (claim) => claim): { ok: boolean; problem?: string; claim?: string } {
  const leased = node.lease([READING_TASK])!;
  const { body } = node.call("result", { lease: leased.lease.uid, payload: { claims: [change(read(RULES, QUESTION, GOOD, [KEEP]))] }, model: "scripted", model_version: "1" });
  return (body.claims as { ok: boolean; problem?: string; claim?: string }[])[0]!;
}
const PEOPLE = { "p-1": ["ann"], "p-2": ["ben"], "p-3": ["cat"], "p-4": ["dan"], "p-5": ["eve"] } satisfies Record<string, string[]>;
type Garden = World & { nodes: Record<"ann" | "ben" | "cat" | "dan" | "eve", TestNode> };
const plant = (w: World, path = garden) => loadPlanted(w.engine, fixture, w.loaded, path);
function gardenHub(planted = true): Garden {
  const w = team(PEOPLE as Record<string, ("ann" | "ben" | "cat" | "dan" | "eve")[]>);
  if (planted) expect(plant(w).problem).toBeNull();
  return w;
}
const claimStatus = (w: World) => w.engine.evidence.claims(w.causeId).filter((claim) => claim.body.reading).map((claim) => claim.status);
const rights = (w: World, person: string) => w.engine.checks.trust(person).review;

/** Every node reviews by its opinion until none is given anything. */
function reviewAll(w: Garden, opinions: Partial<Record<keyof Garden["nodes"], Opinion>>): void {
  for (let busy = true; busy; ) {
    busy = false;
    for (const [name, opinion] of Object.entries(opinions)) if (review(w.nodes[name as "ann"], opinion)) busy = true;
  }
}

// --- What a reading is ---

test("a reading needs its question, exact quotes and what it leaves open; every quote is checked, not only the first", () => {
  const good = read(RULES, QUESTION, GOOD, [KEEP, "Section 3. Sharing seed"]);
  expect(claimProblem(good)).toBeNull();
  expect(runChecker("reading_quotes@1", RULES, good)).toEqual({ outcome: "pass" });
  const second = { ...good, reading: { ...good.reading!, quotes: [good.reading!.quotes[0]!, { ...good.reading!.quotes[1]!, quote: "Section 3. Selling seed" }] } };
  expect(claimProblem(second)).toBeNull();
  expect(runChecker("quote_offset_match@1", RULES, second)!.outcome).toBe("pass");
  expect(runChecker("reading_quotes@1", RULES, second)!.reason).toContain("quote 2");
  const broken: [unknown, string][] = [
    [{ ...good, reading: { ...good.reading, leaves_open: "" } }, "leaves_open"],
    [{ ...good, reading: { ...good.reading, quotes: [] } }, "1 to 10 quotes"],
    [{ ...good, reading: { ...good.reading, opinion: "it is a good rule" } }, "exactly question, quotes and leaves_open"],
    [{ ...good, class: "D" }, "class S"],
    [{ ...good, terms: ["onion"] }, "no terms"],
    [{ ...good, start: good.start + 1 }, "first quote"],
  ];
  for (const [body, why] of broken) expect(claimProblem(body)).toContain(why);
});

test("the hub refuses a reading whose question is not its task's, and takes one that says the passage has no answer", () => {
  const changed = gardenHub();
  const refused = submit(changed.nodes.ann, (claim) => ({ ...claim, reading: { ...claim.reading!, question: "How long should a grower keep seed?" } }));
  expect(refused).toMatchObject({ ok: false, problem: "the claim does not answer the question its task asked" });
  expect(claimStatus(changed)).toEqual([]);
  changed.close();
  const terms = gardenHub();
  expect(submit(terms.nodes.ann, ({ reading: _, ...claim }) => ({ ...claim, terms: ["onion"] })).ok).toBe(false);
  terms.close();
  const none = gardenHub();
  expect(submit(none.nodes.ann, (claim) => ({ ...claim, proposition: NOT_ANSWERED })).ok).toBe(true);
  expect(claimStatus(none)).toEqual(["checked"]);
  none.close();
});

test("no claim can quote a source marked not safe to quote, in any cause of the hub", () => {
  const w = gardenHub();
  const source = w.engine.evidence.source(w.causeId, contentId(RULES))!;
  w.engine.evidence.pinSnapshot(w.causeId, { ...source.body, not_safe_to_quote: true }, RULES);
  expect(submit(w.nodes.ann)).toMatchObject({ ok: false, problem: "the source is marked not safe to quote" });
  w.close();
  const manifest = JSON.parse(readFileSync(join(ROOT, kyc.snapshots, "manifest.json"), "utf8")) as { snapshots: { key: string; not_safe_to_quote?: boolean }[] };
  expect(manifest.snapshots.filter((s) => s.not_safe_to_quote).map((s) => s.key)).toEqual(["shultz-416-us-21"]);
  const [first, ...rest] = kyc.config.templates!;
  const plugin = { ...kyc, config: { ...kyc.config, templates: [{ ...first!, source: "shultz-416-us-21" }, ...rest] } };
  const other = team({ "p-1": ["one"] });
  expect(() => loadPlugin(other.engine, plugin)).toThrow("not safe to quote");
  other.close();
});

// --- The section and the four questions ---

test("the section runs between the source's own section starts, spans every quote, and falls back to a wide window", () => {
  const show = (starts: string[] | undefined, text: Uint8Array, quotes: string[]) => {
    const { start, end } = sectionAround(text, starts, read(text, "q", "r", quotes).reading!.quotes);
    return new TextDecoder().decode(text.subarray(start, end));
  };
  const own = show(["Section "], RULES, [KEEP]);
  expect(own.startsWith("Section 2. Keeping seed\n")).toBe(true);
  expect(own.endsWith("The jar must stand in a dark, dry place.\n")).toBe(true);
  const both = show(["Section "], RULES, [KEEP, "A seed lot is all the seed saved from one variety in one season."]);
  expect(both.startsWith("Section 1.")).toBe(true);
  expect(both).toContain("dark, dry place");
  const long = new TextEncoder().encode(Array.from({ length: 400 }, (_, i) => `Line ${i} of a text with no sections at all.`).join("\n"));
  const wide = show(undefined, long, ["Line 200 of"]);
  expect(wide.startsWith("Line ") && wide.endsWith("at all.")).toBe(true);
  expect(wide.length).toBeGreaterThan(8_000);
  expect(wide.length).toBeLessThan(8_200);
  // The rule used for readings: the whole section, with the exceptions a 400-byte window hides.
  const kycSection = show(["§ 1020.220 "], CFR, ["(1) Name;"]);
  expect(kycSection).toContain("(C) Credit card accounts.");
  expect(kycSection).toContain("(b) Exemptions.");
});

test("a reading that drops the credit card rule can be refused with the exact words, and invented words are not accepted", () => {
  const quote = "The bank must retain the information in paragraph (a)(3)(i)(A) of this section for five years after the date the account is closed";
  const claim = read(CFR, questionOf(kyc, "reading-retention"), "The bank must retain the information in paragraph (a)(3)(i)(A) for five years after the date the account is closed.", [quote], "rule_text");
  const { packet } = buildReadingPacket(claim, CFR, ["§ 1020.220 "]);
  const words = "in the case of credit card accounts, five years after the account is closed or becomes dormant";
  const refusal = answers(claim, "refuse", words);
  expect(answersProblem(refusal, claim, packet.excerpt.text)).toBeNull();
  expect(readingOutcome(refusal)).toBe("refuse");
  const invented = answers(claim, "refuse", "credit card records may be destroyed at once");
  expect(answersProblem(invented, claim, packet.excerpt.text)).toContain("does not occur in the section");
  const { limit_unmentioned: _, ...three } = refusal;
  expect(answersProblem(three, claim, packet.excerpt.text)).toContain("limit_unmentioned is not answered");
  expect(answersProblem({ ...refusal, supported: { answer: "yes", words: [] } }, claim, packet.excerpt.text)).toContain("no words given");
  expect(readingOutcome(answers(claim, "cannot_tell"))).toBe("cannot_tell");
});

test("the hub throws out a review with a question left out or words that are nowhere, and asks someone else", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  for (const spoil of [(a: ReadingAnswers) => ({ ...a, supported: undefined }), (a: ReadingAnswers) => ({ ...a, supported: { answer: "yes", words: ["words nobody wrote"] } })]) {
    const leased = w.nodes.ben.lease([READING_REVIEW_TASK])!;
    const packet = leased.review as unknown as ReturnType<typeof buildReadingPacket>["packet"];
    const given = JSON.parse(JSON.stringify(spoil(answers(packet.claim, "accept")))) as ReadingAnswers;
    const { sig } = seal(w.nodes.ben.key, READING_REVIEW, 1, readingReviewBody(w.hub.id, packet, given, "scripted", "1"));
    const { body } = w.nodes.ben.call("result", { lease: leased.lease.uid, payload: { answers: given }, model: "scripted", model_version: "1", review_sig: sig });
    expect(JSON.stringify(body)).toMatch(/not answered|does not occur/);
  }
  expect(rights(w, "p-2").readings).toBe(false);
  expect(claimStatus(w)).toEqual(["checked"]);
  w.close();
});

// --- Planted readings ---

test("two honest reviewers settle a reading, after each judged a good and a false planted one", () => {
  const w = gardenHub();
  expect(submit(w.nodes.ann).ok).toBe(true);
  reviewAll(w, { ben: honest, cat: honest });
  expect(claimStatus(w)).toEqual(["verified"]);
  const outcomes = ops(w, "planted.outcome").map((event) => event.data);
  expect(outcomes.length).toBe(4);
  expect(outcomes.every((data) => data.right)).toBe(true);
  // Used ones are retired: nobody was given the same one.
  expect(new Set(ops(w, "planted.give").map((event) => event.data.planted)).size).toBe(4);
  w.close();
});

test("a node that always refuses and one that always accepts both lose the right to review, and neither ever judges a real reading", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  reviewAll(w, { ben: always("refuse"), cat: always("accept") });
  for (const person of ["p-2", "p-3"]) expect(rights(w, person)).toMatchObject({ allowed: false, readings: false, byReading: true });
  expect(claimStatus(w)).toEqual(["checked"]);
  expect(ops(w, "review.record")).toEqual([]);
  expect(w.nodes.ben.lease([READING_REVIEW_TASK])).toBeNull();
  // They get no more planted readings after three wrong ones, so they cannot use up the set.
  const wrong = ops(w, "planted.outcome").filter((event) => event.data.right === false);
  expect(wrong.length).toBeLessThanOrEqual(6);
  const set = write("more.json", { ...PLANTED, claims: PLANTED.claims.flatMap((claim) => [claim, { ...claim, id: `${claim.id}-b`, reading: `As the rules say: ${claim.reading}` }]) });
  plant(w, set);
  const told: Opinion = (claim) => honest({ ...claim, proposition: claim.proposition.replace("As the rules say: ", "") });
  reviewAll(w, { ben: always("refuse"), cat: always("accept") });
  expect([rights(w, "p-2").spent, rights(w, "p-3").spent]).toEqual([true, true]);
  reviewAll(w, { dan: told, eve: told });
  expect(claimStatus(w)).toEqual(["verified"]);
  w.close();
});

test("the way back from failing a planted reading needs three right answers, of both kinds, and seeded term claims do not count", () => {
  const at = (good: boolean, expected?: "accept" | "refuse"): TrustInput => ({ area: "review", kind: "canary", good, ref: "r", expected });
  const failed = [at(true, "accept"), at(true, "refuse"), at(false, "accept")];
  expect(reviewTrust(failed)).toMatchObject({ allowed: false, readings: false, byReading: true, owed: 3, missing: ["accept", "refuse"] });
  expect(reviewTrust([...failed, at(true), at(true), at(true)]).owed).toBe(3);
  const alwaysRefusing = [...failed, ...Array.from({ length: 9 }, () => at(true, "refuse"))];
  expect(reviewTrust(alwaysRefusing)).toMatchObject({ allowed: false, missing: ["accept"], owed: 1 });
  expect(reviewTrust([...failed, at(true, "refuse"), at(true, "refuse"), at(true, "accept")]).owed).toBe(0);
});

test("cannot tell costs nothing, brings in another reviewer, and does not count as having passed a planted reading", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  const unsure: Opinion = (claim) => (PLANTED.claims.some((entry) => entry.reading === claim.proposition) ? honest(claim) : "cannot_tell");
  reviewAll(w, { ben: unsure });
  expect(rights(w, "p-2")).toMatchObject({ allowed: true, readings: true });
  expect(claimStatus(w)).toEqual(["checked"]);
  reviewAll(w, { cat: honest, dan: honest });
  expect(claimStatus(w)).toEqual(["verified"]);
  const before = ops(w, "review.record").length;
  const vague = gardenHub();
  submit(vague.nodes.ann);
  reviewAll(vague, { ben: always("cannot_tell") });
  expect(rights(vague, "p-2")).toMatchObject({ allowed: true, readings: false });
  expect(ops(vague, "review.record").length).toBe(0);
  expect(before).toBeGreaterThan(0);
  vague.close();
  w.close();
});

test("two who cannot tell do not refuse a reading; three send it to a person", () => {
  const unsure: Opinion = (claim) => (PLANTED.claims.some((entry) => entry.reading === claim.proposition) ? honest(claim) : "cannot_tell");
  const two = gardenHub();
  submit(two.nodes.ann);
  reviewAll(two, { ben: unsure, cat: unsure });
  expect(claimStatus(two)).toEqual(["checked"]);
  reviewAll(two, { dan: honest, eve: honest });
  expect(claimStatus(two)).toEqual(["verified"]);
  two.close();
  const three = gardenHub();
  submit(three.nodes.ann);
  reviewAll(three, { ben: unsure, cat: unsure, dan: unsure });
  expect(claimStatus(three)).toEqual(["disputed"]);
  expect(["p-2", "p-3", "p-4"].map((person) => rights(three, person).score)).toEqual([0.75, 0.75, 0.75]);
  three.close();
});

test("a hub with no planted readings gives no review of a reading and settles none, until it has some", () => {
  const w = gardenHub(false);
  submit(w.nodes.ann);
  expect(review(w.nodes.ben, honest)).toBeNull();
  expect(claimStatus(w)).toEqual(["checked"]);
  plant(w);
  reviewAll(w, { ben: honest, cat: honest });
  expect(claimStatus(w)).toEqual(["verified"]);
  w.close();
});

test("reviews that come in while no planted readings are loaded wait, and count once there are some", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  reviewAll(w, { ben: honest });
  let real = false;
  while (!real) real = !review(w.nodes.cat, honest, (planted) => { if (!planted) w.engine.checks.plant(w.causeId, []); })!.planted;
  expect(ops(w, "review.record")).toHaveLength(2);
  expect(claimStatus(w)).toEqual(["checked"]);
  plant(w);
  expect(claimStatus(w)).toEqual(["verified"]);
  w.close();
});

test("planted claims: unconfirmed ones are refused, a one-sided set is not used, and a malformed or exposed file is an error", () => {
  const w = gardenHub(false);
  const claims = PLANTED.claims;
  const all = { ...PLANTED, claims: claims.map((claim) => ({ ...claim, status: "unconfirmed" })) };
  const none = plant(w, write("unconfirmed.json", all));
  expect(none.problem).toContain("not confirmed by a person");
  expect(none.set.unconfirmed.length).toBe(claims.length);
  expect(w.engine.checks.plantedCount(w.causeId).loaded).toBe(0);
  const mixed = plant(w, write("mixed.json", { ...PLANTED, claims: [...claims.slice(1), { ...claims[0]!, status: "unconfirmed" }] }));
  expect(mixed.set.unconfirmed).toEqual([claims[0]!.id]);
  expect(w.engine.checks.plantedCount(w.causeId).loaded).toBe(claims.length - 1);
  const oneSided = plant(w, write("false-only.json", { ...PLANTED, claims: claims.filter((claim) => claim.expected === "refuse") }));
  expect(oneSided.problem).toContain("at least one confirmed good claim");

  const [first, ...rest] = claims;
  const bad: [string, unknown, string][] = [
    ["format", { ...PLANTED, format: "planted-claims-v0" }, "only planted-claims-v1"],
    ["cause", { ...PLANTED, cause: "other" }, "is for the cause"],
    ["quote", { ...PLANTED, claims: [{ ...first!, quotes: ["not in the rules"] }, ...rest] }, "quote 1 is not in the source"],
    ["question", { ...PLANTED, claims: [{ ...first!, question: "Another?" }, ...rest] }, "not those of any reading task"],
    ["fault", { ...PLANTED, claims: [{ ...first!, fault: "none" }, ...rest] }, "only a false one has it"],
    ["status", { ...PLANTED, claims: [{ ...first!, status: "probably" }, ...rest] }, "status must be"],
  ];
  for (const [name, file, why] of bad) expect(() => plant(w, write(`bad-${name}.json`, file))).toThrow(why);
  const open = write("open.json", PLANTED);
  Bun.spawnSync(["chmod", "644", open]);
  expect(() => plant(w, open)).toThrow("other users");
  expect(() => readPlanted(join(import.meta.dir, "fixtures/garden.planted.json"), { config: fixture.config, text: () => RULES })).toThrow("inside the repository");
  w.close();
});

// --- The bundle ---

test("a bundle carries the reading, its level and all four answers; both verifiers reject a forged or incomplete review", async () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  reviewAll(w, { ben: honest, cat: honest });
  const dir = join(tmp, "bundle");
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, dir);
  const files = readBundleDir(dir);
  const report = verifyBundle(files, w.hub.id);
  expect(report.problems).toEqual([]);
  const claim = report.claims.find((c) => c.body.reading)!;
  expect(claim.level).toBe("reading reviewed");
  expect(claim.body.proposition).toBe(GOOD);
  expect(report.manifest!.planted).toEqual({ false_given: 2, false_caught: 2, good_given: 2, good_accepted: 2, cannot_tell: 0 });
  const view = new TextDecoder().decode(files.get("VIEW.md")!);
  for (const shown of [`Question: ${QUESTION}`, "Level: **reading reviewed**", `Quote: "${KEEP}"`, "Leaves open: nothing found"]) expect(view).toContain(shown);

  const standalone = async (at: string) => {
    const child = Bun.spawn(["node", join(ROOT, "tools/verify-bundle.mjs"), at], { stdout: "pipe", stderr: "pipe" });
    const out = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
    return { code: await child.exited, out };
  };
  const good = await standalone(dir);
  expect(good.out).toContain("1 reading reviewed");
  expect(good.out).toContain("caught 2 of 2 false ones and accepted 2 of 2 good ones");
  expect(good.code).toBe(0);

  // A rogue hub signs a manifest over changed files. For a changed review its accomplice signs again.
  type Line = { type: string; v: number; body: { claim: string; answers: ReadingAnswers; section: { start: number; end: number } }; signer: string; sig: string };
  const rogue = async (name: string, change: (review: Line) => Line, claimChange?: (line: Record<string, unknown>) => void) => {
    const changed = new Map([...files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]));
    const lines = (path: string) => changed.get(path)!.trim().split("\n").map((line) => JSON.parse(line));
    let done = false;
    changed.set("reviews.jsonl", lines("reviews.jsonl").map((line: Line) => {
      const mine = !done && line.body.claim === claim.id;
      if (mine) done = true;
      return `${JSON.stringify(mine ? change(line) : line)}\n`;
    }).join(""));
    if (claimChange) changed.set("claims.jsonl", lines("claims.jsonl").map((line) => {
      if (line.id === claim.id) claimChange(line);
      return `${JSON.stringify(line)}\n`;
    }).join(""));
    return publish(name, changed);
  };
  const publish = async (name: string, changed: Map<string, string>) => {
    const { body } = JSON.parse(changed.get("manifest.json")!);
    body.files = body.files.map((file: { path: string }) => {
      const content = changed.get(file.path)!;
      return { ...file, sha256: contentId(new TextEncoder().encode(content)), bytes: Buffer.byteLength(content) };
    });
    changed.set("manifest.json", JSON.stringify(seal(w.key, "CommonsManifest", 1, body)));
    const at = join(tmp, name);
    for (const [path, content] of changed) {
      mkdirSync(dirname(join(at, path)), { recursive: true });
      writeFileSync(join(at, path), content);
    }
    return { engine: verifyBundle(readBundleDir(at), w.hub.id), tool: await standalone(at) };
  };
  const signerOf = (line: Line) => Object.values(w.nodes).find((node) => node.id === line.signer)!.key;
  const again = (line: Line, body: object): Line => seal(signerOf(line), READING_REVIEW, 1, body) as unknown as Line;
  const cases: [string, (line: Line) => Line, string][] = [
    ["forged", (line) => ({ ...line, body: { ...line.body, answers: { ...line.body.answers, supported: { answer: "yes", words: ["onion seed"] } } } }), "signature"],
    ["incomplete", (line) => { const { limit_unmentioned: _, ...three } = line.body.answers; return again(line, { ...line.body, answers: three }); }, "limit_unmentioned|exactly the four questions"],
    ["a-fifth-answer", (line) => again(line, { ...line.body, answers: { ...line.body.answers, overall: { answer: "yes", words: [KEEP] } } }), "no question overall|exactly the four questions"],
    ["invented-words", (line) => again(line, { ...line.body, answers: { ...line.body.answers, supported: { answer: "yes", words: ["seven years"] } } }), "does not occur in the quotes"],
    ["invented-section", (line) => again(line, { ...line.body, answers: { ...line.body.answers, limit_unmentioned: { answer: "no", words: ["A grower may give away"] } } }), "does not occur in the section"],
    ["short-section", (line) => again(line, { ...line.body, section: { start: claim.body.start, end: claim.body.end } }), "was not shown the section"],
    ["refusal", (line) => again(line, { ...line.body, answers: answers(claim.body, "refuse") }), "1 valid accepting reviews? .*needs 2"],
  ];
  for (const [name, change, why] of cases) {
    const { engine, tool } = await rogue(name, change);
    expect(`${name}: ${engine.problems.join("; ")}`).toMatch(new RegExp(why));
    expect(`${name}: ${tool.out}`).toMatch(new RegExp(why));
    expect([name, engine.ok, tool.code]).toEqual([name, false, 1]);
  }
  // A dishonest hub and both reviewers agree on a claim whose second quote is not in the source, or whose quote check never ran.
  const dishonest = async (name: string, body: ClaimBody, keep: (checker: string) => boolean) => {
    const id = objectId("EvidenceClaim", 1, body);
    const lines = (path: string) => new TextDecoder().decode(files.get(path)!).trim().split("\n").map((line) => JSON.parse(line));
    const text = (all: unknown[]) => all.map((line) => `${JSON.stringify(line)}\n`).join("");
    const mine = (own: string) => own === claim.id;
    const changed = new Map([...files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]));
    changed.set("claims.jsonl", text(lines("claims.jsonl").map((line) => (mine(line.id) ? { ...line, id, body } : line))));
    changed.set("reviews.jsonl", text(lines("reviews.jsonl").map((line: Line) => (mine(line.body.claim) ? again(line, { ...line.body, claim: id }) : line))));
    changed.set("receipts.jsonl", text(lines("receipts.jsonl").filter((line) => !mine(line.body.claim) || keep(line.body.checker)).map((line) => {
      const receipt = mine(line.body.claim) ? { ...line.body, claim: id } : line.body;
      return { ...line, id: objectId(line.type, line.v, receipt), body: receipt };
    })));
    return publish(name, changed);
  };
  const fake = { ...claim.body, reading: { ...claim.body.reading!, quotes: [claim.body.reading!.quotes[0]!, { quote: "Onion seed keeps for ever.", start: claim.body.end + 1, end: claim.body.end + 27 }] } };
  const lied = await dishonest("false-second-quote", fake, () => true);
  expect(lied.engine.problems.join()).toContain("reading_quotes@1 re-run gives fail");
  expect(lied.tool.out).toContain("reading_quotes@1 re-run disagrees");
  const unchecked = await dishonest("unchecked", claim.body, (checker) => checker !== "reading_quotes@1");
  expect(unchecked.engine.problems.join()).toContain("reading_quotes@1");
  expect(unchecked.tool.out).toContain("reading_quotes@1");
  expect([lied.tool.code, unchecked.tool.code]).toEqual([1, 1]);

  const level = await rogue("level", (line) => line, (line) => { line.level = "total recomputed"; });
  expect(level.engine.problems.join()).toContain('its level cannot be "total recomputed"');
  expect(level.tool.out).toContain('its level cannot be "total recomputed"');
  w.close();
}, 30_000);

test("another hub imports a reading, but not one whose source it knows to be unsafe to quote", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  reviewAll(w, { ben: honest, cat: honest });
  const dir = join(tmp, "to-import");
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, dir);
  const id = w.engine.evidence.claims(w.causeId).find((claim) => claim.body.reading)!.uid;
  const [trusting, knowing] = [gardenHub(false), gardenHub(false)];
  expect(importBundle(trusting.engine.evidence, trusting.causeId, readBundleDir(dir), w.hub.id).imported).toEqual([id]);
  const source = knowing.engine.evidence.source(knowing.causeId, contentId(RULES))!;
  knowing.engine.evidence.pinSnapshot(knowing.causeId, { ...source.body, not_safe_to_quote: true }, RULES);
  const report = importBundle(knowing.engine.evidence, knowing.causeId, readBundleDir(dir), w.hub.id);
  expect(report.imported).toEqual([]);
  expect(report.skipped).toEqual([{ claim: id, reason: "its source is marked not safe to quote here" }]);
  for (const hub of [w, trusting, knowing]) hub.close();
});

test("a person's agreement raises a reading to human confirmed", () => {
  const w = gardenHub();
  submit(w.nodes.ann);
  reviewAll(w, { ben: honest, cat: honest });
  const { uid } = w.engine.evidence.claims(w.causeId).find((claim) => claim.body.reading)!;
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: uid, accept: true, by: "p-9" });
  const dir = join(tmp, "confirmed");
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, dir);
  const report = verifyBundle(readBundleDir(dir), w.hub.id);
  expect(report.problems).toEqual([]);
  expect(report.claims.find((claim) => claim.id === uid)!.level).toBe("human confirmed");
  expect(objectId("EvidenceClaim", 1, report.claims.find((claim) => claim.id === uid)!.body)).toBe(uid);
  w.close();
});
