// The M1 entry point, kept so existing callers still work. The queue library
// now lives in layers (store, charter, queue); this class opens a database and
// wires those three together behind the M1 method names.
import type { Database } from "bun:sqlite";
import { Charter, QueueError } from "./charter/index.ts";
import {
  type HeartbeatReply,
  type LeaseFilter,
  LeaseQueue,
  type QueuePolicy,
  type ReleaseReply,
  type Submission,
  type SubmitReply,
  type WorkPacket,
} from "./queue/index.ts";
import { type Clock, type EventRow, Store } from "./store/index.ts";

export { QueueError };
export type { HeartbeatReply, QueuePolicy, Refusal, ReleaseReply, Submission, SubmitReply, WorkPacket } from "./queue/index.ts";
export type { Clock, EventRow } from "./store/index.ts";

export interface QueueOptions {
  /** How long a lease lasts without a heartbeat. */
  ttlMs: number;
  clock?: Clock;
  /** Recorded in the event log for create operations. */
  actor?: string;
  /** Lease limits; all off unless set, as in M1. */
  policy?: Partial<QueuePolicy>;
}

export class Queue {
  readonly store: Store;
  readonly charter: Charter;
  readonly leases: LeaseQueue;

  /** Opens (creating if needed) the queue at a file path, or ":memory:". */
  constructor(path: string, options: QueueOptions) {
    if (!Number.isInteger(options.ttlMs) || options.ttlMs <= 0) {
      throw new QueueError("invalid", "ttlMs must be a positive integer");
    }
    this.store = new Store(path, { clock: options.clock });
    this.charter = new Charter(this.store, options.actor);
    this.leases = new LeaseQueue(this.store, this.charter, options);
  }

  get db(): Database {
    return this.store.db;
  }

  close(): void {
    this.store.close();
  }

  createCause = (input: Parameters<Charter["createCause"]>[0]): number => this.charter.createCause(input);
  createDeliverable = (input: Parameters<Charter["createDeliverable"]>[0]): number => this.charter.createDeliverable(input);
  createPart = (input: Parameters<Charter["createPart"]>[0]): number => this.charter.createPart(input);
  createTask = (input: Parameters<LeaseQueue["createTask"]>[0]): number => this.leases.createTask(input);
  leaseNext = (nodeId: string, filter?: LeaseFilter): WorkPacket | null => this.leases.leaseNext(nodeId, filter);
  heartbeat = (input: { leaseId: number | string; nodeId: string }): HeartbeatReply => this.leases.heartbeat(input);
  submit = (input: Submission): SubmitReply => this.leases.submit(input);
  release = (input: { leaseId: number | string; nodeId: string; reason: string }): ReleaseReply => this.leases.release(input);
  expireStale = (): number => this.leases.expireStale();
  events = (): EventRow[] => this.store.events();
}
