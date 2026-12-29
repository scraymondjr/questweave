// table_sum@1: totals recomputed from cited rows.
// Every case is judged twice, by the engine and by the standalone verifier,
// which shares no code with it.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { ROOT } from "../src/app/engine.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import { readBundleDir } from "../src/evidence/index.ts";
import {
  checkersFor, checkTableSum, type ClaimBody, claimProblem, contentId, formatHundredths, generateKeyPair, hundredths, type ManifestBody,
  objectId, RECEIPT, runChecker, seal, SNAPSHOT, sumTable, type TableAsk, tableProposition, tableRecords, verifyBundle,
} from "../src/protocol/index.ts";
import { workClaim } from "../src/node/work.ts";
import { world } from "./helpers.ts";

// Most tests here start the standalone verifier several times, and a busy machine can take seconds to start one.
setDefaultTimeout(60_000);
const tmp = mkdtempSync(join(tmpdir(), "table-"));
afterAll(() => rmSync(tmp, { recursive: true }));
const bytes = (text: string) => new TextEncoder().encode(text);
const standalone = (dir: string, hub: string) => {
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "../tools/verify-bundle.mjs"), dir, "--hub", hub]);
  return { code: run.exitCode, out: run.stdout.toString() };
};

const ASK: TableAsk = { key: "id", where: [{ column: "ref", op: "starts_with", value: "X" }], sum: ["amount"] };
const HEAD = "id,ref,name,amount\n";
const GOOD =
  HEAD +
  'a1,X-1,"Pots, Pans ""& Co""",0.10\n' + // quoted commas and doubled quotes
  "a2,Y-1,Other,1000.00\n" +
  'a3,X-2,"two\nlines",0.20\n' + // a line break inside a field
  "a4,X-3,Café,-1.05\n" + // a negative amount after a multi-byte character
  "a5,X-4,Big,90071992547409930.01\n"; // beyond what a float holds exactly

function claimOn(table: string, ask = ASK): ClaimBody {
  const text = bytes(table);
  return workClaim({ instruction: "", params: { table: ask, evidence_type: "total", class: "D" } }, contentId(text), text)!;
}
const edit = (body: ClaimBody, change: (table: NonNullable<ClaimBody["table"]>) => void): ClaimBody => {
  const copy = structuredClone(body);
  change(copy.table!);
  copy.proposition = tableProposition(copy.table!); // the lie is told consistently
  return copy;
};

/** A rogue hub's bundle: one claim, receipts saying "pass", everything correctly hashed and signed. */
function rogue(name: string, table: string, body: ClaimBody, checkers = checkersFor(body)) {
  const key = generateKeyPair();
  const id = objectId("EvidenceClaim", 1, body);
  const hash = contentId(bytes(table));
  const source = { key: "t", title: "t", url: "https://example.org", retrieved_at: "2026-01-01T00:00:00Z", raw_sha256: hash, text_sha256: hash, extraction: "as-is", normalizer: "text-v1", rights_status: "public_domain" };
  const receipts = checkers.map((checker) => ({ claim: id, checker, inputs: [hash], outcome: "pass" })).map((r) => ({ id: objectId(RECEIPT, 1, r), type: RECEIPT, v: 1, body: r }));
  const files: Record<string, string> = {
    "claims.jsonl": `${JSON.stringify({ id, type: "EvidenceClaim", v: 1, body, status: "verified", level: "total recomputed", parts: [], submitted_by: null })}\n`,
    "sources.jsonl": `${JSON.stringify({ id: objectId(SNAPSHOT, 1, source), type: SNAPSHOT, v: 1, body: source, text_file: "t.txt" })}\n`,
    "links.jsonl": "",
    "reviews.jsonl": "",
    "people.jsonl": "",
    "receipts.jsonl": receipts.map((r) => `${JSON.stringify(r)}\n`).join(""),
    "t.txt": table,
  };
  const manifest = {
    format: "commons-bundle-v3", hub: key.id, review: null,
    planted: { false_given: 0, false_caught: 0, good_given: 0, good_accepted: 0, cannot_tell: 0 }, cause: { key: "t", uid: "t", charter_hash: null, charter: "t" }, created_at: 0, checkpoint: { seq: 1, head: "" }, counts: {},
    files: Object.entries(files).map(([path, content]) => ({ path, sha256: contentId(content), bytes: Buffer.byteLength(content) })),
  } satisfies ManifestBody;
  const dir = mkdtempSync(join(tmp, `${name.replace(/\W+/g, "-")}-`));
  for (const [path, content] of Object.entries({ ...files, "manifest.json": JSON.stringify(seal(key, "CommonsManifest", 1, manifest)) })) writeFileSync(join(dir, path), content);
  return { dir, engine: verifyBundle(readBundleDir(dir), key.id), tool: standalone(dir, key.id) };
}

test("the reader handles quoted commas, doubled quotes, line breaks in fields, CRLF, a byte order mark and a missing last line break", () => {
  expect(tableRecords(bytes(GOOD)).map((r) => r.fields[2])).toEqual(["name", 'Pots, Pans "& Co"', "Other", "two\nlines", "Café", "Big"]);
  const text = '\ufeffa,b\r\n"1,5",\r\né,"x"';
  const records = tableRecords(bytes(text));
  expect(records.map((r) => r.fields)).toEqual([["a", "b"], ["1,5", ""], ["é", "x"]]);
  expect(records.map((r) => new TextDecoder().decode(bytes(text).subarray(r.start, r.end)))).toEqual(["a,b", '"1,5",', 'é,"x"']);
  for (const bad of ['a,b\n"1,2\n', 'a,b\n1"x",2\n', 'a,b\n"1"x,2\n', "a,b\n1\n", "a,b\n1,2,3\n", "a,b\n1,2\n\n"]) expect(() => tableRecords(bytes(bad))).toThrow();
});

test("amounts are exact hundredths; anything else is refused rather than guessed", () => {
  for (const [text, value] of [["0.10", 10n], ["-0.05", -5n], ["7", 700n], ["7.5", 750n], ["90071992547409930.01", 9007199254740993001n]] as const) expect(hundredths(text)).toBe(value);
  for (const text of ["", " ", "1,000.00", "$5.00", "(5.00)", "1.005", "1e3", "+1.00", "NaN", ".5", "5.", " 1.00"]) expect(hundredths(text)).toBeNull();
  expect([-5n, 0n, 5n, -105n, 123456n].map(formatHundredths)).toEqual(["-0.05", "0.00", "0.05", "-1.05", "1234.56"]);
});

test("a correct claim passes in the engine and in the standalone verifier", () => {
  const body = claimOn(GOOD);
  expect(body.table).toEqual({ key: "id", where: ASK.where, rows: ["a1", "a3", "a4", "a5"], sums: [{ column: "amount", total: "90071992547409929.26" }] });
  expect(body.proposition).toBe('Where ref starts with "X": amount sums to 90071992547409929.26 over 4 rows (id a1, a3, a4, a5).');
  expect(claimProblem(body)).toBeNull();
  const { engine, tool } = rogue("good", GOOD, body);
  expect(engine.problems).toEqual([]);
  expect(tool.out).toContain("VERIFIED");
  expect(tool.out).toContain("receipts re-run and agreeing: 3");
  expect(tool.code).toBe(0);
  // Byte offsets still agree when the table has a byte order mark, CRLF line ends and multi-byte text.
  const odd = `\ufeff${GOOD.replace('"two\nlines"', "é").replaceAll("\n", "\r\n").replace("a1,X-1", "a1,Y-9")}`;
  expect(rogue("odd", odd, claimOn(odd))).toMatchObject({ engine: { ok: true }, tool: { code: 0 } });
});

test("a wrong total, invented row, omitted row or loose wording is rejected by both, even in a signed bundle whose receipts say pass", () => {
  const body = claimOn(GOOD);
  const lies: [string, ClaimBody, string][] = [
    ["a total off by one hundredth", edit(body, (t) => (t.sums[0]!.total = "90071992547409929.27")), "amount sums to 90071992547409929.26"],
    ["the total a float would give", edit(body, (t) => (t.sums[0]!.total = (0.1 + 0.2 - 1.05 + 90071992547409930.01).toFixed(2))), "amount sums to"],
    ["an invented row", edit(body, (t) => t.rows.push("a99")), "cited row a99"],
    ["a row the filter does not select", edit(body, (t) => t.rows.splice(1, 0, "a2")), "cited row a2"],
    ["an omitted row with the true total", edit(body, (t) => t.rows.splice(2, 1)), "matching row a4 is not cited"],
    ["an omitted row with its own total", edit(body, (t) => (t.rows.splice(2, 1), (t.sums[0]!.total = "90071992547409930.31"))), "matching row a4 is not cited"],
    ["a row cited twice", edit(body, (t) => t.rows.push("a1")), "cited once each"],
    ["rows out of order", edit(body, (t) => t.rows.reverse()), "cited once each"],
    ["a column that is not there", edit(body, (t) => (t.sums[0]!.column = "cost")), "no column cost"],
    ["a proposition that says something else", { ...body, proposition: "This is suspicious." }, "standard wording"],
    ["a quote of some other row", { ...body, ...(({ start, end }) => ({ start, end, quote: "a2,Y-1,Other,1000.00" }))(tableRecords(bytes(GOOD))[2]!) }, "first cited row"],
  ];
  for (const [name, lie, why] of lies) {
    expect(`${name}: ${checkTableSum(bytes(GOOD), lie).reason}`).toContain(why);
    const { engine, tool } = rogue(name, GOOD, lie);
    expect(`${name}: ${engine.problems.join()}`).toContain("table_sum@1 re-run gives fail");
    expect(`${name}: ${tool.out}`).toContain("table_sum@1 re-run disagrees");
    expect(tool.code).toBe(1);
  }
  // Leaving the receipt out does not hide the lie.
  const { engine, tool } = rogue("no receipt", GOOD, lies[0]![1], checkersFor({ ...body, table: undefined }));
  expect(engine.problems.join()).toContain("no table_sum@1 receipt");
  expect(tool.out).toContain("no table_sum@1 receipt");
  expect(runChecker("table_sum@1", bytes(GOOD), { ...body, table: undefined })!.outcome).toBe("fail");
});

test("a table that cannot support a total gives none: missing amounts, blank or repeated keys, repeated columns, no match", () => {
  const rows = "a1,X-1,n,1.00\na2,X-2,n,2.00\n";
  const forged = claimOn(HEAD + rows);
  const cases: [string, string, string][] = [
    ["missing amount", `${HEAD}a1,X-1,n,1.00\na2,X-2,n,\n`, "a2: amount is missing"],
    ["unreadable amount", `${HEAD}a1,X-1,n,1.00\na2,X-2,n,"2,000.00"\n`, "not a plain amount"],
    ["exact duplicate row", `${HEAD}${rows}a2,X-2,n,2.00\n`, "a2 is on 2 rows"],
    ["key shared with a row outside the filter", `${HEAD}${rows}a2,Y-2,n,9.00\n`, "a2 is on 2 rows"],
    ["blank key", `${HEAD}${rows} ,X-3,n,3.00\n`, "has no id"],
    ["repeated column", `id,ref,amount,amount\na1,X-1,1.00,1.00\na2,X-2,2.00,2.00\n`, "two columns named amount"],
    ["no match", `${HEAD}a1,Y-1,n,1.00\n`, "no row of the table matches"],
    ["short row", `${HEAD}${rows}a3,X-3\n`, "not a readable table"],
    ["empty file", "", "no column id"],
  ];
  for (const [name, table, why] of cases) {
    const result = sumTable(bytes(table), ASK);
    expect(`${name}: ${result.ok ? "summed" : result.reason}`).toContain(why);
    const { engine, tool } = rogue(name, table, { ...forged, snapshot: contentId(bytes(table)) });
    expect(engine.ok).toBe(false);
    expect(tool.out).toContain("table_sum@1 re-run disagrees");
  }
  // A blank in a row the filter does not select is no obstacle.
  expect(sumTable(bytes(`${HEAD}${rows}a3,,n,\n`), ASK)).toMatchObject({ ok: true, table: { sums: [{ total: "3.00" }] } });
});

test("a malformed table field is refused before any checker runs", () => {
  const body = claimOn(GOOD);
  for (const table of [null, [], {}, { ...body.table, extra: 1 }, { ...body.table, rows: [] }, { ...body.table, where: [] }, { ...body.table, sums: [{ column: "amount", total: 3 }] }, { ...body.table, where: [{ column: "ref", op: "matches", value: "." }] }]) {
    expect(claimProblem({ ...body, table })).toContain("table");
  }
});

test("the hub refuses a total of rows other than the task asked for, however true it is", () => {
  const dir = mkdtempSync(join(tmp, "cause-"));
  writeFileSync(join(dir, "t.csv"), GOOD);
  const hash = contentId(bytes(GOOD));
  const record = { key: "t", title: "t", url: "file:t.csv", retrieved_at: "2026-01-01T00:00:00Z", raw_sha256: hash, text_sha256: hash, extraction: "as-is", normalizer: "text-v1", rights_status: "public_domain", copy_kept: "made for this test", raw_file: "t.csv", text_file: "t.csv" };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ snapshots: [record] }));
  const w = world({
    snapshots: relative(ROOT, dir),
    config: {
      ...fixture.config,
      taskTypes: ["total_rows"],
      templates: [{ key: "total", type: "total_rows", parts: ["notes/tomato"], source: "t", evidenceType: "observation", class: "D", instruction: "Total the rows.", params: { table: ASK } }],
    },
  });
  const node = w.node("a");
  node.register();
  const leased = node.lease(["total_rows"])!;
  const body = node.claimFor(leased);
  const spec = structuredClone(leased.task.spec);
  spec.params!.table!.where.push({ column: "id", op: "equals", value: body.table!.rows[0]! });
  const { id, text } = node.snapshotOf(leased);
  const narrowed = workClaim(spec, id, text)!;
  expect(checkTableSum(text, narrowed).outcome).toBe("pass");
  const reply = node.result(leased.lease.uid, { claims: [narrowed] }).body;
  expect(reply.claims).toEqual([{ ok: false, problem: "the claim does not answer the table question its task asked" }]);
  expect(w.engine.evidence.claims(w.causeId)).toEqual([]);
  w.close();
});
