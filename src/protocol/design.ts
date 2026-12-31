// N0. Designs: what a trusted person may propose as the answer to a Quest that asks
// for one, how others attack it, and what its referees answer. Shared
// by nodes and hubs. Pure functions.
import { CANNOT_TELL } from "./reading-review.ts";

export const DESIGN_TASK = "design";
export const ATTACK_TASK = "attack";
export const WEIGH_TASK = "weigh";
export const isDesignWork = (type: string): boolean => [DESIGN_TASK, ATTACK_TASK, WEIGH_TASK].includes(type);

const MAX_TITLE = 120;
const MAX_TEXT = 2_000;
const MAX_RESTS = 20;

/** The parts of a design that are written out, and what each says. */
export const DESIGN_PARTS = [
  { key: "how", asks: "how it works, step by step, and who does what" },
  { key: "stops", asks: "how it does the job of what it replaces" },
  { key: "holds", asks: "what each party holds or learns about a user" },
  { key: "weak", asks: "its weakest point, as far as the author can tell" },
] as const;

export interface Design {
  title: string;
  how: string;
  stops: string;
  holds: string;
  weak: string;
  /** Checked answers it builds on, by claim id. */
  rests_on: string[];
  /** The broken design it repairs, by its id on the hub. */
  revises?: string;
}

/** What somebody who proposes a design is shown, and what it is checked against. */
export interface DesignOffer {
  goal: string;
  answers: { id: string; question: string; result: string }[];
  /** Designs so far. Those that broke say how. */
  designs: { id: string; state: string; design: Design; broken_by: Attack[] }[];
}

export interface Attack {
  /** Whether the attacker found one that works: yes, no, or cannot_tell if they did not look properly. */
  works: string;
  /** What to do, or what was tried and why it fails. */
  steps: string;
  /** What it achieves; empty if nothing works. */
  effect: string;
}

const text = (value: unknown, max: number): value is string => typeof value === "string" && value.trim() === value && value !== "" && value.length <= max;

/** Why a design cannot be taken, or null. It does not say whether it is a good one. */
export function designProblem(value: unknown, offer: DesignOffer): string | null {
  if (typeof value !== "object" || value === null) return "the design is not an object";
  const design = value as Record<string, unknown>;
  const { title, rests_on, revises } = design;
  if (!text(title, MAX_TITLE) || /[\r\n]/.test(title)) return `title must be one line of at most ${MAX_TITLE} characters`;
  const bad = DESIGN_PARTS.find(({ key }) => !text(design[key], MAX_TEXT));
  if (bad) return `${bad.key} must be text of at most ${MAX_TEXT} characters, with no white space at either end`;
  if (!Array.isArray(rests_on) || rests_on.length === 0 || rests_on.length > MAX_RESTS || new Set(rests_on).size !== rests_on.length) return `rests_on must list 1 to ${MAX_RESTS} different earlier answers`;
  if (rests_on.some((id) => !offer.answers.some((answer) => answer.id === id))) return "rests_on names something that is not one of the answers offered";
  if (revises !== undefined && !offer.designs.some(({ id, state }) => id === revises && state === "broken")) return "revises must be the id of a broken design";
  if (offer.designs.some((other) => other.design.title.toLowerCase() === title.toLowerCase())) return "there is already a design with that title";
  if (Object.keys(design).some((key) => !["title", "rests_on", "revises", ...DESIGN_PARTS.map((part) => part.key)].includes(key))) return "the design has a field that is not known";
  return null;
}

export function attackProblem(value: unknown): string | null {
  const { works, steps, effect } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (works !== "yes" && works !== "no" && works !== CANNOT_TELL) return `works must be yes, no or ${CANNOT_TELL}`;
  if (!text(steps, MAX_TEXT)) return `steps must be text of at most ${MAX_TEXT} characters, with no white space at either end`;
  if (works === "yes" ? !text(effect, MAX_TEXT) : effect !== "") return `effect must be text of at most ${MAX_TEXT} characters after a yes, and empty otherwise`;
  return null;
}

/** What referees are asked: all must be yes for an attack to break the design, or for a failed one to count for it. */
export const weighQuestions = (works: string): { key: string; question: string }[] =>
  works === "yes"
    ? [
        { key: "follows", question: "Do the steps work against the design as it is written, without assuming anything that it rules out?" },
        { key: "reaches_aim", question: "Would they achieve the aim of this kind of attack, and not only something less?" },
        { key: "worse", question: "Is the design weaker against this attack than what it is meant to replace?" },
      ]
    : [
        { key: "tried", question: "Does it name at least one specific weakness of this kind that it looked for in this design, rather than decline, generalise or repeat the design?" },
        { key: "holds", question: "Does the design as it is written give the reason why each weakness it names does not work?" },
      ];

export function weighProblem(value: unknown, questions: { key: string }[]): string | null {
  const answers = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const bad = questions.find(({ key }) => !["yes", "no", CANNOT_TELL].includes(answers[key] as string));
  return bad ? `${bad.key} must be yes, no or ${CANNOT_TELL}` : null;
}
