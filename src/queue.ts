import { Database } from "bun:sqlite";
import { SCHEMA } from "./schema.ts";

/** How long an operation waits for another process's write before failing. */
const BUSY_TIMEOUT_MS = 5000;

/** Current time in whole milliseconds. Tests inject their own. */
export type Clock = () => number;

export interface QueueOptions {
  /** How long a lease lasts without a heartbeat. */
  ttlMs: number;
  clock?: Clock;
  /** Recorded in the event log for create operations. */
  actor?: string;
}

/** Thrown when a create operation is refused. */
export class QueueError extends Error {
  constructor(
    readonly code: "no_part" | "unknown_part" | "unknown_cause" | "unknown_deliverable" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

export type Refusal =
  | "unknown_lease"
  | "not_holder"
  | "lease_expired"
  | "lease_released"
  | "lease_submitted"
  | "missing_model"
  | "missing_payload"
  | "missing_reason";

export interface WorkPacket {
  leaseId: number;
  expiresAt: number;
  task: { id: number; causeId: number; type: string; branch: string | null; priority: number };
  parts: { id: number; name: string; deliverableId: number }[];
}

export type HeartbeatReply =
  | { action: "continue"; expiresAt: number }
  | { action: "stop"; reason: Refusal };
export type SubmitReply = { accepted: true; resultId: number } | { accepted: false; reason: Refusal };
export type ReleaseReply = { released: true } | { released: false; reason: Refusal };

export interface Submission {
  leaseId: number;
  nodeId: string;
  /** Any JSON value; the core does not look inside. */
  payload: unknown;
  model: string;
  modelVersion: string;
}

export interface EventRow {
  seq: number;
  at: number;
  cause_id: number | null;
  actor: string;
  op: string;
  object: string;
  before: string | null;
  after: string | null;
}

interface LeaseRow {
  id: number;
  cause_id: number;
  task_id: number;
  node_id: string;
  expires_at: number;
  state: "active" | "expired" | "released" | "submitted";
}

export class Queue {
  readonly db: Database;
  private readonly ttlMs: number;
  private readonly clock: Clock;
  private readonly actor: string;

  /** Opens (creating if needed) the queue at a file path, or ":memory:". */
  constructor(path: string, options: QueueOptions) {
    if (!Number.isInteger(options.ttlMs) || options.ttlMs <= 0) {
      throw new QueueError("invalid", "ttlMs must be a positive integer");
    }
    this.ttlMs = options.ttlMs;
    this.clock = options.clock ?? Date.now;
    this.actor = options.actor ?? "owner";
    this.db = new Database(path, { create: true, strict: true });
    this.db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    useWal(this.db);
    this.db.run("PRAGMA foreign_keys = ON");
    this.db.transaction(() => this.db.run(SCHEMA)).immediate();
  }

  close(): void {
    this.db.close();
  }

  // --- Planning side ---

  createCause(input: { charter: string; setBy: string; rulesVersion: string }): number {
    const { charter, setBy, rulesVersion } = input;
    requireText({ charter, setBy, rulesVersion });
    return this.write((now) => {
      const id = this.insert(
        "INSERT INTO causes (charter, set_by, rules_version) VALUES (?, ?, ?)",
        charter,
        setBy,
        rulesVersion,
      );
      this.log(now, id, this.actor, "cause.create", `cause:${id}`, null, {
        charter,
        set_by: setBy,
        rules_version: rulesVersion,
      });
      return id;
    });
  }

  createDeliverable(input: {
    causeId: number;
    kind: string;
    intendedUsers: string;
    doneCondition: string;
    priority: number;
    dependsOn?: number;
  }): number {
    const { causeId, kind, intendedUsers, doneCondition, priority, dependsOn } = input;
    requireText({ kind, intendedUsers, doneCondition });
    return this.write((now) => {
      if (!this.causeExists(causeId)) throw new QueueError("unknown_cause", `no cause ${causeId}`);
      if (dependsOn !== undefined && this.deliverableCause(dependsOn) !== causeId) {
        throw new QueueError("unknown_deliverable", `no deliverable ${dependsOn} in cause ${causeId}`);
      }
      const id = this.insert(
        `INSERT INTO deliverables (cause_id, kind, intended_users, done_condition, priority, depends_on)
         VALUES (?, ?, ?, ?, ?, ?)`,
        causeId,
        kind,
        intendedUsers,
        doneCondition,
        priority,
        dependsOn ?? null,
      );
      this.log(now, causeId, this.actor, "deliverable.create", `deliverable:${id}`, null, {
        kind,
        intended_users: intendedUsers,
        done_condition: doneCondition,
        priority,
        depends_on: dependsOn,
      });
      return id;
    });
  }

  createPart(input: { deliverableId: number; name: string; isExploration?: boolean }): number {
    const { deliverableId, name, isExploration = false } = input;
    requireText({ name });
    return this.write((now) => {
      const causeId = this.deliverableCause(deliverableId);
      if (causeId === undefined) {
        throw new QueueError("unknown_deliverable", `no deliverable ${deliverableId}`);
      }
      const id = this.insert(
        "INSERT INTO parts (cause_id, deliverable_id, name, is_exploration) VALUES (?, ?, ?, ?)",
        causeId,
        deliverableId,
        name,
        isExploration ? 1 : 0,
      );
      this.log(now, causeId, this.actor, "part.create", `part:${id}`, null, {
        deliverable_id: deliverableId,
        name,
        is_exploration: isExploration,
      });
      return id;
    });
  }

  /** Refused, and the refusal logged, unless every named part exists in the cause and there is at least one. */
  createTask(input: {
    causeId: number;
    type: string;
    partIds: number[];
    branch?: string;
    priority?: number;
  }): number {
    const { causeId, type, branch, priority } = input;
    requireText({ type });
    const partIds = [...new Set(input.partIds)];
    const logged = { type, part_ids: partIds, branch, priority };
    const outcome = this.write((now) => {
      const refusal = this.taskRefusal(causeId, partIds);
      if (refusal) {
        const cause = refusal.code === "unknown_cause" ? null : causeId;
        const after = { reason: refusal.code, cause_id: causeId, ...logged };
        this.log(now, cause, this.actor, "task.reject", "task:none", null, after);
        return refusal;
      }
      const id = this.insert(
        "INSERT INTO tasks (cause_id, type, branch, priority) VALUES (?, ?, ?, ?)",
        causeId,
        type,
        branch ?? null,
        priority ?? 0,
      );
      for (const partId of partIds) {
        this.db
          .query("INSERT INTO task_parts (task_id, part_id, cause_id) VALUES (?, ?, ?)")
          .run(id, partId, causeId);
      }
      this.log(now, causeId, this.actor, "task.create", `task:${id}`, null, { state: "open", ...logged });
      return id;
    });
    // Thrown outside the transaction so the logged refusal is kept.
    if (outcome instanceof QueueError) throw outcome;
    return outcome;
  }

  // --- Node side: the small tool interface ---

  /** Atomically claims the next open task, or returns null if there is none. */
  leaseNext(nodeId: string): WorkPacket | null {
    requireText({ nodeId });
    return this.nodeWrite((now) => {
      const task = this.db
        .query<WorkPacket["task"], []>(
          `SELECT id, cause_id AS causeId, type, branch, priority FROM tasks
           WHERE state = 'open' ORDER BY priority DESC, id LIMIT 1`,
        )
        .get();
      if (!task) return null;
      const expiresAt = now + this.ttlMs;
      const leaseId = this.insert(
        "INSERT INTO leases (cause_id, task_id, node_id, expires_at, heartbeat_at) VALUES (?, ?, ?, ?, ?)",
        task.causeId,
        task.id,
        nodeId,
        expiresAt,
        now,
      );
      this.setTaskState(task.id, "leased");
      this.log(now, task.causeId, nodeId, "lease.grant", `lease:${leaseId}`, null, {
        state: "active",
        task_id: task.id,
        expires_at: expiresAt,
      });
      const parts = this.db
        .query<WorkPacket["parts"][number], [number]>(
          `SELECT p.id, p.name, p.deliverable_id AS deliverableId
           FROM task_parts tp JOIN parts p ON p.id = tp.part_id
           WHERE tp.task_id = ? ORDER BY p.id`,
        )
        .all(task.id);
      return { leaseId, expiresAt, task, parts };
    });
  }

  heartbeat(input: { leaseId: number; nodeId: string }): HeartbeatReply {
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input);
      if (refusal) {
        this.logRefusal(now, "lease.heartbeat_reject", input, lease, refusal);
        return { action: "stop", reason: refusal };
      }
      const expiresAt = now + this.ttlMs;
      this.db
        .query("UPDATE leases SET heartbeat_at = ?, expires_at = ? WHERE id = ?")
        .run(now, expiresAt, lease.id);
      this.log(
        now,
        lease.cause_id,
        input.nodeId,
        "lease.heartbeat",
        `lease:${lease.id}`,
        { expires_at: lease.expires_at },
        { expires_at: expiresAt },
      );
      return { action: "continue", expiresAt };
    });
  }

  /** Accepted only from the holder of a still-active lease. Every refusal is logged. */
  submit(input: Submission): SubmitReply {
    const { model, modelVersion } = input;
    // JSON.stringify returns undefined for values JSON cannot represent.
    const payload = (JSON.stringify(input.payload) as string | undefined) ?? "";
    const missing =
      !isText(model) || !isText(modelVersion) ? "missing_model" : payload === "" ? "missing_payload" : null;
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input, missing);
      if (refusal) {
        const extra = { model, model_version: modelVersion };
        this.logRefusal(now, "result.reject", input, lease, refusal, extra);
        return { accepted: false, reason: refusal };
      }
      const resultId = this.insert(
        `INSERT INTO results (cause_id, lease_id, payload, model, model_version, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        lease.cause_id,
        lease.id,
        payload,
        model,
        modelVersion,
        now,
      );
      this.endLease(lease, "submitted", "submitted");
      this.log(
        now,
        lease.cause_id,
        input.nodeId,
        "result.accept",
        `lease:${lease.id}`,
        { state: "active" },
        { state: "submitted", task_id: lease.task_id, result_id: resultId, model, model_version: modelVersion },
      );
      return { accepted: true, resultId };
    });
  }

  release(input: { leaseId: number; nodeId: string; reason: string }): ReleaseReply {
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input, isText(input.reason) ? null : "missing_reason");
      if (refusal) {
        this.logRefusal(now, "lease.release_reject", input, lease, refusal);
        return { released: false, reason: refusal };
      }
      this.endLease(lease, "released", "open");
      this.log(
        now,
        lease.cause_id,
        input.nodeId,
        "lease.release",
        `lease:${lease.id}`,
        { state: "active" },
        { state: "released", task_id: lease.task_id, reason: input.reason },
      );
      return { released: true };
    });
  }

  /** Expires overdue leases now; every node operation also does this first. Returns how many expired. */
  expireStale(): number {
    return this.write((now) => this.expireStaleAt(now));
  }

  events(): EventRow[] {
    return this.db.query<EventRow, []>("SELECT * FROM events ORDER BY seq").all();
  }

  // --- Internals ---

  /**
   * Runs fn while holding SQLite's single write lock (BEGIN IMMEDIATE). The clock
   * is read after the lock is won, so time spent waiting for it counts.
   */
  private write<T>(fn: (now: number) => T): T {
    return this.db.transaction(() => fn(this.clock())).immediate();
  }

  /** As write, but overdue leases are expired first, so lease.state can then be trusted. */
  private nodeWrite<T>(fn: (now: number) => T): T {
    return this.write((now) => {
      this.expireStaleAt(now);
      return fn(now);
    });
  }

  private expireStaleAt(now: number): number {
    const stale = this.db
      .query<LeaseRow, [number]>("SELECT * FROM leases WHERE state = 'active' AND expires_at <= ? ORDER BY id")
      .all(now);
    for (const lease of stale) {
      this.endLease(lease, "expired", "open");
      this.log(
        now,
        lease.cause_id,
        "engine",
        "lease.expire",
        `lease:${lease.id}`,
        { state: "active", expires_at: lease.expires_at },
        { state: "expired", task_id: lease.task_id, node_id: lease.node_id },
      );
    }
    return stale.length;
  }

  /** Checks that this node actively holds the lease; `missing` is a refusal that applies even if it does. */
  private held(
    input: { leaseId: number; nodeId: string },
    missing: Refusal | null = null,
  ): { lease: LeaseRow; refusal: null } | { lease: LeaseRow | null; refusal: Refusal } {
    const lease = this.db
      .query<LeaseRow, [number]>("SELECT * FROM leases WHERE id = ?")
      .get(input.leaseId);
    if (!lease) return { lease, refusal: "unknown_lease" };
    if (lease.node_id !== input.nodeId) return { lease, refusal: "not_holder" };
    if (lease.state !== "active") return { lease, refusal: `lease_${lease.state}` };
    return missing ? { lease, refusal: missing } : { lease, refusal: null };
  }

  private endLease(lease: LeaseRow, state: LeaseRow["state"], taskState: "open" | "submitted"): void {
    this.db.query("UPDATE leases SET state = ? WHERE id = ?").run(state, lease.id);
    this.setTaskState(lease.task_id, taskState);
  }

  private setTaskState(taskId: number, state: "open" | "leased" | "submitted"): void {
    this.db.query("UPDATE tasks SET state = ? WHERE id = ?").run(state, taskId);
  }

  private taskRefusal(causeId: number, partIds: number[]): QueueError | null {
    if (!this.causeExists(causeId)) return new QueueError("unknown_cause", `no cause ${causeId}`);
    if (partIds.length === 0) return new QueueError("no_part", "a task must name at least one part");
    const find = this.db.query("SELECT 1 FROM parts WHERE id = ? AND cause_id = ?");
    const missing = partIds.find((id) => !find.get(id, causeId));
    if (missing === undefined) return null;
    return new QueueError("unknown_part", `no part ${missing} in cause ${causeId}`);
  }

  private causeExists(id: number): boolean {
    return this.db.query("SELECT 1 FROM causes WHERE id = ?").get(id) !== null;
  }

  private deliverableCause(id: number): number | undefined {
    return this.db
      .query<{ cause_id: number }, [number]>("SELECT cause_id FROM deliverables WHERE id = ?")
      .get(id)?.cause_id;
  }

  private insert(sql: string, ...values: (string | number | null)[]): number {
    return Number(this.db.query(sql).run(...values).lastInsertRowid);
  }

  private logRefusal(
    now: number,
    op: string,
    input: { leaseId: number; nodeId: string },
    lease: LeaseRow | null,
    reason: Refusal,
    extra: object = {},
  ): void {
    this.log(now, lease?.cause_id ?? null, input.nodeId, op, `lease:${input.leaseId}`, null, {
      reason,
      task_id: lease?.task_id,
      ...extra,
    });
  }

  private log(
    at: number,
    causeId: number | null,
    actor: string,
    op: string,
    object: string,
    before: object | null,
    after: object | null,
  ): void {
    this.db
      .query("INSERT INTO events (at, cause_id, actor, op, object, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(at, causeId, actor, op, object, before && JSON.stringify(before), after && JSON.stringify(after));
  }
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

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function requireText(fields: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(fields)) {
    if (!isText(value)) throw new QueueError("invalid", `${name} must be non-empty text`);
  }
}
