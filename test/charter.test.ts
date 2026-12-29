// L1 and L6: loading causes from plug-ins, the no-deliverable refusal, and what
// the two shipped causes declare.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../src/app/engine.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { type CauseConfig, charterRefusal, QueueError } from "../src/charter/index.ts";
import { readManifest } from "../src/evidence/index.ts";
import { CHARTER, objectId } from "../src/protocol/index.ts";
import { findQuote } from "../src/node/work.ts";
import { ops, world } from "./helpers.ts";

const rows = <T>(w: ReturnType<typeof world>, sql: string) => w.engine.store.db.query<T, []>(sql).all();

test("the KYC cause loads with the report and evidence-base deliverables, and no bill", () => {
  const w = world(kyc);
  expect(w.loaded.cause.created).toBe(true);
  expect(w.loaded.cause.charterHash).toBe(objectId(CHARTER, 1, kyc.config));
  expect(rows(w, "SELECT key, kind, priority FROM deliverables ORDER BY id")).toEqual([
    { key: "evidence-base", kind: "evidence", priority: 2 },
    { key: "rights-report", kind: "report", priority: 1 },
  ]);
  expect(kyc.config.deliverables.some((d) => /bill/i.test(d.kind + d.key))).toBe(false);
  expect(kyc.config.taskTypes).not.toContain("draft_clause");
});

test("the KYC cause has the Rule Map parts and the chapter's parts, with its questions as open parts", () => {
  const w = world(kyc);
  const parts = rows<{ key: string; status: string; is_exploration: number }>(w, "SELECT key, status, is_exploration FROM parts ORDER BY id");
  expect(parts.map((part) => part.key)).toEqual([
    "rule-map/31-cfr-1020.220/verbatim-text",
    "rule-map/31-cfr-1020.220/authorising-statute",
    "rule-map/31-cfr-1020.220/who-must-comply",
    "rule-map/31-cfr-1020.220/data-collected",
    "rule-map/31-cfr-1020.220/retention",
    "reading/31-cfr-1020.220/who",
    "reading/31-cfr-1020.220/collected",
    "reading/31-cfr-1020.220/retention",
    "reading/31-cfr-1020.220/authority",
    "reading/31-cfr-1020.220/in-general",
    "reading/31-cfr-1020.220/lifecycle",
    "starting-leads",
    "open-questions",
    "chapter-1/rule-text",
    "chapter-1/statute",
    "chapter-1/question-state-action",
    "chapter-1/question-government-access",
    "chapter-1/coverage-record",
  ]);
  expect(parts.every((part) => part.status === "open")).toBe(true);
  expect(parts.filter((part) => part.key.includes("question")).every((part) => part.is_exploration === 1)).toBe(true);
  // One task per Rule Map row and one per reading question was planned, each naming its part and carrying its instruction.
  const tasks = rows<{ type: string; spec: string; state: string }>(w, "SELECT type, spec, state FROM tasks ORDER BY id");
  expect(tasks.map((task) => task.type)).toEqual(["map_rule", "map_rule", "describe_effect", "describe_effect", "describe_effect", ...Array(5).fill("reading")]);
  const questions = tasks.flatMap((task) => (task.type === "reading" ? [JSON.parse(task.spec).params.question as string] : []));
  expect(new Set(questions).size).toBe(5);
  // They ask what a text says, never whether a rule is lawful or good.
  for (const question of questions) expect(question).not.toMatch(/lawful|legal|constitution|valid|effective|should|right to/i);
  expect(tasks.every((task) => task.state === "open" && JSON.parse(task.spec).instruction.length > 20)).toBe(true);
  expect(rows(w, "SELECT 1 FROM tasks t WHERE NOT EXISTS (SELECT 1 FROM task_parts tp WHERE tp.task_id = t.id)")).toEqual([]);
});

test("a charter with no deliverable is refused, and the refusal is in the event log", () => {
  const w = world(fixture, { load: false });
  const before = w.engine.store.events().length;
  for (const deliverables of [[], undefined as unknown as []]) {
    let error: unknown;
    try {
      w.engine.charter.load({ ...kyc.config, deliverables });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(QueueError);
    expect((error as QueueError).code).toBe("no_deliverable");
  }
  expect(rows(w, "SELECT * FROM causes")).toEqual([]);
  const refusals = ops(w, "charter.refuse");
  expect(w.engine.store.events().length).toBe(before + 2);
  expect(refusals[0]).toMatchObject({ object: "charter:kyc-privacy-us-federal", actor: "owner", cause: null });
  expect(refusals[0]!.data).toMatchObject({ reason: "no_deliverable", detail: "a charter must name at least one deliverable" });
  expect(w.engine.store.verifyChain().ok).toBe(true);
});

test("other malformed charters are refused and logged too, and leave nothing behind", () => {
  const w = world(fixture, { load: false });
  const base = fixture.config;
  const d = base.deliverables[0]!;
  const bad: [string, CauseConfig][] = [
    ["has no parts", { ...base, deliverables: [{ ...d, parts: [] }] }],
    ["charter must be", { ...base, charter: " " }],
    ["used twice", { ...base, deliverables: [d, d] }],
    ["not an earlier deliverable", { ...base, deliverables: [{ ...d, dependsOn: "later" }] }],
    ["task type nope is not configured", { ...base, templates: [{ ...base.templates![0]!, type: "nope" }] }],
    ["no part missing", { ...base, templates: [{ ...base.templates![0]!, parts: ["missing"] }] }],
    ["names no part", { ...base, templates: [{ ...base.templates![0]!, parts: [] }] }],
    ["evidence type guess is not configured", { ...base, templates: [{ ...base.templates![0]!, evidenceType: "guess" }] }],
    ["need a rubric", { ...base, rubric: undefined }],
    ["no canonical JSON form", { ...base, extra: { when: new Date(0) } }],
  ];
  for (const [message, config] of bad) expect(() => w.engine.charter.load(config)).toThrow(message);
  expect(ops(w, "charter.refuse")).toHaveLength(bad.length);
  expect(rows(w, "SELECT * FROM causes")).toEqual([]);
  expect(rows(w, "SELECT * FROM deliverables")).toEqual([]);
  expect(charterRefusal(base)).toBeNull();
});

test("the fixture cause loads through the same loader with its own deliverables, parts, types and labels", () => {
  const w = world(fixture);
  expect(rows(w, "SELECT key, kind FROM deliverables ORDER BY id")).toEqual([
    { key: "guide", kind: "guide" },
    { key: "notes-base", kind: "notes" },
    { key: "seed-sheet", kind: "guide" },
  ]);
  expect(rows<{ n: number }>(w, "SELECT count(*) AS n FROM deliverables WHERE depends_on IS NOT NULL")[0]!.n).toBe(1);
  expect(rows<{ key: string }>(w, "SELECT key FROM parts ORDER BY id").map((part) => part.key)).toEqual([
    "tomato/sowing", "tomato/watering", "notes/tomato", "notes/elsewhere", "seeds/keeping",
  ]);
  const stored = w.engine.charter.config(w.causeId)!;
  expect(stored.labels).toEqual({ evidence_type: ["instruction", "observation"], season: ["spring", "summer", "autumn", "winter"] });
  expect(stored.taskTypes).toEqual(["note_fact", "reading"]);
  // The two causes share no label and no task type: neither leaked into the other or into the core.
  expect(stored.labels.evidence_type!.some((label) => kyc.config.labels.evidence_type!.includes(label))).toBe(false);
});

test("loading the same charter twice returns the same cause; a changed charter under the same key is refused", () => {
  const w = world(fixture);
  const again = w.engine.charter.load(fixture.config);
  expect(again).toMatchObject({ causeId: w.causeId, created: false, charterHash: w.loaded.cause.charterHash });
  expect(again.parts).toEqual(w.loaded.cause.parts);
  expect(() => w.engine.charter.load({ ...fixture.config, charter: "Something else" })).toThrow("different charter");
  expect(rows(w, "SELECT id FROM causes")).toHaveLength(1);
});

test("both causes can live in one database without sharing parts", () => {
  const w = world(fixture);
  const second = w.engine.charter.load(kyc.config);
  expect(second.causeId).not.toBe(w.causeId);
  const foreignPart = Object.values(second.parts)[0]!;
  expect(() => w.engine.queue.createTask({ causeId: w.causeId, type: "note_fact", partIds: [foreignPart] })).toThrow("no part");
});

test("KYC leads are unranked starting leads, the chapter questions are open, and nothing is assessed", () => {
  const extra = kyc.config.extra as {
    leads: Record<string, unknown>[];
    leads_note: string;
    open_questions: { status: string; question: string; starting_leads: string[] }[];
  };
  expect(extra.leads).toHaveLength(8);
  for (const lead of extra.leads) expect(Object.keys(lead).sort()).toEqual(["name", "source", "url"]);
  expect(extra.leads_note).toContain("Unranked starting leads");
  expect(extra.leads_note).toContain("not an assessment of the law");
  expect(extra.open_questions.map((q) => q.status)).toEqual(["open", "open"]);
  // No field anywhere in the config assigns a judgment: the scales exist only as label sets.
  const scaleValues = [...kyc.config.labels.legal_status!, ...kyc.config.labels.merits_strength!];
  const { labels: _labels, ...rest } = kyc.config;
  const text = JSON.stringify(rest);
  for (const value of scaleValues) expect(text.includes(`"${value}"`)).toBe(false);
  for (const key of ["rank", "score", "verdict", "assessment", "strength", "outcome", "winner"]) {
    expect(new RegExp(`"${key}[a-z_]*":`, "i").test(JSON.stringify(kyc.config))).toBe(false);
  }
  // Every lead and every template source is a pinned snapshot.
  const pinned = readManifest(join(ROOT, kyc.snapshots)).snapshots.map((record) => record.key);
  expect(extra.leads.map((lead) => lead.source).sort()).toEqual([...pinned].sort());
  for (const question of extra.open_questions) for (const lead of question.starting_leads) expect(pinned).toContain(lead);
});

test("every configured search anchor occurs in its pinned snapshot; decoy terms occur in none", () => {
  for (const plugin of [kyc, fixture]) {
    const dir = join(ROOT, plugin.snapshots);
    const texts = new Map(readManifest(dir).snapshots.map((record) => [record.key, new Uint8Array(readFileSync(join(dir, record.text_file)))]));
    for (const template of (plugin.config.templates ?? []).filter((t) => t.type !== "reading")) {
      const found = findQuote(texts.get(template.source)!, String(template.params!.anchor));
      expect(found).not.toBeNull();
      expect(found!.quote.toLowerCase()).toContain(String(template.params!.anchor).toLowerCase());
    }
    for (const decoy of plugin.config.review!.decoys) {
      for (const text of texts.values()) expect(findQuote(text, decoy)).toBeNull();
    }
  }
});
