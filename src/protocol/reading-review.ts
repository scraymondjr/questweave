// N0. The review of a reading: four questions, answered one by one, each with the
// exact words the answer rests on. The overall view is never asked for; code
// works it out. Shared by nodes, hubs and importers.
import type { ClaimBody } from "./objects.ts";
import { sectionAround } from "./section.ts";
import { normalizeText } from "./text.ts";

export const READING_REVIEW = "ReadingReview";
export const CANNOT_TELL = "cannot_tell";
const MAX_WORDS = 5;
const MAX_WORDS_LENGTH = 1_000;

/** Where the words behind an answer may come from. `section` includes the quotes; `earlier_results` are the claims a reading rests on. */
type Place = "reading" | "quotes" | "section" | "earlier_results";
export type QuestionKey = "supported" | "answers_question" | "adds_or_changes" | "limit_unmentioned";

interface Question {
  key: QuestionKey;
  question: string;
  /** The answer an acceptable reading gets. */
  good: "yes" | "no";
  words: { yes: Place[]; no: Place[] };
}
const QUESTIONS: Question[] = [
  { key: "supported", question: "Do the quotes alone support every part of the reading, apart from the name of the source?", good: "yes", words: { yes: ["quotes"], no: ["reading"] } },
  { key: "answers_question", question: "Does the reading answer the question asked?", good: "yes", words: { yes: ["reading"], no: ["reading"] } },
  {
    key: "adds_or_changes",
    question: "Would the reading mislead about what the source says: a different or invented actor, duty, number, date or condition, or must for may?",
    good: "no",
    words: { yes: ["reading", "quotes"], no: ["quotes"] },
  },
  { key: "limit_unmentioned", question: "Does the section hold a limit or an exception that makes the reading wrong as an answer to its question, and that neither the reading nor leaves_open mentions?", good: "no", words: { yes: ["section"], no: ["section"] } },
];

/** The same four for a reading that rests on earlier results: whether it follows from them and the quotes together. */
const COMBINED: Question[] = [
  { ...QUESTIONS[0]!, question: "Do the quotes and the earlier results together support every part of the reading, apart from the name of the source?", words: { yes: ["quotes", "earlier_results"], no: ["reading"] } },
  QUESTIONS[1]!,
  { ...QUESTIONS[2]!, words: { yes: ["reading", "quotes", "earlier_results"], no: ["quotes", "earlier_results"] } },
  {
    ...QUESTIONS[3]!,
    question: "Do the section or the earlier results hold a limit or an exception that makes the reading wrong as an answer to its question, and that neither the reading nor leaves_open mentions?",
    words: { yes: ["section", "earlier_results"], no: ["section", "earlier_results"] },
  },
];

const rubric = (id: string, questions: Question[]) => ({
  id,
  questions: questions.map(({ key, question, words }) => ({ key, question, words })),
  answers: ["yes", "no", CANNOT_TELL],
  note:
    "Answer all four, one by one. Give with each yes or no the exact words it rests on, copied from where `words` says. " +
    `Answer ${CANNOT_TELL}, with no words, when you cannot tell. ` +
    "3 is no for other words with the same meaning, for saying what kind of source it is, and for leaving out a detail. It is yes for a title, number or date of the source that the section does not show. " +
    "4 is no for a further detail, a duty of somebody else, or a general power to make exemptions: yes needs a reader who trusts the reading to get the question's answer wrong. " +
    "If the reading says that the passage does not answer the question: 1 and 2 are yes if nothing shown answers it; 4 is yes, with the words, if something does.",
});
/** What a reviewer of a reading is asked. It says where each answer's words must come from, but not which answers accept. */
export const READING_RUBRIC = rubric("reading-four-questions@2", QUESTIONS);
export const COMBINED_RUBRIC = rubric("combined-four-questions@2", COMBINED);
export const rubricFor = (claim: ClaimBody) => (claim.reading?.rests_on ? COMBINED_RUBRIC : READING_RUBRIC);

export interface ReadingAnswer {
  answer: string;
  /** Exact words from the reading, its quotes or the section, as the question says. */
  words: string[];
}
export type ReadingAnswers = Record<QuestionKey, ReadingAnswer>;

/** What a reviewer signs and a bundle publishes. It holds nothing written freely: every word stands in the claim or the source. */
export interface ReadingReviewBody {
  hub: string;
  claim: string;
  rubric: string;
  /** The bytes of the source the reviewer was shown. */
  section: { start: number; end: number };
  answers: ReadingAnswers;
  model: string;
  model_version: string;
}

/**
 * Why these are not four complete answers with real words behind them, or null.
 * `section` is the text the reviewer was shown; null if it is not at hand, and
 * then words that may come from the section go unchecked. `premises` are the
 * claims the reading rests on.
 */
export function answersProblem(answers: unknown, claim: ClaimBody, section: string | null, premises: ClaimBody[] = []): string | null {
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return "a review of a reading needs answers";
  const given = answers as Record<string, ReadingAnswer | undefined>;
  const extra = Object.keys(given).find((key) => !QUESTIONS.some((question) => question.key === key));
  if (extra !== undefined) return `there is no question ${extra}`;
  const places: Record<Place, string[] | null> = {
    reading: [claim.proposition],
    quotes: claim.reading!.quotes.map((quote) => quote.quote),
    section: section === null ? null : [section],
    earlier_results: premises.flatMap((premise) => [premise.proposition, ...(premise.reading?.quotes ?? [premise]).map((quote) => quote.quote)]),
  };
  for (const { key, words: from } of rubricFor(claim).questions) {
    const own = given[key];
    if (typeof own !== "object" || own === null) return `question ${key} is not answered`;
    if (Object.keys(own).sort().join() !== "answer,words") return `${key} needs exactly answer and words`;
    if (!READING_RUBRIC.answers.includes(own.answer)) return `${key}: the answer must be one of ${READING_RUBRIC.answers.join(", ")}`;
    const { words } = own;
    if (!Array.isArray(words) || words.length > MAX_WORDS) return `${key}: words must be a list of at most ${MAX_WORDS}`;
    if (own.answer === CANNOT_TELL) {
      if (words.length > 0) return `${key}: ${CANNOT_TELL} is given without words`;
      continue;
    }
    if (words.length === 0) return `${key}: no words given for the answer`;
    const allowed = from[own.answer as "yes" | "no"];
    for (const word of words) {
      if (typeof word !== "string" || normalizeText(word) === "" || word.length > MAX_WORDS_LENGTH) return `${key}: words must be non-empty text of at most ${MAX_WORDS_LENGTH} characters`;
      const known = allowed.every((place) => places[place] !== null);
      if (known && !allowed.some((place) => places[place]!.some((text) => normalizeText(text).includes(normalizeText(word))))) {
        return `${key}: ${JSON.stringify(word)} does not occur in the ${allowed.join(" or ")}`;
      }
    }
  }
  return null;
}

/** One fault found refuses. Otherwise one `cannot_tell` leaves the reviewer undecided. */
export function readingOutcome(answers: ReadingAnswers): "accept" | "refuse" | typeof CANNOT_TELL {
  const given = QUESTIONS.map(({ key, good }) => ({ answer: answers[key].answer, good }));
  if (given.some(({ answer, good }) => answer !== CANNOT_TELL && answer !== good)) return "refuse";
  return given.some(({ answer }) => answer === CANNOT_TELL) ? CANNOT_TELL : "accept";
}

/** Why a published review does not hold as a review of this claim, or null. Without the text its section cannot be checked. */
export function readingReviewProblem(body: ReadingReviewBody, claim: ClaimBody, text: Uint8Array | null, starts: string[] | undefined, premises: ClaimBody[] = []): string | null {
  const { id } = rubricFor(claim);
  if (body.rubric !== id) return `its rubric is not ${id}`;
  const { start, end } = body.section ?? {};
  if (!Number.isInteger(start) || !Number.isInteger(end) || claim.reading!.quotes.some((quote) => quote.start < start || quote.end > end)) return "it names no section that holds the quotes";
  if (text) {
    const right = sectionAround(text, starts, claim.reading!.quotes);
    if (start !== right.start || end !== right.end) return "the reviewer was not shown the section the source's rule gives";
  }
  return answersProblem(body.answers, claim, text && new TextDecoder().decode(text.subarray(start, end)), premises);
}
