#!/usr/bin/env node
// Standalone checker for a commons bundle (commons-bundle-v1).
//
//   node tools/verify-bundle.mjs <bundle folder> [--hub ed25519:<key you expect>]
//   bun  tools/verify-bundle.mjs <bundle folder> [--hub ed25519:<key you expect>]
//
// This file imports nothing from the engine: only Node built-ins. It is written
// from the bundle's own README.md, to show the format can be checked with the
// engine deleted. Copy it anywhere and run it. Exit code 0 means every hash,
// the signature and every re-run check receipt agree.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...rest] = process.argv.slice(2);
const expectHub = rest[0] === "--hub" ? rest[1] : undefined;
if (!dir) {
  console.error("usage: verify-bundle.mjs <bundle folder> [--hub ed25519:<key>]");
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
const CHECKERS = { "snapshot_hash@1": checkSnapshotHash, "quote_offset_match@1": checkQuoteOffset };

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
if (type !== "CommonsManifest" || body?.format !== "commons-bundle-v1") problems.push("manifest: not a commons-bundle-v1 manifest");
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

let claims = [], sources = [], receipts = [], links = [];
try {
  claims = lines(files.get("claims.jsonl"));
  sources = lines(files.get("sources.jsonl"));
  receipts = lines(files.get("receipts.jsonl"));
  links = lines(files.get("links.jsonl"));
} catch {
  problems.push("a JSONL file is missing or has a line that is not JSON");
}

const texts = new Map();
for (const source of sources) {
  if (objectId("SourceSnapshot", source.v, source.body) !== source.id) problems.push(`source ${source.id}: id does not match its content`);
  if (source.text_file === null) continue;
  const bytes = files.get(source.text_file);
  if (!bytes || sha256(bytes) !== source.body.text_sha256) problems.push(`source ${source.body.key}: text is missing or does not match text_sha256`);
  else texts.set(source.body.text_sha256, bytes);
}
const byId = new Map();
for (const claim of claims) {
  if (objectId("EvidenceClaim", claim.v, claim.body) !== claim.id) problems.push(`claim ${claim.id}: id does not match its content`);
  else if (!sources.some((source) => source.body.text_sha256 === claim.body.snapshot)) problems.push(`claim ${claim.id}: its snapshot is not in sources.jsonl`);
  else byId.set(claim.id, claim);
}
let rerun = 0;
const unavailable = new Set();
const receipted = new Set();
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
  receipted.add(claim.id);
  if (receipt.body.outcome !== "pass") problems.push(`receipt ${receipt.id}: a published claim has a failing receipt`);
  const text = texts.get(claim.body.snapshot);
  const checker = CHECKERS[receipt.body.checker];
  if (!checker) problems.push(`receipt ${receipt.id}: unknown checker ${receipt.body.checker}`);
  else if (!text) unavailable.add(claim.id);
  else if (checker(text, claim.body) !== receipt.body.outcome) problems.push(`receipt ${receipt.id}: ${receipt.body.checker} re-run disagrees with the receipt`);
  else rerun++;
}
for (const id of byId.keys()) if (!receipted.has(id)) problems.push(`claim ${id}: no check receipt`);
for (const link of links) if (!byId.has(link.from) || !byId.has(link.to)) problems.push(`link ${link.from} -> ${link.to}: names a claim that is not in the bundle`);

console.log(`bundle: ${dir}`);
console.log(`signed by: ${signer}${expectHub ? " (as expected)" : " (no expected key given: this only shows the bundle is self-consistent)"}`);
console.log(`files hashed: ${listed.size}; claims: ${claims.length}; sources: ${sources.length}; links: ${links.length}; receipts: ${receipts.length}`);
console.log(`receipts re-run and agreeing: ${rerun}; claims whose snapshot text is not in the bundle: ${unavailable.size}`);
if (problems.length > 0) {
  console.log(`REFUSED: ${problems.length} problem(s)`);
  for (const problem of problems.slice(0, 20)) console.log(`  - ${problem}`);
  process.exit(1);
}
console.log("VERIFIED: signature, every file hash, every object id and every re-run receipt agree");
