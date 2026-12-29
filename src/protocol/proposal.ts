// N0. How the swarm chooses its own next questions: what a proposal is, and the
// three questions its screeners answer. Shared by nodes and hubs. Pure functions.
import { CANNOT_TELL } from "./reading-review.ts";
import { normalizeText } from "./text.ts";

export const PROPOSE_TASK = "propose";
export const SCREEN_TASK = "screen";
/** Label on the link from an answer to the claim its question grew out of. */
export const FOLLOWS_UP = "follows_up";
/** What a reading says when it leaves nothing open. */
export const NOTHING_OPEN = "nothing found";
const MAX_QUESTION = 300;
const MAX_WHY = 500;

export interface Proposal {
  /** One question that a pinned source can answer. */
  question: string;
  /** Key of that source. */
  source: string;
  /** What the earlier result leaves open that this would settle. */
  why: string;
}

/** What a proposer is shown, and what a proposal is checked against. */
export interface ProposalOffer {
  sources: { key: string; title: string }[];
  /** Questions the cause already asks. */
  asked: string[];
}

const plain = (question: string) => normalizeText(question).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Whether two questions differ in more than case, spacing and punctuation. */
export const sameQuestion = (a: string, b: string): boolean => plain(a) === plain(b);

/** Why a proposal cannot be taken, or null. It does not say whether the question is a good one. */
export function proposalProblem(value: unknown, offer: ProposalOffer): string | null {
  if (typeof value !== "object" || value === null) return "the proposal is not an object";
  const { question, source, why } = value as Record<string, unknown>;
  const line = (text: unknown, max: number): text is string => typeof text === "string" && text.trim() === text && text !== "" && text.length <= max && !/[\r\n]/.test(text);
  if (!line(question, MAX_QUESTION) || !question.endsWith("?")) return `question must be one line of at most ${MAX_QUESTION} characters that ends in a question mark`;
  if (!line(why, MAX_WHY)) return `why must be one line of at most ${MAX_WHY} characters`;
  if (!offer.sources.some(({ key }) => key === source)) return "source must be the key of one of the sources offered";
  if (offer.asked.some((other) => sameQuestion(other, question))) return "the question is already asked";
  return null;
}

/** All three must be yes. */
export const SCREEN_QUESTIONS = [
  { key: "follows", question: "Would an answer settle something that the earlier result leaves open, and that no question already asked would settle?" },
  { key: "answerable", question: "Can the named source answer it, in words that can be quoted?" },
  { key: "neutral", question: "Does it ask only what the source says, without suggesting an answer or asking what is right, good, lawful or likely?" },
] as const;
export type ScreenAnswers = Record<(typeof SCREEN_QUESTIONS)[number]["key"], string>;

export function screenProblem(value: unknown): string | null {
  const answers = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const bad = SCREEN_QUESTIONS.find(({ key }) => !["yes", "no", CANNOT_TELL].includes(answers[key] as string));
  return bad ? `${bad.key} must be yes, no or ${CANNOT_TELL}` : null;
}

/** One "no" refuses; else one "cannot tell" leaves it open; else it approves. */
export function screenOutcome(answers: ScreenAnswers): "approve" | "refuse" | typeof CANNOT_TELL {
  const given = Object.values(answers);
  return given.includes("no") ? "refuse" : given.includes(CANNOT_TELL) ? CANNOT_TELL : "approve";
}
