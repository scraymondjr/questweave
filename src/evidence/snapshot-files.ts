// L3. Pinned snapshots on disk: a manifest plus, per source, the bytes as
// retrieved and the text that claims quote. Verification reads only local files.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentId, type SnapshotBody } from "../protocol/index.ts";
import { HTML_TEXT, htmlToText } from "./extract.ts";

export const AS_IS = "as-is";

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
  const { key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status } = record;
  return { key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status };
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
 * html-text-v1) the text is exactly what the retrieved bytes produce.
 */
export function verifySnapshot(dir: string, record: SnapshotRecord): SnapshotCheck {
  const problems: string[] = [];
  const read = (file: string, label: string, expected: string): Uint8Array | null => {
    const path = join(dir, file);
    if (!existsSync(path)) {
      problems.push(`${label} file ${file} is missing`);
      return null;
    }
    const bytes = new Uint8Array(readFileSync(path));
    const actual = contentId(bytes);
    if (actual !== expected) problems.push(`${label} file ${file} hashes to ${actual}, manifest says ${expected}`);
    return bytes;
  };
  const raw = read(record.raw_file, "raw", record.raw_sha256);
  const text = read(record.text_file, "text", record.text_sha256);
  if (raw && text && problems.length === 0) {
    if (record.extraction === AS_IS && record.raw_sha256 !== record.text_sha256) {
      problems.push("extraction is as-is but the raw and text hashes differ");
    }
    if (record.extraction === HTML_TEXT && contentId(htmlToText(raw)) !== record.text_sha256) {
      problems.push("the text is not what html-text-v1 extracts from the raw bytes");
    }
  }
  const ok = problems.length === 0;
  return { key: record.key, url: record.url, ok, problems, text: ok ? text : null };
}

export function verifySnapshotDir(dir: string): SnapshotCheck[] {
  return readManifest(dir).snapshots.map((record) => verifySnapshot(dir, record));
}
