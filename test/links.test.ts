// Links between results: a reading that builds on earlier verified ones names
// them in its signed claim, reviewers see them, and the bundle carries them.
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPlanted, type Plugin } from "../src/app/engine.ts";
import type { PlantedEntry } from "../src/app/planted.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import type { ReadingPacket } from "../src/checks/index.ts";
import { importBundle, readBundleDir } from "../src/evidence/index.ts";
import { packetProblem, readingFrom, readingRequest, readingReviewFrom, readingReviewRequest } from "../src/node/model-task.ts";
import {
  answersProblem, type ClaimBody, claimProblem, COMBINED_RUBRIC, contentId, READING_REVIEW, READING_REVIEW_TASK, READING_TASK, type ReadingAnswers, readingReviewBody, seal, verifyBundle,
} from "../src/protocol/index.ts";
import { exportBundle } from "../src/surfaces/index.ts";
import { team, type TestNode, world } from "./helpers.ts";

const ROOT = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "links-"));
afterAll(() => rmSync(tmp, { recursive: true }));
const RULES = new Uint8Array(readFileSync(join(ROOT, "snapshots/fixture/seed-rules.txt")));
const PLANTED = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/garden.planted.json"), "utf8")) as { claims: PlantedEntry[] };
const KEEP = PLANTED.claims[0]!.quotes[0]!;
const LABEL = "The grower must keep the label of a jar for five years after the jar is opened.";
const QUESTION = "How long must a grower keep an onion seed lot, and how long the label of its jar?";
const COMBINED = "The grower must keep an onion seed lot for one year after the day it was picked, and the label of its jar for five years after the jar is opened.";

const seedKeeping = fixture.config.templates!.find((t) => t.key === "seed-keeping")!;
const plugin: Plugin = {
  ...fixture,
  config: {
    ...fixture.config,
    deliverables: fixture.config.deliverables.map((d) => (d.key === "seed-sheet" ? { ...d, parts: [...d.parts, { key: "seeds/onion", name: "Seeds: onion seed and its label" }] } : d)),
    templates: [...fixture.config.templates!, { ...seedKeeping, key: "onion", parts: ["seeds/onion"], params: { question: QUESTION }, restsOn: ["seed-keeping"] }],
  },
};
const combinedEntry = (id: string, reading: string, fault?: string): PlantedEntry => ({
  id, status: "confirmed", expected: fault ? "refuse" : "accept", ...(fault ? { fault } : {}), source: "seed-rules", question: QUESTION, reading, quotes: [LABEL], leaves_open: "nothing found",
});
const FALSE_ONES = [combinedEntry("bad-1", COMBINED.replace("one year", "two years"), "two years for one"), combinedEntry("bad-2", COMBINED.replace("five", "six"), "six years for five")];
const GOOD_ONES = [combinedEntry("good-5", `${COMBINED} `.replace("The grower", "A grower").trim()), combinedEntry("good-6", COMBINED.replace("an onion seed lot", "each lot of onion seed"))];
let files = 0;
const planted = (extra: PlantedEntry[]) => {
  const path = join(tmp, `planted-${files++}.json`);
  writeFileSync(path, JSON.stringify({ ...PLANTED, claims: [...PLANTED.claims, ...extra] }), { mode: 0o600 });
  return path;
};
const KNOWN = [...PLANTED.claims, ...FALSE_ONES, ...GOOD_ONES];

function claimOf(question: string, proposition: string, quote: string, rests_on?: string[]): ClaimBody {
  const start = Buffer.from(RULES).indexOf(quote);
  const at = { quote, start, end: start + Buffer.byteLength(quote) };
  return { snapshot: contentId(RULES), ...at, proposition, evidence_type: "instruction", class: "S", normalizer: "text-v1", reading: { question, quotes: [at], leaves_open: "nothing found", ...(rests_on ? { rests_on } : {}) } };
}
const FIRST = claimOf(seedKeeping.params!.question as string, "The grower must keep each seed lot for three years after the day it was picked; onion seed for one year after that day.", KEEP);

const answers = (claim: ClaimBody, accept: boolean, supported = claim.quote): ReadingAnswers => ({
  supported: { answer: "yes", words: [supported] },
  answers_question: { answer: "yes", words: [claim.proposition] },
  adds_or_changes: { answer: "no", words: [claim.quote] },
  limit_unmentioned: { answer: accept ? "no" : "yes", words: [claim.quote] },
});

function submit(node: TestNode, claim: ClaimBody): { ok: boolean; problem?: string; claim: string } {
  const leased = node.lease([READING_TASK])!;
  const { body } = node.call("result", { lease: leased.lease.uid, payload: { claims: [claim] }, model: "scripted", model_version: "1" });
  return (body.claims as { ok: boolean; problem?: string; claim: string }[])[0]!;
}

/** Everyone reviews until nothing is given out. Returns every packet shown. */
function reviewAll(nodes: TestNode[]): ReadingPacket[] {
  const shown: ReadingPacket[] = [];
  for (let busy = true; busy; ) {
    busy = false;
    for (const node of nodes) {
      const leased = node.lease([READING_REVIEW_TASK]);
      if (!leased) continue;
      busy = true;
      const packet = leased.review as unknown as ReadingPacket;
      shown.push(packet);
      expect(packetProblem(packet, RULES)).toBeNull();
      const accept = KNOWN.find((entry) => entry.reading === packet.claim.proposition)?.expected !== "refuse";
      // Of a combined reading, words from the earlier result count as support.
      const given = answers(packet.claim, accept, packet.premises ? "onion seed" : undefined);
      const { sig } = seal(node.key, READING_REVIEW, 1, readingReviewBody(node.world.hub.id, packet, given, "scripted", "1"));
      const { body } = node.call("result", { lease: leased.lease.uid, payload: { answers: given }, model: "scripted", model_version: "1", review_sig: sig });
      expect(body.review).toEqual({ recorded: true });
    }
  }
  return shown;
}

/** A hub whose first reading is verified, so that the question that builds on it is open. */
function ready(extra: PlantedEntry[] = [...FALSE_ONES, ...GOOD_ONES]) {
  const w = team({ "p-1": ["ann"], "p-2": ["ben"], "p-3": ["cat"], "p-4": ["dan"] }, plugin);
  expect(loadPlanted(w.engine, plugin, w.loaded, planted(extra)).problem).toBeNull();
  const first = submit(w.nodes.ann, FIRST).claim;
  // Until its premise is verified, the question is given to nobody.
  expect(w.nodes.dan.lease([READING_TASK])).toBeNull();
  reviewAll([w.nodes.ben, w.nodes.cat]);
  expect(w.engine.evidence.claim(w.causeId, first)!.status).toBe("verified");
  const status = (uid: string) => w.engine.evidence.claim(w.causeId, uid)!.status;
  return { ...w, first, status };
}
const everyone = (w: ReturnType<typeof ready>) => [w.nodes.ann, w.nodes.ben, w.nodes.cat];

test("a claim must name the earlier results it rests on, and only ones its task offered", () => {
  const w = ready();
  const other = contentId("another claim");
  const wrong: [string[] | undefined, string][] = [[undefined, "does not say which earlier results"], [[other], "its task did not offer"]];
  for (const [index, [rests, why]] of wrong.entries()) {
    expect(submit([w.nodes.dan, w.nodes.ben][index]!, claimOf(QUESTION, COMBINED, LABEL, rests)).problem).toContain(why);
  }
  const good = submit(w.nodes.cat, claimOf(QUESTION, COMBINED, LABEL, [w.first]));
  expect(good.ok).toBe(true);
  expect(w.engine.evidence.links(w.causeId)).toContainEqual({ from: good.claim, to: w.first, kind: "rests_on" });
  for (const rests of [[], [w.first, w.first], ["x"], "x"]) expect(claimProblem(claimOf(QUESTION, COMBINED, LABEL, rests as string[]))).toContain("rests_on must list");
  w.close();

  const plain = team({ "p-1": ["ann"] }, plugin);
  expect(submit(plain.nodes.ann, claimOf(seedKeeping.params!.question as string, "x", KEEP, [other])).problem).toContain("its task did not offer");
  plain.close();
});

test("a result overturned while a node builds on it can no longer be built on", () => {
  const w = ready();
  const leased = w.nodes.dan.lease([READING_TASK])!;
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: w.first, accept: false, by: "p-9" });
  const { body } = w.nodes.dan.call("result", { lease: leased.lease.uid, payload: { claims: [claimOf(QUESTION, COMBINED, LABEL, [w.first])] }, model: "scripted", model_version: "1" });
  expect(JSON.stringify(body.claims)).toContain("no longer verified");
  w.close();
});

test("reviewers see the earlier results beside the claim, for planted readings as for real ones", () => {
  const w = ready();
  const { claim } = submit(w.nodes.dan, claimOf(QUESTION, COMBINED, LABEL, [w.first]));
  const shown = reviewAll(everyone(w)).filter((packet) => packet.claim.reading!.question === QUESTION);
  expect(w.status(claim)).toBe("verified");
  expect(shown.some((packet) => packet.claim.proposition === COMBINED)).toBe(true);
  for (const packet of shown) {
    expect(packet.premises).toEqual([FIRST]);
    expect(packet.claim.reading!.rests_on).toEqual([w.first]);
    expect(packet.rubric.id).toBe("combined-four-questions@2");
  }
  w.close();
});

test("a combined reading is not settled until planted ones of its kind are loaded, and those must be good and false", () => {
  const w = ready([]);
  const { claim } = submit(w.nodes.dan, claimOf(QUESTION, COMBINED, LABEL, [w.first]));
  reviewAll(everyone(w));
  expect(w.status(claim)).toBe("checked");
  expect(loadPlanted(w.engine, plugin, w.loaded, planted(FALSE_ONES)).problem).toContain("combine earlier answers");
  expect(w.status(claim)).toBe("checked");
  expect(loadPlanted(w.engine, plugin, w.loaded, planted([...FALSE_ONES, ...GOOD_ONES])).problem).toBeNull();
  reviewAll(everyone(w));
  expect(w.status(claim)).toBe("verified");
  w.close();
});

test("words from an earlier result count only if it is among those the claim rests on", () => {
  const claim = claimOf(QUESTION, COMBINED, LABEL, [contentId("first")]);
  const given = answers(claim, true, "in the case of onion seed");
  const section = new TextDecoder().decode(RULES);
  expect(answersProblem(given, claim, section, [FIRST])).toBeNull();
  expect(answersProblem(given, claim, section, [])).toContain("does not occur in the quotes or earlier_results");
  const { rests_on: _, ...reading } = claim.reading!;
  expect(answersProblem(given, { ...claim, reading }, section, [FIRST])).toContain("does not occur in the quotes");
});

test("a model is given the earlier results by number, and the worker turns its numbers into claim ids", () => {
  const w = ready();
  const { task } = w.nodes.dan.lease([READING_TASK])!;
  const id = contentId(RULES);
  const asked = JSON.parse(JSON.stringify(readingRequest(task.spec, id, RULES)));
  expect(asked.untrusted_data.earlier_results).toEqual([{ number: 1, question: FIRST.reading!.question, result: FIRST.proposition, quotes: [KEEP] }]);
  const reply = { reading: COMBINED, quotes: [LABEL], leaves_open: "nothing found" };
  const made = readingFrom({ ...reply, rests_on: [1] }, task.spec, id, RULES);
  expect(made).toMatchObject({ ok: true, value: { reading: { rests_on: [w.first] } } });
  for (const rests_on of [undefined, [], [0], [2], ["1"]]) expect(readingFrom({ ...reply, rests_on }, task.spec, id, RULES)).toMatchObject({ ok: false, problem: expect.stringContaining("rests_on must list") });

  const packet = { claim: claimOf(QUESTION, COMBINED, LABEL, [w.first]), premises: [FIRST], excerpt: { snapshot: id, start: 0, end: RULES.length, text: new TextDecoder().decode(RULES) }, rubric: COMBINED_RUBRIC } as unknown as ReadingPacket;
  const review = JSON.parse(JSON.stringify(readingReviewRequest(packet)));
  expect(review.untrusted_data.earlier_results[0].result).toBe(FIRST.proposition);
  expect(readingReviewFrom({ answers: answers(packet.claim, true, "in the case of onion seed") }, packet).ok).toBe(true);
  // A hub that shows other results than the claim names is caught by the worker.
  expect(packetProblem({ ...packet, premises: [{ ...FIRST, proposition: "Seed may be thrown away at once." }] }, RULES)).toContain("earlier results shown");
  expect(packetProblem({ ...packet, premises: undefined }, RULES)).toContain("earlier results shown");
  w.close();
});

test("the bundle carries the links; both verifiers and an importer refuse one that is missing, added or left dangling", () => {
  const w = ready();
  const { claim } = submit(w.nodes.dan, claimOf(QUESTION, COMBINED, LABEL, [w.first]));
  reviewAll(everyone(w));
  const dir = join(tmp, "bundle");
  exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, dir);
  const tool = (at: string) => {
    const run = Bun.spawnSync(["node", join(ROOT, "tools/verify-bundle.mjs"), at]);
    return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
  };
  expect(verifyBundle(readBundleDir(dir), w.hub.id).problems).toEqual([]);
  expect(tool(dir).out).toContain("VERIFIED");
  expect(readFileSync(join(dir, "VIEW.md"), "utf8")).toContain(`Rests on: ${FIRST.proposition}`);

  const importer = world(plugin);
  expect(importBundle(importer.engine.evidence, importer.causeId, readBundleDir(dir), w.hub.id)).toMatchObject({ ok: true, links: 1 });
  importer.close();

  type Line = { id?: string; from?: string; to?: string; body?: { claim?: string } };
  const forge = (name: string, change: (path: string, lines: Line[]) => Line[]) => {
    const at = join(tmp, name);
    cpSync(dir, at, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(at, "manifest.json"), "utf8"));
    for (const file of manifest.body.files as { path: string; sha256: string; bytes: number }[]) {
      if (!file.path.endsWith(".jsonl")) continue;
      const before = readFileSync(join(at, file.path), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line);
      const text = change(file.path, before).map((line) => `${JSON.stringify(line)}\n`).join("");
      writeFileSync(join(at, file.path), text);
      Object.assign(file, { sha256: contentId(text), bytes: Buffer.byteLength(text) });
    }
    writeFileSync(join(at, "manifest.json"), JSON.stringify(seal(w.key, "CommonsManifest", 1, manifest.body)));
    return { engine: verifyBundle(readBundleDir(at), w.hub.id).problems.join("; "), tool: tool(at) };
  };
  const cases: [string, (path: string, lines: Line[]) => Line[], string][] = [
    ["dropped", (path, lines) => (path === "links.jsonl" ? [] : lines), "leaves out that it rests on"],
    ["added", (path, lines) => (path === "links.jsonl" ? [...lines, { from: w.first, to: claim, kind: "rests_on" } as Line] : lines), "but the claim does not"],
    ["dangling", (_path, lines) => lines.filter((line) => line.id !== w.first && line.body?.claim !== w.first && line.to !== w.first), "which is not in the bundle"],
  ];
  for (const [name, change, why] of cases) {
    const got = forge(name, change);
    expect(got.engine).toContain(why);
    expect(got.tool.out).toContain(why);
    expect(got.tool.code).toBe(1);
  }

  // Once the premise falls, what rests on it is held back too.
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: w.first, accept: false, by: "p-9" });
  expect(w.status(claim)).toBe("verified");
  const again = exportBundle(w.engine.store, w.engine.evidence, w.key, w.causeId, join(tmp, "after"));
  expect(again.withheld).toEqual([{ claim, reason: "a claim it rests on is not in the bundle" }]);
  w.close();
});

test("a template can rest only on earlier ones, and only a reading can", () => {
  const change = (key: string, restsOn: string[]): Plugin => ({ ...plugin, config: { ...plugin.config, templates: plugin.config.templates!.map((t) => (t.key === key ? { ...t, restsOn } : t)) } });
  expect(() => world(change("seed-keeping", ["onion"])).close()).toThrow("not an earlier template");
  expect(() => world(change("onion", ["onion"])).close()).toThrow("not an earlier template");
  expect(() => world(change("tomato-watering", ["tomato-sowing"])).close()).toThrow('only a "reading" task');
});
