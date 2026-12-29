#!/usr/bin/env node
// Standalone checker for a commons bundle (commons-bundle-v3).
//
//   node tools/verify-bundle.mjs <bundle folder> [--hub ed25519:<key you expect>] [--texts <folder>]
//   bun  tools/verify-bundle.mjs <bundle folder> [--hub ed25519:<key you expect>] [--texts <folder>]
//
// Most sources are linked to and not in the bundle. Quotes from them are checked
// only if --texts names a folder that holds their texts, each as <sha256 in hex>.txt;
// in the hub's repository "bun run fetch:originals" fills one. Without it the last
// lines say how many claims were not checked against their source.
//
// This file imports nothing from the engine: only Node built-ins. It is written
// from the bundle's own README.md, to show the format can be checked with the
// engine deleted. Copy it anywhere and run it. Exit code 0 means every hash,
// every signature and every re-run check receipt agree, and that every claim which
// needs review has enough signed reviews from people the hub states are different.
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const [expectHub, textsDir] = [option("--hub"), option("--texts")];
if (!dir || rest.length % 2 !== 0 || rest.some((word, i) => i % 2 === 0 && word !== "--hub" && word !== "--texts")) {
  console.error("usage: verify-bundle.mjs <bundle folder> [--hub ed25519:<key>] [--texts <folder>]");
  process.exit(2);
}

// Canonical JSON: keys sorted by UTF-16 code unit, no white space, JSON.stringify scalars.
function canonical(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("number is not finite");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object") throw new Error(`${typeof value} has no JSON form`);
  return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}
const sha256 = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
const objectId = (type, v, body) => sha256(canonical({ type, v, body }));
// text-v1: NFC, runs of white space become one space, ends trimmed.
const normalize = (text) => text.normalize("NFC").replace(/[\s\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]+/g, " ").trim();

function verifySignature(signer, text, sig) {
  if (typeof signer !== "string" || !/^ed25519:[A-Za-z0-9_-]{43}$/.test(signer) || typeof sig !== "string") return false;
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: signer.slice(8) }, format: "jwk" });
    return verify(null, Buffer.from(text, "utf8"), key, Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}

function checkSnapshotHash(text, claim) {
  return text && sha256(text) === claim.snapshot ? "pass" : "fail";
}
function checkQuoteOffset(text, claim) {
  const { start, end } = claim;
  if (!text || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) return "fail";
  let slice;
  try {
    slice = new TextDecoder("utf-8", { fatal: true }).decode(text.subarray(start, end));
  } catch {
    return "fail";
  }
  if (end < text.length && (text[end] & 0xc0) === 0x80) return "fail";
  if (slice !== slice.trim()) return "fail";
  const quote = normalize(String(claim.quote));
  return quote !== "" && normalize(slice) === quote ? "pass" : "fail";
}

// Comma-separated table (RFC 4180): fields per record, with the record's byte offsets.
const tables = new Map();
function readTable(bytes) {
  if (tables.has(bytes)) return tables.get(bytes);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const token = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  const records = [];
  let bytesBefore = text.startsWith("\ufeff") ? 3 : 0;
  token.lastIndex = bytesBefore ? 1 : 0;
  while (token.lastIndex < text.length) {
    const from = token.lastIndex;
    const fields = [];
    let match;
    do {
      match = token.exec(text);
      if (!match) throw new Error("malformed table");
      fields.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    } while (match[3] === ",");
    const size = Buffer.byteLength(text.slice(from, token.lastIndex), "utf8");
    records.push({ fields, start: bytesBefore, end: bytesBefore + size - match[3].length });
    bytesBefore += size;
  }
  if (records.length === 0 || records.some((record) => record.fields.length !== records[0].fields.length)) throw new Error("malformed table");
  tables.set(bytes, records);
  return records;
}
/** Exact decimal sum in whole hundredths. */
function exactSum(cells) {
  let sum = 0n;
  for (const cell of cells) {
    if (!/^-?[0-9]+(\.[0-9]{1,2})?$/.test(cell)) throw new Error("not a plain amount");
    const [whole, part = ""] = cell.split(".");
    sum += BigInt(whole + part.padEnd(2, "0"));
  }
  const digits = String(sum < 0n ? -sum : sum).padStart(3, "0");
  return `${sum < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
function checkTableSum(text, claim) {
  try {
    const { key, where, rows, sums } = claim.table;
    const [header, ...records] = readTable(text);
    const cell = (record, name) => {
      const at = header.fields.indexOf(name);
      if (at < 0 || at !== header.fields.lastIndexOf(name)) throw new Error("no such column");
      return record.fields[at];
    };
    const tests = { equals: (value, wanted) => value === wanted, starts_with: (value, wanted) => value.startsWith(wanted) };
    const hits = records.filter((record) => where.every((test) => tests[test.op](cell(record, test.column), test.value)));
    const cited = hits.map((record) => cell(record, key));
    const right =
      where.length > 0 && sums.length > 0 && hits.length > 0 &&
      cited.every((id) => id.trim() !== "" && records.filter((record) => cell(record, key) === id).length === 1) &&
      canonical(cited) === canonical(rows) &&
      sums.every((sum) => exactSum(hits.map((record) => cell(record, sum.column))) === sum.total) &&
      claim.start === hits[0].start && claim.end === hits[0].end;
    const filter = where.map((test) => `${test.column} ${test.op === "equals" ? "equals" : "starts with"} ${JSON.stringify(test.value)}`).join(" and ");
    const totals = sums.map((sum) => `${sum.column} sums to ${sum.total}`).join(" and ");
    const wording = `Where ${filter}: ${totals} over ${rows.length} ${rows.length === 1 ? "row" : "rows"} (${key} ${rows.join(", ")}).`;
    return right && claim.proposition === wording ? "pass" : "fail";
  } catch {
    return "fail";
  }
}

// Readings: claims that state what a passage says, and their four-question reviews.
const sameKeys = (value, keys) => typeof value === "object" && value !== null && Object.keys(value).sort().join() === [...keys].sort().join();
const isText = (value) => typeof value === "string" && value.trim() !== "";
function readingProblem(claim) {
  const { rests_on: restsOn, ...reading } = claim.reading;
  if (restsOn !== undefined && !(Array.isArray(restsOn) && restsOn.length > 0 && restsOn.length <= 10 && restsOn.every((id) => /^sha256:[0-9a-f]{64}$/.test(id)) && new Set(restsOn).size === restsOn.length)) return "rests_on must list 1 to 10 different claim ids";
  if (!sameKeys(reading, ["question", "quotes", "leaves_open"]) || !isText(reading.question) || !isText(reading.leaves_open) || !isText(claim.proposition)) return "is not a well-formed reading";
  if (claim.class !== "S" || claim.terms !== undefined || claim.table !== undefined) return "a reading must be class S, with no terms or table";
  const { quotes } = reading;
  if (!Array.isArray(quotes) || quotes.length === 0 || !quotes.every((quote) => sameKeys(quote, ["quote", "start", "end"]) && typeof quote.quote === "string")) return "a reading needs quotes";
  if (["quote", "start", "end"].some((key) => quotes[0][key] !== claim[key])) return "the claim's own quote is not the reading's first";
  return null;
}
const checkReadingQuotes = (text, claim) => (claim.reading.quotes.every((quote) => checkQuoteOffset(text, quote) === "pass") ? "pass" : "fail");

/** From the section start before the first quote to the one after the last; else 4000 bytes each side, to whole lines. */
function sectionAround(text, starts, quotes) {
  const from = Math.min(...quotes.map((quote) => quote.start));
  const to = Math.max(...quotes.map((quote) => quote.end));
  const buffer = Buffer.from(text.buffer, text.byteOffset, text.byteLength);
  const heads = [];
  for (let at = 0; at < buffer.length; ) {
    if ((starts ?? []).some((start) => buffer.subarray(at, at + Buffer.byteLength(start)).equals(Buffer.from(start)))) heads.push(at);
    const newline = buffer.indexOf(10, at);
    at = newline < 0 ? buffer.length : newline + 1;
  }
  const head = heads.filter((at) => at <= from).at(-1);
  if (head !== undefined) return { start: head, end: heads.find((at) => at >= to) ?? buffer.length };
  let start = Math.max(0, from - 4000);
  while (start > 0 && buffer[start - 1] !== 10) start--;
  let end = Math.min(buffer.length, to + 4000);
  while (end < buffer.length && buffer[end] !== 10) end++;
  return { start, end };
}
// For each question: the answer that accepts, and where the words behind a yes or a no must come from.
const FOUR_QUESTIONS = {
  supported: { good: "yes", yes: ["quotes"], no: ["reading"] },
  answers_question: { good: "yes", yes: ["reading"], no: ["reading"] },
  adds_or_changes: { good: "no", yes: ["reading", "quotes"], no: ["quotes"] },
  limit_unmentioned: { good: "no", yes: ["section"], no: ["section"] },
};
// A reading that rests on earlier claims may take words from those too.
const COMBINED_QUESTIONS = {
  supported: { good: "yes", yes: ["quotes", "earlier_results"], no: ["reading"] },
  answers_question: FOUR_QUESTIONS.answers_question,
  adds_or_changes: { good: "no", yes: ["reading", "quotes", "earlier_results"], no: ["quotes", "earlier_results"] },
  limit_unmentioned: { good: "no", yes: ["section", "earlier_results"], no: ["section", "earlier_results"] },
};
/** "accept", "refuse" or "cannot_tell" from a review of a reading; throws, saying why, if it does not hold. */
function readingOutcome(review, claim, text, starts) {
  const { answers, section } = review;
  const { quotes } = claim.reading;
  if (!Number.isInteger(section?.start) || !Number.isInteger(section.end) || quotes.some((quote) => quote.start < section.start || quote.end > section.end)) throw new Error("it names no section that holds the quotes");
  if (text) {
    const right = sectionAround(text, starts, quotes);
    if (section.start !== right.start || section.end !== right.end) throw new Error("the reviewer was not shown the section the source's rule gives");
  }
  const places = {
    reading: [claim.proposition],
    quotes: quotes.map((quote) => quote.quote),
    section: text ? [new TextDecoder().decode(text.subarray(section.start, section.end))] : null,
    earlier_results: (claim.reading.rests_on ?? []).flatMap((id) => byId.get(id)?.body ?? []).flatMap((body) => [body.proposition, ...(body.reading?.quotes ?? [body]).map((quote) => quote.quote)]),
  };
  if (!sameKeys(answers, Object.keys(FOUR_QUESTIONS))) throw new Error("it does not answer exactly the four questions");
  let outcome = "accept";
  for (const [key, question] of Object.entries(claim.reading.rests_on ? COMBINED_QUESTIONS : FOUR_QUESTIONS)) {
    if (!sameKeys(answers[key], ["answer", "words"]) || !Array.isArray(answers[key].words)) throw new Error(`${key} needs exactly answer and words`);
    const { answer, words } = answers[key];
    if (answer === "cannot_tell") {
      if (words.length > 0) throw new Error(`${key}: cannot_tell is given without words`);
      if (outcome === "accept") outcome = "cannot_tell";
      continue;
    }
    if (answer !== "yes" && answer !== "no") throw new Error(`${key}: the answer must be yes, no or cannot_tell`);
    if (words.length === 0 || words.length > 5) throw new Error(`${key}: no words given for the answer, or more than 5`);
    for (const word of words) {
      if (typeof word !== "string" || normalize(word) === "") throw new Error(`${key}: words must be non-empty text`);
      const from = question[answer];
      if (from.every((place) => places[place]) && !from.some((place) => places[place].some((part) => normalize(part).includes(normalize(word))))) throw new Error(`${key}: ${JSON.stringify(word)} does not occur in the ${from.join(" or ")}`);
    }
    if (answer !== question.good) outcome = "refuse";
  }
  return outcome;
}

const CHECKERS = { "snapshot_hash@1": checkSnapshotHash, "quote_offset_match@1": checkQuoteOffset, "table_sum@1": checkTableSum, "reading_quotes@1": checkReadingQuotes };

function readAll(folder, prefix = "", out = new Map()) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) readAll(join(folder, entry.name), `${prefix}${entry.name}/`, out);
    else out.set(prefix + entry.name, new Uint8Array(readFileSync(join(folder, entry.name))));
  }
  return out;
}
const lines = (bytes) => new TextDecoder().decode(bytes).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));

const problems = [];
const files = readAll(dir);
let manifest;
try {
  manifest = JSON.parse(new TextDecoder().decode(files.get("manifest.json")));
} catch {
  console.log("REFUSED: manifest.json is missing or not JSON");
  process.exit(1);
}
const { type, v, body, signer, sig } = manifest;
if (!verifySignature(signer, canonical({ type, v, body }), sig)) problems.push("manifest: signature does not verify");
if (type !== "CommonsManifest" || body?.format !== "commons-bundle-v3") {
  console.log(`REFUSED: the manifest's format is ${body?.format}; this tool reads only commons-bundle-v3`);
  process.exit(1);
}
if (body?.hub !== signer) problems.push("manifest: signed by a key other than the hub it names");
if (expectHub && signer !== expectHub) problems.push(`manifest: signed by ${signer}, expected ${expectHub}`);

const listed = new Set();
for (const entry of body?.files ?? []) {
  listed.add(entry.path);
  const bytes = files.get(entry.path);
  if (!bytes) problems.push(`${entry.path}: listed in the manifest but missing`);
  else if (sha256(bytes) !== entry.sha256) problems.push(`${entry.path}: content does not match the manifest hash`);
}
for (const path of files.keys()) if (path !== "manifest.json" && !listed.has(path)) problems.push(`${path}: not listed in the manifest`);

let claims = [], sources = [], receipts = [], links = [], reviews = [], people = [];
try {
  claims = lines(files.get("claims.jsonl"));
  sources = lines(files.get("sources.jsonl"));
  receipts = lines(files.get("receipts.jsonl"));
  links = lines(files.get("links.jsonl"));
  reviews = lines(files.get("reviews.jsonl"));
  people = lines(files.get("people.jsonl"));
} catch {
  problems.push("a JSONL file is missing or has a line that is not JSON");
}

const texts = new Map();
for (const source of sources) {
  if (objectId("SourceSnapshot", source.v, source.body) !== source.id) problems.push(`source ${source.id}: id does not match its content`);
  const { section_starts: starts } = source.body;
  if (starts !== undefined && !(Array.isArray(starts) && starts.every((start) => typeof start === "string" && start !== ""))) {
    problems.push(`source ${source.body.key}: section_starts must be a list of non-empty text`);
    delete source.body.section_starts;
  }
  if (source.text_file === null) {
    const path = textsDir && join(textsDir, `${String(source.body.text_sha256).replace(/^sha256:/, "").replace(/[^0-9a-f]/g, "")}.txt`);
    if (path && existsSync(path)) {
      const held = new Uint8Array(readFileSync(path));
      if (sha256(held) === source.body.text_sha256) texts.set(source.body.text_sha256, held);
      else console.log(`${path}: is not the text its name says, so it was not used`);
    }
    continue;
  }
  const bytes = files.get(source.text_file);
  if (!bytes || sha256(bytes) !== source.body.text_sha256) problems.push(`source ${source.body.key}: text is missing or does not match text_sha256`);
  else texts.set(source.body.text_sha256, bytes);
}
const byId = new Map();
const sourceOf = (claim) => sources.find((source) => source.body.text_sha256 === claim.body.snapshot).body;
const levelOf = (claim) => (claim.reading ? "reading reviewed" : claim.table ? "total recomputed" : "quote checked");
for (const claim of claims) {
  if (objectId("EvidenceClaim", claim.v, claim.body) !== claim.id) problems.push(`claim ${claim.id}: id does not match its content`);
  else if (!sources.some((source) => source.body.text_sha256 === claim.body.snapshot)) problems.push(`claim ${claim.id}: its snapshot is not in sources.jsonl`);
  else if (sourceOf(claim).not_safe_to_quote) problems.push(`claim ${claim.id}: it quotes a source marked not safe to quote`);
  else if (claim.body.reading !== undefined && readingProblem(claim.body)) problems.push(`claim ${claim.id}: ${readingProblem(claim.body)}`);
  else if (![levelOf(claim.body), "human confirmed"].includes(claim.level)) problems.push(`claim ${claim.id}: its level cannot be "${claim.level}"`);
  else byId.set(claim.id, claim);
}
let rerun = 0;
const unavailable = new Set();
const receipted = new Map();
for (const receipt of receipts) {
  if (objectId("CheckReceipt", receipt.v, receipt.body) !== receipt.id) {
    problems.push(`receipt ${receipt.id}: id does not match its content`);
    continue;
  }
  const claim = byId.get(receipt.body.claim);
  if (!claim) {
    problems.push(`receipt ${receipt.id}: names a claim that is not in the bundle`);
    continue;
  }
  receipted.set(claim.id, [...(receipted.get(claim.id) ?? []), receipt.body.checker]);
  if (receipt.body.outcome !== "pass") problems.push(`receipt ${receipt.id}: a published claim has a failing receipt`);
  const text = texts.get(claim.body.snapshot);
  const checker = CHECKERS[receipt.body.checker];
  if (!checker) problems.push(`receipt ${receipt.id}: unknown checker ${receipt.body.checker}`);
  else if (!text) unavailable.add(claim.id);
  else if (checker(text, claim.body) !== receipt.body.outcome) problems.push(`receipt ${receipt.id}: ${receipt.body.checker} re-run disagrees with the receipt`);
  else rerun++;
}
for (const [id, claim] of byId) {
  if (!receipted.has(id)) problems.push(`claim ${id}: no check receipt`);
  else {
    const needed = ["snapshot_hash@1", "quote_offset_match@1", ...(claim.body.table === undefined ? [] : ["table_sum@1"]), ...(claim.body.reading === undefined ? [] : ["reading_quotes@1"])];
    for (const checker of needed) if (!receipted.get(id).includes(checker)) problems.push(`claim ${id}: no ${checker} receipt`);
  }
}

// Reviews: each class S claim needs enough accepting ones, each signed by the key of a different person who is not its author.
const personOf = new Map();
for (const { key, person } of people) {
  if (personOf.has(key)) problems.push(`people.jsonl: key ${key} is listed twice`);
  personOf.set(key, person);
}
for (const review of reviews) if (!byId.has(review?.body?.claim)) problems.push(`a review names ${review?.body?.claim}, which is not in the bundle`);
const policy = body.review;
let reviewed = 0;
for (const [id, claim] of byId) {
  if (claim.body.class !== "S") continue;
  const say = (problem) => problems.push(`claim ${id}: ${problem}`);
  if (!policy || !Number.isInteger(policy.reviewers) || policy.reviewers < 2) {
    say("the manifest states no review policy of at least 2 reviewers");
    continue;
  }
  const author = personOf.get(claim.submitted_by);
  if (author === undefined) say("its author's person is not stated");
  const seen = new Set();
  let accepts = 0;
  let refusals = 0;
  const { reading } = claim.body;
  const [wantedType, wantedRubric] = reading ? ["ReadingReview", reading.rests_on ? "combined-four-questions@1" : "reading-four-questions@1"] : ["ClaimReview", policy.rubric];
  for (const review of reviews.filter((r) => r?.body?.claim === id)) {
    const person = personOf.get(review.signer);
    if (!verifySignature(review.signer, canonical({ type: review.type, v: review.v, body: review.body }), review.sig)) say("a review's signature does not verify");
    else if (review.type !== wantedType || review.v !== 1 || review.body.hub !== body.hub || review.body.rubric !== wantedRubric) say("a review is not of this claim under this hub's rubric");
    else if (person === undefined) say(`the person of reviewer ${review.signer} is not stated`);
    else if (person === author) say(`${person} reviewed their own claim`);
    else if (seen.has(person)) say(`two reviews by ${person}`);
    else {
      seen.add(person);
      try {
        const outcome = reading ? readingOutcome(review.body, claim.body, texts.get(claim.body.snapshot), sourceOf(claim).section_starts) : review.body.answer === policy.accept ? "accept" : "refuse";
        if (outcome === "accept") accepts++;
        else if (outcome === "refuse") refusals++;
      } catch (error) {
        say(`the review by ${person} does not hold: ${error.message}`);
      }
    }
  }
  if (accepts < policy.reviewers) say(`${accepts} valid accepting reviews from different people, needs ${policy.reviewers}`);
  else if (refusals >= policy.reviewers) say("as many people refused it as are needed to accept it");
  else reviewed++;
}
for (const link of links) if (!byId.has(link.from) || !byId.has(link.to)) problems.push(`link ${link.from} -> ${link.to}: names a claim that is not in the bundle`);
  else if (link.kind === "rests_on" && !byId.get(link.from).body.reading?.rests_on?.includes(link.to)) problems.push(`claim ${link.from}: a link says it rests on ${link.to}, but the claim does not`);
for (const [id, claim] of byId) {
  for (const premise of claim.body.reading?.rests_on ?? []) {
    if (!byId.has(premise)) problems.push(`claim ${id}: it rests on ${premise}, which is not in the bundle`);
    if (!links.some((link) => link.kind === "rests_on" && link.from === id && link.to === premise)) problems.push(`claim ${id}: links.jsonl leaves out that it rests on ${premise}`);
  }
}

console.log(`bundle: ${dir}`);
console.log(`signed by: ${signer}${expectHub ? " (as expected)" : " (no expected key given: this only shows the bundle is self-consistent)"}`);
console.log(`files hashed: ${listed.size}; claims: ${claims.length}; sources: ${sources.length}; links: ${links.length}; receipts: ${receipts.length}`);
console.log(`receipts re-run and agreeing: ${rerun}; claims whose source text is not at hand: ${unavailable.size}`);
console.log(`claims that need review: ${[...byId.values()].filter((claim) => claim.body.class === "S").length}; with at least ${policy?.reviewers ?? 2} accepting signed reviews from different person ids: ${reviewed}`);
const levels = [...byId.values()].reduce((count, claim) => ({ ...count, [claim.level]: (count[claim.level] ?? 0) + 1 }), {});
console.log(`levels: ${Object.entries(levels).map(([level, n]) => `${n} ${level}`).join(", ") || "none"}`);
if (levels["reading reviewed"] || levels["human confirmed"]) {
  const p = body.planted ?? {};
  console.log(`the hub says that on readings whose answer it knew, reviewers caught ${p.false_caught} of ${p.false_given} false ones and accepted ${p.good_accepted} of ${p.good_given} good ones`);
}
if (people.some(({ key, person }) => key === person)) {
  console.log("WARNING: the hub had open registration. Some people are known only as keys, so two reviewers may be one person.");
}
if (problems.length > 0) {
  console.log(`REFUSED: ${problems.length} problem(s)`);
  for (const problem of problems.slice(0, 20)) console.log(`  - ${problem}`);
  process.exit(1);
}
if (unavailable.size === 0) console.log("VERIFIED: every signature, file hash, object id and re-run receipt agrees");
else {
  console.log("VERIFIED IN PART: every signature, file hash, object id and re-run receipt agrees");
  console.log(`NOT CHECKED: whether the quotes of ${unavailable.size} of ${byId.size} claims are in their sources, because those texts are not at hand. Read them at these links, or give --texts:`);
  for (const source of sources) if (!texts.has(source.body.text_sha256)) console.log(`  - ${source.body.url}`);
}
console.log("NOT SHOWN by this check: that two person ids are two humans, that a key belongs to the person the hub names, that a person agreed with a claim shown as human confirmed, or that a reviewer did more than answer. For those you rely on the hub.");
