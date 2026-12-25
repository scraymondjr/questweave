// L4. The blind review packet. This function's three arguments are everything a
// reviewer is ever shown: the claim, the snapshot it quotes, and the rubric.
// It takes no database handle, so it cannot reach anything a worker wrote
// beside the claim.
import type { Rubric } from "../charter/index.ts";
import { type ClaimBody, objectId, PACKET } from "../protocol/index.ts";

/** Bytes of snapshot text shown on each side of the quote. */
const CONTEXT_BYTES = 400;

export interface ReviewPacket {
  claim: ClaimBody;
  /** The quoted span with its surroundings, cut from the pinned snapshot. */
  excerpt: { snapshot: string; start: number; end: number; text: string };
  rubric: { id: string; question: string; answers: string[] };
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
