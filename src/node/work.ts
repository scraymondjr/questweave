// Node side. What a scripted worker does with a task. It makes no model call, and
// everything it submits is copied from the pinned snapshot by code. A worker that
// runs a contributor's own model is in model-worker.ts.
import { checkQuoteOffset, type ClaimBody, quoteHasTerms, sumTable, type TableAsk, tableProposition } from "../protocol/index.ts";

/** Lines longer than this are narrowed to the sentence around the anchor. */
const MAX_QUOTE_CHARS = 600;

/**
 * The line of the snapshot that first contains the anchor (ignoring case), or
 * its sentence if the line is long, with byte offsets into the snapshot.
 */
export function findQuote(text: Uint8Array, anchor: string): { quote: string; start: number; end: number } | null {
  const whole = new TextDecoder().decode(text);
  const at = whole.toLowerCase().indexOf(anchor.toLowerCase());
  if (at < 0) return null;
  let from = whole.lastIndexOf("\n", at) + 1;
  let to = whole.indexOf("\n", at);
  if (to < 0) to = whole.length;
  if (to - from > MAX_QUOTE_CHARS) {
    const before = whole.lastIndexOf(". ", at);
    if (before >= from) from = before + 2;
    const after = whole.indexOf(". ", at + anchor.length);
    if (after >= 0 && after < to) to = after + 1;
  }
  while (from < to && /\s/.test(whole[from]!)) from++;
  while (to > from && /\s/.test(whole[to - 1]!)) to--;
  const bytes = (chars: number) => Buffer.byteLength(whole.slice(0, chars), "utf8");
  return { quote: whole.slice(from, to), start: bytes(from), end: bytes(to) };
}

export interface TaskSpec {
  instruction: string;
  role?: string;
  inputs?: { snapshot: string }[];
  params?: { anchor?: string; evidence_type?: string; class?: "D" | "S"; normalizer?: string; table?: TableAsk; [name: string]: unknown };
}

/** The one proposition the current rubric can test: that the quote contains a term. */
export const mentions = (term: string) => `The quoted passage mentions "${term}".`;

/** Builds the claim a work task asks for, or null if the snapshot does not hold what it asks about. */
export function workClaim(spec: TaskSpec, snapshot: string, text: Uint8Array): ClaimBody | null {
  const shared = {
    snapshot,
    evidence_type: spec.params?.evidence_type ?? "",
    class: spec.params?.class ?? "S",
    normalizer: spec.params?.normalizer ?? "text-v1",
  };
  if (spec.params?.table) {
    const summed = sumTable(text, spec.params.table);
    if (!summed.ok) return null;
    const { table, first } = summed;
    return { ...shared, ...first, quote: new TextDecoder().decode(text.subarray(first.start, first.end)), proposition: tableProposition(table), table };
  }
  const anchor = spec.params?.anchor;
  if (!anchor) return null;
  const found = findQuote(text, anchor);
  if (!found) return null;
  return {
    ...shared,
    quote: found.quote,
    start: found.start,
    end: found.end,
    proposition: mentions(anchor),
    terms: [anchor],
  };
}

export interface Packet {
  claim: ClaimBody;
  rubric: { id: string; answers: string[] };
}

/**
 * An honest scripted review: re-check the quote against the snapshot the node
 * fetched itself, then apply the rubric's plain rule.
 */
export function honestReview(packet: Packet, text: Uint8Array): { answer: string; reason: string } {
  if (packet.claim.reading) throw new Error("a script cannot review what a passage says");
  const located = checkQuoteOffset(text, packet.claim);
  if (located.outcome !== "pass") return { answer: "not_supported", reason: `quote not found at the stated offsets: ${located.reason}` };
  const terms = packet.claim.terms ?? [];
  if (!quoteHasTerms(packet.claim.quote, terms)) return { answer: "not_supported", reason: `the quote does not contain: ${terms.join(", ")}` };
  return { answer: "supported", reason: "the quote is in the snapshot and contains every stated term" };
}
