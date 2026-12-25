// L8. Writes the commons bundle: the verified claims of a cause, their sources,
// links and check receipts, as plain files with a signed manifest. This layer
// only reads the database. The bundle format is documented in the README it
// writes, so that the files can be read and checked with this engine deleted.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Evidence } from "../evidence/index.ts";
import {
  BUNDLE_FORMAT,
  type BundleClaim,
  type BundleReceipt,
  type BundleSource,
  CLAIM,
  contentId,
  hexOf,
  type KeyPair,
  MANIFEST,
  MANIFEST_FILE,
  type ManifestBody,
  objectId,
  OPEN_RIGHTS,
  RECEIPT,
  type ReceiptBody,
  seal,
  SNAPSHOT,
} from "../protocol/index.ts";
import type { Store } from "../store/index.ts";
import { BUNDLE_README } from "./bundle-readme.ts";

export interface ExportResult {
  dir: string;
  manifestId: string;
  hub: string;
  counts: Record<string, number>;
  files: string[];
}

const jsonl = (rows: unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");

/** Exports the locally verified claims of one cause into `dir`, replacing what was there. */
export function exportBundle(store: Store, evidence: Evidence, key: KeyPair, causeId: number, dir: string): ExportResult {
  if (store.hubId() !== key.id) throw new Error("the signing key is not this database's hub key");
  const cause = store.db
    .query<{ uid: string; key: string | null; charter: string; charter_hash: string | null }, [number]>(
      "SELECT uid, key, charter, charter_hash FROM causes WHERE id = ?",
    )
    .get(causeId);
  if (!cause) throw new Error(`no cause ${causeId}`);
  // Only claims this hub verified itself: imported claims stay the exporting hub's to publish.
  const verified = evidence.claims(causeId, ["verified"]).filter((claim) => claim.origin_hub === null);
  const claims: BundleClaim[] = verified.map((claim) => ({
    id: claim.uid,
    type: CLAIM,
    v: 1,
    body: claim.body,
    status: claim.status,
    parts: evidence.partsOf(claim.id).map(({ key: partKey, name, deliverable }) => ({ key: partKey, name, deliverable })),
    submitted_by: claim.node_id,
  }));
  const ids = new Set(verified.map((claim) => claim.uid));
  const used = new Set(verified.map((claim) => claim.snapshot));
  const files = new Map<string, string | Uint8Array>();
  const sources: BundleSource[] = evidence
    .sources(causeId)
    .filter((source) => used.has(source.snapshot))
    .map((source) => {
      const text = OPEN_RIGHTS.includes(source.rights_status) ? evidence.snapshotText(source.snapshot) : null;
      const textFile = text ? `snapshots/${hexOf(source.snapshot)}.txt` : null;
      if (text && textFile) files.set(textFile, text);
      return { id: objectId(SNAPSHOT, 1, source.body), type: SNAPSHOT, v: 1, body: source.body, text_file: textFile };
    });
  const receipts: BundleReceipt[] = store.db
    .query<{ uid: string; claim_uid: string; body: string }, [number]>("SELECT uid, claim_uid, body FROM checks WHERE cause_id = ? ORDER BY id")
    .all(causeId)
    .filter((row) => ids.has(row.claim_uid))
    .map((row) => ({ id: row.uid, type: RECEIPT, v: 1, body: JSON.parse(row.body) as ReceiptBody }));
  const links = evidence.links(causeId).filter((link) => ids.has(link.from) && ids.has(link.to));

  files.set("claims.jsonl", jsonl(claims));
  files.set("sources.jsonl", jsonl(sources));
  files.set("links.jsonl", jsonl(links));
  files.set("receipts.jsonl", jsonl(receipts));
  files.set("README.md", BUNDLE_README);
  files.set("VIEW.md", view(cause.key ?? cause.uid, cause.charter, claims, sources, links));

  const counts = { claims: claims.length, sources: sources.length, links: links.length, receipts: receipts.length };
  const body: ManifestBody = {
    format: BUNDLE_FORMAT,
    hub: key.id,
    cause: { key: cause.key, uid: cause.uid, charter_hash: cause.charter_hash, charter: cause.charter },
    created_at: store.clock(),
    checkpoint: store.head(),
    files: [...files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, content]) => ({ path, sha256: contentId(content), bytes: Buffer.byteLength(content) })),
    counts,
  };
  const manifest = seal(key, MANIFEST, 1, body);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, content] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  writeFileSync(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dir, manifestId: objectId(MANIFEST, 1, body), hub: key.id, counts, files: [MANIFEST_FILE, ...files.keys()] };
}

function view(
  causeKey: string,
  charter: string,
  claims: BundleClaim[],
  sources: BundleSource[],
  links: { from: string; to: string; kind: string }[],
): string {
  const source = new Map(sources.map((s) => [s.body.text_sha256, s]));
  const out = [
    `# Evidence view: ${causeKey}`,
    "",
    "A readable rendering of `claims.jsonl`. The JSONL files are the record; this page is generated from them.",
    "",
    `> ${charter}`,
    "",
    `${claims.length} verified claims from ${sources.length} pinned sources.`,
    "",
  ];
  const byPart = new Map<string, BundleClaim[]>();
  for (const claim of claims) {
    for (const part of claim.parts) {
      const title = `${part.deliverable} / ${part.name}`;
      byPart.set(title, [...(byPart.get(title) ?? []), claim]);
    }
  }
  for (const [title, list] of [...byPart.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.push(`## ${title}`, "");
    for (const claim of list) {
      const from = source.get(claim.body.snapshot)!;
      out.push(
        `- **${claim.body.proposition}**`,
        `  - Quote: "${claim.body.quote.replace(/\s+/g, " ")}"`,
        `  - Source: ${from.body.title}, <${from.body.url}>, retrieved ${from.body.retrieved_at}`,
        `  - Snapshot \`${claim.body.snapshot}\`, bytes ${claim.body.start} to ${claim.body.end}; label \`${claim.body.evidence_type}\`; class ${claim.body.class}`,
        `  - Claim \`${claim.id}\``,
        "",
      );
    }
  }
  if (links.length > 0) {
    out.push("## Links", "");
    for (const link of links) out.push(`- \`${link.from}\` ${link.kind} \`${link.to}\``);
    out.push("");
  }
  return `${out.join("\n")}\n`;
}
