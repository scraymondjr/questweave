// L2: the queue seams added for untrusted, remote nodes. Each is off by default
// (the M1 tests cover that) and switched on by a hub's policy.
import { afterEach, expect, test } from "bun:test";
import { TASK_SPEC } from "../src/queue/index.ts";
import { type QueueOptions, Queue, QueueError } from "../src/queue.ts";
import { objectId } from "../src/protocol/index.ts";

let now = 1000;
let queue: Queue;
let causeId: number;
let partId: number;
const result = { payload: { ok: true }, model: "scripted", modelVersion: "1" };

function open(policy: QueueOptions["policy"] = {}, ttlMs = 100) {
  now = 1000;
  queue = new Queue(":memory:", { ttlMs, clock: () => now, policy });
  ({ causeId, partId } = plan("first"));
}
function plan(charter: string) {
  const id = queue.createCause({ charter, setBy: "owner", rulesVersion: "1" });
  const deliverableId = queue.createDeliverable({ causeId: id, kind: "report", intendedUsers: "u", doneCondition: "d", priority: 1 });
  return { causeId: id, partId: queue.createPart({ deliverableId, name: "part" }) };
}
const task = (over: Partial<Parameters<Queue["createTask"]>[0]> = {}) => queue.createTask({ causeId, type: "any", partIds: [partId], ...over });
const state = (id: number) => queue.db.query<{ state: string; attempts: number }, [number]>("SELECT state, attempts FROM tasks WHERE id = ?").get(id)!;
const lastOp = () => queue.events().at(-1)!;
afterEach(() => queue.close());

test("leaseNext filters by cause and by task type", () => {
  open();
  const other = plan("second");
  const mine = task({ type: "extract" });
  const review = task({ type: "review" });
  const foreign = queue.createTask({ causeId: other.causeId, type: "extract", partIds: [other.partId] });
  expect(queue.leaseNext("a", { causeIds: [other.causeId] })!.task.id).toBe(foreign);
  expect(queue.leaseNext("a", { causeIds: [other.causeId] })).toBeNull();
  expect(queue.leaseNext("a", { types: ["review"] })!.task.id).toBe(review);
  expect(queue.leaseNext("a", { types: ["nothing"] })).toBeNull();
  expect(queue.leaseNext("a", { types: [] })).toBeNull();
  expect(queue.leaseNext("a", { excludeTypes: ["extract"] })).toBeNull();
  expect(queue.leaseNext("a", { causeIds: [causeId], types: ["extract"] })!.task.id).toBe(mine);
});

test("a task spec is stored, hashed canonically, and returned in the work packet", () => {
  open();
  const spec = { instruction: "Quote the line.", inputs: [{ snapshot: `sha256:${"a".repeat(64)}` }], role: "work", params: { b: 1, a: 2 } };
  const id = task({ spec });
  const reordered = task({ spec: { params: { a: 2, b: 1 }, role: "work", inputs: spec.inputs, instruction: spec.instruction } });
  const different = task({ spec: { ...spec, instruction: "Quote another line." } });
  const hash = (taskId: number) => queue.db.query<{ h: string }, [number]>("SELECT spec_hash AS h FROM tasks WHERE id = ?").get(taskId)!.h;
  expect(hash(id)).toBe(objectId(TASK_SPEC, 1, { ...spec, type: "any" }));
  expect(hash(reordered)).toBe(hash(id));
  expect(hash(different)).not.toBe(hash(id));
  const packet = queue.leaseNext("a")!;
  expect(packet.task.spec).toEqual({ ...spec, type: "any" });
  expect(packet.task.specHash).toBe(hash(id));
  expect(() => task({ spec: { instruction: " " } })).toThrow(QueueError);
});

test("retry cap: a task that keeps coming back is parked at the cap, and the parking is logged", () => {
  open({ maxAttempts: 2 });
  const id = task();
  queue.leaseNext("a");
  now += 100;
  expect(queue.expireStale()).toBe(1);
  expect(state(id)).toEqual({ state: "open", attempts: 1 });
  const second = queue.leaseNext("b")!;
  expect(second.attempt).toBe(2);
  expect(queue.release({ leaseId: second.leaseId, nodeId: "b", reason: "cannot do it" })).toEqual({ released: true });
  expect(state(id)).toEqual({ state: "parked", attempts: 2 });
  expect(lastOp()).toMatchObject({ op: "task.park", object: `task:${second.task.uid}` });
  expect(queue.leaseNext("c")).toBeNull();
  // A human reopens it; the count starts again.
  queue.leases.closeTask(id, "open", "source is back");
  expect(state(id)).toEqual({ state: "open", attempts: 0 });
  expect(queue.leaseNext("c")!.task.id).toBe(id);
});

test("without a cap a task is retried without limit (M1 behaviour)", () => {
  open();
  const id = task();
  for (let i = 0; i < 10; i++) {
    queue.leaseNext("a");
    now += 100;
  }
  queue.expireStale();
  expect(state(id)).toEqual({ state: "open", attempts: 10 });
});

test("hard lease deadline: heartbeats extend a lease, but never past it", () => {
  open({ maxLeaseMs: 250 });
  task();
  const packet = queue.leaseNext("a")!;
  expect(packet).toMatchObject({ expiresAt: 1100, hardDeadline: 1250, ttlMs: 100 });
  now = 1090;
  expect(queue.heartbeat({ leaseId: packet.leaseId, nodeId: "a" })).toEqual({ action: "continue", expiresAt: 1190 });
  now = 1180;
  expect(queue.heartbeat({ leaseId: packet.leaseId, nodeId: "a" })).toEqual({ action: "continue", expiresAt: 1250 });
  now = 1249;
  expect(queue.heartbeat({ leaseId: packet.leaseId, nodeId: "a" })).toEqual({ action: "continue", expiresAt: 1250 });
  now = 1250;
  expect(queue.heartbeat({ leaseId: packet.leaseId, nodeId: "a" })).toEqual({ action: "stop", reason: "lease_expired" });
  expect(queue.submit({ leaseId: packet.leaseId, nodeId: "a", ...result })).toEqual({ accepted: false, reason: "lease_expired" });
});

test("a hard deadline shorter than the TTL caps the first deadline too", () => {
  open({ maxLeaseMs: 40 });
  task();
  expect(queue.leaseNext("a")).toMatchObject({ expiresAt: 1040, hardDeadline: 1040, ttlMs: 40 });
});

test("no immediate re-lease: a node does not get back a task it released or let expire", () => {
  open({ noReLease: true });
  const first = task();
  const packet = queue.leaseNext("a")!;
  queue.release({ leaseId: packet.leaseId, nodeId: "a", reason: "not for me" });
  expect(queue.leaseNext("a")).toBeNull();
  const second = task();
  const lost = queue.leaseNext("b")!;
  expect(lost.task.id).toBe(first);
  now += 100;
  expect(queue.leaseNext("b")!.task.id).toBe(second);
  expect(queue.leaseNext("b")).toBeNull();
  expect(queue.leaseNext("c")!.task.id).toBe(first);
});

test("per-node active-lease cap: a node at the cap is given nothing, and that is logged", () => {
  open({ maxActiveLeases: 2 });
  for (let i = 0; i < 4; i++) task();
  const held = [queue.leaseNext("a")!, queue.leaseNext("a")!];
  expect(queue.leaseNext("a")).toBeNull();
  expect(lastOp()).toMatchObject({ op: "lease.deny", object: "node:a" });
  expect(JSON.parse(lastOp().after!)).toEqual({ cap: 2, held: 2, reason: "active_lease_cap" });
  expect(queue.leaseNext("b")).not.toBeNull();
  queue.submit({ leaseId: held[0]!.leaseId, nodeId: "a", ...result });
  expect(queue.leaseNext("a")).not.toBeNull();
});

test("replication is sibling tasks: one spec hash, one lease each, and a node works only one sibling", () => {
  open();
  const spec = { instruction: "Extract the date." };
  const siblings = [1, 2, 3].map(() => task({ spec, replicaGroup: "group-1" }));
  const alone = task({ spec });
  const hashes = queue.db.query<{ h: string }, []>("SELECT DISTINCT spec_hash AS h FROM tasks").all();
  expect(hashes).toHaveLength(1);
  expect(queue.leaseNext("a")!.task.id).toBe(siblings[0]!);
  const solo = queue.leaseNext("a")!; // skips the other siblings
  expect(solo.task.id).toBe(alone);
  queue.submit({ leaseId: solo.leaseId, nodeId: "a", ...result });
  expect(queue.leaseNext("a")).toBeNull();
  const b = queue.leaseNext("b")!;
  expect(b.task.id).toBe(siblings[1]!);
  // Having let its sibling expire still counts as having worked the group.
  now += 100;
  queue.expireStale();
  expect(queue.leaseNext("b")).toBeNull();
  expect(queue.leaseNext("a")).toBeNull();
  expect(queue.leaseNext("c")!.task.id).toBe(siblings[0]!);
  expect(queue.leaseNext("d")!.task.id).toBe(siblings[1]!);
  // Still at most one active lease per task, enforced by the database.
  expect(queue.db.query("SELECT task_id FROM leases WHERE state = 'active' GROUP BY task_id HAVING count(*) > 1").all()).toEqual([]);
});

test("a replica group is scoped to its cause", () => {
  open();
  const other = plan("second");
  task({ replicaGroup: "g" });
  const foreign = queue.createTask({ causeId: other.causeId, type: "any", partIds: [other.partId], replicaGroup: "g" });
  queue.leaseNext("a");
  expect(queue.leaseNext("a")!.task.id).toBe(foreign);
});

test("wider task states: verified, rejected, cancelled and parked, with only legal moves", () => {
  open();
  const [a, b, c] = [task(), task(), task()];
  const done = (id: number) => {
    const packet = queue.leaseNext("n")!;
    expect(packet.task.id).toBe(id);
    queue.submit({ leaseId: packet.leaseId, nodeId: "n", ...result });
  };
  expect(() => queue.leases.closeTask(a, "verified", "too early")).toThrow("cannot become verified");
  done(a);
  queue.leases.closeTask(a, "verified", "checks passed");
  done(b);
  queue.leases.closeTask(b, "rejected", "checks failed");
  queue.leases.closeTask(c, "cancelled", "no longer needed");
  expect([a, b, c].map((id) => state(id).state)).toEqual(["verified", "rejected", "cancelled"]);
  expect(() => queue.leases.closeTask(a, "rejected", "again")).toThrow(QueueError);
  expect(queue.leaseNext("n")).toBeNull();
  expect(lastOp()).toMatchObject({ op: "task.close", before: '{"state":"open"}', after: '{"reason":"no longer needed","state":"cancelled"}' });
  expect(() => queue.db.run("UPDATE tasks SET state = 'done' WHERE id = ?", [a])).toThrow("CHECK");
});

test("a result records its payload hash; the hash is of the canonical payload", () => {
  open();
  task();
  task();
  const one = queue.leaseNext("a")!;
  const two = queue.leaseNext("a")!;
  const first = queue.submit({ leaseId: one.leaseId, nodeId: "a", payload: { b: [1, 2], a: "x" }, model: "m", modelVersion: "1" });
  const second = queue.submit({ leaseId: two.leaseUid, nodeId: "a", payload: { a: "x", b: [1, 2] }, model: "m", modelVersion: "1" });
  if (!first.accepted || !second.accepted) throw new Error("refused");
  expect(first.payloadHash).toBe(second.payloadHash);
  expect(first.resultUid).not.toBe(second.resultUid); // different leases
  expect(queue.db.query("SELECT payload FROM results").all()).toEqual([{ payload: '{"a":"x","b":[1,2]}' }, { payload: '{"a":"x","b":[1,2]}' }]);
});

test("node operations accept a lease's public uid as well as its local id", () => {
  open();
  task();
  const packet = queue.leaseNext("a")!;
  expect(queue.heartbeat({ leaseId: packet.leaseUid, nodeId: "a" }).action).toBe("continue");
  expect(queue.heartbeat({ leaseId: packet.leaseUid, nodeId: "b" })).toEqual({ action: "stop", reason: "not_holder" });
  expect(queue.release({ leaseId: "01UNKNOWN", nodeId: "a", reason: "r" })).toEqual({ released: false, reason: "unknown_lease" });
  expect(lastOp()).toMatchObject({ op: "lease.release_reject", object: "lease:unknown" });
  expect(queue.submit({ leaseId: packet.leaseUid, nodeId: "a", ...result }).accepted).toBe(true);
});
