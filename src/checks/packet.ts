// L4. The blind review packets. The arguments of these functions are everything a
// reviewer is ever shown: the claim, the snapshot it quotes, and the rubric (for
// a reading, the source's section rule, since its rubric is fixed). They take no
// database handle, so they cannot reach anything a worker wrote beside the claim.
import type { Rubric } from "../charter/index.ts";
import { type ClaimBody, objectId, PACKET, type READING_RUBRIC, rubricFor, sectionAround } from "../protocol/index.ts";

/** Bytes of snapshot text shown on each side of the quote. */
const CONTEXT_BYTES = 400;

interface Shown {
  claim: ClaimBody;
  /** The quoted span with its surroundings, cut from the pinned snapshot. */
  excerpt: { snapshot: string; start: number; end: number; text: string };
}
export interface ReviewPacket extends Shown {
  rubric: { id: string; question: string; answers: string[] };
}
/** For a reading the excerpt is the whole section around its quotes. */
export interface ReadingPacket extends Shown {
  rubric: typeof READING_RUBRIC;
  /** The claims it rests on, in the order it names them. */
  premises?: ClaimBody[];
}

export function buildReadingPacket(claim: ClaimBody, snapshot: Uint8Array, sectionStarts: string[] | undefined, premises: ClaimBody[] = []): { hash: string; packet: ReadingPacket } {
  const { start, end } = sectionAround(snapshot, sectionStarts, claim.reading!.quotes);
  const text = new TextDecoder().decode(snapshot.subarray(start, end));
  const packet: ReadingPacket = { claim, excerpt: { snapshot: claim.snapshot, start, end, text }, rubric: rubricFor(claim), ...(premises.length > 0 ? { premises } : {}) };
  return { hash: objectId(PACKET, 1, packet), packet };
}

export function buildPacket(claim: ClaimBody, snapshot: Uint8Array, rubric: Rubric): { hash: string; packet: ReviewPacket } {
  // Widen to whole characters: never start or stop on a UTF-8 continuation byte.
  let start = Math.max(0, claim.start - CONTEXT_BYTES);
  let end = Math.min(snapshot.length, claim.end + CONTEXT_BYTES);
  while (start > 0 && (snapshot[start]! & 0xc0) === 0x80) start--;
  while (end < snapshot.length && (snapshot[end]! & 0xc0) === 0x80) end++;
  const packet: ReviewPacket = {
    claim,
    excerpt: { snapshot: claim.snapshot, start, end, text: new TextDecoder().decode(snapshot.subarray(start, end)) },
    rubric: { id: rubric.id, question: rubric.question, answers: rubric.answers },
  };
  return { hash: objectId(PACKET, 1, packet), packet };
}
