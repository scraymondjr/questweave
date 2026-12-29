// N0. A person's two scores as pure functions of logged inputs. Inputs are
// known-answer outcomes only: seeded canaries, deterministic checks and human
// audits. What other people answered is never an input. Work and review are
// scored apart: copying quotes well says nothing about reviewing well.

export const TRUST_OP = "trust.input";
export type TrustArea = "work" | "review";
/** `made`: refused a reading the hub made its test from. Reviewers accepted that one before, which is no proof, so it costs little. */
export type TrustKind = "canary" | "check" | "audit" | "made";

/** This many wrong among a person's last PLANTED_RECENT planted readings, and they get no more: each one is used up by an answer. */
export const PLANTED_FAILS_ALLOWED = 3;
export const PLANTED_RECENT = 10;

/** To propose follow-up questions, a person's last this many readings with a known answer are looked at. */
export const EXAM_LENGTH = 12;
export const EXAM_WRONG_ALLOWED = 1;
/** Right answers among them that each kind, good and false, must have. */
export const EXAM_EACH_KIND = 3;

export type Expected = "accept" | "refuse";

export interface TrustInput {
  /** Which of the person's two scores this counts toward. */
  area: TrustArea;
  kind: TrustKind;
  good: boolean;
  /** What was looked at: a canary, claim or receipt id. */
  ref: string;
  /** For a planted reading: the right answer. Seeded term claims are always false and leave it out. */
  expected?: Expected;
}

/** A failed canary counts as this many ordinary failures. */
export const CANARY_FAIL_WEIGHT = 4;
/** Below this review score a person is given no real review. */
export const MIN_REVIEW_TRUST = 0.4;
/** Reviews found right by a canary or a human that a person needs after a failed canary. */
export const PASSES_AFTER_FAILED_CANARY = 3;

export interface Trust {
  score: number;
  good: number;
  bad: number;
  canaryFails: number;
  inputs: number;
}

export interface ReviewTrust extends Trust {
  /** Whether the person may be given real reviews. */
  allowed: boolean;
  /** Reviews in a row they must now get right, on canaries or as audited, to be allowed again. */
  owed: number;
  /** Whether the person may also be given real reviews of readings. */
  readings: boolean;
  /** Kinds of planted reading they have yet to answer rightly, since their last failure, to be given real ones. */
  missing: Expected[];
  /** Their last failure was on a planted reading, so only planted readings and audits bring them back. */
  byReading: boolean;
  /** They got so many planted readings wrong that they are given no more, and so no real reading either. */
  spent: boolean;
}

/** score = (1 + good) / (2 + good + bad), with a failed canary weighing 4. Nobody's history yet is 0.5. */
export function trustScore(inputs: Pick<TrustInput, "kind" | "good">[]): Trust {
  let good = 0;
  let bad = 0;
  let canaryFails = 0;
  for (const input of inputs) {
    if (input.good) good += 1;
    else if (input.kind === "canary") {
      bad += CANARY_FAIL_WEIGHT;
      canaryFails += 1;
    } else bad += 1;
  }
  return { score: (1 + good) / (2 + good + bad), good, bad, canaryFails, inputs: inputs.length };
}

export function workTrust(inputs: TrustInput[]): Trust {
  return trustScore(inputs.filter((input) => input.area === "work"));
}

/**
 * The review score, and whether it gives review rights. Two things must hold:
 * the score is at least MIN_REVIEW_TRUST, and since the last failed canary the
 * person got PASSES_AFTER_FAILED_CANARY reviews right. A good history does not
 * excuse a failed canary, and work never counts.
 *
 * Reviewing readings needs more: a good planted reading accepted and a false one
 * refused since the last failure, so neither accepting nor refusing everything
 * is enough. The way back from failing a planted reading needs both as well.
 */
export function reviewTrust(inputs: TrustInput[]): ReviewTrust {
  const own = inputs.filter((input) => input.area === "review");
  const trust = trustScore(own);
  const lastFail = own.findLastIndex((input) => input.kind === "canary" && !input.good);
  const byReading = own[lastFail]?.expected !== undefined;
  const since = own.slice(lastFail + 1).filter((input) => input.good && (!byReading || input.expected !== undefined || input.kind === "audit"));
  const missing = (["accept", "refuse"] as const).filter((kind) => !since.some((input) => input.expected === kind));
  let owed = lastFail < 0 ? 0 : Math.max(0, PASSES_AFTER_FAILED_CANARY - since.length, byReading ? missing.length : 0);
  while ((1 + trust.good + owed) / (2 + trust.good + trust.bad + owed) < MIN_REVIEW_TRUST) owed++;
  const spent = own.filter((input) => input.expected !== undefined && input.kind !== "made").slice(-PLANTED_RECENT).filter((input) => !input.good).length >= PLANTED_FAILS_ALLOWED;
  const allowed = owed === 0;
  return { ...trust, allowed, owed, readings: allowed && missing.length === 0, missing, byReading: !allowed && byReading, spent };
}

export interface Exam {
  /** Whether the person may propose what the swarm works on next. */
  passed: boolean;
  /** Of their last EXAM_LENGTH readings with a known answer. */
  right: number;
  wrong: number;
}

/**
 * The exam that lets a person steer. It is never sat once and for all: it looks at
 * the latest known answers, and losing the right to review loses this one at
 * once. It shows skill, not good intent, so what it allows is limited elsewhere.
 */
export function exam(inputs: TrustInput[]): Exam {
  const known = inputs.filter((input) => input.area === "review" && input.expected !== undefined).slice(-EXAM_LENGTH);
  const right = known.filter((input) => input.good);
  const wrong = known.length - right.length;
  const both = (["accept", "refuse"] as const).every((kind) => right.filter((input) => input.expected === kind).length >= EXAM_EACH_KIND);
  return { passed: known.length === EXAM_LENGTH && wrong <= EXAM_WRONG_ALLOWED && both && reviewTrust(inputs).readings, right: right.length, wrong };
}
