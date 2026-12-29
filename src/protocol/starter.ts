// N0. A hub's first tests, made from the pinned source alone. The good one is a
// sentence of the source, word for word, so it says what its quote says; the
// false one is such a sentence with one fact changed. No person has to say which
// is which. They are easy, and easy to tell from real work: they keep out a model
// that cannot compare two sentences, not somebody who means to cheat.
import { contentId } from "./hash.ts";
import type { ClaimBody } from "./objects.ts";
import { spoiled } from "./spoil.ts";
import { NORMALIZER } from "./text.ts";
import type { Expected } from "./trust.ts";

const MIN_WORDS = 10;
const MAX_LENGTH = 400;
/** A full stop after one of these does not end a sentence. */
const ABBREVIATED = /\b(?:[A-Z]|No|Inc|Ltd|Co|St|Mr|Ms|Mrs|Dr|vs?|etc|e\.g|i\.e|p|pp|Pub|Stat|Stan|Eng)\.$/;
/** What a caption or a heading starts with. */
const CAPTION = /^(?:Figure|Table|Note|Source|Appendix|Section)\b/;

/** Addresses, notices, citations and pointers to another place in the document: they say nothing about the subject. */
const ASIDE = /https?:|@|§|\b(?:Stat|Pub|Id|Eng|pp?)\.|\bL\. \d|\b(?:Appendix|Appendices|[Ss]ections?|Figures?|Tables?|[Ll]icen[cs]e|copyright|will be closed)\b/;

/** Whole sentences that stand once in the text. */
function sentences(text: string): string[] {
  return text.split("\n").flatMap((line) => {
    const pieces = line.split(/(?<=[.!?]) (?=[A-Z])/);
    return pieces.filter(
      (piece, i) =>
        /^[A-Z].*\.$/.test(piece) && !ABBREVIATED.test(piece) && !(i > 0 && ABBREVIATED.test(pieces[i - 1]!)) && !CAPTION.test(piece) && !ASIDE.test(piece) &&
        piece.length <= MAX_LENGTH && piece.split(" ").length >= MIN_WORDS && text.split(piece).length === 2,
    );
  });
}

/** Tests from one source, good and false in turn, each from a sentence of its own. */
export function starters(source: Uint8Array, evidenceType: string): { body: ClaimBody; expected: Expected }[] {
  const text = new TextDecoder().decode(source);
  const snapshot = contentId(source);
  return sentences(text)
    .flatMap((sentence) => {
      const start = Buffer.byteLength(text.slice(0, text.indexOf(sentence)));
      const quote = { quote: sentence, start, end: start + Buffer.byteLength(sentence) };
      const question = `What does the source state in the sentence that begins "${sentence.split(" ").slice(0, 6).join(" ")}"?`;
      const body: ClaimBody = { snapshot, ...quote, proposition: sentence, evidence_type: evidenceType, class: "S", normalizer: NORMALIZER, reading: { question, quotes: [quote], leaves_open: "nothing found" } };
      const [changed] = spoiled(body);
      return changed ? [{ body, changed }] : [];
    })
    .map(({ body, changed }, i) => (i % 2 === 0 ? { body, expected: "accept" } : { body: changed, expected: "refuse" }));
}
