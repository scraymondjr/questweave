// A queue plus scripted nodes, under one of three conditions.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  type HeartbeatReply,
  Queue,
  type ReleaseReply,
  type SubmitReply,
  type WorkPacket,
} from "../src/queue.ts";
import { type Command, perform, type Reply, type Request } from "./node.ts";

export const CONDITIONS = {
  memory: "in-memory DB, nodes share one connection",
  file: "file DB, one connection per node, one process",
  process: "file DB, one OS process per node",
} as const;
export type Condition = keyof typeof CONDITIONS;

type Send = (request: Request) => Promise<Reply>;

export class Node {
  private nextId = 1;
  constructor(
    readonly id: string,
    private readonly cluster: Cluster,
    private readonly send: Send,
    /** Set only when the node is a real process. */
    readonly process?: Subprocess,
  ) {}

  request(command: Command, at?: number): Promise<Reply> {
    return this.send({ id: this.nextId++, command, now: this.cluster.now, at });
  }

  private async value<T>(command: Command, at?: number): Promise<T> {
    const reply = await this.request(command, at);
    if (reply.error) throw new Error(`${this.id} ${command.do}: ${reply.error}`);
    return reply.value as T;
  }

  leaseNext = (at?: number) => this.value<WorkPacket | null>({ do: "leaseNext" }, at);
  heartbeat = (leaseId: number) => this.value<HeartbeatReply>({ do: "heartbeat", leaseId });
  submit = (leaseId: number, at?: number) =>
    this.value<SubmitReply>({ do: "submit", leaseId, payload: { by: this.id } }, at);
  release = (leaseId: number, reason: string) => this.value<ReleaseReply>({ do: "release", leaseId, reason });
}

export class Cluster {
  /** Injected time given to every node, or null for the real clock. */
  now: number | null = null;
  readonly queue: Queue;
  readonly nodes: Node[] = [];
  readonly path: string;
  private readonly dir: string | null;

  constructor(
    readonly condition: Condition,
    readonly ttlMs: number,
  ) {
    this.dir = condition === "memory" ? null : mkdtempSync(join(tmpdir(), "queue-m1-"));
    this.path = this.dir ? join(this.dir, "queue.sqlite") : ":memory:";
    this.queue = this.open();
  }

  static async start(condition: Condition, nodeCount: number, ttlMs: number): Promise<Cluster> {
    const cluster = new Cluster(condition, ttlMs);
    await Promise.all(Array.from({ length: nodeCount }, (_, i) => cluster.addNode(`node-${i + 1}`)));
    cluster.nodes.sort((a, b) => a.id.localeCompare(b.id));
    return cluster;
  }

  private open(): Queue {
    return new Queue(this.path, { ttlMs: this.ttlMs, clock: () => this.now ?? Date.now() });
  }

  async addNode(id: string): Promise<Node> {
    const node = this.condition === "process" ? await this.spawn(id) : this.local(id);
    this.nodes.push(node);
    return node;
  }

  private local(id: string): Node {
    const queue = this.condition === "memory" ? this.queue : this.open();
    if (queue !== this.queue) this.extraConnections.push(queue);
    return new Node(id, this, (request) => perform(queue, id, request));
  }
  private readonly extraConnections: Queue[] = [];

  private async spawn(id: string): Promise<Node> {
    const waiting = new Map<number, (reply: Reply) => void>();
    const ready = Promise.withResolvers<void>();
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "node.ts"), this.path, `${this.ttlMs}`, id], {
      stdio: ["ignore", "inherit", "inherit"],
      ipc(message: Reply | "ready") {
        if (message === "ready") return ready.resolve();
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      },
      onExit() {
        ready.reject(new Error(`${id} exited before it was ready`));
        for (const [requestId, resolve] of waiting) {
          resolve({ id: requestId, value: null, error: "process died", started: 0, ended: 0 });
        }
      },
    });
    await ready.promise;
    const send: Send = (request) =>
      new Promise((resolve) => {
        waiting.set(request.id, resolve);
        child.send(request);
      });
    return new Node(id, this, send, child);
  }

  async close(): Promise<void> {
    for (const node of this.nodes) node.process?.kill("SIGKILL");
    await Promise.all(this.nodes.map((node) => node.process?.exited));
    for (const queue of this.extraConnections) queue.close();
    this.queue.close();
    if (this.dir) rmSync(this.dir, { recursive: true });
  }

  /** A cause with one deliverable and one part, ready to hold tasks. */
  plan(): { causeId: number; partId: number } {
    const causeId = this.queue.createCause({ charter: "Test charter", setBy: "owner", rulesVersion: "1" });
    const deliverableId = this.queue.createDeliverable({
      causeId,
      kind: "report",
      intendedUsers: "readers",
      doneCondition: "all parts done",
      priority: 1,
    });
    return { causeId, partId: this.queue.createPart({ deliverableId, name: "chapter one" }) };
  }

  taskState(id: number): string | undefined {
    return this.queue.db.query<{ state: string }, [number]>("SELECT state FROM tasks WHERE id = ?").get(id)?.state;
  }

  leaseState(id: number): string | undefined {
    return this.queue.db.query<{ state: string }, [number]>("SELECT state FROM leases WHERE id = ?").get(id)?.state;
  }

  /** The last `count` event log rows as text. */
  logTail(count: number): string[] {
    return this.queue
      .events()
      .slice(-count)
      .map((e) => `event #${e.seq} at=${e.at} ${e.actor} ${e.op} ${e.object} ${e.before ?? "-"} -> ${e.after ?? "-"}`);
  }
}

/**
 * Replays the event log alone and lists every broken promise it shows: overlapping
 * leases, early expiry, or anything accepted from a lease that was not live.
 */
export function audit(queue: Queue): { counts: Record<string, number>; problems: string[] } {
  const counts: Record<string, number> = {};
  const problems: string[] = [];
  // Events name leases and tasks by public uid.
  const live = new Map<string, { task: string; expiresAt: number }>();
  const holder = new Map<string, string>();
  const done = new Set<string>();
  for (const { seq, at, op, object, after } of queue.events()) {
    counts[op] = (counts[op] ?? 0) + 1;
    const data = JSON.parse(after ?? "{}");
    const lease = live.get(object);
    const bad = (what: string) => problems.push(`event #${seq} ${op} ${object}: ${what}`);
    if (op === "lease.grant") {
      if (holder.has(data.task)) bad(`task ${data.task} is already held by ${holder.get(data.task)}`);
      if (done.has(data.task)) bad(`task ${data.task} already has a result`);
      holder.set(data.task, object);
      live.set(object, { task: data.task, expiresAt: data.expires_at });
    } else if (["lease.heartbeat", "lease.release", "result.accept", "lease.expire"].includes(op)) {
      if (!lease) {
        bad("lease is not live");
        continue;
      }
      const overdue = at >= lease.expiresAt;
      if (overdue !== (op === "lease.expire")) bad(`at ${at}, deadline ${lease.expiresAt}`);
      if (op === "lease.heartbeat") {
        lease.expiresAt = data.expires_at;
        continue;
      }
      if (op === "result.accept") done.add(lease.task);
      live.delete(object);
      holder.delete(lease.task);
    }
  }
  const results = queue.db.query<{ n: number }, []>("SELECT count(*) AS n FROM results").get()!.n;
  if (results !== done.size) problems.push(`${results} results but ${done.size} tasks accepted in the log`);
  return { counts, problems };
}
