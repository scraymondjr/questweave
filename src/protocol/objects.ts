// N0. Shapes of the protocol objects that leave a hub. Object type names and
// versions are part of every id, so changing a shape means a new version.

export const CLAIM = "EvidenceClaim";
export const SNAPSHOT = "SourceSnapshot";
export const RECEIPT = "CheckReceipt";
export const MANIFEST = "CommonsManifest";
export const CHARTER = "Charter";
export const RESULT = "Result";
export const LEASE = "Lease";
export const PACKET = "ReviewPacket";

/**
 * One checkable statement. It names no cause: causes point at claims through
 * their parts, never the reverse, so any cause can reuse a claim unchanged.
 */
export interface ClaimBody {
  /** Content id of the snapshot text the offsets index into. */
  snapshot: string;
  /** Text copied from the snapshot. */
  quote: string;
  /** Byte offsets of the quote in the snapshot text (UTF-8), end exclusive. */
  start: number;
  end: number;
  proposition: string;
  /** A label the cause defines; the core only checks it is configured. */
  evidence_type: string;
  /** D: accepted by deterministic checks alone. S: also needs blind review. */
  class: "D" | "S";
  normalizer: string;
  /** Terms the proposition says the quote contains. */
  terms?: string[];
  stance?: string;
  /** Totals recomputed from rows of a snapshot that is a comma-separated table. */
  table?: TableSum;
  /** Set when `proposition` states what the passage says, in answer to a question. */
  reading?: Reading;
}

export interface Quote {
  quote: string;
  start: number;
  end: number;
}

export interface Reading {
  /** The task's question, unchanged. */
  question: string;
  /** Every quote the reading rests on. The first is also the claim's own quote. */
  quotes: Quote[];
  /** What the passage does not settle, or "nothing found". */
  leaves_open: string;
  /** Ids of the verified claims it builds on, if its task offered any. */
  rests_on?: string[];
}

export interface TableFilter {
  column: string;
  /** Exact and case-sensitive. */
  op: "equals" | "starts_with";
  value: string;
}

/** What a task may ask of a table: total these columns over the rows that pass every test. */
export interface TableAsk {
  /** Column whose value names a row. */
  key: string;
  where: TableFilter[];
  sum: string[];
}

export interface TableSum {
  key: string;
  where: TableFilter[];
  /** Key of every row that passes, in table order. */
  rows: string[];
  /** Exact totals with two decimals, e.g. "-12.50". */
  sums: { column: string; total: string }[];
}

export interface SnapshotBody {
  key: string;
  title: string;
  url: string;
  /** ISO date and time of retrieval. */
  retrieved_at: string;
  /** Hash of the bytes as retrieved. */
  raw_sha256: string;
  /** Hash of the text that claims quote. */
  text_sha256: string;
  /** "as-is", or the name of the documented extraction that produced the text. */
  extraction: string;
  normalizer: string;
  rights_status: string;
  /** Exact beginnings of the lines that start a section, for showing a whole section to a reviewer. */
  section_starts?: string[];
  /** The text is known to differ from the source, for example misread by a scanner. No claim may quote it. */
  not_safe_to_quote?: true;
  /** Why the hub hands out its own copy of the text. Left out, everyone reads the source at `url`. */
  copy_kept?: string;
}

export interface ReceiptBody {
  claim: string;
  checker: string;
  inputs: string[];
  outcome: "pass" | "fail";
  reason?: string;
}

/** Rights statuses under which a bundle may carry the full snapshot text, if a copy is kept at all. */
export const OPEN_RIGHTS = ["public_domain", "open_license"];
