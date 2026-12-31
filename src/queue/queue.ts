// L2. Tasks, expiring leases and results. Nodes pull; the queue never pushes.
// One task has at most one active lease; replication is done with sibling
// tasks in a replica group, never with several leases on one task.
import { type Charter, QueueError, requireText } from "../charter/index.ts";
import { blindUid, canonical, contentId, objectId, RESULT } from "../protocol/index.ts";
import { isText, type Sql, type Store } from "../store/index.ts";

export const TASK_SPEC = "TaskSpec";

/** Limits a hub puts on leases. The defaults change nothing about M1 behaviour. */
export interface QueuePolicy {
  /** A task that returned to the queue this many times is parked. Null: no cap. */
  maxAttempts: number | null;
  /** Heartbeats cannot extend a lease past granted_at + this. Null: no hard deadline. */
  maxLeaseMs: number | null;
  /** A person is not given again a task that one of their keys released or let expire. */
  noReLease: boolean;
  /** Most leases one node may hold at once. Null: no cap. */
  maxActiveLeases: number | null;
}
export const OPEN_POLICY: QueuePolicy = { maxAttempts: null, maxLeaseMs: null, noReLease: false, maxActiveLeases: null };

export interface LeaseQueueOptions {
  /** How long a lease lasts without a heartbeat. */
  ttlMs: number;
  policy?: Partial<QueuePolicy>;
  /** Recorded in the event log for create operations. */
  actor?: string;
}

export type Refusal =
  | "unknown_lease"
  | "not_holder"
  | "lease_expired"
  | "lease_released"
  | "lease_submitted"
  | "lease_revoked"
  | "missing_model"
  | "missing_payload"
  | "missing_reason"
  | "bad_review_signature";

export type TaskState = "open" | "leased" | "submitted" | "parked" | "verified" | "rejected" | "cancelled";

/** What a node must do, hashed so that anyone can tell two tasks ask the same thing. */
export interface TaskSpecInput {
  instruction: string;
  /** Content ids of the pinned inputs. */
  inputs?: { snapshot: string }[];
  role?: string;
  params?: Record<string, unknown>;
}

export interface WorkPacket {
  leaseId: number;
  leaseUid: string;
  expiresAt: number;
  /** Relative lifetime, for nodes whose clock differs from the hub's. */
  ttlMs: number;
  hardDeadline: number | null;
  /** 1 for the first lease of the task. */
  attempt: number;
  task: {
    id: number;
    uid: string;
    causeId: number;
    type: string;
    branch: string | null;
    priority: number;
    spec: (TaskSpecInput & { type: string }) | null;
    specHash: string | null;
  };
  parts: { id: number; uid: string; name: string; deliverableId: number }[];
}

export type HeartbeatReply =
  | { action: "continue"; expiresAt: number }
  | { action: "stop"; reason: Refusal };
export type SubmitReply =
  | { accepted: true; resultId: number; resultUid: string; payloadHash: string }
  | { accepted: false; reason: Refusal };
export type ReleaseReply = { released: true } | { released: false; reason: Refusal };

export interface Submission {
  /** Local id, or the lease's public uid. */
  leaseId: number | string;
  nodeId: string;
  /** Any JSON value; the queue does not look inside. */
  payload: unknown;
  model: string;
  modelVersion: string;
  /** The node's signature, when the result came through the API, and the exact text it covers. */
  sig?: string;
  signed?: string;
  /** A reason to refuse that the caller found; the holder keeps the lease and may correct it. */
  refuse?: Refusal;
}

export interface LeaseFilter {
  causeIds?: number[];
  types?: string[];
  excludeTypes?: string[];
  /** Of these types, offer only tasks made for the asking person. */
  reservedOnly?: string[];
  /** Local ids of tasks this node is not offered. */
  excludeTasks?: number[];
}

interface LeaseRow {
  id: number;
  uid: string;
  cause_id: number;
  task_id: number;
  node_id: string;
  granted_at: number;
  expires_at: number;
  hard_deadline: number | null;
  state: "active" | "expired" | "released" | "submitted" | "revoked";
}

interface TaskRow {
  id: number;
  uid: string;
  causeId: number;
  type: string;
  branch: string | null;
  priority: number;
  spec: string | null;
  specHash: string | null;
  attempts: number;
}

export class LeaseQueue {
  readonly ttlMs: number;
  readonly policy: QueuePolicy;
  private readonly actor: string;

  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    options: LeaseQueueOptions,
  ) {
    if (!Number.isInteger(options.ttlMs) || options.ttlMs <= 0) {
      throw new QueueError("invalid", "ttlMs must be a positive integer");
    }
    this.ttlMs = options.ttlMs;
    this.policy = { ...OPEN_POLICY, ...options.policy };
    this.actor = options.actor ?? "owner";
  }

  // --- Planning side ---

  /** Refused, and the refusal logged, unless every named part exists in the cause and there is at least one. */
  createTask(input: {
    causeId: number;
    type: string;
    partIds: number[];
    branch?: string;
    priority?: number;
    spec?: TaskSpecInput;
    /** Sibling tasks share a group; a person works at most one task of a group, whichever key they use. */
    replicaGroup?: string;
    /** The only person who may be offered the task. */
    forPerson?: string;
    maxAttempts?: number | null;
  }): number {
    const { causeId, type, branch, priority, replicaGroup } = input;
    requireText({ type });
    if (input.spec !== undefined) requireText({ instruction: input.spec.instruction });
    const partIds = [...new Set(input.partIds)];
    const spec = input.spec === undefined ? null : canonical({ ...input.spec, type });
    const specHash = spec === null ? null : objectId(TASK_SPEC, 1, JSON.parse(spec));
    const maxAttempts = input.maxAttempts === undefined ? this.policy.maxAttempts : input.maxAttempts;
    const outcome = this.store.write((now) => {
      const refusal = this.taskRefusal(causeId, partIds);
      if (refusal) {
        const cause = refusal.code === "unknown_cause" ? null : causeId;
        const after = { reason: refusal.code, type, branch, priority, given: { cause: causeId, parts: partIds } };
        this.store.log(now, cause, this.actor, "task.reject", "task:none", null, after);
        return refusal;
      }
      // Its age would tell a node that a review was made for it on the spot, and so is seeded.
      const uid = blindUid();
      const id = this.store.insert(
        `INSERT INTO tasks (uid, cause_id, type, branch, priority, spec, spec_hash, replica_group, max_attempts, for_person)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid,
        causeId,
        type,
        branch ?? null,
        priority ?? 0,
        spec,
        specHash,
        replicaGroup ?? null,
        maxAttempts,
        input.forPerson ?? null,
      );
      const parts: string[] = [];
      for (const partId of partIds) {
        this.store.db
          .query("INSERT INTO task_parts (task_id, part_id, cause_id) VALUES (?, ?, ?)")
          .run(id, partId, causeId);
        parts.push(this.store.db.query<{ uid: string }, [number]>("SELECT uid FROM parts WHERE id = ?").get(partId)!.uid);
      }
      this.store.log(now, causeId, this.actor, "task.create", `task:${uid}`, null, {
        state: "open",
        type,
        parts,
        branch,
        priority,
        spec_hash: specHash ?? undefined,
        replica_group: replicaGroup,
        max_attempts: maxAttempts ?? undefined,
      });
      return id;
    });
    // Thrown outside the transaction so the logged refusal is kept.
    if (outcome instanceof QueueError) throw outcome;
    return outcome;
  }

  /** Whether this node holds as many leases as it may. */
  full = (nodeId: string): boolean => this.policy.maxActiveLeases !== null && this.active(nodeId) >= this.policy.maxActiveLeases;

  private active = (nodeId: string): number => this.store.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM leases WHERE node_id = ? AND state = 'active'").get(nodeId)!.n;

  /** Moves a task to a terminal state, reopens a parked one, or cancels an open one. */
  closeTask(taskId: number, state: "verified" | "rejected" | "cancelled" | "open", reason: string, actor = this.actor): void {
    this.store.write((now) => {
      const task = this.store.db
        .query<{ uid: string; cause_id: number; state: TaskState }, [number]>("SELECT uid, cause_id, state FROM tasks WHERE id = ?")
        .get(taskId);
      if (!task) throw new QueueError("invalid", `no task ${taskId}`);
      const allowed: Record<typeof state, TaskState[]> = {
        verified: ["submitted"],
        rejected: ["submitted"],
        cancelled: ["open", "parked"],
        open: ["parked"],
      };
      if (!allowed[state].includes(task.state)) {
        throw new QueueError("invalid", `task ${task.uid} is ${task.state}; it cannot become ${state}`);
      }
      this.store.db.query("UPDATE tasks SET state = ?, attempts = iif(?1 = 'open', 0, attempts) WHERE id = ?").run(state, taskId);
      this.store.log(now, task.cause_id, actor, "task.close", `task:${task.uid}`, { state: task.state }, { state, reason });
    });
  }

  setPriority(taskId: number, priority: number): void {
    this.store.db.query("UPDATE tasks SET priority = ? WHERE id = ? AND priority != ?1").run(priority, taskId);
  }

  // --- Node side: the small tool interface ---

  /**
   * Atomically claims the next open task that matches the filter and that the
   * person running this node may take, or returns null if there is none.
   */
  leaseNext(nodeId: string, filter: LeaseFilter = {}): WorkPacket | null {
    requireText({ nodeId });
    return this.nodeWrite((now) => {
      const person = this.store.personOf(nodeId);
      const cap = this.policy.maxActiveLeases;
      if (cap !== null) {
        const held = this.active(nodeId);
        if (held >= cap) {
          this.store.log(now, null, nodeId, "lease.deny", `node:${nodeId}`, null, { reason: "active_lease_cap", held, cap });
          return null;
        }
      }
      const where = ["t.state = 'open'"];
      const values: Sql[] = [];
      const among = (column: string, list: (string | number)[], not = "") => {
        where.push(`${column} ${not}IN (${list.map(() => "?").join(", ") || "NULL"})`);
        values.push(...list);
      };
      if (filter.causeIds) among("t.cause_id", filter.causeIds);
      if (filter.types) among("t.type", filter.types);
      if (filter.excludeTypes?.length) among("t.type", filter.excludeTypes, "NOT ");
      where.push("(t.for_person IS NULL OR t.for_person = ?)");
      values.push(person);
      if (filter.reservedOnly?.length) {
        where.push(`(t.for_person IS NOT NULL OR t.type NOT IN (${filter.reservedOnly.map(() => "?").join(", ")}))`);
        values.push(...filter.reservedOnly);
      }
      if (filter.excludeTasks?.length) among("t.id", filter.excludeTasks, "NOT ");
      if (this.policy.noReLease) {
        where.push(`NOT EXISTS (SELECT 1 FROM leases l WHERE l.task_id = t.id AND l.person = ?
                                AND l.state IN ('released', 'expired'))`);
        values.push(person);
      }
      // A person never gets a second task of a replica group that any of their keys leased from.
      where.push(`(t.replica_group IS NULL OR NOT EXISTS (
                     SELECT 1 FROM leases l JOIN tasks s ON s.id = l.task_id
                     WHERE s.cause_id = t.cause_id AND s.replica_group = t.replica_group AND l.person = ?))`);
      values.push(person);
      const task = this.store.db
        .query<TaskRow, Sql[]>(
          `SELECT t.id, t.uid, t.cause_id AS causeId, t.type, t.branch, t.priority, t.spec, t.spec_hash AS specHash, t.attempts
           FROM tasks t WHERE ${where.join(" AND ")} ORDER BY t.priority DESC, t.id LIMIT 1`,
        )
        .get(...values);
      if (!task) return null;
      const hardDeadline = this.policy.maxLeaseMs === null ? null : now + this.policy.maxLeaseMs;
      const expiresAt = Math.min(now + this.ttlMs, hardDeadline ?? Infinity);
      const leaseUid = this.store.uid(now);
      const leaseId = this.store.insert(
        `INSERT INTO leases (uid, cause_id, task_id, node_id, person, granted_at, expires_at, hard_deadline, heartbeat_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        leaseUid,
        task.causeId,
        task.id,
        nodeId,
        person,
        now,
        expiresAt,
        hardDeadline,
        now,
      );
      this.setTaskState(task.id, "leased");
      const attempt = task.attempts + 1;
      this.store.log(now, task.causeId, nodeId, "lease.grant", `lease:${leaseUid}`, null, {
        state: "active",
        task: task.uid,
        expires_at: expiresAt,
        hard_deadline: hardDeadline ?? undefined,
        attempt,
      });
      const parts = this.store.db
        .query<WorkPacket["parts"][number], [number]>(
          `SELECT p.id, p.uid, p.name, p.deliverable_id AS deliverableId
           FROM task_parts tp JOIN parts p ON p.id = tp.part_id
           WHERE tp.task_id = ? ORDER BY p.id`,
        )
        .all(task.id);
      const { spec, attempts: _attempts, ...rest } = task;
      return {
        leaseId,
        leaseUid,
        expiresAt,
        ttlMs: expiresAt - now,
        hardDeadline,
        attempt,
        task: { ...rest, spec: spec === null ? null : JSON.parse(spec) },
        parts,
      };
    });
  }

  heartbeat(input: { leaseId: number | string; nodeId: string }): HeartbeatReply {
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input);
      if (refusal) {
        this.logRefusal(now, "lease.heartbeat_reject", input, lease, refusal);
        return { action: "stop", reason: refusal };
      }
      // A heartbeat buys one more TTL, but never past the hard deadline.
      const expiresAt = Math.min(now + this.ttlMs, lease.hard_deadline ?? Infinity);
      this.store.db
        .query("UPDATE leases SET heartbeat_at = ?, expires_at = ? WHERE id = ?")
        .run(now, expiresAt, lease.id);
      this.store.log(
        now,
        lease.cause_id,
        input.nodeId,
        "lease.heartbeat",
        `lease:${lease.uid}`,
        { expires_at: lease.expires_at },
        { expires_at: expiresAt },
      );
      return { action: "continue", expiresAt };
    });
  }

  /** Accepted only from the holder of a still-active lease. Every refusal is logged. */
  submit(input: Submission): SubmitReply {
    const { model, modelVersion } = input;
    let payload = "";
    try {
      payload = canonical(input.payload);
    } catch {
      // A value with no canonical JSON form counts as no payload.
    }
    const missing =
      !isText(model) || !isText(modelVersion) ? "missing_model" : payload === "" ? "missing_payload" : (input.refuse ?? null);
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input, missing);
      if (refusal) {
        const extra = { model, model_version: modelVersion };
        this.logRefusal(now, "result.reject", input, lease, refusal, extra);
        return { accepted: false, reason: refusal };
      }
      const payloadHash = contentId(payload);
      const resultUid = objectId(RESULT, 1, {
        lease: lease.uid,
        node: lease.node_id,
        payload_hash: payloadHash,
        model,
        model_version: modelVersion,
      });
      const resultId = this.store.insert(
        `INSERT INTO results (uid, cause_id, lease_id, payload, payload_hash, sig, signed, model, model_version, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        resultUid,
        lease.cause_id,
        lease.id,
        payload,
        payloadHash,
        input.sig ?? null,
        input.signed ?? null,
        model,
        modelVersion,
        now,
      );
      this.endLease(now, lease, "submitted", "submitted");
      this.store.log(
        now,
        lease.cause_id,
        input.nodeId,
        "result.accept",
        `lease:${lease.uid}`,
        { state: "active" },
        {
          state: "submitted",
          task: this.taskUid(lease.task_id),
          result: resultUid,
          payload_hash: payloadHash,
          model,
          model_version: modelVersion,
          signed: input.sig !== undefined,
        },
      );
      return { accepted: true, resultId, resultUid, payloadHash };
    });
  }

  release(input: { leaseId: number | string; nodeId: string; reason: string }): ReleaseReply {
    return this.nodeWrite((now) => {
      const { lease, refusal } = this.held(input, isText(input.reason) ? null : "missing_reason");
      if (refusal) {
        this.logRefusal(now, "lease.release_reject", input, lease, refusal);
        return { released: false, reason: refusal };
      }
      this.store.log(
        now,
        lease.cause_id,
        input.nodeId,
        "lease.release",
        `lease:${lease.uid}`,
        { state: "active" },
        { state: "released", task: this.taskUid(lease.task_id), reason: input.reason },
      );
      this.endLease(now, lease, "released", "open");
      return { released: true };
    });
  }

  /** Expires overdue leases now; every node operation also does this first. Returns how many expired. */
  expireStale(): number {
    return this.store.write((now) => this.expireStaleAt(now));
  }

  /**
   * Ends every live lease of a person's keys. The tasks go back to the queue
   * without using up an attempt; a task only that person may take is cancelled.
   */
  revokeLeases(person: string, reason: string): number {
    return this.nodeWrite((now) => {
      const live = this.store.db
        .query<LeaseRow & { task: string; own: number }, [string]>(
          `SELECT l.*, t.uid AS task, t.for_person IS NOT NULL AS own FROM leases l JOIN tasks t ON t.id = l.task_id
           WHERE l.person = ? AND l.state = 'active' ORDER BY l.id`,
        )
        .all(person);
      for (const lease of live) {
        this.store.db.query("UPDATE leases SET state = 'revoked' WHERE id = ?").run(lease.id);
        this.setTaskState(lease.task_id, "open");
        this.store.log(now, lease.cause_id, "engine", "lease.revoke", `lease:${lease.uid}`, { state: "active" }, { state: "revoked", task: lease.task, node: lease.node_id, reason });
        if (lease.own) this.closeTask(lease.task_id, "cancelled", reason, "engine");
      }
      return live.length;
    });
  }

  /** The task a lease is for, by the lease's public uid. */
  leaseTask(leaseUid: string): { taskId: number; taskUid: string; causeId: number; type: string; replicaGroup: string | null; partIds: number[]; spec: TaskSpecInput | null } | null {
    const row = this.store.db
      .query<{ taskId: number; taskUid: string; causeId: number; type: string; replicaGroup: string | null; spec: string | null }, [string]>(
        `SELECT t.id AS taskId, t.uid AS taskUid, t.cause_id AS causeId, t.type, t.replica_group AS replicaGroup, t.spec
         FROM leases l JOIN tasks t ON t.id = l.task_id WHERE l.uid = ?`,
      )
      .get(leaseUid);
    if (!row) return null;
    const partIds = this.store.db
      .query<{ part_id: number }, [number]>("SELECT part_id FROM task_parts WHERE task_id = ? ORDER BY part_id")
      .all(row.taskId)
      .map((part) => part.part_id);
    return { ...row, partIds, spec: row.spec === null ? null : (JSON.parse(row.spec) as TaskSpecInput) };
  }

  // --- Internals ---

  /** As write, but overdue leases are expired first, so lease.state can then be trusted. */
  private nodeWrite<T>(fn: (now: number) => T): T {
    return this.store.write((now) => {
      this.expireStaleAt(now);
      return fn(now);
    });
  }

  private expireStaleAt(now: number): number {
    const stale = this.store.db
      .query<LeaseRow, [number]>("SELECT * FROM leases WHERE state = 'active' AND expires_at <= ? ORDER BY id")
      .all(now);
    for (const lease of stale) {
      this.store.log(
        now,
        lease.cause_id,
        "engine",
        "lease.expire",
        `lease:${lease.uid}`,
        { state: "active", expires_at: lease.expires_at },
        { state: "expired", task: this.taskUid(lease.task_id), node: lease.node_id },
      );
      this.endLease(now, lease, "expired", "open");
    }
    return stale.length;
  }

  /** Checks that this node actively holds the lease; `missing` is a refusal that applies even if it does. */
  private held(
    input: { leaseId: number | string; nodeId: string },
    missing: Refusal | null = null,
  ): { lease: LeaseRow; refusal: null } | { lease: LeaseRow | null; refusal: Refusal } {
    const lease = this.store.db
      .query<LeaseRow, [number | string]>(
        typeof input.leaseId === "number" ? "SELECT * FROM leases WHERE id = ?" : "SELECT * FROM leases WHERE uid = ?",
      )
      .get(input.leaseId);
    if (!lease) return { lease, refusal: "unknown_lease" };
    if (lease.node_id !== input.nodeId) return { lease, refusal: "not_holder" };
    if (lease.state !== "active") return { lease, refusal: `lease_${lease.state}` };
    return missing ? { lease, refusal: missing } : { lease, refusal: null };
  }

  /** Ends a lease. A task going back to the queue uses up one attempt and is parked at the cap. */
  private endLease(now: number, lease: LeaseRow, state: LeaseRow["state"], taskState: "open" | "submitted"): void {
    this.store.db.query("UPDATE leases SET state = ? WHERE id = ?").run(state, lease.id);
    if (taskState === "submitted") return this.setTaskState(lease.task_id, taskState);
    const task = this.store.db
      .query<{ uid: string; attempts: number; max_attempts: number | null }, [number]>(
        "UPDATE tasks SET attempts = attempts + 1 WHERE id = ? RETURNING uid, attempts, max_attempts",
      )
      .get(lease.task_id)!;
    const parked = task.max_attempts !== null && task.attempts >= task.max_attempts;
    this.setTaskState(lease.task_id, parked ? "parked" : taskState);
    if (parked) {
      this.store.log(now, lease.cause_id, "engine", "task.park", `task:${task.uid}`, { state: "leased" }, {
        state: "parked",
        attempts: task.attempts,
        max_attempts: task.max_attempts,
      });
    }
  }

  private setTaskState(taskId: number, state: TaskState): void {
    this.store.db.query("UPDATE tasks SET state = ? WHERE id = ?").run(state, taskId);
  }

  private taskUid(taskId: number): string {
    return this.store.db.query<{ uid: string }, [number]>("SELECT uid FROM tasks WHERE id = ?").get(taskId)!.uid;
  }

  private taskRefusal(causeId: number, partIds: number[]): QueueError | null {
    if (!this.charter.causeExists(causeId)) return new QueueError("unknown_cause", `no cause ${causeId}`);
    if (partIds.length === 0) return new QueueError("no_part", "a task must name at least one part");
    const find = this.store.db.query("SELECT 1 FROM parts WHERE id = ? AND cause_id = ?");
    const missing = partIds.find((id) => !find.get(id, causeId));
    if (missing === undefined) return null;
    return new QueueError("unknown_part", `no part ${missing} in cause ${causeId}`);
  }

  private logRefusal(
    now: number,
    op: string,
    input: { leaseId: number | string; nodeId: string },
    lease: LeaseRow | null,
    reason: Refusal,
    extra: object = {},
  ): void {
    // An unknown lease has no uid to name; the caller's own reference is kept as given.
    const object = lease ? `lease:${lease.uid}` : "lease:unknown";
    this.store.log(now, lease?.cause_id ?? null, input.nodeId, op, object, null, {
      reason,
      task: lease ? this.taskUid(lease.task_id) : undefined,
      given: lease ? undefined : String(input.leaseId),
      ...extra,
    });
  }
}
