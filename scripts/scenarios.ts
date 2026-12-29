// The M1 test matrix rows. Each scenario runs under any condition, throws if a
// promise is broken, and otherwise returns the evidence it saw.
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audit, Cluster, type Condition, type Node } from "./cluster.ts";
import { preciseNow } from "./node.ts";

export interface Evidence {
  /** One line for the matrix cell. */
  summary: string;
  log: string[];
}
/** A string instead of evidence says why the condition does not apply. */
type Run = (condition: Condition, rounds: number) => Promise<Evidence | string>;
export interface Scenario {
  title: string;
  /** Repetitions for `bun test` and for the full matrix. */
  rounds: { quick: number; full: number };
  run: Run;
}

const T0 = 1_000_000;
const TTL = 1_000;

function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error(`CHECK FAILED: ${message}`);
}

async function withCluster<T>(
  condition: Condition,
  nodes: number,
  ttlMs: number,
  body: (cluster: Cluster) => Promise<T>,
): Promise<T> {
  const cluster = await Cluster.start(condition, nodes, ttlMs);
  try {
    return await body(cluster);
  } finally {
    await cluster.close();
  }
}

const pair = (cluster: Cluster) => cluster.nodes as [Node, Node];

function checkAudit(cluster: Cluster): Record<string, number> {
  const { counts, problems } = audit(cluster.queue);
  check(problems.length === 0, `log audit: ${problems.slice(0, 5).join("; ")}`);
  return counts;
}

const noPart: Run = (condition) =>
  withCluster(condition, 1, TTL, async (cluster) => {
    const node = cluster.nodes[0]!;
    const mine = cluster.plan();
    const foreign = cluster.plan();
    const log: string[] = [];
    const attempts = [
      { name: "no part", partIds: [], causeId: mine.causeId, code: "no_part" },
      { name: "unknown part", partIds: [999], causeId: mine.causeId, code: "unknown_part" },
      { name: "part of another cause", partIds: [foreign.partId], causeId: mine.causeId, code: "unknown_part" },
      { name: "one good, one foreign", partIds: [mine.partId, foreign.partId], causeId: mine.causeId, code: "unknown_part" },
      { name: "unknown cause", partIds: [mine.partId], causeId: 999, code: "unknown_cause" },
    ];
    for (const { name, partIds, causeId, code } of attempts) {
      const reply = await node.request({ do: "createTask", causeId, type: "any", partIds });
      check(reply.error === code, `${name}: expected ${code}, got ${reply.error ?? "accepted"}`);
      log.push(`${name}: rejected with ${reply.error}`);
    }
    const count = (table: string) =>
      cluster.queue.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
    check(count("tasks") === 0 && count("task_parts") === 0, "a rejected task left rows behind");
    log.push("tasks rows: 0, task_parts rows: 0", ...cluster.logTail(attempts.length));
    check(checkAudit(cluster)["task.reject"] === attempts.length, "not every rejection was logged");
    const good = await node.request({ do: "createTask", causeId: mine.causeId, type: "any", partIds: [mine.partId] });
    check(good.value === 1, "a valid task was refused");
    log.push("control: task naming its own cause's part accepted as task 1");
    return { summary: `${attempts.length}/${attempts.length} bad tasks rejected and logged`, log };
  });

/**
 * Nodes collide on one task per round; odd rounds collide on reclaiming an expired lease.
 * It demands real overlap in more than half of `rounds`. A loaded machine may start the
 * claims too far apart, so it runs further rounds, each checked in full, until it has as
 * many overlaps, up to RACE_LIMIT times `rounds`.
 */
const RACE_LIMIT = 10;
const race =
  (nodeCount: number): Run =>
  (condition, rounds) =>
    withCluster(condition, nodeCount, TTL, async (cluster) => {
      const { causeId, partId } = cluster.plan();
      const wins: Record<string, number> = {};
      const log: string[] = [];
      let overlaps = 0;
      cluster.now = T0;
      const enough = () => condition !== "process" || overlaps > rounds / 2;
      let round = 0;
      for (; round < rounds || (!enough() && round < rounds * RACE_LIMIT); round++) {
        const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
        const reclaim = round % 2 === 1;
        if (reclaim) {
          check(cluster.queue.leaseNext("ghost")?.task.id === taskId, "ghost did not get the task");
          cluster.now += TTL;
        }
        const start = preciseNow() + 1.5;
        const replies = await Promise.all(
          cluster.nodes.map((node) => node.request({ do: "leaseNext" }, start + Math.random() * 0.2)),
        );
        const failed = replies.find((reply) => reply.error);
        check(!failed, `round ${round}: ${failed?.error}`);
        const winners = cluster.nodes.filter((_, i) => replies[i]!.value !== null);
        check(winners.length === 1, `round ${round}: ${winners.length} nodes got task ${taskId}`);
        const winner = winners[0]!;
        wins[winner.id] = (wins[winner.id] ?? 0) + 1;
        const latestStart = Math.max(...replies.map((reply) => reply.started));
        if (latestStart < Math.min(...replies.map((reply) => reply.ended))) overlaps++;
        const packet = replies[cluster.nodes.indexOf(winner)]!.value as { leaseId: number };
        check((await winner.submit(packet.leaseId)).accepted, `round ${round}: the winner's result was refused`);
        if (round < 4) log.push(`round ${round} (${reclaim ? "expired lease" : "open task"}): only ${winner.id} won task ${taskId}`);
      }
      const counts = checkAudit(cluster);
      check(counts["result.accept"] === round, "a round produced no result");
      log.push(`wins: ${JSON.stringify(wins)}`, `log audit: ${JSON.stringify(counts)}, 0 problems`);
      if (condition !== "process") {
        log.push("one JS thread, so the claims ran one after another; only the process condition is a real race");
        return { summary: `${rounds} rounds, 0 double leases (claims back to back, not parallel)`, log };
      }
      check(enough(), `only ${overlaps} of ${round} rounds overlapped, so this was hardly a race`);
      log.push(`rounds where all ${nodeCount} claims were in flight at once: ${overlaps}/${round}`);
      return { summary: `${round} rounds, 0 double leases, all claims in flight at once in ${overlaps}`, log };
    });

/** Proves the race harness can see a double claim. */
const raceControl: Run = async (condition, rounds) => {
  if (condition !== "process") return "one thread cannot interrupt a synchronous claim";
  return withCluster(condition, 2, TTL, async (cluster) => {
    const { causeId, partId } = cluster.plan();
    let doubles = 0;
    for (let round = 0; round < rounds; round++) {
      cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
      const start = preciseNow() + 1.5;
      const replies = await Promise.all(cluster.nodes.map((node) => node.request({ do: "brokenClaim" }, start)));
      if (replies.every((reply) => reply.value !== null)) doubles++;
    }
    check(doubles > 0, "the harness missed a claim that is known to be broken");
    return {
      summary: `broken claim caught: ${doubles}/${rounds} double claims`,
      log: [`claim without a transaction: both nodes got the same task in ${doubles} of ${rounds} rounds`],
    };
  });
};

const expiryBoundary: Run = (condition) =>
  withCluster(condition, 2, TTL, async (cluster) => {
    const [a, b] = pair(cluster);
    const { causeId, partId } = cluster.plan();
    const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    cluster.now = T0;
    const first = await a.leaseNext();
    check(first?.expiresAt === T0 + TTL, "wrong deadline");
    const log = [`t=0: ${a.id} leases task ${taskId}, deadline t=${TTL}`];
    cluster.now = T0 + TTL - 1;
    check((await b.leaseNext()) === null, "the lease was lost before its deadline");
    check(cluster.leaseState(first.leaseId) === "active", "the lease ended early");
    log.push(`t=${TTL - 1}: ${b.id} gets nothing, lease ${first.leaseId} is active`);
    cluster.now = T0 + TTL;
    check(cluster.queue.expireStale() === 1, "nothing expired at the deadline");
    check(cluster.leaseState(first.leaseId) === "expired", "the lease is not marked expired");
    check(cluster.taskState(taskId) === "open", "the task did not return to the queue");
    log.push(`t=${TTL}: lease ${first.leaseId} is expired, task ${taskId} is open`);
    const second = await b.leaseNext();
    check(second?.task.id === taskId, "the task could not be leased again");
    log.push(`t=${TTL}: ${b.id} leases task ${taskId} as lease ${second.leaseId}`, ...cluster.logTail(3));
    checkAudit(cluster);
    return { summary: "active at TTL-1 ms, expired and re-leased at TTL", log };
  });

const vanish: Run = async (condition, rounds) => {
  // Long enough that a slow machine does not miss its own deadline.
  const ttlMs = 500;
  return withCluster(condition, 1, ttlMs, async (cluster) => {
    const survivor = cluster.nodes[0]!;
    const { causeId, partId } = cluster.plan();
    const waits: number[] = [];
    for (let round = 0; round < rounds; round++) {
      const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
      const victim = await cluster.addNode(`victim-${round}`);
      const lost = await victim.leaseNext();
      check(lost?.task.id === taskId, "the victim got no lease");
      victim.process?.kill("SIGKILL");
      await victim.process?.exited;
      let packet = await survivor.leaseNext();
      while (!packet) {
        await Bun.sleep(1);
        packet = await survivor.leaseNext();
      }
      const waited = Date.now() - lost.expiresAt;
      check(waited >= 0, `round ${round}: re-leased ${-waited} ms before the deadline`);
      check(packet.task.id === taskId, "the survivor got another task");
      check((await survivor.submit(packet.leaseId)).accepted, "the survivor's result was refused");
      waits.push(waited);
    }
    checkAudit(cluster);
    const how = condition === "process" ? "killed with SIGKILL" : "went silent";
    return {
      summary: `${rounds}/${rounds} recovered on the real clock (${how})`,
      log: [
        `TTL ${ttlMs} ms, real clock, holder ${how}`,
        `re-leased this many ms after the deadline: ${waits.join(", ")}`,
        ...cluster.logTail(4),
      ],
    };
  });
};

const heartbeat: Run = (condition) =>
  withCluster(condition, 2, TTL, async (cluster) => {
    const [a, b] = pair(cluster);
    const { causeId, partId } = cluster.plan();
    cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    cluster.now = T0;
    const lease = (await a.leaseNext())!;
    const log: string[] = [];
    for (let beat = 1; beat <= 5; beat++) {
      cluster.now += TTL - 1;
      const reply = await a.heartbeat(lease.leaseId);
      check(reply.action === "continue", `heartbeat ${beat} was refused`);
      check((await b.leaseNext()) === null, "a kept-alive lease was given away");
      log.push(`t=${cluster.now - T0}: heartbeat -> continue, new deadline t=${reply.expiresAt - T0}; ${b.id} gets nothing`);
    }
    const other = await b.heartbeat(lease.leaseId);
    check(other.action === "stop" && other.reason === "not_holder", "another node could heartbeat the lease");
    cluster.now += TTL;
    const late = await a.heartbeat(lease.leaseId);
    check(late.action === "stop" && late.reason === "lease_expired", "a late heartbeat revived the lease");
    log.push(`t=${cluster.now - T0}: late heartbeat -> ${JSON.stringify(late)}`);
    check((await b.leaseNext()) !== null, "the task did not come back");
    checkAudit(cluster);
    return { summary: "kept for 5x TTL by heartbeats; late heartbeat told to stop", log };
  });

const lateAfterExpiry: Run = (condition) =>
  withCluster(condition, 1, TTL, async (cluster) => {
    const node = cluster.nodes[0]!;
    const { causeId, partId } = cluster.plan();
    const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    cluster.now = T0;
    const lease = (await node.leaseNext())!;
    cluster.now = T0 + TTL; // nobody has noticed the expiry yet: the submit itself must
    const reply = await node.submit(lease.leaseId);
    check(!reply.accepted && reply.reason === "lease_expired", `late result: ${JSON.stringify(reply)}`);
    check(cluster.taskState(taskId) === "open", "the task did not return to the queue");
    const counts = checkAudit(cluster);
    check(counts["result.reject"] === 1, "the rejection was not logged");
    check(counts["lease.expire"] === 1, "the expiry was not logged");
    return {
      summary: "rejected and logged; task open again",
      log: [`t=${TTL}: submit -> ${JSON.stringify(reply)}`, ...cluster.logTail(2)],
    };
  });

const lateAfterRelease: Run = (condition) =>
  withCluster(condition, 2, TTL, async (cluster) => {
    const [a, b] = pair(cluster);
    const { causeId, partId } = cluster.plan();
    const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    cluster.now = T0;
    const old = (await a.leaseNext())!;
    cluster.now = T0 + TTL;
    const current = (await b.leaseNext())!;
    check(current.task.id === taskId, "the task was not re-leased");
    const late = await a.submit(old.leaseId);
    check(!late.accepted && late.reason === "lease_expired", `old holder: ${JSON.stringify(late)}`);
    const stolen = await a.submit(current.leaseId);
    check(!stolen.accepted && stolen.reason === "not_holder", `old holder, new lease: ${JSON.stringify(stolen)}`);
    const good = await b.submit(current.leaseId);
    check(good.accepted, `new holder: ${JSON.stringify(good)}`);
    const again = await b.submit(current.leaseId);
    check(!again.accepted && again.reason === "lease_submitted", `duplicate: ${JSON.stringify(again)}`);
    const rows = cluster.queue.db.query("SELECT * FROM results").all();
    check(rows.length === 1, `${rows.length} results stored`);
    check(checkAudit(cluster)["result.reject"] === 3, "not every rejection was logged");
    return {
      summary: "old holder rejected, new holder accepted, 1 result stored",
      log: [
        `${a.id} submits its expired lease -> ${JSON.stringify(late)}`,
        `${a.id} submits ${b.id}'s lease -> ${JSON.stringify(stolen)}`,
        `${b.id} submits -> ${JSON.stringify(good)}`,
        `${b.id} submits twice -> ${JSON.stringify(again)}`,
        `results table: ${JSON.stringify(rows)}`,
        ...cluster.logTail(6),
      ],
    };
  });

/** The holder submits and a rival claims within a few ms of the real deadline. */
const deadlineRace: Run = async (condition, rounds) => {
  const ttlMs = 15;
  return withCluster(condition, 2, ttlMs, async (cluster) => {
    const [holder, rival] = pair(cluster);
    const { causeId, partId } = cluster.plan();
    const outcomes = { "holder accepted": 0, "rival re-leased": 0, "neither (rival came early)": 0 };
    // Clocks drift and timers wake late, so move the aim until submits land on both sides.
    let aim = 0;
    for (let round = 0; round < rounds; round++) {
      cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
      const lease = (await holder.leaseNext())!;
      const near = () => lease.expiresAt + aim + (Math.random() - 0.5) * 4;
      const [result, claim] = await Promise.all([holder.submit(lease.leaseId, near()), rival.leaseNext(near())]);
      check(!(result.accepted && claim), `round ${round}: result accepted and the task also re-leased`);
      aim += result.accepted ? 0.5 : -0.5;
      if (result.accepted) outcomes["holder accepted"]++;
      else if (claim) outcomes["rival re-leased"]++;
      else outcomes["neither (rival came early)"]++;
      // Finish the task so the next round starts from an empty queue. On a slow
      // machine these leases can lapse too, hence the loop.
      if (claim) await rival.submit(claim.leaseId);
      while (cluster.queue.db.query("SELECT 1 FROM tasks WHERE state != 'submitted'").get()) {
        const left = await rival.leaseNext();
        if (left) await rival.submit(left.leaseId);
        else await Bun.sleep(1);
      }
    }
    check(outcomes["holder accepted"] > 0 && outcomes["rival re-leased"] > 0, `one-sided: ${JSON.stringify(outcomes)}`);
    const counts = checkAudit(cluster);
    check(counts["result.accept"] === rounds, "a task did not end with exactly one result");
    return {
      summary: `${rounds} rounds at the deadline, never both`,
      log: [`outcomes: ${JSON.stringify(outcomes)}`, `log audit: ${JSON.stringify(counts)}, 0 problems`],
    };
  });
};

/** A submit sent in time but stuck behind another writer until after the deadline. */
const lockWait: Run = async (condition) => {
  if (condition !== "process") return "one thread cannot wait for a lock it holds itself";
  const ttlMs = 150;
  return withCluster(condition, 1, ttlMs, async (cluster) => {
    const node = cluster.nodes[0]!;
    const { causeId, partId } = cluster.plan();
    cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    const lease = (await node.leaseNext())!;
    cluster.queue.db.run("BEGIN IMMEDIATE");
    const pending = node.request({ do: "submit", leaseId: lease.leaseId, payload: {} });
    await Bun.sleep(lease.expiresAt - Date.now() + 50);
    cluster.queue.db.run("COMMIT");
    const reply = await pending;
    const [started, ended] = [reply.started - lease.expiresAt, reply.ended - lease.expiresAt];
    check(started < 0 && ended > 0, "the submit did not straddle the deadline");
    const value = JSON.stringify(reply.value);
    check(value === '{"accepted":false,"reason":"lease_expired"}', `submit returned ${value}`);
    checkAudit(cluster);
    return {
      summary: "judged when the lock is won, so rejected",
      log: [`submit called ${(-started).toFixed(1)} ms before the deadline, got the lock and ended ${ended.toFixed(1)} ms after it -> ${value}`],
    };
  });
};

const release: Run = (condition) =>
  withCluster(condition, 2, TTL, async (cluster) => {
    const [a, b] = pair(cluster);
    const { causeId, partId } = cluster.plan();
    const taskId = cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    cluster.now = T0;
    const lease = (await a.leaseNext())!;
    const silent = await a.release(lease.leaseId, " ");
    check(!silent.released && silent.reason === "missing_reason", "released without a reason");
    const foreign = await b.release(lease.leaseId, "not mine");
    check(!foreign.released && foreign.reason === "not_holder", "another node released the lease");
    check((await a.release(lease.leaseId, "source is offline")).released, "release was refused");
    check(cluster.taskState(taskId) === "open", "the task did not return to the queue");
    const log = cluster.logTail(1);
    check(log[0]!.includes("source is offline"), "the reason was not logged");
    const late = await a.submit(lease.leaseId);
    check(!late.accepted && late.reason === "lease_released", "a result was accepted after release");
    check((await b.leaseNext())?.task.id === taskId, "the task could not be leased again");
    checkAudit(cluster);
    return { summary: "task open again, reason logged, re-leased", log: [...log, ...cluster.logTail(2)] };
  });

const appendOnly: Run = (condition) =>
  withCluster(condition, 0, TTL, async (cluster) => {
    cluster.plan();
    const before = JSON.stringify(cluster.queue.events());
    const log: string[] = [];
    // A second connection where there is one: the guard must live in the file, not in our code.
    const db = condition === "memory" ? cluster.queue.db : new Database(cluster.path);
    for (const sql of [
      "UPDATE events SET actor = 'x' WHERE seq = 1",
      "DELETE FROM events WHERE seq = 1",
      "DELETE FROM events",
      "INSERT OR REPLACE INTO events (seq, at, actor, op, object) VALUES (1, 0, 'x', 'x', 'x')",
      "UPDATE OR REPLACE events SET seq = 2 WHERE seq = 1",
    ]) {
      let refused = "";
      try {
        db.run(sql);
      } catch (error) {
        refused = (error as Error).message;
      }
      check(refused === "events is append-only", `not refused: ${sql} (${refused})`);
      log.push(`${sql} -> ${refused}`);
    }
    if (db !== cluster.queue.db) db.close();
    check(JSON.stringify(cluster.queue.events()) === before, "the log changed");
    return { summary: "5/5 ways to rewrite the log refused", log };
  });

/** Every node opens a file that does not exist yet, at once. */
const firstOpen: Run = async (condition, rounds) => {
  if (condition !== "process") return "needs several processes creating one file";
  const failures: string[] = [];
  for (let round = 0; round < rounds; round++) {
    const dir = mkdtempSync(join(tmpdir(), "queue-open-"));
    const program = `
      const { Queue } = await import(${JSON.stringify(join(import.meta.dir, "../src/queue.ts"))});
      while (Date.now() < ${Date.now() + 120}) {}
      const queue = new Queue(${JSON.stringify(join(dir, "queue.sqlite"))}, { ttlMs: 1000 });
      queue.createCause({ charter: "c", setBy: "o", rulesVersion: "1" });`;
    const children = Array.from({ length: 8 }, () =>
      Bun.spawn([process.execPath, "-e", program], { stdout: "ignore", stderr: "pipe" }),
    );
    for (const child of children) {
      if ((await child.exited) !== 0) failures.push((await new Response(child.stderr).text()).trim());
    }
    rmSync(dir, { recursive: true });
  }
  check(failures.length === 0, `${failures.length} of ${rounds * 8} opens failed: ${failures[0]}`);
  return {
    summary: `${rounds * 8}/${rounds * 8} simultaneous first opens succeeded`,
    log: [`${rounds} rounds of 8 processes creating the same file and writing to it: 0 failures`],
  };
};

/** Nodes that randomly work, stall, vanish and release; processes are also killed mid-flight. */
const soak: Run = async (condition, rounds) => {
  const ttlMs = 40;
  return withCluster(condition, 6, ttlMs, async (cluster) => {
    const { causeId, partId } = cluster.plan();
    for (let i = 0; i < rounds; i++) cluster.queue.createTask({ causeId, type: "any", partIds: [partId] });
    const command = { do: "soak", ttlMs, total: rounds } as const;
    const runs = cluster.nodes.map((node) => node.request(command));
    let killed = 0;
    if (condition === "process") {
      const accepted = () => cluster.queue.db.query<{ n: number }, []>("SELECT count(*) AS n FROM results").get()!.n;
      while (accepted() < rounds * 0.8) {
        await Bun.sleep(20 + Math.random() * 60);
        cluster.nodes[killed]!.process!.kill("SIGKILL");
        killed++;
        runs.push((await cluster.addNode(`replacement-${killed}`)).request(command));
      }
    }
    const errors = (await Promise.all(runs)).flatMap((r) => (r.error && r.error !== "process died" ? [r.error] : []));
    check(errors.length === 0, `node errors: ${errors[0]}`);
    const counts = checkAudit(cluster);
    check(counts["result.accept"] === rounds, `${counts["result.accept"]} results for ${rounds} tasks`);
    for (const kind of ["lease.expire", "lease.release", "result.reject"]) {
      check((counts[kind] ?? 0) > 0, `the soak never produced a ${kind}`);
    }
    const integrity = JSON.stringify(cluster.queue.db.query("PRAGMA integrity_check").all());
    check(integrity === '[{"integrity_check":"ok"}]', integrity);
    const kills = condition === "process" ? `, ${killed} processes killed` : "";
    return {
      summary: `${rounds} tasks, ${rounds} results${kills}, 0 problems`,
      log: [`log audit: ${JSON.stringify(counts)}, 0 problems`, "integrity_check: ok"],
    };
  });
};

const once = { quick: 1, full: 1 };
export const SCENARIOS: Record<string, Scenario> = {
  "no-part": { title: "Task naming no valid part is rejected", rounds: once, run: noPart },
  "race-2": { title: "2 nodes race for one task", rounds: { quick: 200, full: 3000 }, run: race(2) },
  "race-8": { title: "8 nodes race for one task", rounds: { quick: 100, full: 1000 }, run: race(8) },
  "race-control": { title: "Control: a broken claim is caught", rounds: { quick: 200, full: 1000 }, run: raceControl },
  expiry: { title: "Lease expires exactly at its TTL", rounds: once, run: expiryBoundary },
  vanish: { title: "Holder vanishes, task returns", rounds: { quick: 3, full: 25 }, run: vanish },
  heartbeat: { title: "Heartbeat keeps the lease", rounds: once, run: heartbeat },
  "late-expired": { title: "Late result after expiry", rounds: once, run: lateAfterExpiry },
  "late-released": { title: "Late result after re-lease", rounds: once, run: lateAfterRelease },
  "deadline-race": { title: "Submit and claim collide at the deadline", rounds: { quick: 60, full: 1000 }, run: deadlineRace },
  "lock-wait": { title: "Submit waits for the lock past the deadline", rounds: once, run: lockWait },
  release: { title: "Release returns the task", rounds: once, run: release },
  "append-only": { title: "Event log cannot be rewritten", rounds: once, run: appendOnly },
  "first-open": { title: "8 processes create the database at once", rounds: { quick: 3, full: 40 }, run: firstOpen },
  soak: { title: "Soak with misbehaving nodes", rounds: { quick: 60, full: 1000 }, run: soak },
};
