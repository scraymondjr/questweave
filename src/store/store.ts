// L0. One SQLite connection, the single write lock, and the hash-chained,
// append-only event log that every state change passes through.
import { Database } from "bun:sqlite";
import {
  canonical,
  type ChainEvent,
  type ChainReport,
  eventHash,
  GENESIS_OP,
  GENESIS_PREV,
  ulid,
  verifyChain,
} from "../protocol/index.ts";
import { DESIGN_TABLES, SCHEMA, SCHEMA_VERSION } from "./schema.ts";

/** How long an operation waits for another process's write before failing. */
const BUSY_TIMEOUT_MS = 5000;

/** Current time in whole milliseconds. Tests inject their own. */
export type Clock = () => number;

export interface StoreOptions {
  clock?: Clock;
  /** Public key id of the hub that owns this database; written into the genesis event. */
  hubId?: string;
}

export interface EventRow extends ChainEvent {
  cause_id: number | null;
}

export type Sql = string | number | bigint | boolean | null | Uint8Array;

export class Store {
  readonly db: Database;
  readonly clock: Clock;
  private txNow = 0;
  private readonly causeUids = new Map<number, string>();

  /** Opens (creating if needed) the database at a file path, or ":memory:". */
  constructor(path: string, options: StoreOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.db = new Database(path, { create: true, strict: true });
    this.db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    useWal(this.db);
    this.db.run("PRAGMA foreign_keys = ON");
    this.write((now) => this.migrate(now, options.hubId ?? null));
  }

  close(): void {
    this.db.close();
  }

  /**
   * Runs fn inside SQLite's single write lock (BEGIN IMMEDIATE). The clock
   * is read after the lock is won, so time spent waiting for it counts. A write
   * started inside another joins it and shares its time.
   */
  write<T>(fn: (now: number) => T): T {
    if (this.db.inTransaction) return fn(this.txNow);
    return this.db.transaction(() => fn((this.txNow = this.clock()))).immediate();
  }

  insert(sql: string, ...values: Sql[]): number {
    return Number(this.db.query(sql).run(...values).lastInsertRowid);
  }

  /** A new public uid for a row that is not content-addressed. */
  uid(now: number): string {
    return ulid(now);
  }

  /**
   * The person who runs a key: the pseudonymous id the operator tied it to, or
   * the key itself if nobody did (each such key then counts as its own person).
   */
  personOf(nodeId: string): string {
    return this.db.query<{ person: string }, [string]>("SELECT person FROM key_people WHERE node_id = ?").get(nodeId)?.person ?? nodeId;
  }

  /** Ties a key to a person, once and for good: moving a key would let one person count as two. */
  bindPerson(nodeId: string, person: string): void {
    this.write((now) => {
      const added = this.db.query("INSERT OR IGNORE INTO key_people (node_id, person) VALUES (?, ?)").run(nodeId, person).changes;
      if (added) this.log(now, null, "engine", "person.bind", `node:${nodeId}`, null, { person });
      else if (this.personOf(nodeId) !== person) {
        throw new Error(`key ${nodeId} already belongs to person ${this.personOf(nodeId)} on this hub; it cannot move to ${person}`);
      }
    });
  }

  /** The hub key recorded when the log began, or null for a database no hub owns. */
  hubId(): string | null {
    const genesis = this.db.query<{ after: string }, []>("SELECT after FROM events WHERE seq = 1").get();
    return (JSON.parse(genesis?.after ?? "{}") as { hub?: string | null }).hub ?? null;
  }

  /**
   * Appends one event. Must be called inside write(): the lock is what makes
   * "the event before this one" well defined.
   */
  log(
    at: number,
    causeId: number | null,
    actor: string,
    op: string,
    object: string,
    before: object | null,
    after: object | null,
  ): void {
    const last = this.db.query<{ seq: number; hash: string }, []>("SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1").get();
    const event = {
      seq: (last?.seq ?? 0) + 1,
      at,
      cause: causeId === null ? null : this.causeUid(causeId),
      actor,
      op,
      object,
      before: before && canonical(before),
      after: after && canonical(after),
      prev_hash: last?.hash ?? GENESIS_PREV,
    };
    this.db
      .query(
        `INSERT INTO events (seq, at, cause_id, cause, actor, op, object, before, after, prev_hash, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(event.seq, at, causeId, event.cause, actor, op, object, event.before, event.after, event.prev_hash, eventHash(event));
  }

  events(): EventRow[] {
    return this.db.query<EventRow, []>("SELECT * FROM events ORDER BY seq").all();
  }

  head(): { seq: number; head: string } {
    const last = this.db.query<{ seq: number; hash: string }, []>("SELECT seq, hash FROM events ORDER BY seq DESC LIMIT 1").get()!;
    return { seq: last.seq, head: last.hash };
  }

  /** Recomputes the whole chain, and checks each event's local cause key against the uid it hashed. */
  verifyChain(checkpoint?: { seq: number; head: string }): ChainReport {
    return verifyLog(this.db, checkpoint);
  }

  private causeUid(id: number): string {
    let uid = this.causeUids.get(id);
    if (uid === undefined) {
      uid = this.db.query<{ uid: string }, [number]>("SELECT uid FROM causes WHERE id = ?").get(id)?.uid;
      if (uid === undefined) throw new Error(`no cause ${id}`);
      this.causeUids.set(id, uid);
    }
    return uid;
  }

  private migrate(now: number, hubId: string | null): void {
    const version = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    if (version === SCHEMA_VERSION || version === 6) {
      const owner = this.hubId();
      if (hubId !== null && owner !== hubId) throw new Error(`this database belongs to hub ${owner}, not ${hubId}`);
      if (version === 6) {
        this.db.run(DESIGN_TABLES);
        this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        this.log(now, null, "engine", "log.migrate", "log", { schema_version: 6 }, { schema_version: SCHEMA_VERSION });
      }
      return;
    }
    const tables = this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get()!.n;
    if (version !== 0 || tables > 0) {
      throw new Error(`database has schema version ${version}; this engine needs ${SCHEMA_VERSION} and migrates only from empty or from 6`);
    }
    this.db.run(SCHEMA);
    this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    this.log(now, null, "engine", GENESIS_OP, "log", null, { schema_version: SCHEMA_VERSION, hub: hubId });
  }
}

/** Verifies the event log of any database file, including a copy the engine did not write. */
export function verifyLog(db: Database, checkpoint?: { seq: number; head: string }): ChainReport {
  const rows = db.query<EventRow, []>("SELECT * FROM events ORDER BY rowid").all();
  const report = verifyChain(rows, checkpoint);
  const causes = new Map(
    db.query<{ id: number; uid: string }, []>("SELECT id, uid FROM causes").all().map((row) => [row.id, row.uid]),
  );
  for (const row of rows) {
    const uid = row.cause_id === null ? null : (causes.get(row.cause_id) ?? "unknown");
    if (uid !== row.cause) report.problems.push(`event #${row.seq}: local cause key does not match the hashed cause`);
  }
  report.ok = report.problems.length === 0;
  return report;
}

/**
 * SQLite does not apply busy_timeout to the switch into WAL mode, so processes
 * creating the same file at once would fail with SQLITE_BUSY. Retry it here.
 */
function useWal(db: Database): void {
  const giveUpAt = performance.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.run("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "SQLITE_BUSY" || performance.now() > giveUpAt) throw error;
      Bun.sleepSync(5);
    }
  }
}

export function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
