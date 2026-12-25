// L8 and the import path: a signed, content-addressed bundle exported by one
// hub, and imported by a second hub from the files alone.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as kyc from "../src/causes/kyc/index.ts";
import { importBundle, readBundleDir } from "../src/evidence/index.ts";
import { canonical, contentId, generateKeyPair, hexOf, MANIFEST, objectId, seal, verifyBundle } from "../src/protocol/index.ts";
import { exportBundle, type ExportResult } from "../src/surfaces/index.ts";
import { finished, ops, world, type World } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "bundle-"));
const good = join(tmp, "good");
let a: ReturnType<typeof finished>;
let exported: ExportResult;
const MARKER = "private note of a";

beforeAll(() => {
  a = finished(kyc); // Hub A: the KYC cause worked to completion by three honest nodes
  exported = exportBundle(a.engine.store, a.engine.evidence, a.key, a.causeId, good);
});
afterAll(() => rmSync(tmp, { recursive: true }));

const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const jsonl = (dir: string, file: string) => read(dir, file).split("\n").filter(Boolean).map((line) => JSON.parse(line));

/** A copy of the good bundle with one change made to it. */
function tampered(name: string, change: (dir: string) => void): string {
  const dir = join(tmp, name);
  cpSync(good, dir, { recursive: true });
  change(dir);
  return dir;
}
/** Hub B: a different cause, a different key, its own database. */
const hubB = (): World => world();
const standalone = (dir: string, hub?: string) => {
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "../tools/verify-bundle.mjs"), dir, ...(hub ? ["--hub", hub] : [])]);
  return { code: run.exitCode, out: run.stdout.toString() };
};

test("Hub A's cause is complete: every Rule Map row has a verified claim", () => {
  expect(a.engine.evidence.claims(a.causeId).map((claim) => claim.status)).toEqual(Array(5).fill("verified"));
  expect(a.engine.allocator.progress(a.causeId)).toEqual([
    { deliverable: "evidence-base", kind: "evidence", done: 5, total: 7 },
    { deliverable: "rights-report", kind: "report", done: 2, total: 5 },
  ]);
});

test("the bundle is JSONL + Markdown + a signed manifest listing every file by SHA-256", () => {
  expect(readdirSync(good).sort()).toEqual(["README.md", "VIEW.md", "claims.jsonl", "links.jsonl", "manifest.json", "receipts.jsonl", "snapshots", "sources.jsonl"]);
  expect(exported.counts).toEqual({ claims: 5, sources: 2, links: 1, receipts: 10 });
  const manifest = JSON.parse(read(good, "manifest.json"));
  expect(manifest).toMatchObject({ type: MANIFEST, v: 1, signer: a.key.id, body: { format: "commons-bundle-v1", hub: a.key.id } });
  expect(manifest.body.cause).toMatchObject({ key: "kyc-privacy-us-federal", charter_hash: a.loaded.cause.charterHash });
  expect(manifest.body.checkpoint).toEqual(a.engine.store.head());
  for (const file of manifest.body.files) expect(contentId(readFileSync(join(good, file.path)))).toBe(file.sha256);
  expect(manifest.body.files.map((file: { path: string }) => file.path)).toContain("README.md");
  expect(exported.manifestId).toBe(objectId(MANIFEST, 1, manifest.body));
});

test("claims in the bundle are portable: content-addressed, with no cause, node-private or hub-local field", () => {
  const claims = jsonl(good, "claims.jsonl");
  for (const claim of claims) {
    expect(claim.id).toBe(objectId("EvidenceClaim", 1, claim.body));
    expect(Object.keys(claim.body).sort()).toEqual(["class", "end", "evidence_type", "normalizer", "proposition", "quote", "snapshot", "start", "terms"]);
    expect(claim.status).toBe("verified");
    expect(claim.parts.length).toBeGreaterThan(0);
  }
  const everything = readdirSync(good, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
  expect(everything).not.toContain(MARKER); // no worker notes
  expect(everything).not.toMatch(/zebra crossing|volcano/); // no seeded claim
  expect(everything).not.toMatch(/"(cause_id|task_id|lease_id|result_uid|id)":\s*\d/); // no local integer ids
  // The same body hashes to the same id whichever cause holds it.
  const b = hubB();
  const body = claims[0].body;
  b.engine.evidence.pinSnapshot(b.causeId, jsonl(good, "sources.jsonl").find((s) => s.body.text_sha256 === body.snapshot).body, readFileSync(join(good, `snapshots/${hexOf(body.snapshot)}.txt`)));
  expect(b.engine.evidence.insertImported(b.causeId, body, a.key.id, {}).uid).toBe(claims[0].id);
});

test("snapshot text travels only where rights allow; sources record URL, date, hashes and rights", () => {
  const sources = jsonl(good, "sources.jsonl");
  expect(sources.map((s) => s.body.key)).toEqual(["cfr-31-1020-220", "usc-31-5318"]);
  for (const source of sources) {
    expect(source.body.rights_status).toBe("public_domain");
    expect(source.text_file).toBe(`snapshots/${hexOf(source.body.text_sha256)}.txt`);
    expect(contentId(readFileSync(join(good, source.text_file)))).toBe(source.body.text_sha256);
    expect(source.body.url).toMatch(/^https:\/\/www\.(ecfr|govinfo)\.gov\//);
  }
});

test("the readable view and the README are part of the signed bundle", () => {
  const view = read(good, "VIEW.md");
  expect(view).toContain("# Evidence view: kyc-privacy-us-federal");
  for (const claim of jsonl(good, "claims.jsonl")) expect(view).toContain(claim.id);
  expect(view).toContain("https://www.ecfr.gov/");
  expect(read(good, "README.md")).toContain("How to check a bundle");
});

test("the good bundle verifies: in the engine, and with the standalone tool that imports no engine code", () => {
  const report = verifyBundle(readBundleDir(good), a.key.id);
  expect(report).toMatchObject({ ok: true, problems: [] });
  expect([...report.reruns.values()]).toEqual(Array(5).fill("pass"));
  const tool = read(join(import.meta.dir, ".."), "tools/verify-bundle.mjs");
  expect(tool.match(/^import .*$/gm)!.every((line) => /from "node:(crypto|fs|path)"/.test(line))).toBe(true);
  const run = standalone(good, a.key.id);
  expect(run.out).toContain("VERIFIED");
  expect(run.out).toContain("receipts re-run and agreeing: 10");
  expect(run.code).toBe(0);
});

test("the standalone tool works on a bare copy of the bundle with no engine beside it", () => {
  const bare = mkdtempSync(join(tmpdir(), "bare-"));
  try {
    cpSync(good, join(bare, "bundle"), { recursive: true });
    cpSync(join(import.meta.dir, "../tools/verify-bundle.mjs"), join(bare, "verify.mjs"));
    const run = Bun.spawnSync([process.execPath, join(bare, "verify.mjs"), join(bare, "bundle"), "--hub", a.key.id], { cwd: bare });
    expect(run.stdout.toString()).toContain("VERIFIED");
    expect(run.exitCode).toBe(0);
  } finally {
    rmSync(bare, { recursive: true });
  }
});

test("a second hub imports the bundle from files alone, re-running every deterministic check", () => {
  const b = hubB();
  expect(b.key.id).not.toBe(a.key.id);
  const report = importBundle(b.engine.evidence, b.causeId, readBundleDir(good), a.key.id);
  expect(report).toMatchObject({ ok: true, problems: [], hub: a.key.id, manifest: exported.manifestId, skipped: [], links: 1 });
  expect(report.imported.sort()).toEqual(jsonl(good, "claims.jsonl").map((claim) => claim.id).sort());
  const imported = b.engine.evidence.claims(b.causeId);
  expect(imported).toHaveLength(5);
  for (const claim of imported) {
    expect(claim).toMatchObject({ status: "imported", origin_hub: a.key.id, node_id: null });
    // Hub B can now run the checks itself, on its own copy of the text.
    expect(b.engine.checks.runChecks(b.causeId, claim.uid).passed).toBe(true);
    expect(b.engine.evidence.claim(b.causeId, claim.uid)!.status).toBe("imported"); // B's own policy decides what comes next
  }
  expect(b.engine.evidence.sources(b.causeId).filter((s) => s.origin_hub === a.key.id).map((s) => s.key)).toEqual(["cfr-31-1020-220", "usc-31-5318"]);
  expect(ops(b, "claim.import")[0]!.data).toMatchObject({ origin_hub: a.key.id, rerun: "pass", foreign_status: "verified", manifest: exported.manifestId });
  expect(ops(b, "bundle.import")[0]!.data).toMatchObject({ hub: a.key.id, imported: 5, skipped: 0, checkpoint: a.engine.store.head() });
  // Imported claims do not count as this cause's own progress, and are not re-exported as its own.
  expect(b.engine.allocator.progress(b.causeId).every((row) => row.done === 0)).toBe(true);
  expect(exportBundle(b.engine.store, b.engine.evidence, b.key, b.causeId, join(tmp, "from-b")).counts.claims).toBe(0);
  // Importing again changes nothing.
  const again = importBundle(b.engine.evidence, b.causeId, readBundleDir(good), a.key.id);
  expect(again).toMatchObject({ ok: true, imported: [], links: 0 });
  expect(again.alreadyHeld).toHaveLength(5);
  expect(b.engine.store.verifyChain().ok).toBe(true);
});

const rewrite = (dir: string, file: string, change: (text: string) => string) => writeFileSync(join(dir, file), change(read(dir, file)));
/** Updates the manifest's file hashes to match the folder, keeping the old signature. */
function fixHashes(dir: string): void {
  const manifest = JSON.parse(read(dir, "manifest.json"));
  for (const file of manifest.body.files) file.sha256 = contentId(readFileSync(join(dir, file.path)));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
}
/** Re-signs the manifest with another key, as a forger with no access to Hub A's key would have to. */
function resign(dir: string): string {
  const forger = generateKeyPair();
  const manifest = JSON.parse(read(dir, "manifest.json"));
  for (const file of manifest.body.files) file.sha256 = contentId(readFileSync(join(dir, file.path)));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(seal(forger, MANIFEST, 1, { ...manifest.body, hub: forger.id })));
  return forger.id;
}
const firstSnapshot = (dir: string) => join("snapshots", readdirSync(join(dir, "snapshots")).sort()[0]!);

const TAMPERS: [string, (dir: string) => void, string][] = [
  ["one byte of a snapshot changed", (d) => { const p = join(d, firstSnapshot(d)); const b = readFileSync(p); b[500]! ^= 1; writeFileSync(p, b); }, "content does not match the manifest hash"],
  ["a claim's quote altered", (d) => rewrite(d, "claims.jsonl", (t) => t.replace("date of birth", "date of death")), "claims.jsonl: content does not match the manifest hash"],
  ["a claim altered and the manifest hashes updated to hide it", (d) => { rewrite(d, "claims.jsonl", (t) => t.replace(/"proposition":"[^"]*"/, '"proposition":"Something else."')); fixHashes(d); }, "signature does not verify"],
  ["a claim's offsets shifted, hashes updated", (d) => { rewrite(d, "claims.jsonl", (t) => t.replace(/"start":(\d+)/, (_m, n) => `"start":${Number(n) + 1}`)); fixHashes(d); }, "signature does not verify"],
  ["a receipt's outcome flipped", (d) => rewrite(d, "receipts.jsonl", (t) => t.replace('"outcome":"pass"', '"outcome":"fail"')), "receipts.jsonl: content does not match"],
  ["a file removed", (d) => rmSync(join(d, "links.jsonl")), "links.jsonl: listed in the manifest but missing"],
  ["a snapshot removed", (d) => rmSync(join(d, firstSnapshot(d))), "listed in the manifest but missing"],
  ["a file added", (d) => writeFileSync(join(d, "extra.jsonl"), "{}\n"), "extra.jsonl: not listed in the manifest"],
  ["the readable view edited", (d) => rewrite(d, "VIEW.md", (t) => t.replace("mentions", "proves")), "VIEW.md: content does not match"],
  ["the manifest's hub field changed", (d) => rewrite(d, "manifest.json", (t) => t.replace(/"hub": "ed25519:[^"]+"/, `"hub": "${generateKeyPair().id}"`)), "signature does not verify"],
  ["the signature replaced with junk", (d) => rewrite(d, "manifest.json", (t) => t.replace(/"sig": "[^"]{10}/, '"sig": "AAAAAAAAAA')), "signature does not verify"],
  ["the manifest removed", (d) => rmSync(join(d, "manifest.json")), "manifest.json is missing"],
  ["the manifest truncated", (d) => rewrite(d, "manifest.json", (t) => t.slice(0, 200)), "not JSON"],
];

test("a tampered bundle is refused whole: by the verifier, by the importing hub, and by the standalone tool", () => {
  for (const [name, change, why] of TAMPERS) {
    const dir = tampered(name.replace(/\W+/g, "-"), change);
    const report = verifyBundle(readBundleDir(dir), a.key.id);
    expect(`${name}: ${report.ok}`).toBe(`${name}: false`);
    expect(`${name}: ${report.problems.join(" | ")}`).toContain(why);
    const b = hubB();
    const imported = importBundle(b.engine.evidence, b.causeId, readBundleDir(dir), a.key.id);
    expect(imported.ok).toBe(false);
    expect(b.engine.evidence.claims(b.causeId)).toEqual([]);
    expect(b.engine.evidence.sources(b.causeId).filter((s) => s.origin_hub !== null)).toEqual([]);
    expect(ops(b, "bundle.refuse")).toHaveLength(1);
    expect(ops(b, "bundle.refuse")[0]!.data).toMatchObject({ expected_hub: a.key.id });
    const tool = standalone(dir, a.key.id);
    expect(`${name}: exit ${tool.code}`).toBe(`${name}: exit 1`);
    expect(tool.out).toContain("REFUSED");
  }
});

test("a bundle re-signed by another key is self-consistent, and still refused by a hub that expects Hub A", () => {
  const dir = tampered("resigned", (d) => rewrite(d, "claims.jsonl", (t) => t.replace(/"status":"verified"/g, '"status":"verified"')));
  // The forger changes a claim properly (new id, new receipts would be needed), so keep it simple: same content, new signer.
  const forger = resign(dir);
  expect(verifyBundle(readBundleDir(dir)).ok).toBe(true); // with no expected key, it only proves self-consistency
  expect(verifyBundle(readBundleDir(dir), forger).ok).toBe(true);
  const report = verifyBundle(readBundleDir(dir), a.key.id);
  expect(report.problems).toEqual([`manifest: signed by ${forger}, expected ${a.key.id}`]);
  const b = hubB();
  expect(importBundle(b.engine.evidence, b.causeId, readBundleDir(dir), a.key.id).ok).toBe(false);
  expect(b.engine.evidence.claims(b.causeId)).toEqual([]);
  expect(standalone(dir, a.key.id).code).toBe(1);
  expect(standalone(dir).out).toContain("no expected key given");
});

test("a forger who rewrites a claim consistently (new id, new hashes, own signature) is caught by the re-run receipts", () => {
  const dir = tampered("consistent-forgery", (d) => {
    const claims = jsonl(d, "claims.jsonl");
    const victim = claims[0];
    const oldId = victim.id;
    victim.body.quote = "A quote that is not in the snapshot.";
    victim.id = objectId("EvidenceClaim", 1, victim.body);
    writeFileSync(join(d, "claims.jsonl"), claims.map((c: unknown) => `${JSON.stringify(c)}\n`).join(""));
    const receipts = jsonl(d, "receipts.jsonl").map((r) => {
      if (r.body.claim !== oldId) return r;
      const body = { ...r.body, claim: victim.id };
      return { ...r, body, id: objectId("CheckReceipt", 1, body) };
    });
    writeFileSync(join(d, "receipts.jsonl"), receipts.map((r: unknown) => `${JSON.stringify(r)}\n`).join(""));
    rewrite(d, "links.jsonl", (t) => t.split(oldId).join(victim.id));
  });
  const forger = resign(dir);
  const report = verifyBundle(readBundleDir(dir), forger); // even trusting the forger's key
  expect(report.ok).toBe(false);
  expect(report.problems.join(" | ")).toContain("quote_offset_match@1 re-run gives fail");
  expect(standalone(dir, forger).code).toBe(1);
});

test("a claim on a quote-only source is exported without its text, and imported only where that text is already pinned", () => {
  // Hub F: the fixture cause, whose one snapshot is not open-rights.
  const f = finished();
  const dir = join(tmp, "quote-only");
  const out = exportBundle(f.engine.store, f.engine.evidence, f.key, f.causeId, dir);
  expect(out.counts).toMatchObject({ claims: 2, sources: 1 });
  expect(jsonl(dir, "sources.jsonl")[0]).toMatchObject({ text_file: null, body: { rights_status: "fixture_original" } });
  expect(readdirSync(dir)).not.toContain("snapshots");
  const report = verifyBundle(readBundleDir(dir), f.key.id);
  expect(report.ok).toBe(true);
  expect([...report.reruns.values()]).toEqual(["unavailable", "unavailable"]);
  // A hub without the text cannot re-run the checks, so it imports nothing and says why.
  const stranger = world(kyc);
  const refused = importBundle(stranger.engine.evidence, stranger.causeId, readBundleDir(dir), f.key.id);
  expect(refused).toMatchObject({ ok: true, imported: [] });
  expect(refused.skipped).toHaveLength(2);
  expect(refused.skipped[0]!.reason).toContain("cannot be re-run");
  expect(stranger.engine.evidence.claims(stranger.causeId)).toEqual([]);
  // A hub that pinned the same bytes itself re-runs them against its own copy.
  const twin = world();
  const accepted = importBundle(twin.engine.evidence, twin.causeId, readBundleDir(dir), f.key.id);
  expect(accepted.imported).toHaveLength(2);
  expect(ops(twin, "claim.import")[0]!.data).toMatchObject({ rerun: "pass_local_snapshot" });
});

test("only the hub's own key can sign its export", () => {
  expect(() => exportBundle(a.engine.store, a.engine.evidence, generateKeyPair(), a.causeId, join(tmp, "nope"))).toThrow("not this database's hub key");
});

test("the manifest is signed over canonical JSON, so reformatting it does not break it and changing it does", () => {
  const dir = tampered("reformatted", (d) => {
    const manifest = JSON.parse(read(d, "manifest.json"));
    const shuffled = { sig: manifest.sig, body: JSON.parse(canonical(manifest.body)), signer: manifest.signer, v: 1, type: manifest.type };
    writeFileSync(join(d, "manifest.json"), JSON.stringify(shuffled, null, 8));
  });
  expect(verifyBundle(readBundleDir(dir), a.key.id).ok).toBe(true);
  expect(standalone(dir, a.key.id).code).toBe(0);
});
