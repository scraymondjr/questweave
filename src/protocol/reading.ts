// N0. A reading: a claim that states what a passage says, as the answer to a
// question its task asked. Its `proposition` is the reading itself.
import { isContentId } from "./hash.ts";
import type { ClaimBody } from "./objects.ts";

/** Types of the tasks that ask for a reading and for a review of one. A node that cannot read leaves both out. */
export const READING_TASK = "reading";
export const READING_REVIEW_TASK = "reading_review";
/** The one wording of a reading that says the passage holds no answer. It is reviewed like any other. */
export const NOT_ANSWERED = "The passage does not answer this.";

const MAX_QUOTES = 10;
const MAX_RESTS_ON = 10;
const MAX_QUESTION = 500;
const MAX_TEXT = 1_000;

const isText = (value: unknown, max: number) => typeof value === "string" && value.trim() !== "" && value.length <= max;
const hasExactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.keys(value).sort().join() === [...keys].sort().join();

/** Says why a claim that has a `reading` is not well formed, or null if it is. */
export function readingProblem(body: Record<string, unknown>): string | null {
  const { rests_on, ...reading } = (body.reading ?? {}) as Record<string, unknown>;
  if (!hasExactly(reading, ["question", "quotes", "leaves_open"])) return "a reading has exactly question, quotes and leaves_open, and rests_on if it builds on other claims";
  if (rests_on !== undefined && !(Array.isArray(rests_on) && rests_on.length > 0 && rests_on.length <= MAX_RESTS_ON && rests_on.every(isContentId) && new Set(rests_on).size === rests_on.length)) {
    return `rests_on must list 1 to ${MAX_RESTS_ON} different claim ids`;
  }
  if (body.class !== "S") return "a reading must be class S";
  if (body.terms !== undefined || body.table !== undefined) return "a reading states no terms and no table";
  if (!isText(body.proposition, MAX_TEXT)) return `a reading is at most ${MAX_TEXT} characters`;
  if (!isText(reading.question, MAX_QUESTION)) return `question must be text of at most ${MAX_QUESTION} characters`;
  if (!isText(reading.leaves_open, MAX_TEXT)) return `leaves_open must be text of at most ${MAX_TEXT} characters; write "nothing found" if so`;
  const { quotes } = reading;
  if (!Array.isArray(quotes) || quotes.length === 0 || quotes.length > MAX_QUOTES) return `a reading has 1 to ${MAX_QUOTES} quotes`;
  for (const quote of quotes) {
    if (!hasExactly(quote, ["quote", "start", "end"]) || typeof quote.quote !== "string" || !Number.isInteger(quote.start) || !Number.isInteger(quote.end)) {
      return "each quote of a reading has exactly quote, start and end";
    }
  }
  if (new Set(quotes.map((quote) => `${quote.start} ${quote.end}`)).size !== quotes.length) return "a reading gives one quote twice";
  const [first] = quotes;
  if (first.quote !== body.quote || first.start !== body.start || first.end !== body.end) return "the claim's own quote must be the reading's first quote";
  return null;
}

// --- Levels of checking ---

export const LEVELS = {
  "quote checked": "Code found the exact words in the pinned source. Nothing here says what they mean",
  "total recomputed": "Code also recomputed the figures from the cited rows of the pinned table",
  "reading reviewed": "Two people's nodes each accepted the reading, without seeing the other's answer",
  "human confirmed": "A person, not a program, agreed with the claim, on top of the checks above",
} as const;
export type Level = keyof typeof LEVELS;

/** The highest level a verified claim has reached. */
export function claimLevel(body: ClaimBody, humanConfirmed: boolean): Level {
  if (humanConfirmed) return "human confirmed";
  return body.reading ? "reading reviewed" : body.table ? "total recomputed" : "quote checked";
}
