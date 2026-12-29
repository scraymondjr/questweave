// N0. Signed reviews and what a claim needs of them. A signed review: one key's answer on one claim. The reviewer signs it
// beside the result it hands in, and it is what a bundle publishes. It holds
// nothing the reviewer wrote freely and nothing about the task it came from.
import { objectId, open } from "./envelope.ts";
import { CLAIM, type ClaimBody } from "./objects.ts";
import { CANNOT_TELL, READING_REVIEW, type ReadingAnswers, type ReadingReviewBody, readingReviewProblem, readingOutcome, rubricFor } from "./reading-review.ts";

export const REVIEW = "ClaimReview";
/** No Quest may settle a claim on fewer reviews than this. */
export const MIN_REVIEWERS = 2;

export interface ReviewBody {
  /** The hub the answer was given to. */
  hub: string;
  /** Id of the claim, as the reviewer computed it from what they were shown. */
  claim: string;
  rubric: string;
  answer: string;
  model: string;
  model_version: string;
}

/** The statement a reviewer signs, built by both sides from the packet the reviewer was shown. */
export function reviewBody(hub: string, packet: { claim: ClaimBody; rubric: { id: string } }, answer: string, model: string, modelVersion: string): ReviewBody {
  return { hub, claim: objectId(CLAIM, 1, packet.claim), rubric: packet.rubric.id, answer, model, model_version: modelVersion };
}

/** The same for a review of a reading: all four answers, and the bytes the reviewer was shown. */
export function readingReviewBody(
  hub: string,
  packet: { claim: ClaimBody; excerpt: { start: number; end: number }; rubric: { id: string } },
  answers: ReadingAnswers,
  model: string,
  modelVersion: string,
): ReadingReviewBody {
  const { start, end } = packet.excerpt;
  return { hub, claim: objectId(CLAIM, 1, packet.claim), rubric: packet.rubric.id, section: { start, end }, answers, model, model_version: modelVersion };
}

/** What a hub says it takes to accept a claim that needs review. A reading always has the protocol's own rubric. */
export interface PublishedPolicy {
  /** The rubric for claims that are not readings. */
  rubric: string;
  /** The answer that counts as acceptance. */
  accept: string;
  reviewers: number;
}

export function policyProblem(policy: PublishedPolicy | null | undefined): string | null {
  if (!policy) return "the manifest states no review policy";
  if (!Number.isInteger(policy.reviewers) || policy.reviewers < MIN_REVIEWERS) return `the review policy asks for fewer than ${MIN_REVIEWERS} reviewers`;
  return null;
}

/**
 * Why these signed reviews do not support accepting a claim; empty if they do.
 * Each must verify, be about this claim and rubric, and come from a different
 * person who is not the claim's author; enough must accept, and too few refuse.
 * A review of a reading must also answer all four questions with real words.
 */
export function reviewProblems(
  claim: { id: string; author: string | null; body: ClaimBody; text: Uint8Array | null; section_starts?: string[]; premises?: ClaimBody[] },
  reviews: unknown[],
  personOf: (key: string) => string | undefined,
  policy: PublishedPolicy,
  hub: string,
): string[] {
  const problems: string[] = [];
  const author = claim.author === null ? undefined : personOf(claim.author);
  if (author === undefined) problems.push("its author's person is not stated");
  const seen = new Set<string>();
  let accepts = 0;
  let refusals = 0;
  const reading = claim.body.reading !== undefined;
  const [wantedType, wantedRubric] = reading ? [READING_REVIEW, rubricFor(claim.body).id] : [REVIEW, policy.rubric];
  for (const review of reviews) {
    const opened = open(review);
    if (!opened.ok) {
      problems.push("a review's signature does not verify");
      continue;
    }
    const { type, v, body, signer } = opened.envelope;
    const person = personOf(signer);
    if (type !== wantedType || v !== 1 || body.hub !== hub || body.claim !== claim.id || body.rubric !== wantedRubric) problems.push("a review is not of this claim under this hub's rubric");
    else if (person === undefined) problems.push(`the person of reviewer ${signer} is not stated`);
    else if (person === author) problems.push(`${person} reviewed their own claim`);
    else if (seen.has(person)) problems.push(`two reviews by ${person}`);
    else {
      seen.add(person);
      const own = body as unknown as ReadingReviewBody;
      const why = reading ? readingReviewProblem(own, claim.body, claim.text, claim.section_starts, claim.premises) : null;
      if (why) problems.push(`the review by ${person} does not hold: ${why}`);
      else {
        const outcome = reading ? readingOutcome(own.answers) : body.answer === policy.accept ? "accept" : "refuse";
        if (outcome === "accept") accepts++;
        else if (outcome !== CANNOT_TELL) refusals++;
      }
    }
  }
  if (accepts < policy.reviewers) problems.push(`${accepts} valid accepting reviews from different people, needs ${policy.reviewers}`);
  if (refusals >= policy.reviewers) problems.push("as many people refused it as are needed to accept it");
  return problems;
}
