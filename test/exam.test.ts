// The hub makes its own tests for reviewers from verified readings, and the
// record of known answers decides who may steer. No person writes either.
import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlanted } from "../src/app/engine.ts";
import type { PlantedEntry } from "../src/app/planted.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import {
  type ClaimBody, contentId, exam, EXAM_LENGTH, READING_REVIEW, READING_REVIEW_TASK, READING_TASK, type ReadingAnswers, readingReviewBody, reviewTrust, seal, spoiled, type TrustInput,
} from "../src/protocol/index.ts";
import { exportBundle } from "../src/surfaces/index.ts";
import { ops, team, type TestNode, type World } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "exam-"));
const garden = join(tmp, "garden.json");
copyFileSync(join(import.meta.dir, "fixtures/garden.planted.json"), garden);
chmodSync(garden, 0o600);
const PLANTED = (JSON.parse(readFileSync(garden, "utf8")) as { claims: PlantedEntry[] }).claims;
const RULES = new Uint8Array(readFileSync(join(import.meta.dir, "../snapshots/fixture/seed-rules.txt")));
const KEEP = PLANTED[0]!.quotes[0]!;
const GOOD = "The grower must keep each seed lot for three years after the day it was picked; onion seed for one year after that day.";
const QUESTION = fixture.config.templates!.find((t) => t.key === "seed-keeping")!.params!.question as string;

const start = Buffer.from(RULES).indexOf(KEEP);
const at = { quote: KEEP, start, end: start + Buffer.byteLength(KEEP) };
const CLAIM_BODY: ClaimBody = { snapshot: contentId(RULES), ...at, proposition: GOOD, evidence_type: "instruction", class: "S", normalizer: "text-v1", reading: { question: QUESTION, quotes: [at], leaves_open: "nothing found" } };
const reading = (proposition: string, quote: string): ClaimBody => ({ ...CLAIM_BODY, proposition, reading: { ...CLAIM_BODY.reading!, quotes: [{ ...at, quote }] } });
const made = (proposition: string, quote: string) => spoiled(reading(proposition, quote)).map((body) => body.proposition);

test("a false reading differs from the good one in one fact that the quote bears out", () => {
  expect(made("Keep it for five years.", "for five years")).toEqual(["Keep it for six years.", "Keep it for seven years."]);
  expect(made("They must sign before opening.", "shall sign prior to opening")).toEqual(["They may sign before opening.", "They must sign after opening."]);
  expect(made("Within 30 days.", "within 30 days")).toEqual(["Within 31 days.", "Within 32 days."]);
  // Not borne out by the quote, a citation, a "must not", or a number the quote also has.
  expect(made("Keep it for five years.", "for a long time")).toEqual([]);
  expect(made("See 5318(h) and (a)(3) and 1020.220.", "5318(h) (a)(3) 1020.220")).toEqual([]);
  expect(made("They must not sell it.", "must not sell")).toEqual([]);
  expect(made("Five years.", "five years, or six")).not.toContain("Six years.");
  expect(spoiled({ ...CLAIM_BODY, reading: undefined })).toEqual([]);
});

const known = (good: boolean, expected: "accept" | "refuse", kind: TrustInput["kind"] = "canary"): TrustInput => ({ area: "review", kind, good, ref: "r", expected });
const run = (n: number): TrustInput[] => Array.from({ length: n }, (_, i) => known(true, i % 2 ? "accept" : "refuse"));

test("the exam needs a full, nearly faultless and two-sided record, and is lost with the right to review", () => {
  expect(exam(run(EXAM_LENGTH)).passed).toBe(true);
  expect(exam(run(EXAM_LENGTH - 1)).passed).toBe(false);
  expect(exam([]).passed).toBe(false);
  // Saying yes to everything, however often it is right.
  expect(exam([known(true, "refuse"), ...Array.from({ length: EXAM_LENGTH }, () => known(true, "accept"))]).passed).toBe(false);
  // One slip long enough ago is forgiven; a fresh one is not, and nor are two.
  expect(exam([known(false, "accept"), ...run(EXAM_LENGTH - 1)]).passed).toBe(true);
  expect(exam([...run(EXAM_LENGTH), known(false, "refuse")]).passed).toBe(false);
  expect(exam([known(false, "accept"), known(false, "refuse"), ...run(EXAM_LENGTH - 2)]).passed).toBe(false);
  // Answers on real claims never count.
  expect(exam(Array.from({ length: 30 }, () => ({ area: "review", kind: "audit", good: true, ref: "r" }) as TrustInput)).passed).toBe(false);
});

test("refusing a reading that others accepted costs a place in the exam, but not the right to review", () => {
  const doubted = [...run(4), known(false, "accept", "made"), known(false, "accept", "made"), known(false, "accept", "made")];
  expect(reviewTrust(doubted)).toMatchObject({ allowed: true, spent: false });
  expect(exam([...run(EXAM_LENGTH), ...doubted.slice(4)]).passed).toBe(false);
});

function answer(node: TestNode, accept: (claim: ClaimBody) => boolean): ClaimBody | null {
  const leased = node.lease([READING_REVIEW_TASK]);
  if (!leased) return null;
  const { claim } = leased.review!;
  const given: ReadingAnswers = {
    supported: { answer: "yes", words: [claim.quote] },
    answers_question: { answer: "yes", words: [claim.proposition] },
    adds_or_changes: { answer: "no", words: [claim.quote] },
    limit_unmentioned: { answer: accept(claim) ? "no" : "yes", words: [claim.quote] },
  };
  const { sig } = seal(node.key, READING_REVIEW, 1, readingReviewBody(node.world.hub.id, leased.review as never, given, "scripted", "1"));
  expect(node.call("result", { lease: leased.lease.uid, payload: { answers: given }, model: "scripted", model_version: "1", review_sig: sig }).body.review).toEqual({ recorded: true });
  return claim;
}
const honest = (claim: ClaimBody) => (PLANTED.find((entry) => entry.reading === claim.proposition)?.expected ?? (claim.proposition === GOOD ? "accept" : "refuse")) === "accept";

/** Ann's reading is verified by Ben and Cat. Dan may review readings, but never saw it. */
function hub() {
  const w = team({ "p-1": ["ann"], "p-2": ["ben"], "p-3": ["cat"], "p-4": ["dan"], "p-5": ["eve"] });
  expect(loadPlanted(w.engine, fixture, w.loaded, garden).problem).toBeNull();
  const leased = w.nodes.ann.lease([READING_TASK])!;
  w.nodes.ann.call("result", { lease: leased.lease.uid, payload: { claims: [CLAIM_BODY] }, model: "scripted", model_version: "1" });
  for (let i = 0; i < 2; i++) answer(w.nodes.dan, honest);
  for (const node of [w.nodes.ben, w.nodes.cat]) for (let i = 0; i < 3; i++) answer(node, honest);
  expect(w.engine.evidence.claims(w.causeId, ["verified"]).filter((claim) => claim.body.reading).length).toBe(1);
  return w;
}
const given = (w: World, person: string) => ops(w, "planted.give").filter((event) => event.data.for_person === person && event.data.base_claim !== undefined);

test("an idle reviewer is given tests the hub made, the claim as it stands once and three false versions of it", () => {
  const w = hub();
  const spare = w.engine.checks.plantedCount(w.causeId).unused;
  const shown = Array.from({ length: 4 }, () => answer(w.nodes.dan, honest)!).map((claim) => claim.proposition);
  expect(shown.filter((text) => text === GOOD).length).toBe(1);
  expect(new Set(shown).size).toBe(4);
  expect(answer(w.nodes.dan, honest)).toBeNull();
  // None of those a person confirmed were used up, and the result tells the reviewer nothing.
  expect(w.engine.checks.plantedCount(w.causeId).unused).toBe(spare);
  expect(w.engine.checks.exam("p-4")).toEqual({ passed: false, right: 6, wrong: 0 });
  w.close();
});

test("nobody is tested on a claim they wrote or reviewed, and a newcomer earns nothing while there is nothing to review", () => {
  const w = hub();
  for (const name of ["ann", "ben", "cat", "eve"] as const) expect(answer(w.nodes[name], honest)).toBeNull();
  for (const person of ["p-1", "p-2", "p-3", "p-5"]) expect(given(w, person)).toEqual([]);
  w.close();
});

test("accepting a changed fact costs the right to review", () => {
  const w = hub();
  while (answer(w.nodes.dan, () => true));
  expect(w.engine.checks.trust("p-4").review).toMatchObject({ allowed: false, byReading: true });
  w.close();
});

test("the public claim list and the bundle's count of confirmed tests leave out what would mark a test", () => {
  const w = hub();
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, join(tmp, "before"));
  while (answer(w.nodes.dan, honest));
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, join(tmp, "after"));
  const planted = (dir: string) => (JSON.parse(readFileSync(join(tmp, dir, "manifest.json"), "utf8")) as { body: { planted: { good_given: number } } }).body.planted;
  expect(planted("before").good_given).toBeGreaterThan(0);
  expect(planted("after")).toEqual(planted("before"));
  const listed = (w.hub.claims().body.claims as { id: string }[]).map((claim) => claim.id);
  for (const claim of w.engine.evidence.claims(w.causeId, ["verified"])) expect(listed.includes(claim.uid)).toBe(!claim.body.reading);
  w.close();
});
