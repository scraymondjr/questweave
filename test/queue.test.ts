// Details of the queue that the scenario matrix does not cover.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Queue, QueueError } from "../src/queue.ts";

let now: number;
let queue: Queue;
let causeId: number;
let deliverableId: number;
let partId: number;

const deliverable = { kind: "report", intendedUsers: "readers", doneCondition: "done", priority: 1 };
const result = { payload: { any: ["json"] }, model: "scripted", modelVersion: "1" };

beforeEach(() => {
  now = 1000;
  queue = new Queue(":memory:", { ttlMs: 100, clock: () => now });
  causeId = queue.createCause({ charter: "charter", setBy: "owner", rulesVersion: "1" });
  deliverableId = queue.createDeliverable({ causeId, ...deliverable });
  partId = queue.createPart({ deliverableId, name: "part" });
});
afterEach(() => queue.close());

const addTask = (priority = 0) => queue.createTask({ causeId, type: "any", partIds: [partId], priority });

test("work packet carries the task and its parts", () => {
  const second = queue.createPart({ deliverableId, name: "second" });
  const id = queue.createTask({ causeId, type: "opaque type", partIds: [second, partId, partId], branch: "b", priority: 3 });
  // Since the decentralized build a packet also carries public uids, the hashed
  // spec (none here) and the lease limits; see docs/DECISIONS.md.
  const uid = expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(queue.leaseNext("a")).toEqual({
    leaseId: 1,
    leaseUid: uid,
    expiresAt: 1100,
    ttlMs: 100,
    hardDeadline: null,
    attempt: 1,
    task: { id, uid, causeId, type: "opaque type", branch: "b", priority: 3, spec: null, specHash: null },
    parts: [
      { id: partId, uid, name: "part", deliverableId },
      { id: second, uid, name: "second", deliverableId },
    ],
  });
});

test("higher priority first, then oldest first", () => {
  const [low, high, low2] = [addTask(0), addTask(5), addTask(0)];
  const order = [1, 2, 3].map(() => queue.leaseNext("a")!.task.id);
  expect(order).toEqual([high, low, low2]);
  expect(queue.leaseNext("a")).toBeNull();
});

test("an accepted result records payload, model and version", () => {
  addTask();
  const { leaseId } = queue.leaseNext("a")!;
  now = 1050;
  // payload_hash is SHA-256 of the canonical payload text; an unsigned M1 result has no sig.
  const payloadHash = "sha256:" + new Bun.CryptoHasher("sha256").update('{"any":["json"]}').digest("hex");
  const resultUid = expect.stringMatching(/^sha256:[0-9a-f]{64}$/);
  expect(queue.submit({ leaseId, nodeId: "a", ...result })).toEqual({ accepted: true, resultId: 1, resultUid, payloadHash });
  expect(queue.db.query("SELECT * FROM results").all()).toEqual([
    { id: 1, uid: resultUid, cause_id: causeId, lease_id: leaseId, payload: '{"any":["json"]}', payload_hash: payloadHash, sig: null, signed: null, model: "scripted", model_version: "1", submitted_at: 1050 },
  ]);
});

test("a submit without model, version or payload is refused and logged, and keeps the lease", () => {
  addTask();
  const { leaseId } = queue.leaseNext("a")!;
  const refused = (fields: object) => queue.submit({ leaseId, nodeId: "a", ...result, ...fields });
  expect(refused({ model: "" })).toEqual({ accepted: false, reason: "missing_model" });
  expect(refused({ modelVersion: undefined })).toEqual({ accepted: false, reason: "missing_model" });
  expect(refused({ payload: undefined })).toEqual({ accepted: false, reason: "missing_payload" });
  expect(queue.events().filter((e) => e.op === "result.reject")).toHaveLength(3);
  expect(queue.submit({ leaseId, nodeId: "a", ...result }).accepted).toBe(true);
});

test("an unknown lease is refused and logged", () => {
  expect(queue.submit({ leaseId: 99, nodeId: "a", ...result })).toEqual({ accepted: false, reason: "unknown_lease" });
  expect(queue.heartbeat({ leaseId: 99, nodeId: "a" })).toEqual({ action: "stop", reason: "unknown_lease" });
  expect(queue.release({ leaseId: 99, nodeId: "a", reason: "r" })).toEqual({ released: false, reason: "unknown_lease" });
  expect(queue.events().slice(-3).map((e) => e.op)).toEqual([
    "result.reject",
    "lease.heartbeat_reject",
    "lease.release_reject",
  ]);
});

test("a node's old lease stays dead when the same node leases the task again", () => {
  addTask();
  const old = queue.leaseNext("a")!;
  now += 100;
  const current = queue.leaseNext("a")!;
  expect(queue.submit({ leaseId: old.leaseId, nodeId: "a", ...result })).toEqual({ accepted: false, reason: "lease_expired" });
  expect(queue.submit({ leaseId: current.leaseId, nodeId: "a", ...result }).accepted).toBe(true);
});

test("a deliverable, dependency or part must belong to an existing parent in the cause", () => {
  const other = queue.createCause({ charter: "other", setBy: "owner", rulesVersion: "1" });
  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as QueueError).code;
    }
  };
  expect(code(() => queue.createDeliverable({ causeId: 99, ...deliverable }))).toBe("unknown_cause");
  expect(code(() => queue.createDeliverable({ causeId: other, ...deliverable, dependsOn: deliverableId }))).toBe("unknown_deliverable");
  expect(code(() => queue.createPart({ deliverableId: 99, name: "x" }))).toBe("unknown_deliverable");
  expect(code(() => queue.createPart({ deliverableId, name: " " }))).toBe("invalid");
});

test("the database itself refuses a cross-cause link and a second active lease", () => {
  const taskId = addTask();
  const other = queue.createCause({ charter: "other", setBy: "owner", rulesVersion: "1" });
  const otherDeliverable = queue.createDeliverable({ causeId: other, ...deliverable });
  const otherPart = queue.createPart({ deliverableId: otherDeliverable, name: "x" });
  expect(() =>
    queue.db.run("INSERT INTO task_parts (task_id, part_id, cause_id) VALUES (?, ?, ?)", [taskId, otherPart, causeId]),
  ).toThrow("FOREIGN KEY");
  queue.leaseNext("a");
  expect(() =>
    queue.db.run("INSERT INTO leases (uid, cause_id, task_id, node_id, person, granted_at, expires_at, heartbeat_at) VALUES ('second', ?, ?, 'b', 'b', 0, 9999, 0)", [causeId, taskId]),
  ).toThrow("UNIQUE");
});

test("a failed operation leaves nothing behind", () => {
  addTask();
  const before = queue.events().length;
  queue.db.run("CREATE TRIGGER fail BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");
  expect(() => queue.leaseNext("a")).toThrow("disk trouble");
  expect(queue.db.query("SELECT * FROM leases").all()).toEqual([]);
  expect(queue.events()).toHaveLength(before);
});
