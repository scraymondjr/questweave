// N0. Verification of a commons bundle from its files alone. No database, no
// network and no hub: this is what an importer trusts instead of the exporter.
import { open } from "./envelope.ts";
import { objectId } from "./envelope.ts";
import { contentId } from "./hash.ts";
import { CLAIM, type ClaimBody, MANIFEST, RECEIPT, type ReceiptBody, SNAPSHOT, type SnapshotBody } from "./objects.ts";
import { claimProblem, runChecker } from "./text.ts";

export const BUNDLE_FORMAT = "commons-bundle-v1";
export const MANIFEST_FILE = "manifest.json";

export interface ManifestBody {
  format: string;
  hub: string;
  cause: { key: string | null; uid: string; charter_hash: string | null; charter: string };
  created_at: number;
  /** Head of the exporting hub's event log when the bundle was written. */
  checkpoint: { seq: number; head: string };
  files: { path: string; sha256: string; bytes: number }[];
  counts: Record<string, number>;
}

export interface BundleClaim {
  id: string;
  type: string;
  v: number;
  body: ClaimBody;
  status: string;
  parts: { key: string | null; name: string; deliverable: string }[];
  submitted_by: string | null;
}
export interface BundleSource {
  id: string;
  type: string;
  v: number;
  body: SnapshotBody;
  /** Path of the snapshot text inside the bundle, or null if rights do not allow it. */
  text_file: string | null;
}
export interface BundleLink {
  from: string;
  to: string;
  kind: string;
}
export interface BundleReceipt {
  id: string;
  type: string;
  v: number;
  body: ReceiptBody;
}

export interface BundleReport {
  ok: boolean;
  problems: string[];
  manifestId: string | null;
  manifest: ManifestBody | null;
  claims: BundleClaim[];
  sources: BundleSource[];
  links: BundleLink[];
  receipts: BundleReceipt[];
  /** Per claim id: every receipt re-run here, or the reason it could not be. */
  reruns: Map<string, "pass" | "unavailable">;
  /** Snapshot text by content id, for the snapshots the bundle carries. */
  texts: Map<string, Uint8Array>;
}

function lines<T>(files: Map<string, Uint8Array>, path: string, problems: string[]): T[] {
  const bytes = files.get(path);
  if (!bytes) {
    problems.push(`${path} is missing`);
    return [];
  }
  const out: T[] = [];
  for (const [index, line] of new TextDecoder().decode(bytes).split("\n").entries()) {
    if (line === "") continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      problems.push(`${path} line ${index + 1} is not JSON`);
    }
  }
  return out;
}

/**
 * Checks the manifest signature and signer, every file hash, every object id,
 * and re-runs every deterministic receipt. `expectHub` pins who must have
 * signed; without it any self-consistent bundle passes.
 */
export function verifyBundle(files: Map<string, Uint8Array>, expectHub?: string): BundleReport {
  const problems: string[] = [];
  const report: BundleReport = {
    ok: false, problems, manifestId: null, manifest: null,
    claims: [], sources: [], links: [], receipts: [], reruns: new Map(), texts: new Map(),
  };
  const manifestBytes = files.get(MANIFEST_FILE);
  if (!manifestBytes) {
    problems.push(`${MANIFEST_FILE} is missing`);
    return report;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    problems.push(`${MANIFEST_FILE} is not JSON`);
    return report;
  }
  const opened = open(parsed);
  if (!opened.ok) {
    problems.push(`manifest: ${opened.reason === "bad_signature" ? "signature does not verify" : "malformed envelope"}`);
    return report;
  }
  const manifest = opened.envelope.body as unknown as ManifestBody;
  if (opened.envelope.type !== MANIFEST || manifest.format !== BUNDLE_FORMAT) problems.push("manifest: not a commons-bundle-v1 manifest");
  if (manifest.hub !== opened.envelope.signer) problems.push("manifest: signed by a key other than the hub it names");
  if (expectHub !== undefined && opened.envelope.signer !== expectHub) {
    problems.push(`manifest: signed by ${opened.envelope.signer}, expected ${expectHub}`);
  }
  if (!Array.isArray(manifest.files)) {
    problems.push("manifest: no file list");
    return report;
  }
  report.manifestId = opened.id;
  report.manifest = manifest;

  const listed = new Set<string>();
  for (const entry of manifest.files) {
    listed.add(entry.path);
    const bytes = files.get(entry.path);
    if (!bytes) problems.push(`${entry.path}: listed in the manifest but missing`);
    else if (contentId(bytes) !== entry.sha256) problems.push(`${entry.path}: content does not match the manifest hash`);
  }
  for (const path of files.keys()) {
    if (path !== MANIFEST_FILE && !listed.has(path)) problems.push(`${path}: not listed in the manifest`);
  }

  report.claims = lines<BundleClaim>(files, "claims.jsonl", problems);
  report.sources = lines<BundleSource>(files, "sources.jsonl", problems);
  report.links = lines<BundleLink>(files, "links.jsonl", problems);
  report.receipts = lines<BundleReceipt>(files, "receipts.jsonl", problems);

  for (const source of report.sources) {
    if (source.type !== SNAPSHOT || objectId(SNAPSHOT, source.v, source.body) !== source.id) {
      problems.push(`source ${source.id}: id does not match its content`);
      continue;
    }
    if (source.text_file === null) continue;
    const bytes = listed.has(source.text_file) ? files.get(source.text_file) : undefined;
    if (!bytes) problems.push(`source ${source.body.key}: text file ${source.text_file} is missing or unlisted`);
    else if (contentId(bytes) !== source.body.text_sha256) problems.push(`source ${source.body.key}: text does not match text_sha256`);
    else report.texts.set(source.body.text_sha256, bytes);
  }
  const known = new Set(report.sources.map((source) => source.body?.text_sha256));

  const claims = new Map<string, BundleClaim>();
  for (const claim of report.claims) {
    const shape = claimProblem(claim.body);
    if (shape) problems.push(`claim ${claim.id}: ${shape}`);
    else if (claim.type !== CLAIM || objectId(CLAIM, claim.v, claim.body) !== claim.id) {
      problems.push(`claim ${claim.id}: id does not match its content`);
    } else if (!known.has(claim.body.snapshot)) problems.push(`claim ${claim.id}: its snapshot is not in sources.jsonl`);
    else claims.set(claim.id, claim);
  }

  const receipted = new Map<string, number>();
  for (const receipt of report.receipts) {
    if (receipt.type !== RECEIPT || objectId(RECEIPT, receipt.v, receipt.body) !== receipt.id) {
      problems.push(`receipt ${receipt.id}: id does not match its content`);
      continue;
    }
    const claim = claims.get(receipt.body.claim);
    if (!claim) {
      problems.push(`receipt ${receipt.id}: names a claim that is not in the bundle`);
      continue;
    }
    if (receipt.body.outcome !== "pass") problems.push(`receipt ${receipt.id}: a published claim has a failing receipt`);
    const text = report.texts.get(claim.body.snapshot) ?? null;
    if (!text) {
      report.reruns.set(claim.id, "unavailable");
      continue;
    }
    const again = runChecker(receipt.body.checker, text, claim.body);
    if (!again) problems.push(`receipt ${receipt.id}: unknown checker ${receipt.body.checker}`);
    else if (again.outcome !== receipt.body.outcome) {
      problems.push(`receipt ${receipt.id}: ${receipt.body.checker} re-run gives ${again.outcome} (${again.reason}), receipt says ${receipt.body.outcome}`);
    } else {
      receipted.set(claim.id, (receipted.get(claim.id) ?? 0) + 1);
      if (report.reruns.get(claim.id) !== "unavailable") report.reruns.set(claim.id, "pass");
    }
  }
  for (const id of claims.keys()) {
    if (!report.reruns.has(id)) problems.push(`claim ${id}: no check receipt`);
  }
  for (const link of report.links) {
    if (!claims.has(link.from) || !claims.has(link.to)) problems.push(`link ${link.from} -> ${link.to}: names a claim that is not in the bundle`);
  }
  report.ok = problems.length === 0;
  return report;
}
