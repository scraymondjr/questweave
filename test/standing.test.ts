// Losing and regaining the right to review, and being paused or suspended: what
// happens to the person's access, to their votes, and to claims that rested on them.
import { expect, test } from "bun:test";
import { eventHash } from "../src/protocol/index.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { drain, type Leased, ops, team, type TestNode, type World } from "./helpers.ts";

const DECOYS = ["submarine", "glacier", ...kyc.config.review!.decoys];
const isSeeded = (leased: Leased) => (leased.review!.claim.terms ?? []).some((term) => DECOYS.includes(term));
const claims = (w: World) => w.engine.evidence.claims(w.causeId);
const reviewers = (w: World, claim: string) =>
  w.engine.store.db.query<{ person: string }, [string]>("SELECT person FROM reviews WHERE subject = ? AND dropped IS NULL ORDER BY person").all(claim).map((row) => row.person);
const suspension = { by: "p-90", ground: "dodging-checks", reason: "Answered reviews without opening them." };
/** Six people, one node each, and a single class S claim by p-1 that waits for review. */
function six() {
  const w = team({ "p-1": ["a"], "p-2": ["b", "b2"], "p-3": ["c"], "p-4": ["d"], "p-5": ["e"], "p-6": ["f"] });
  w.nodes.a.step(["note_fact"]);
  return w;
}
function accept(node: TestNode) {
  const leased = node.lease(["review"])!;
  expect(isSeeded(leased)).toBe(true);
  node.result(leased.lease.uid, { answer: "supported" });
}

test("ATTACK: after failing a seeded claim, three good quotes do not buy back reviewing; three seeded claims do", () => {
  const w = team({ "p-1": ["a"], "p-2": ["lazy"] }, kyc);
  const { a, lazy } = w.nodes;
  const work = ["map_rule", "describe_effect"];
  a.step(work);
  accept(lazy);
  for (let i = 0; i < 3; i++) expect(lazy.step(work)!.reply.claims).toMatchObject([{ ok: true }]);
  expect(w.engine.checks.trust("p-2")).toMatchObject({ work: { score: 0.8, good: 3 }, review: { score: 1 / 6, allowed: false, owed: 3 } });
  for (let owed = 3; owed > 0; owed--) {
    expect(w.engine.checks.trust("p-2").review.owed).toBe(owed);
    const leased = lazy.lease(["review"])!;
    expect(isSeeded(leased)).toBe(true); // never a real review until the last is passed
    lazy.result(leased.lease.uid, { answer: "not_supported" });
  }
  expect(w.engine.checks.mayReview("p-2")).toBe(true);
  expect(isSeeded(lazy.lease(["review"])!)).toBe(false);
});

test("a failed seeded claim drops the person's votes on open claims and asks someone else; settled claims stand", () => {
  const w = team({ "p-1": ["a"], "p-2": ["b", "b2"], "p-3": ["c"], "p-4": ["d"], "p-5": ["e"] }, kyc);
  const { a, b, c, d, e } = w.nodes;
  a.step(["map_rule"]);
  drain([b, c], ["review"]);
  const settled = claims(w)[0]!.uid;
  expect(claims(w)[0]!.status).toBe("verified");
  a.step(["map_rule"]);
  b.step(["review"]); // one of two votes on the second claim
  const open = claims(w)[1]!.uid;
  expect(reviewers(w, open)).toEqual(["p-2"]);
  a.step(["describe_effect"]);
  // Answer until a seeded one comes, and accept that.
  for (let leased = b.lease(["review"])!; ; leased = b.lease(["review"])!) {
    b.result(leased.lease.uid, { answer: "supported" });
    if (isSeeded(leased)) break;
  }
  expect(reviewers(w, open)).toEqual([]);
  expect(reviewers(w, settled)).toEqual(["p-2", "p-3"]);
  expect(ops(w, "review.drop").length).toBeGreaterThan(0);
  drain([c, d, e], ["review"]);
  expect(claims(w).map((claim) => claim.status)).toEqual(["verified", "verified", "verified"]);
  for (const claim of claims(w).slice(1)) expect(reviewers(w, claim.uid)).not.toContain("p-2");
});

test("a real review handed in after the person's other key failed a seeded claim does not count", () => {
  const w = team({ "p-1": ["a"], "p-2": ["b", "b2"], "p-3": ["c"] }, kyc);
  const { a, b } = w.nodes;
  for (let i = 0; i < 3; i++) a.step();
  b.step(["review"]); // the first is seeded, and passed
  b.step(["review"]);
  const real = b.lease(["review"])!;
  expect(isSeeded(real)).toBe(false);
  w.engine.store.write((now) => w.engine.store.log(now, w.causeId, "engine", "trust.input", "person:p-2", null, { area: "review", kind: "canary", good: false, ref: "x" }));
  b.result(real.lease.uid, { answer: "supported" });
  expect(w.engine.store.db.query("SELECT 1 FROM reviews WHERE person = 'p-2' AND kind = 'claim' AND dropped IS NULL").all()).toEqual([]);
});

test("suspending a reviewer reopens every claim that needed their vote, and other people replace it", () => {
  const w = six();
  const { b, b2, c, d } = w.nodes;
  drain([b, c], ["review"]);
  const claim = claims(w)[0]!.uid;
  expect(claims(w)[0]!.status).toBe("verified");
  const effects = w.engine.standing.suspend({ person: "p-2", ...suspension });
  expect(effects).toEqual({ leases_revoked: 0, votes_dropped: 1, reopened: [claim] });
  expect(claims(w)[0]!.status).toBe("checked");
  expect(w.engine.allocator.progress(w.causeId)[0]).toMatchObject({ done: 0 });
  // Every key of the person is refused, and told the public reason.
  for (const node of [b, b2]) {
    expect(node.call("lease/next")).toMatchObject({ status: 403, body: { error: "suspended", why: { reason: suspension.reason } } });
    expect(node.register().status).toBe(403);
  }
  drain([c], ["review"]);
  expect(claims(w)[0]!.status).toBe("checked"); // c already reviewed it
  drain([d], ["review"]);
  expect(claims(w)[0]!.status).toBe("verified");
  expect(reviewers(w, claim)).toEqual(["p-3", "p-4"]);
});

test("suspending a worker has their claims reviewed afresh by people who had no part in them; code re-checks the rest", () => {
  const w = six();
  const { a, b, c, d, e, f } = w.nodes;
  a.step(["note_fact"]); // the class D claim
  drain([b, c], ["review"]);
  const [judged, exact] = [claims(w).find((claim) => claim.class === "S")!, claims(w).find((claim) => claim.class === "D")!];
  const receipts = ops(w, "check.receipt").length;
  expect(w.engine.standing.suspend({ person: "p-1", ...suspension })).toMatchObject({ votes_dropped: 2, reopened: [judged.uid] });
  expect(w.engine.evidence.claim(w.causeId, exact.uid)!.status).toBe("verified");
  expect(ops(w, "check.receipt").length).toBe(receipts + 2);
  drain([b, c, d, e, f], ["review"]);
  expect(w.engine.evidence.claim(w.causeId, judged.uid)!.status).toBe("verified");
  expect(reviewers(w, judged.uid).every((person) => ["p-4", "p-5", "p-6"].includes(person))).toBe(true);
  expect(w.engine.store.verifyChain().ok).toBe(true);
});

test("suspension takes back live leases; the task goes to someone else and uses up no attempt", () => {
  const w = six();
  const leased = w.nodes.b.lease(["note_fact"])!;
  expect(w.engine.standing.suspend({ person: "p-2", ...suspension })).toMatchObject({ leases_revoked: 1 });
  expect(ops(w, "lease.revoke")).toHaveLength(1);
  expect(w.engine.queue.submit({ leaseId: leased.lease.uid, nodeId: w.nodes.b.id, payload: {}, model: "m", modelVersion: "1" })).toEqual({ accepted: false, reason: "lease_revoked" });
  expect(w.nodes.c.lease(["note_fact"])).toMatchObject({ task: { uid: leased.task.uid }, lease: { attempt: 1 } });
});

test("a claim settled by a human stays settled when a reviewer or its author is suspended", () => {
  const w = six();
  drain([w.nodes.b, w.nodes.c], ["review"]);
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: claims(w)[0]!.uid, accept: true, by: "named-auditor" });
  for (const person of ["p-1", "p-2"]) expect(w.engine.standing.suspend({ person, ...suspension }).reopened).toEqual([]);
  expect(claims(w)[0]!.status).toBe("verified");
});

test("a pause ends by itself after its days; meanwhile claims that needed the person's vote are reviewed again", () => {
  const w = six();
  const { b, c } = w.nodes;
  drain([b, c], ["review"]);
  const effects = w.engine.standing.pause({ person: "p-2", by: "p-90", ground: "bad-approvals", reason: "Two audits found bad approvals." });
  expect(effects).toMatchObject({ votes_dropped: 1, reopened: [claims(w)[0]!.uid] });
  expect(b.call("lease/next")).toMatchObject({ status: 403, body: { error: "paused" } });
  w.now += 7 * 24 * 3600 * 1000 - 1;
  expect(b.call("lease/next").status).toBe(403);
  w.now += 1;
  expect(b.call("lease/next").status).toBe(200);
});

test("one appeal per suspension, within 14 days, decided by someone uninvolved; reinstating keeps scores and dropped votes", () => {
  const w = six();
  const { standing } = w.engine;
  drain([w.nodes.b, w.nodes.c], ["review"]);
  const appeal = { person: "p-2", reason: "Those were two machines of mine, listed under one person." };
  expect(() => standing.appeal(appeal)).toThrow("not suspended");
  standing.suspend({ person: "p-2", ...suspension });
  const before = w.engine.checks.trust("p-2");
  standing.appeal(appeal);
  expect(() => standing.appeal(appeal)).toThrow("already appealed");
  for (const by of ["p-90", "p-2"]) {
    expect(() => standing.denyAppeal({ person: "p-2", by, reason: "no" })).toThrow("no part in the suspension");
    expect(() => standing.reinstate({ person: "p-2", by, reason: "yes" })).toThrow();
  }
  standing.denyAppeal({ person: "p-2", by: "p-91", reason: "The log shows otherwise." });
  expect(standing.status("p-2")).toMatchObject({ state: "suspended", appeal: "denied" });
  standing.reinstate({ person: "p-2", by: "p-91", reason: "New evidence." });
  expect(w.nodes.b.call("lease/next").status).toBe(200);
  expect(w.engine.checks.trust("p-2")).toEqual(before);
  expect(reviewers(w, claims(w)[0]!.uid)).toEqual(["p-3"]);
  standing.suspend({ person: "p-2", ...suspension });
  w.now += 14 * 24 * 3600 * 1000 + 1;
  expect(() => standing.appeal(appeal)).toThrow("are over");
});

test("decisions are published with their reason and a hash anyone can recompute, and hold no name", () => {
  const w = six();
  w.engine.standing.suspend({ person: "p-2", ...suspension });
  const [decision] = w.hub.decisions().body.decisions as Parameters<typeof eventHash>[0][] & { hash: string }[];
  expect(decision).toMatchObject({ op: "person.suspend", object: "person:p-2", actor: "p-90" });
  expect(eventHash(decision!)).toBe((decision as { hash: string }).hash);
  expect(() => w.engine.standing.suspend({ person: "p-3", ...suspension, by: "Alex Doe" })).toThrow("never a name");
  expect(() => w.engine.standing.suspend({ person: "p-3", ...suspension, reason: " " })).toThrow("public reason");
  expect(() => w.engine.standing.suspend({ person: "p-77", ...suspension })).toThrow("no key on this hub");
});

test("wrong answers never suspend anyone: nothing does so by itself, and being wrong is not a ground", () => {
  const w = six();
  const { b } = w.nodes;
  for (let i = 0; i < 10; i++) accept(b);
  expect(w.engine.standing.status("p-2")).toEqual({ state: "active" });
  expect(b.lease(["note_fact"])).not.toBeNull(); // work is still offered
  expect(() => w.engine.standing.suspend({ person: "p-2", ...suspension, ground: "wrong-answers" })).toThrow("must be one of");
  expect(claims(w)).toHaveLength(1);
});
