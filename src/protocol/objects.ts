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
}

export interface ReceiptBody {
  claim: string;
  checker: string;
  inputs: string[];
  outcome: "pass" | "fail";
  reason?: string;
}

/** Rights statuses under which a bundle may carry the full snapshot text. */
export const OPEN_RIGHTS = ["public_domain", "open_license"];
