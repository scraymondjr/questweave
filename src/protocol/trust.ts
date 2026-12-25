// N0. Node trust as a pure function of logged inputs. Inputs are known-answer
// outcomes only: seeded canaries, deterministic checks and human audits. What
// other nodes answered is never an input.

export const TRUST_OP = "trust.input";
export type TrustKind = "canary" | "check" | "audit";

export interface TrustInput {
  kind: TrustKind;
  good: boolean;
  /** What was judged: a canary, claim or receipt id. */
  ref: string;
}

/** A failed canary counts as this many ordinary failures. */
export const CANARY_FAIL_WEIGHT = 4;
/** A node with no history starts here. */
export const TRUST_START = 0.5;

export interface Trust {
  score: number;
  good: number;
  bad: number;
  canaryFails: number;
  inputs: number;
}

/** score = (1 + good) / (2 + good + bad), with a failed canary weighing 4. */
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
