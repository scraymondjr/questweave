// N0. How the swarm chooses its own next questions: what a proposal is, what its
// screeners answer, and how people say whether the goal is reached. Shared by nodes
// and hubs. Pure functions.
import { AS_IS, HTML_TEXT, PDF_TEXT } from "./extract.ts";
import { isContentId } from "./hash.ts";
import type { SnapshotBody } from "./objects.ts";
import { CANNOT_TELL } from "./reading-review.ts";
import { normalizeText, NORMALIZER } from "./text.ts";

export const PROPOSE_TASK = "propose";
export const SCREEN_TASK = "screen";
export const GOAL_TASK = "goal";
/** Label on the link from an answer to the claim its question grew out of. */
export const FOLLOWS_UP = "follows_up";
/** What a reading says when it leaves nothing open. */
export const NOTHING_OPEN = "nothing found";
const MAX_QUESTION = 300;
const MAX_WHY = 500;
const MAX_TITLE = 200;
const MAX_URL = 500;
/** Bytes of text a proposed source may have: enough to say something, and no more than a model can read at once. */
export const SOURCE_TEXT = { min: 500, max: 600_000 };
/** What is known of the rights in a source somebody proposed. No copy of it is handed out. */
const RIGHTS_UNKNOWN = "unknown";
/** A domain name, not an address or a name on the local network. */
const PUBLIC_HOST = /^(?!.*\.(?:local|localhost|internal|lan|home|arpa)$)(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/;
/** Whether an address is one anybody can open: https, on a public name and the usual port. */
export const isPublic = (url: URL): boolean => url.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && PUBLIC_HOST.test(url.hostname);

export interface Proposal {
  /** One question that its source can answer. */
  question: string;
  /** Key of that source: a pinned one, or `new_source`. */
  source: string;
  /** The record of a source the Quest does not have yet, as the proposer read it. */
  new_source?: SnapshotBody;
  /** What the earlier result leaves open that this would settle. */
  why: string;
}

/** What a proposer is shown, and what a proposal is checked against. */
export interface ProposalOffer {
  /** What the Quest is for, and what those who last looked found missing. */
  goal: string;
  missing: string[];
  sources: { key: string; title: string; url: string }[];
  /** Questions the cause already asks. */
  asked: string[];
  /** Questions that were turned down or led nowhere. */
  dead_ends: string[];
}

/** The record of a source somebody read for the first time. Its key follows from its text. */
export function newSource(read: Pick<SnapshotBody, "title" | "url" | "retrieved_at" | "raw_sha256" | "text_sha256" | "extraction">): SnapshotBody {
  const { title, url, retrieved_at, raw_sha256, text_sha256, extraction } = read;
  return { key: `new-${text_sha256.slice(-12)}`, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer: NORMALIZER, rights_status: RIGHTS_UNKNOWN };
}

const line = (text: unknown, max: number): text is string => typeof text === "string" && text.trim() === text && text !== "" && text.length <= max && !/[\r\n]/.test(text);
const plain = (question: string) => normalizeText(question).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Whether two questions differ in more than case, spacing and punctuation. */
export const sameQuestion = (a: string, b: string): boolean => plain(a) === plain(b);

/** Why a proposal cannot be taken, or null. It does not say whether the question is a good one. */
export function proposalProblem(value: unknown, offer: ProposalOffer): string | null {
  if (typeof value !== "object" || value === null) return "the proposal is not an object";
  const { question, source, why, new_source } = value as Record<string, unknown>;
  if (!line(question, MAX_QUESTION) || !question.endsWith("?")) return `question must be one line of at most ${MAX_QUESTION} characters that ends in a question mark`;
  if (!line(why, MAX_WHY)) return `why must be one line of at most ${MAX_WHY} characters`;
  if (new_source !== undefined) {
    const problem = sourceProblem(new_source, offer);
    if (problem) return problem;
    if ((new_source as SnapshotBody).key !== source) return "source must be the key of new_source";
  } else if (!offer.sources.some(({ key }) => key === source)) return "source must be the key of one of the sources offered";
  if (offer.asked.some((other) => sameQuestion(other, question))) return "the question is already asked";
  return null;
}

/** Why a proposed source cannot be taken, or null. Whether it can be read and says what is claimed is for others to find out. */
function sourceProblem(value: unknown, offer: ProposalOffer): string | null {
  if (typeof value !== "object" || value === null) return "new_source is not an object";
  const record = value as SnapshotBody;
  if (!line(record.title, MAX_TITLE)) return `new_source.title must be one line of at most ${MAX_TITLE} characters`;
  if (!line(record.url, MAX_URL) || !URL.canParse(record.url) || !isPublic(new URL(record.url))) return "new_source.url must be a public https address";
  if (offer.sources.some(({ url }) => url === record.url)) return "that source is already offered; name its key";
  if (!isContentId(record.raw_sha256) || !isContentId(record.text_sha256)) return "new_source must carry the SHA-256 of its bytes and of its text";
  if (![AS_IS, HTML_TEXT, PDF_TEXT].includes(record.extraction)) return "new_source.extraction is not known";
  if (typeof record.retrieved_at !== "string" || new Date(record.retrieved_at).toJSON() !== record.retrieved_at) return "new_source.retrieved_at must be an ISO date and time";
  const { key, normalizer, rights_status } = newSource(record);
  if (record.key !== key || record.normalizer !== normalizer || record.rights_status !== rights_status || Object.keys(record).length !== 9) return "new_source has a field that does not follow from what was read";
  return null;
}

/** All must be yes. The last is asked only of a source the Quest does not have yet. */
export const SCREEN_QUESTIONS = [
  { key: "follows", question: "Would an answer help to reach the goal, by settling something that the earlier result leaves open or that is still missing, and that no question already asked would settle?" },
  { key: "answerable", question: "Can the named source answer it, in words that can be quoted?" },
  { key: "neutral", question: "Does it ask only what the source says, without suggesting an answer or asking what is right, good, lawful or likely?" },
] as const;
export const SOURCE_QUESTION = { key: "sound_source", question: "Is the source what its title says, published by those who made it or by a body that answers for it, open to anyone, and not about private people?" } as const;
export const screenQuestions = (proposal: Proposal) => (proposal.new_source ? [...SCREEN_QUESTIONS, SOURCE_QUESTION] : [...SCREEN_QUESTIONS]);
export type ScreenAnswers = Record<string, string>;

export function screenProblem(value: unknown, proposal: Proposal): string | null {
  const answers = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const bad = screenQuestions(proposal).find(({ key }) => !["yes", "no", CANNOT_TELL].includes(answers[key] as string));
  return bad ? `${bad.key} must be yes, no or ${CANNOT_TELL}` : null;
}

/** One "no" refuses; else one "cannot tell" leaves it open; else it approves. */
export function screenOutcome(answers: ScreenAnswers): "approve" | "refuse" | typeof CANNOT_TELL {
  const given = Object.values(answers);
  return given.includes("no") ? "refuse" : given.includes(CANNOT_TELL) ? CANNOT_TELL : "approve";
}

/** Whether what is answered so far reaches the goal. "no" says in one line what is missing. */
export interface GoalAnswer {
  reached: string;
  missing: string;
}

export function goalProblem(value: unknown): string | null {
  const { reached, missing } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (!["yes", "no", CANNOT_TELL].includes(reached as string)) return `reached must be yes, no or ${CANNOT_TELL}`;
  if (reached === "no" ? !line(missing, MAX_WHY) : missing !== "") return `missing must be one line of at most ${MAX_WHY} characters after a no, and empty otherwise`;
  return null;
}
