// N0. The hash chain over the event log. Each event's hash covers its content
// and the hash before it, so changing, removing or reordering any event breaks
// every hash after it.
import { jsonId } from "./hash.ts";

export const GENESIS_PREV = `sha256:${"0".repeat(64)}`;
export const GENESIS_OP = "log.genesis";

/** An event as hashed and as published. `before` and `after` are JSON text or null. */
export interface ChainEvent {
  seq: number;
  at: number;
  /** Public uid of the cause, or null. */
  cause: string | null;
  actor: string;
  op: string;
  object: string;
  before: string | null;
  after: string | null;
  prev_hash: string;
  hash: string;
}

export function eventHash(event: Omit<ChainEvent, "hash">): string {
  return jsonId({
    seq: event.seq,
    at: event.at,
    cause: event.cause,
    actor: event.actor,
    op: event.op,
    object: event.object,
    before: event.before === null ? null : JSON.parse(event.before),
    after: event.after === null ? null : JSON.parse(event.after),
    prev: event.prev_hash,
  });
}

export interface ChainReport {
  ok: boolean;
  events: number;
  head: string;
  problems: string[];
}

/**
 * Checks a log in the order given. A checkpoint (a head someone signed earlier)
 * is needed to notice events cut off the end, which leave a valid shorter chain.
 */
export function verifyChain(events: ChainEvent[], checkpoint?: { seq: number; head: string }): ChainReport {
  const problems: string[] = [];
  let prev = GENESIS_PREV;
  let expected = 1;
  for (const event of events) {
    const at = `event #${event.seq}`;
    if (event.seq !== expected) problems.push(`${at}: expected seq ${expected} (an event is missing or out of order)`);
    if (expected === 1 && event.op !== GENESIS_OP) problems.push(`${at}: the log does not start with ${GENESIS_OP}`);
    if (event.prev_hash !== prev) problems.push(`${at}: prev_hash does not match the event before it`);
    let actual: string;
    try {
      actual = eventHash(event);
    } catch {
      actual = "unreadable";
    }
    if (actual !== event.hash) problems.push(`${at}: content does not match its hash`);
    prev = event.hash;
    expected = event.seq + 1;
  }
  if (events.length === 0) problems.push("the log is empty");
  if (checkpoint) {
    const found = events.find((event) => event.seq === checkpoint.seq);
    if (!found) problems.push(`checkpoint: event #${checkpoint.seq} is missing`);
    else if (found.hash !== checkpoint.head) problems.push(`checkpoint: event #${checkpoint.seq} does not have the signed hash`);
  }
  return { ok: problems.length === 0, events: events.length, head: prev, problems };
}
