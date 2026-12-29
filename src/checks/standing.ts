// L4. A person's standing: pause, suspend, reinstate, appeal. Each is an
// operator's decision, kept as one record in the hash-chained log with a reason
// anyone may read. Nothing in the engine takes such a decision by itself, and a
// wrong answer is not a ground for suspension.
import { type ChainEvent, isPersonId } from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";
import type { Checks } from "./checks.ts";

export const PAUSE_GROUNDS = ["repeated-failures", "bad-approvals"];
export const SUSPENSION_GROUNDS = ["multiple-identities", "forged-records", "dodging-checks"];
const DAY_MS = 24 * 60 * 60 * 1000;
export const PAUSE_DAYS = 7;
export const APPEAL_DAYS = 14;

const PAUSE = "person.pause";
const SUSPEND = "person.suspend";
const APPEAL = "person.appeal";
const DENY = "person.appeal_deny";
const REINSTATE = "person.reinstate";
const OPS = [PAUSE, SUSPEND, APPEAL, DENY, REINSTATE];

export type PersonStatus =
  | { state: "active" }
  | { state: "paused"; ground: string; reason: string; until: number }
  | { state: "suspended"; ground: string; reason: string; by: string; since: number; appeal: "none" | "open" | "denied" };

/** An operator's decision about a person. `by` is the decider's own person id and `reason` is published. */
export interface Decision {
  person: string;
  by: string;
  reason: string;
}

export interface Effects {
  leases_revoked: number;
  votes_dropped: number;
  /** Claims that went back to review. */
  reopened: string[];
}

export class Standing {
  constructor(
    private readonly store: Store,
    private readonly queue: LeaseQueue,
    private readonly checks: Checks,
  ) {}

  /** Read from the log each time, so a decision made by another process applies at once. */
  status(person: string, now = this.store.clock()): PersonStatus {
    let status: PersonStatus = { state: "active" };
    for (const event of this.records(person)) {
      const { ground, reason, until } = JSON.parse(event.after!) as { ground: string; reason: string; until: number };
      if (event.op === PAUSE) status = { state: "paused", ground, reason, until };
      else if (event.op === SUSPEND) status = { state: "suspended", ground, reason, by: event.actor, since: event.at, appeal: "none" };
      else if (event.op === REINSTATE) status = { state: "active" };
      else status = { ...(status as PersonStatus & { state: "suspended" }), appeal: event.op === APPEAL ? "open" : "denied" };
    }
    return status.state === "paused" && now >= status.until ? { state: "active" } : status;
  }

  /** Every decision, or those about one person, as the log holds them: each hash can be recomputed. */
  records(person?: string): ChainEvent[] {
    return this.store.db
      .query<ChainEvent, string[]>(
        `SELECT seq, at, cause, actor, op, object, before, after, prev_hash, hash FROM events
         WHERE op IN (${OPS.map(() => "?").join(", ")}) ${person === undefined ? "" : "AND object = ?"} ORDER BY seq`,
      )
      .all(...OPS, ...(person === undefined ? [] : [`person:${person}`]));
  }

  /** No tasks for some days, for every key of the person; claims that rest on their reviews are reviewed again. */
  pause(input: Decision & { ground: string; days?: number }): Effects {
    const days = input.days ?? PAUSE_DAYS;
    if (!Number.isFinite(days) || days <= 0) throw new Error("a pause lasts a positive number of days");
    return this.decide(PAUSE, input, PAUSE_GROUNDS, (now, status) => {
      if (status.state === "suspended") throw new Error(`${input.person} is suspended`);
      return { until: now + days * DAY_MS };
    });
  }

  /** No access for any key of the person; claims that rest on their work or reviews are reviewed again by others. */
  suspend(input: Decision & { ground: string }): Effects {
    return this.decide(SUSPEND, input, SUSPENSION_GROUNDS, (_now, status) => {
      if (status.state === "suspended") throw new Error(`${input.person} is already suspended`);
      return {};
    });
  }

  /** Records the suspended person's own appeal: one for each suspension, within 14 days. */
  appeal(input: { person: string; reason: string }): void {
    this.record(APPEAL, { ...input, by: input.person }, (now, status) => {
      if (status.state !== "suspended") throw new Error(`${input.person} is not suspended`);
      if (status.appeal !== "none") throw new Error(`${input.person} has already appealed this suspension`);
      if (now > status.since + APPEAL_DAYS * DAY_MS) throw new Error(`the ${APPEAL_DAYS} days to appeal are over`);
      return {};
    });
  }

  denyAppeal(input: Decision): void {
    this.record(DENY, input, (_now, status) => {
      if (status.state !== "suspended" || status.appeal !== "open") throw new Error(`${input.person} has no open appeal`);
      this.mustBeUninvolved(input, status.by);
      return {};
    });
  }

  /** Ends a pause or suspension. Votes that were dropped stay dropped, and scores stay as they were. */
  reinstate(input: Decision): void {
    this.record(REINSTATE, input, (_now, status) => {
      if (status.state === "active") throw new Error(`${input.person} is neither paused nor suspended`);
      if (input.by === input.person) throw new Error("nobody reinstates themselves");
      if (status.state === "suspended" && status.appeal === "open") this.mustBeUninvolved(input, status.by);
      return {};
    });
  }

  private decide(
    op: typeof PAUSE | typeof SUSPEND,
    input: Decision & { ground: string },
    grounds: string[],
    detail: (now: number, status: PersonStatus) => object,
  ): Effects {
    if (!grounds.includes(input.ground)) throw new Error(`the ground must be one of: ${grounds.join(", ")}`);
    return this.store.write((now) => {
      this.record(op, input, (at, status) => ({ ground: input.ground, ...detail(at, status) }));
      const leases = this.queue.revokeLeases(input.person, op);
      const dropped = this.checks.dropVotes(input.person, "all", op);
      const reworked = op === SUSPEND ? this.checks.reopenWork(input.person, op) : { votes: 0, reopened: [] };
      this.store.log(now, null, "engine", `${op}_effects`, `person:${input.person}`, null, {
        leases_revoked: leases,
        votes_dropped: dropped.votes + reworked.votes,
        reopened: [...dropped.reopened, ...reworked.reopened],
      });
      return { leases_revoked: leases, votes_dropped: dropped.votes + reworked.votes, reopened: [...dropped.reopened, ...reworked.reopened] };
    });
  }

  private record(op: string, input: Decision, detail: (now: number, status: PersonStatus) => object): void {
    const { person, by, reason } = input;
    if (typeof reason !== "string" || reason.trim() === "") throw new Error("a public reason is required");
    // The decider is published too. In an open hub a person's id is their key, and only they may stand for it.
    if (!isPersonId(by) && by !== person) throw new Error(`"by" must be a person id such as p-1, never a name`);
    this.store.write((now) => {
      if (!this.store.db.query("SELECT 1 FROM key_people WHERE person = ?").get(person)) throw new Error(`no key on this hub belongs to ${person}`);
      const extra = detail(now, this.status(person, now));
      this.store.log(now, null, by, op, `person:${person}`, null, { reason, ...extra });
    });
  }

  private mustBeUninvolved(input: Decision, suspendedBy: string): void {
    if (input.by === suspendedBy || input.by === input.person) throw new Error("an appeal is decided by someone who took no part in the suspension");
  }
}
