// L0: the hash-chained, append-only event log, and uids in place of integer ids.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENESIS_OP, GENESIS_PREV, isContentId, isKeyId, isUlid } from "../src/protocol/index.ts";
import { Queue } from "../src/queue.ts";
import { Store, verifyLog } from "../src/store/index.ts";
import { finished, world } from "./helpers.ts";

test("a new database starts with a genesis event carrying the schema version and hub key", () => {
  const plain = new Store(":memory:", { clock: () => 5 });
  expect(plain.events()).toMatchObject([{ seq: 1, at: 5, op: GENESIS_OP, prev_hash: GENESIS_PREV, cause: null }]);
  expect(JSON.parse(plain.events()[0]!.after!)).toEqual({ hub: null, schema_version: 6 });
  const w = world();
  expect(w.engine.store.hubId()).toBe(w.key.id);
  expect(JSON.parse(w.engine.store.events()[0]!.after!).hub).toBe(w.key.id);
});

test("every event links to the one before it, and the whole chain verifies", () => {
  const w = finished();
  const events = w.engine.store.events();
  expect(events.length).toBeGreaterThan(40);
  for (const [i, event] of events.entries()) {
    expect(event.seq).toBe(i + 1);
    expect(event.prev_hash).toBe(i === 0 ? GENESIS_PREV : events[i - 1]!.hash);
    expect(isContentId(event.hash)).toBe(true);
  }
  expect(w.engine.store.verifyChain()).toMatchObject({ ok: true, events: events.length, head: events.at(-1)!.hash });
  expect(w.engine.store.verifyChain(w.engine.store.head()).ok).toBe(true);
});

test("events name things by public uid, never by a bare integer id", () => {
  const w = finished();
  const isUid = (value: string) => isUlid(value) || isContentId(value) || isKeyId(value);
  const idKeys = ["task", "lease", "result", "claim", "deliverable", "depends_on", "source", "receipt", "packet", "base_claim", "node", "for_person"];
  for (const event of w.engine.store.events()) {
    const [kind, id] = event.object.split(/:(.*)/s) as [string, string];
    if (!["log", "request", "charter"].includes(kind) && !["none", "unknown"].includes(id)) expect(isUid(id)).toBe(true);
    if (event.cause !== null) expect(isUlid(event.cause)).toBe(true);
    const data = { ...JSON.parse(event.before ?? "{}"), ...JSON.parse(event.after ?? "{}") } as Record<string, unknown>;
    for (const [key, value] of Object.entries(data)) {
      expect(key.endsWith("_id")).toBe(false);
      if (idKeys.includes(key) && value !== null) expect(typeof value === "string" && isUid(value)).toBe(true);
      if (key === "parts") for (const part of value as string[]) expect(isUlid(part)).toBe(true);
    }
  }
});

function tamperedCopy(change: (db: Database) => void): { ok: boolean; problems: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "chain-"));
  try {
    const path = join(dir, "hub.sqlite");
    const queue = new Queue(path, { ttlMs: 1000 });
    const causeId = queue.createCause({ charter: "c", setBy: "o", rulesVersion: "1" });
    const deliverableId = queue.createDeliverable({ causeId, kind: "k", intendedUsers: "u", doneCondition: "d", priority: 1 });
    const partId = queue.createPart({ deliverableId, name: "p" });
    for (let i = 0; i < 3; i++) queue.createTask({ causeId, type: "t", partIds: [partId] });
    const lease = queue.leaseNext("node-a")!;
    queue.submit({ leaseId: lease.leaseId, nodeId: "node-a", payload: { n: 1 }, model: "m", modelVersion: "1" });
    expect(queue.store.verifyChain().ok).toBe(true);
    queue.close();
    // Someone with the file can drop the append-only triggers; the chain is what still catches them.
    const db = new Database(path);
    for (const trigger of ["events_no_update", "events_no_delete", "events_no_replace"]) db.run(`DROP TRIGGER ${trigger}`);
    change(db);
    const report = verifyLog(db);
    db.close();
    return report;
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("a tampered copy of the log is detected: altered, removed, reordered, re-attributed", () => {
  expect(tamperedCopy(() => {}).ok).toBe(true);
  const altered = tamperedCopy((db) => db.run(`UPDATE events SET after = replace(after, '"t"', '"x"') WHERE seq = 5`));
  expect(altered.problems).toEqual(["event #5: content does not match its hash"]);
  expect(tamperedCopy((db) => db.run("UPDATE events SET actor = 'someone-else' WHERE op = 'result.accept'")).ok).toBe(false);
  expect(tamperedCopy((db) => db.run("UPDATE events SET at = at + 1 WHERE seq = 3")).ok).toBe(false);
  const removed = tamperedCopy((db) => db.run("DELETE FROM events WHERE seq = 6"));
  expect(removed.problems).toContain("event #7: expected seq 6 (an event is missing or out of order)");
  const reordered = tamperedCopy((db) => {
    db.run("UPDATE events SET seq = 1000 WHERE seq = 6");
    db.run("UPDATE events SET seq = 6 WHERE seq = 7");
    db.run("UPDATE events SET seq = 7 WHERE seq = 1000");
  });
  expect(reordered.ok).toBe(false);
  expect(reordered.problems.length).toBeGreaterThanOrEqual(2);
  // The local cause key is not hashed, so it is checked against the hashed uid instead.
  const reattributed = tamperedCopy((db) => {
    db.run("INSERT INTO causes (uid, charter, set_by, rules_version) VALUES ('other', 'c', 'o', '1')");
    db.run("UPDATE events SET cause_id = 2 WHERE seq = 5");
  });
  expect(reattributed.problems).toEqual(["event #5: local cause key does not match the hashed cause"]);
});

test("a database from before the hash chain is refused, not silently adopted", () => {
  const dir = mkdtempSync(join(tmpdir(), "old-"));
  try {
    const path = join(dir, "old.sqlite");
    const old = new Database(path);
    old.run("CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER)");
    old.close();
    expect(() => new Store(path)).toThrow("schema version 0");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a database belongs to one hub key", () => {
  const dir = mkdtempSync(join(tmpdir(), "owner-"));
  try {
    const path = join(dir, "hub.sqlite");
    new Store(path, { hubId: "ed25519:first" }).close();
    expect(() => new Store(path, { hubId: "ed25519:second" })).toThrow("belongs to hub ed25519:first");
    new Store(path, { hubId: "ed25519:first" }).close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("nested writes share one transaction and one clock reading", () => {
  let now = 10;
  const store = new Store(":memory:", { clock: () => now++ });
  const seen: number[] = [];
  expect(() =>
    store.write((outer) => {
      seen.push(outer);
      store.write((inner) => seen.push(inner));
      store.log(outer, null, "t", "x.y", "x:1", null, null);
      throw new Error("undo");
    }),
  ).toThrow("undo");
  expect(seen[0]).toBe(seen[1]!);
  expect(store.events()).toHaveLength(1);
});
