// L3 evidence: sources, pinned snapshots, portable claims, links, and import.
export { type ClaimRow, type ClaimStatus, Evidence, type Proposed, type SourceRow } from "./evidence.ts";
export { HTML_TEXT, htmlToText, tidyLines } from "./extract.ts";
export { importBundle, type ImportReport, readBundleDir } from "./import.ts";
export {
  AS_IS,
  readManifest,
  snapshotBody,
  type SnapshotCheck,
  type SnapshotManifest,
  type SnapshotRecord,
  verifySnapshot,
  verifySnapshotDir,
} from "./snapshot-files.ts";
