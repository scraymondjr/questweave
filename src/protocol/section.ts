// N0. The part of a source shown to someone who reviews what a passage says. The
// rule travels with the source, so anyone can work out again what a reviewer saw.

/** Shown on each side of the quotes when a source has no section rule, or none starts before them. */
export const SECTION_WINDOW_BYTES = 4_000;

const NEWLINE = 10;
const startsAt = (text: Uint8Array, at: number, head: Uint8Array) => head.every((byte, i) => text[at + i] === byte);

/** Byte offsets of every line that begins with one of these exact beginnings. */
export function sectionHeads(text: Uint8Array, starts: string[]): number[] {
  const heads = starts.map((start) => new TextEncoder().encode(start));
  const found: number[] = [];
  for (let at = 0; at < text.length; ) {
    if (heads.some((head) => startsAt(text, at, head))) found.push(at);
    const newline = text.indexOf(NEWLINE, at);
    at = newline < 0 ? text.length : newline + 1;
  }
  return found;
}

/**
 * From the start of the section that holds the first quote to the end of the
 * section that holds the last. Without a section start at or before the first
 * quote: SECTION_WINDOW_BYTES on each side, widened to whole lines.
 */
export function sectionAround(text: Uint8Array, starts: string[] | undefined, quotes: { start: number; end: number }[]): { start: number; end: number } {
  const from = Math.min(...quotes.map((quote) => quote.start));
  const to = Math.max(...quotes.map((quote) => quote.end));
  const heads = sectionHeads(text, starts ?? []);
  const head = heads.findLast((at) => at <= from);
  if (head !== undefined) return { start: head, end: heads.find((at) => at >= to) ?? text.length };
  const before = Math.max(0, from - SECTION_WINDOW_BYTES);
  const after = text.indexOf(NEWLINE, Math.min(text.length, to + SECTION_WINDOW_BYTES));
  return { start: before === 0 ? 0 : text.lastIndexOf(NEWLINE, before - 1) + 1, end: after < 0 ? text.length : after };
}
