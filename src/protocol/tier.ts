// N0. How far a person is trusted, as one level worked out from the record. It
// belongs to the person, not to a key, and is looked at again each time: nobody is
// given a level, and losing what it rests on loses it at once.
import { exam, reviewTrust, type TrustInput } from "./trust.ts";

/** 1: may answer. 2: may review. 3: may suggest questions. 4: trusted, may propose and attack designs. */
export type Tier = 1 | 2 | 3 | 4;
export const TRUSTED: Tier = 4;

/** What level 4 asks for on top of level 3. */
export interface TierRules {
  /** Answers of theirs that other people accepted. */
  accepted: number;
  /** Least share of accepted among those that were settled. */
  share: number;
  /** Different days on which they gave those. */
  days: number;
}
export const TIER_RULES: TierRules = { accepted: 10, share: 0.8, days: 3 };

export interface Answered {
  accepted: boolean;
  at: number;
}

export function tierOf(inputs: TrustInput[], answers: Answered[], rules: TierRules = TIER_RULES): Tier {
  if (!reviewTrust(inputs).readings) return 1;
  if (!exam(inputs).passed) return 2;
  const good = answers.filter((answer) => answer.accepted);
  const days = new Set(good.map(({ at }) => Math.floor(at / 86_400_000))).size;
  return good.length >= rules.accepted && good.length / answers.length >= rules.share && days >= rules.days ? 4 : 3;
}
