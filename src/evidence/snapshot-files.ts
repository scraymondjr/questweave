// L3. Pinned snapshots: a manifest that gives each source's link and fingerprints.
// Beside it, for a source whose copy is kept or that was fetched to this machine,
// stand the bytes as retrieved and the text that claims quote. Nothing here uses
// the network.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AS_IS, contentId, HTML_TEXT, htmlToText, sectionHeads, type SnapshotBody } from "../protocol/index.ts";

export interface SnapshotRecord extends SnapshotBody {
  /** Paths relative to the manifest's folder. */
  raw_file: string;
  text_file: string;
  note?: string;
}

export interface SnapshotManifest {
  snapshots: SnapshotRecord[];
}

export function readManifest(dir: string): SnapshotManifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SnapshotManifest;
}

/** The protocol object for a record: the manifest fields without local paths. */
export function snapshotBody(record: SnapshotRecord): SnapshotBody {
  const { key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status, section_starts, not_safe_to_quote, copy_kept } = record;
  return { key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status, section_starts, not_safe_to_quote, copy_kept };
}

export interface SnapshotCheck {
  key: string;
  url: string;
  ok: boolean;
  problems: string[];
  /** The text bytes, when they verified. */
  text: Uint8Array | null;
}

/**
 * Checks one pinned snapshot: the retrieved bytes and the text both match their
 * recorded SHA-256, and where the extraction can be re-run here (as-is and
 * html-text-v1) the text is exactly what the retrieved bytes produce. A text that
 * is not in the folder may be `held` elsewhere. The retrieved bytes may be missing
 * unless a copy is kept.
 */
export function verifySnapshot(dir: string, record: SnapshotRecord, held: Uint8Array | null = null): SnapshotCheck {
  const problems: string[] = [];
  const read = (file: string, label: string, expected: string, held: Uint8Array | null): Uint8Array | null => {
    const path = join(dir, file);
    const bytes = existsSync(path) ? new Uint8Array(readFileSync(path)) : held;
    if (!bytes) {
      if (label === "text" || record.copy_kept) problems.push(`${label} file ${file} is missing`);
      return null;
    }
    const actual = contentId(bytes);
    if (actual !== expected) problems.push(`${label} file ${file} hashes to ${actual}, manifest says ${expected}`);
    return bytes;
  };
  const raw = read(record.raw_file, "raw", record.raw_sha256, null);
  const text = read(record.text_file, "text", record.text_sha256, held);
  if (raw && text && problems.length === 0) {
    if (record.extraction === AS_IS && record.raw_sha256 !== record.text_sha256) {
      problems.push("extraction is as-is but the raw and text hashes differ");
    }
    if (record.extraction === HTML_TEXT && contentId(htmlToText(raw)) !== record.text_sha256) {
      problems.push("the text is not what html-text-v1 extracts from the raw bytes");
    }
  }
  for (const start of record.section_starts ?? []) {
    if (start === "" || (problems.length === 0 && text && sectionHeads(text, [start]).length === 0)) problems.push(`no line of the text starts with the section start ${JSON.stringify(start)}`);
  }
  if (record.not_safe_to_quote !== undefined && record.not_safe_to_quote !== true) problems.push("not_safe_to_quote must be true or left out");
  const ok = problems.length === 0;
  return { key: record.key, url: record.url, ok, problems, text: ok ? text : null };
}

export function verifySnapshotDir(dir: string): SnapshotCheck[] {
  return readManifest(dir).snapshots.map((record) => verifySnapshot(dir, record));
}
