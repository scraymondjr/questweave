// L4: deterministic checks, blind review, seeded canaries and trust, driven
// through the hub's real request handler with signed envelopes. Uses the
// non-legal fixture cause, so nothing here depends on the KYC plug-in.
import { expect, test } from "bun:test";
import { CANARY_PRIORITY, buildPacket } from "../src/checks/index.ts";
import { CHECK_QUOTE_OFFSET, CHECK_SNAPSHOT_HASH, CLAIM, type ClaimBody, MIN_REVIEW_TRUST, objectId, PACKET, reviewTrust, TRUST_OP, type TrustInput, workTrust } from "../src/protocol/index.ts";
import { metricsFromLog } from "../src/surfaces/index.ts";
import { drain, finished, ops, type TestNode, random, world, type World } from "./helpers.ts";

const claimRows = (w: World) => w.engine.evidence.claims(w.causeId);
const taskStates = (w: World) =>
  Object.fromEntries(
    w.engine.store.db
      .query<{ k: string; n: number }, []>("SELECT type || ':' || state AS k, count(*) AS n FROM tasks GROUP BY 1")
      .all()
      .map((row) => [row.k, row.n]),
  );

/** One honest node works the class S task; returns its claim. */
function oneClaim(w: World, worker: TestNode) {
  worker.register();
  const step = worker.step(["note_fact"])!;
  expect(step.kind).toBe("work");
  return { step, claim: claimRows(w)[0]! };
}

test("a good claim passes both deterministic checkers and gets a receipt for each", () => {
  const w = world();
  const { step, claim } = oneClaim(w, w.node("a"));
  expect(step.reply).toMatchObject({ accepted: true, claims: [{ ok: true, claim: claim.uid }] });
  expect(claim.status).toBe("checked");
  expect(claim.uid).toBe(objectId(CLAIM, 1, claim.body));
  const receipts = w.engine.checks.receipts(w.causeId, claim.uid);
  expect(receipts.map((r) => r.body)).toEqual([
    { claim: claim.uid, checker: CHECK_SNAPSHOT_HASH, inputs: [claim.snapshot], outcome: "pass" },
    { claim: claim.uid, checker: CHECK_QUOTE_OFFSET, inputs: [claim.snapshot], outcome: "pass" },
  ]);
  expect(ops(w, "check.receipt")).toHaveLength(2);
});

test("a bad quote, a wrong offset or an unknown snapshot is rejected by code, and the task with it", () => {
  const breakers: [string, (body: ClaimBody) => ClaimBody | Record<string, unknown>, string | RegExp][] = [
    ["bad quote", (b) => ({ ...b, quote: b.quote.replace("six", "sixteen") }), "quote does not match"],
    ["wrong offset", (b) => ({ ...b, start: b.start + 3, end: b.end + 3 }), /quote does not match|white space around the quote/],
    ["offset off by one", (b) => ({ ...b, start: b.start + 1 }), "quote does not match"],
    ["offset past the end", (b) => ({ ...b, end: 10_000_000 }), "outside the snapshot"],
    ["snapshot of another cause", (b) => ({ ...b, snapshot: `sha256:${"0".repeat(64)}` }), "not a pinned source"],
    ["label the cause never configured", (b) => ({ ...b, evidence_type: "holding" }), "not configured for this cause"],
    ["extra field", (b) => ({ ...b, cause_id: 1 }), "unknown claim field"],
  ];
  for (const [name, breakIt, why] of breakers) {
    const w = world();
    const node = w.node("a");
    node.register();
    const leased = node.lease(["note_fact"])!;
    const reply = node.result(leased.lease.uid, { claims: [breakIt(node.claimFor(leased))] }).body;
    expect(reply.accepted).toBe(true); // the result is received; its claim is what fails
    const outcome = (reply.claims as { ok: boolean; problem: string }[])[0]!;
    expect(outcome.ok).toBe(false);
    expect(`${name}: ${outcome.problem}`).toMatch(why);
    expect(claimRows(w).every((claim) => claim.status === "rejected")).toBe(true);
    expect(taskStates(w)["note_fact:rejected"]).toBe(1);
    expect(taskStates(w)["review:open"]).toBeUndefined(); // nothing unverified reaches reviewers
  }
});

test("a failed deterministic check lowers the proposer's trust; a pass raises it", () => {
  const w = world();
  const [good, bad] = [w.node("good"), w.node("bad")];
  good.register();
  bad.register();
  const leased = bad.lease(["note_fact"])!;
  bad.result(leased.lease.uid, { claims: [{ ...bad.claimFor(leased), quote: "something else entirely" }] });
  good.step(["note_fact"]);
  expect(w.engine.checks.trust(bad.id).work.score).toBeCloseTo(1 / 3);
  expect(w.engine.checks.trust(good.id).work.score).toBeCloseTo(2 / 3);
  expect(w.engine.checks.trust(good.id).review.score).toBe(0.5); // work says nothing about reviewing
  expect(w.engine.checks.trust(w.node("stranger").id).work.score).toBe(0.5);
});

test("a result with no claim, or with a claim that is not an object, rejects the task and is retried elsewhere", () => {
  const w = world();
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  const first = a.lease(["note_fact"])!;
  expect(a.result(first.lease.uid, { notes: "found nothing" }).body.claims).toEqual([]);
  // The planner issues the template again; the node that failed it is not given it back.
  const types = () => w.engine.store.db.query<{ state: string }, []>("SELECT state FROM tasks WHERE replica_group = 'template:tomato-sowing' ORDER BY id").all().map((t) => t.state);
  expect(types()).toEqual(["rejected", "open"]);
  const next = a.lease(["note_fact"])!;
  expect(next.task.spec.params).toMatchObject({ template: "tomato-watering" });
  expect(b.lease(["note_fact"])!.task.spec.params).toMatchObject({ template: "tomato-sowing" });
});

test("a class D claim is verified by deterministic checks alone; a class S claim waits for blind review", () => {
  const w = world();
  const a = w.node("a");
  a.register();
  drain([a], ["note_fact"]);
  const byClass = Object.fromEntries(claimRows(w).map((claim) => [claim.class, claim.status]));
  expect(byClass).toEqual({ S: "checked", D: "verified" });
  expect(taskStates(w)).toMatchObject({ "note_fact:verified": 2, "review:open": 2 });
});

test("review packets are built from the claim, the snapshot and the rubric, and from nothing else", () => {
  const w = world();
  const marker = "MARKER-7f3a-worker-private-note";
  const a = w.node("a");
  a.register();
  a.step(["note_fact"], marker);
  const claim = claimRows(w)[0]!;
  // The marker really is stored with the worker's result.
  expect(w.engine.store.db.query<{ payload: string }, []>("SELECT payload FROM results").get()!.payload).toContain(marker);
  const packets = w.engine.store.db.query<{ hash: string; body: string }, []>("SELECT hash, body FROM review_packets").all();
  expect(packets).toHaveLength(1);
  const packet = JSON.parse(packets[0]!.body);
  expect(Object.keys(packet).sort()).toEqual(["claim", "excerpt", "rubric"]);
  expect(packet.claim).toEqual(claim.body);
  expect(Object.keys(packet.rubric).sort()).toEqual(["answers", "id", "question"]);
  expect(packets[0]!.body).not.toContain(marker);
  expect(packets[0]!.body).not.toContain(a.id); // not even who proposed it
  // Anyone can rebuild the packet, and its hash, from those three inputs alone.
  const rubric = w.engine.charter.config(w.causeId)!.rubric!;
  const rebuilt = buildPacket(claim.body, w.engine.evidence.snapshotText(claim.snapshot)!, rubric);
  expect(rebuilt.hash).toBe(packets[0]!.hash);
  expect(rebuilt.hash).toBe(objectId(PACKET, 1, packet));
  expect(buildPacket.length).toBe(3);
});

test("a reviewer's lease carries the packet and nothing the worker wrote beside the claim", () => {
  const w = world();
  const marker = "MARKER-91c2-worker-private-note";
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  a.step(["note_fact"], marker);
  const seen: string[] = [];
  for (let leased = b.lease(["review"]); leased; leased = b.lease(["review"])) {
    seen.push(JSON.stringify(leased));
    expect(Object.keys(leased.review!).sort()).toEqual(["claim", "excerpt", "rubric"]);
    b.result(leased.lease.uid, { answer: leased.review!.claim.terms![0] === "six weeks" ? "supported" : "not_supported" });
  }
  expect(seen.length).toBe(2); // one seeded, one real
  for (const wire of seen) {
    expect(wire).not.toContain(marker);
    expect(wire).not.toContain(a.id);
    expect(wire).not.toMatch(/"(notes|payload|result|canary|seeded|expected)"/);
  }
});

test("the review path works with the results table gone: it has no way to read worker notes", () => {
  const w = world();
  const [a, b, c] = [w.node("a"), w.node("b"), w.node("c")];
  for (const node of [a, b, c]) node.register();
  a.step(["note_fact"], "a private note");
  const claim = claimRows(w)[0]!;
  const before = w.engine.store.db.query<{ hash: string }, []>("SELECT hash FROM review_packets").all();
  // Remove what workers submitted, entirely. Review, seeding and settling must not notice.
  w.engine.store.db.run("DROP TABLE results");
  const seeded = w.engine.checks.seedCanaryIfDue(w.causeId, b.id);
  expect(seeded).not.toBeNull();
  const tasks = w.engine.store.db
    .query<{ id: number; uid: string; kind: string }, []>("SELECT t.id, t.uid, rt.kind FROM tasks t JOIN review_tasks rt ON rt.task_uid = t.uid ORDER BY t.id")
    .all();
  for (const task of tasks) {
    expect(Object.keys(w.engine.checks.packetForTask(task.uid)!).sort()).toEqual(["claim", "excerpt", "rubric"]);
  }
  const real = tasks.filter((task) => task.kind === "claim");
  for (const [i, task] of real.entries()) {
    w.engine.store.db.run("UPDATE tasks SET state = 'submitted' WHERE id = ?", [task.id]);
    expect(w.engine.checks.recordReview({ taskId: task.id, taskUid: task.uid, nodeId: [b.id, c.id][i]!, answer: "supported" }).ok).toBe(true);
  }
  expect(w.engine.evidence.claim(w.causeId, claim.uid)!.status).toBe("verified");
  expect(w.engine.store.db.query<{ hash: string }, []>("SELECT hash FROM review_packets").all().length).toBe(before.length + 1);
});

test("two blind reviews by nodes that did not do the work settle a class S claim", () => {
  const w = finished();
  expect(claimRows(w).map((claim) => claim.status)).toEqual(["verified", "verified"]);
  const sowing = claimRows(w).find((claim) => claim.class === "S")!;
  const reviewers = ops(w, "review.record").filter((event) => event.object === `claim:${sowing.uid}`).map((event) => event.actor);
  expect(reviewers).toHaveLength(2);
  expect(new Set(reviewers).size).toBe(2);
  expect(reviewers).not.toContain(sowing.node_id!);
  expect(w.engine.allocator.progress(w.causeId)).toEqual([
    { deliverable: "guide", kind: "guide", done: 2, total: 2 },
    { deliverable: "notes-base", kind: "notes", done: 1, total: 2 },
    { deliverable: "seed-sheet", kind: "guide", done: 0, total: 1 },
  ]);
  expect(w.engine.evidence.links(w.causeId)).toHaveLength(1);
  expect(w.engine.evidence.links(w.causeId)[0]).toMatchObject({ kind: "depends_on", to: sowing.uid });
});

test("reviewers who disagree get one more reviewer, whose answer settles it; nobody else is asked", () => {
  for (const [third, status] of [["supported", "verified"], ["not_supported", "rejected"]] as const) {
    const w = world();
    const [a, b, c, d, e] = [w.node("a"), w.node("b"), w.node("c"), w.node("d"), w.node("e")];
    for (const node of [a, b, c, d, e]) node.register();
    a.step(["note_fact"]);
    const claim = claimRows(w)[0]!;
    reviewAll(b, "supported");
    expect(w.engine.store.db.query("SELECT 1 FROM review_tasks WHERE kind = 'claim'").all()).toHaveLength(2);
    reviewAll(c, "not_supported");
    expect(w.engine.evidence.claim(w.causeId, claim.uid)!.status).toBe("checked"); // still open
    expect(w.engine.store.db.query("SELECT 1 FROM review_tasks WHERE kind = 'claim'").all()).toHaveLength(3);
    for (const node of [a, b, c]) expect(node.lease(["review"])).toBeNull(); // the third is someone new
    reviewAll(d, third);
    expect(w.engine.evidence.claim(w.causeId, claim.uid)!.status).toBe(status);
    reviewAll(e, "supported");
    expect(ops(w, "review.record")).toHaveLength(3);
  }
});

test("a tie-break that nobody can do goes to a human", () => {
  const w = world();
  const [a, b, c, ...rest] = ["a", "b", "c", "d", "e", "f"].map((name) => w.node(name)) as [TestNode, TestNode, TestNode, ...TestNode[]];
  for (const node of [a, b, c, ...rest]) node.register();
  a.step(["note_fact"]);
  reviewAll(b, "supported");
  reviewAll(c, "not_supported");
  for (const node of rest) {
    node.step(["review"]); // seeded
    const leased = node.lease(["review"])!;
    expect(node.call("lease/release", { lease: leased.lease.uid, reason: "I cannot tell" }).body.released).toBe(true);
  }
  b.lease();
  expect(claimRows(w)[0]!.status).toBe("disputed");
});

/** Answers every review the node is offered: seeded ones rightly, real ones as told. */
function reviewAll(node: TestNode, real: string) {
  for (let leased = node.lease(["review"]); leased; leased = node.lease(["review"])) {
    const isSeeded = (leased.review!.claim.terms ?? []).some((term) => ["submarine", "glacier"].includes(term));
    node.result(leased.lease.uid, { answer: isSeeded ? "not_supported" : real });
  }
}

test("a named human's audit settles a claim that reviewers are split on, and moves their review scores", () => {
  const w = world();
  const [a, b, c] = [w.node("a"), w.node("b"), w.node("c")];
  for (const node of [a, b, c]) node.register();
  a.step(["note_fact"]);
  const claim = claimRows(w)[0]!;
  reviewAll(b, "supported");
  reviewAll(c, "not_supported");
  expect(taskStates(w)["review:open"]).toBe(1); // the tie-break, which nobody here may take
  const before = { b: w.engine.checks.trust(b.id), c: w.engine.checks.trust(c.id) };
  w.engine.checks.recordAudit({ causeId: w.causeId, claimUid: claim.uid, accept: true, by: "named-auditor" });
  expect(w.engine.evidence.claim(w.causeId, claim.uid)!.status).toBe("verified");
  expect(ops(w, "audit.outcome")[0]).toMatchObject({ actor: "named-auditor", object: `claim:${claim.uid}` });
  expect(taskStates(w)["review:open"]).toBeUndefined(); // no longer needed
  // Trust moves with the human's answer: up for the reviewer who matched it, down for the one who did not.
  expect(w.engine.checks.trust(b.id).review.score).toBeGreaterThan(before.b.review.score);
  expect(w.engine.checks.trust(c.id).review.score).toBeLessThan(before.c.review.score);
});

test("unanimous refusal by reviewers rejects the claim", () => {
  const w = world();
  const [a, b, c] = [w.node("a"), w.node("b"), w.node("c")];
  for (const node of [a, b, c]) node.register();
  a.step(["note_fact"]);
  for (const node of [b, c]) {
    for (let leased = node.lease(["review"]); leased; leased = node.lease(["review"])) node.result(leased.lease.uid, { answer: "not_supported" });
  }
  expect(claimRows(w)[0]!.status).toBe("rejected");
});

test("an answer the rubric does not allow is refused and the review is issued again", () => {
  const w = world();
  const [a, b, c] = [w.node("a"), w.node("b"), w.node("c")];
  for (const node of [a, b, c]) node.register();
  a.step(["note_fact"]);
  b.step(["review"]); // b's seeded review
  const leased = b.lease(["review"])!;
  expect(b.result(leased.lease.uid, { answer: "maybe" }).body.review).toEqual({ recorded: false, problem: "answer is not one the rubric allows" });
  expect(taskStates(w)).toMatchObject({ "review:rejected": 1, "review:open": 2 });
  expect(ops(w, "review.record")).toHaveLength(0);
});

test("a seeded known-bad claim is mixed into review, first, and looks like any other review task", () => {
  const w = world();
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  a.step(["note_fact"]);
  const real = claimRows(w)[0]!;
  const first = b.lease(["review"])!;
  const seeds = ops(w, "canary.seed");
  expect(seeds).toHaveLength(1);
  expect(seeds[0]!.data).toMatchObject({ for_person: b.id, base_claim: real.uid, decoy: "submarine", expected: "not:supported", task: first.task.uid });
  // Same quote and offsets as the real claim (so code checks pass); only what it asserts was swapped.
  const seeded = first.review!.claim;
  expect(seeded).toMatchObject({ quote: real.body.quote, start: real.body.start, end: real.body.end, snapshot: real.body.snapshot, terms: ["submarine"] });
  expect(seeded.proposition).toBe('The quoted passage mentions "submarine".');
  expect(first.task.type).toBe("review");
  expect(first.task.spec.instruction).toBe(w.engine.charter.config(w.causeId)!.rubric!.question);
  expect(w.engine.store.db.query<{ priority: number }, [string]>("SELECT priority FROM tasks WHERE uid = ?").get(first.task.uid)!.priority).toBe(CANARY_PRIORITY);
  // A seeded claim is never stored as a claim, so it cannot reach parts, exports or other causes.
  expect(claimRows(w)).toHaveLength(1);
  // The real review that follows has exactly the same shape, field for field.
  b.result(first.lease.uid, { answer: "not_supported" });
  const second = b.lease(["review"])!;
  expect(second.review!.claim).toEqual(real.body);
  const shape = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(shape) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)])) : typeof value;
  expect(shape(second)).toEqual(shape(first));
  expect(second.task.spec.params).toMatchObject({ rubric: first.task.spec.params!.rubric });
});

test("a node that accepts a seeded claim is caught: its review score drops and it gets no more real reviews", () => {
  const w = world();
  const [a, lazy, honest] = [w.node("a"), w.node("lazy"), w.node("honest")];
  for (const node of [a, lazy, honest]) node.register();
  a.step(["note_fact"]);
  expect(w.engine.checks.trust(lazy.id).review.score).toBe(0.5);
  const leased = lazy.lease(["review"])!;
  const reply = lazy.result(leased.lease.uid, { answer: "supported", reason: "looks fine" }).body;
  expect(reply).toMatchObject({ accepted: true, review: { recorded: true } }); // it is not told
  const outcome = ops(w, "canary.outcome")[0]!;
  expect(outcome.data).toMatchObject({ node: lazy.id, answer: "supported", fooled: true });
  const trust = w.engine.checks.trust(lazy.id).review;
  expect(trust).toMatchObject({ score: 1 / 6, canaryFails: 1, allowed: false, owed: 3 });
  expect(trust.score).toBeLessThan(MIN_REVIEW_TRUST);
  expect(w.engine.checks.mayReview(lazy.id)).toBe(false);
  // Asked for anything or for reviews, all it is offered to review is another seeded claim.
  expect(lazy.lease(["review"])!.review!.claim.terms).toEqual(["submarine"]);
  expect(taskStates(w)).toMatchObject({ "review:rejected": 1, "review:open": 2, "review:leased": 1 });
  // The honest node refuses its own seeded claim and goes on to real reviews.
  const step = honest.step(["review"])!;
  expect(step.answer).toBe("not_supported");
  expect(ops(w, "canary.outcome")[1]!.data).toMatchObject({ node: honest.id, fooled: false });
  expect(w.engine.checks.trust(honest.id).review.score).toBeCloseTo(2 / 3);
  expect(honest.step(["review"])!.answer).toBe("supported");
});

test("a node's first review is seeded, then every third on average but not by count, while real reviews are waiting", () => {
  const w = world(undefined, { draw: random().draw });
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  // Give b a queue of real reviews: several checked claims by a.
  const leased = a.lease(["note_fact"])!;
  const base = a.claimFor(leased);
  a.result(leased.lease.uid, { claims: [base] });
  const part = [w.loaded.cause.parts["notes/tomato"]!];
  for (let i = 0; i < 60; i++) {
    const made = w.engine.evidence.proposeClaim({ causeId: w.causeId, body: { ...base, proposition: `variant ${i}` }, nodeId: a.id, resultUid: `r${i}`, partIds: part });
    if (!made.ok) throw new Error(made.reason);
    w.engine.checks.runChecks(w.causeId, made.uid);
    w.engine.checks.openReviews(w.causeId, made.uid, `variant:${i}`);
  }
  const kinds: string[] = [];
  for (let i = 0; i < 80; i++) {
    const got = b.lease(["review"])!;
    kinds.push(got.review!.claim.terms![0] === "six weeks" ? "real" : "seeded");
    b.result(got.lease.uid, { answer: kinds.at(-1) === "real" ? "supported" : "not_supported" });
  }
  expect(kinds[0]).toBe("seeded");
  const runs = kinds.join(" ").split("seeded").slice(1, -1).map((run) => run.split("real").length - 1);
  expect(Math.max(...runs)).toBeLessThanOrEqual(4);
  expect(new Set(runs).size).toBeGreaterThan(2);
  const seeded = kinds.filter((kind) => kind === "seeded").length;
  expect(seeded).toBeGreaterThan(80 / 5);
  expect(seeded).toBeLessThan(80 / 2);
});

test("a node that leaves its seeded task unanswered gets a fresh one, not a pass", () => {
  const w = world();
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  a.step(["note_fact"]);
  const dodged = b.lease(["review"])!;
  w.now += 1_000; // let the lease lapse
  const again = b.lease(["review"])!;
  expect(again.task.uid).not.toBe(dodged.task.uid);
  expect(ops(w, "canary.seed")).toHaveLength(2);
  expect(again.review!.claim.terms).toEqual(["submarine"]);
  expect(taskStates(w)["review:cancelled"]).toBe(1);
});

test("trust comes only from canaries, deterministic checks and audits, and is reproducible from the log", () => {
  const w = finished();
  const inputs = ops(w, TRUST_OP);
  expect(inputs.length).toBeGreaterThan(0);
  expect(new Set(inputs.map((event) => event.data.kind))).toEqual(new Set(["check", "canary"]));
  // Reviews of real claims were recorded, and none of them produced a trust input.
  const reviews = ops(w, "review.record");
  expect(reviews.length).toBe(2);
  const reviewSeqs = new Set(reviews.map((event) => event.seq));
  for (const input of inputs) expect(reviewSeqs.has(input.seq - 1) && input.data.kind !== "canary").toBe(false);
  expect(inputs.length).toBe(ops(w, "canary.outcome").length + w.engine.evidence.claims(w.causeId).length);
  // Recompute every node's score from the event log alone and compare with what the hub uses.
  const fromLog = metricsFromLog(w.engine.store.events()).trust;
  for (const node of w.nodes) {
    const own = inputs.filter((event) => event.object === `person:${node.id}`).map((event) => event.data as unknown as TrustInput);
    expect(w.engine.checks.trust(node.id)).toEqual({ work: workTrust(own), review: reviewTrust(own) });
    expect(fromLog[node.id]!).toEqual({ work: workTrust(own), review: reviewTrust(own) });
  }
});

test("agreeing with other reviewers earns nothing: two nodes that always agree gain no trust from it", () => {
  const w = world();
  const [a, b, c] = [w.node("a"), w.node("b"), w.node("c")];
  for (const node of [a, b, c]) node.register();
  a.step(["note_fact"]);
  const before = [b, c].map((node) => w.engine.checks.trustInputs(node.id).length);
  for (const node of [b, c]) {
    node.step(["review"]); // seeded
    node.step(["review"]); // real: both say supported
  }
  const gained = [b, c].map((node, i) => w.engine.checks.trustInputs(node.id).slice(before[i]));
  for (const list of gained) expect(list.map((input) => input.kind)).toEqual(["canary"]);
});

test("metrics computed from the event log alone match the database", () => {
  const w = finished();
  const m = metricsFromLog(w.engine.store.events());
  const count = (sql: string) => w.engine.store.db.query<{ n: number }, []>(sql).get()!.n;
  expect(m.results.accepted).toBe(count("SELECT count(*) AS n FROM results"));
  expect(m.leases.granted).toBe(count("SELECT count(*) AS n FROM leases"));
  expect(m.claims.byStatus).toEqual({ verified: 2 });
  expect(m.checks).toEqual({ pass: count("SELECT count(*) AS n FROM checks WHERE outcome = 'pass'"), fail: 0 });
  expect(m.reviews).toBe(count("SELECT count(*) AS n FROM reviews WHERE kind = 'claim'"));
  expect(m.canaries.seeded).toBe(count("SELECT count(*) AS n FROM canaries"));
  expect(m.nodes).toBe(3);
  expect(m.parts).toEqual(w.engine.allocator.progress(w.causeId).map(({ deliverable, done, total }) => ({ deliverable, done, total })));
  expect(m.verifiedPerResult).toBeCloseTo(2 / m.results.accepted);
});

test("only verified claims move the planner: an unverified claim leaves its part a gap", () => {
  const w = world();
  const a = w.node("a");
  a.register();
  a.step(["note_fact"]);
  expect(claimRows(w)[0]!.status).toBe("checked");
  expect(w.engine.allocator.progress(w.causeId)[0]).toMatchObject({ done: 0, total: 2 });
  const reviewPriority = w.engine.store.db.query<{ priority: number }, []>("SELECT priority FROM tasks WHERE type = 'review' AND state = 'open'").get()!.priority;
  // guide priority 2 x 100, + 10 gap, + 5 two deliverables, + 50 review.
  expect(reviewPriority).toBe(265);
});
