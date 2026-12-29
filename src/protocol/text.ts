// N0. The text-v1 normalizer and the deterministic checkers built on it. Pure
// functions over bytes, shared by nodes, hubs and bundle importers.
import { contentId, isContentId } from "./hash.ts";
import type { ClaimBody } from "./objects.ts";
import { readingProblem } from "./reading.ts";
import { CHECK_TABLE_SUM, checkTableSum, tableProblem } from "./table.ts";

export const NORMALIZER = "text-v1";

/**
 * text-v1: Unicode NFC, every run of white space (including no-break space)
 * becomes one space, ends trimmed. Case and punctuation are left alone.
 */
export function normalizeText(text: string): string {
  return text.normalize("NFC").replace(/[\s\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]+/g, " ").trim();
}

export const CHECK_SNAPSHOT_HASH = "snapshot_hash@1";
export const CHECK_QUOTE_OFFSET = "quote_offset_match@1";
export const CHECK_READING_QUOTES = "reading_quotes@1";

export interface CheckOutcome {
  outcome: "pass" | "fail";
  reason?: string;
}
const pass: CheckOutcome = { outcome: "pass" };
const fail = (reason: string): CheckOutcome => ({ outcome: "fail", reason });

/** The bytes are exactly the snapshot the id names. */
export function checkSnapshotHash(bytes: Uint8Array | null, snapshot: string): CheckOutcome {
  if (!isContentId(snapshot)) return fail("snapshot id is not a sha256 content id");
  if (!bytes) return fail("snapshot is not pinned here");
  const actual = contentId(bytes);
  return actual === snapshot ? pass : fail(`snapshot bytes hash to ${actual}`);
}

/** Says why a value is not a well-formed claim body, or null if it is. */
export function claimProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "claim is not an object";
  const body = value as Record<string, unknown>;
  const allowed = ["snapshot", "quote", "start", "end", "proposition", "evidence_type", "class", "normalizer", "terms", "stance", "table", "reading"];
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra) return `unknown claim field ${extra}`;
  if (!isContentId(body.snapshot)) return "snapshot must be a sha256 content id";
  for (const field of ["quote", "proposition", "evidence_type"]) {
    if (typeof body[field] !== "string" || (body[field] as string).trim() === "") return `${field} must be non-empty text`;
  }
  if (!Number.isInteger(body.start) || !Number.isInteger(body.end)) return "start and end must be integers";
  if (body.class !== "D" && body.class !== "S") return "class must be D or S";
  if (body.normalizer !== NORMALIZER) return `normalizer must be ${NORMALIZER}`;
  if (body.terms !== undefined && !(Array.isArray(body.terms) && body.terms.every((t) => typeof t === "string" && t.trim() !== ""))) {
    return "terms must be a list of non-empty text";
  }
  if (body.stance !== undefined && typeof body.stance !== "string") return "stance must be text";
  if (body.reading !== undefined) return readingProblem(body);
  return body.table === undefined ? null : tableProblem(body.table);
}

/**
 * The quote is in the snapshot at exactly the stated byte offsets: the bytes
 * [start, end) decode as UTF-8, do not begin or end with white space, and equal
 * the quote once both are normalized with text-v1.
 */
export function checkQuoteOffset(text: Uint8Array | null, body: ClaimBody): CheckOutcome {
  if (!text) return fail("snapshot is not pinned here");
  const { start, end } = body;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) {
    return fail(`offsets ${start}..${end} are outside the snapshot (${text.length} bytes)`);
  }
  let slice: string;
  try {
    slice = new TextDecoder("utf-8", { fatal: true }).decode(text.subarray(start, end));
  } catch {
    return fail("offsets do not fall on character boundaries");
  }
  // A continuation byte at either edge means the offsets cut a character in two.
  const cuts = (at: number) => at < text.length && (text[at]! & 0xc0) === 0x80;
  if (cuts(start) || cuts(end)) return fail("offsets do not fall on character boundaries");
  if (slice !== slice.trim()) return fail("offsets include white space around the quote");
  const quote = normalizeText(body.quote);
  if (quote === "") return fail("quote is empty");
  if (normalizeText(slice) !== quote) return fail("quote does not match the snapshot text at these offsets");
  return pass;
}

/** Every quote of a reading is in the snapshot at its stated offsets. */
export function checkReadingQuotes(text: Uint8Array | null, body: ClaimBody): CheckOutcome {
  if (!body.reading) return fail("the claim is not a reading");
  for (const [index, quote] of body.reading.quotes.entries()) {
    const { outcome, reason } = checkQuoteOffset(text, { ...body, ...quote });
    if (outcome === "fail") return fail(`quote ${index + 1}: ${reason}`);
  }
  return pass;
}

/** The checkers a claim must pass: totals must also be recomputed, and every quote of a reading checked. */
export const checkersFor = (body: ClaimBody): string[] => [
  CHECK_SNAPSHOT_HASH,
  CHECK_QUOTE_OFFSET,
  ...(body.table ? [CHECK_TABLE_SUM] : []),
  ...(body.reading ? [CHECK_READING_QUOTES] : []),
];

/** Runs a named checker; null for a checker this code does not know. */
export function runChecker(checker: string, text: Uint8Array | null, body: ClaimBody): CheckOutcome | null {
  if (checker === CHECK_SNAPSHOT_HASH) return checkSnapshotHash(text, body.snapshot);
  if (checker === CHECK_QUOTE_OFFSET) return checkQuoteOffset(text, body);
  if (checker === CHECK_TABLE_SUM) return checkTableSum(text, body);
  if (checker === CHECK_READING_QUOTES) return checkReadingQuotes(text, body);
  return null;
}

/** The plain rule scripted reviewers apply: every listed term occurs in the quote. */
export function quoteHasTerms(quote: string, terms: string[]): boolean {
  const haystack = normalizeText(quote).toLowerCase();
  return terms.length > 0 && terms.every((term) => haystack.includes(normalizeText(term).toLowerCase()));
}
