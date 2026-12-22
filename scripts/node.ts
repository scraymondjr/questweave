// A scripted node. Run as a program it is one OS process with its own database
// connection, driven over IPC; the same perform() also drives in-process nodes.
import { type Clock, Queue, type WorkPacket } from "../src/queue.ts";

export type Command =
  | { do: "leaseNext" }
  | { do: "heartbeat"; leaseId: number }
  | { do: "submit"; leaseId: number; payload: unknown }
  | { do: "release"; leaseId: number; reason: string }
  | { do: "createTask"; causeId: number; type: string; partIds: number[] }
  | { do: "soak"; ttlMs: number; total: number }
  | { do: "brokenClaim" };

export interface Request {
  id: number;
  command: Command;
  /** Injected time, or null for the real clock. */
  now: number | null;
  /** Start exactly at this preciseNow(), so that nodes collide. */
  at?: number;
}

export interface Reply {
  id: number;
  value: unknown;
  /** QueueError code, or the message of an unexpected error. */
  error?: string;
  started: number;
  ended: number;
}

/** Sub-millisecond time comparable across processes. */
export const preciseNow = () => performance.timeOrigin + performance.now();

export async function perform(queue: Queue, nodeId: string, request: Request): Promise<Reply> {
  if (request.at !== undefined) {
    const wait = request.at - preciseNow() - 2;
    if (wait > 0) await Bun.sleep(wait);
    while (preciseNow() < request.at) {} // spin the last stretch for precision
  }
  const started = preciseNow();
  const reply = (value: unknown, error?: string) => ({ id: request.id, value, error, started, ended: preciseNow() });
  try {
    return reply(await run(queue, nodeId, request.command));
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    return reply(null, code ?? message);
  }
}

function run(queue: Queue, nodeId: string, command: Command): unknown {
  switch (command.do) {
    case "leaseNext":
      return queue.leaseNext(nodeId);
    case "heartbeat":
      return queue.heartbeat({ ...command, nodeId });
    case "submit":
      return queue.submit({ ...command, nodeId, model: "scripted", modelVersion: "1" });
    case "release":
      return queue.release({ ...command, nodeId });
    case "createTask":
      return queue.createTask(command);
    case "soak":
      return soak(queue, nodeId, command);
    case "brokenClaim":
      return brokenClaim(queue, nodeId);
  }
}

/** Works until `total` results exist, misbehaving at random. */
async function soak(queue: Queue, nodeId: string, { ttlMs, total }: { ttlMs: number; total: number }) {
  const submit = (packet: WorkPacket) =>
    queue.submit({
      leaseId: packet.leaseId,
      nodeId,
      payload: { by: nodeId },
      model: "scripted",
      modelVersion: "1",
    });
  const finished = () => queue.db.query<{ n: number }, []>("SELECT count(*) AS n FROM results").get()!.n >= total;
  while (!finished()) {
    const packet = queue.leaseNext(nodeId);
    if (!packet) {
      await Bun.sleep(Math.random() * ttlMs * 0.5);
      continue;
    }
    const dice = Math.random();
    if (dice < 0.15) continue; // vanish
    if (dice < 0.3) {
      queue.release({ leaseId: packet.leaseId, nodeId, reason: "scripted dead end" });
    } else if (dice < 0.6) {
      // Straddle the deadline.
      await Bun.sleep(ttlMs * (0.8 + Math.random() * 0.4));
      submit(packet);
    } else if (dice < 0.8) {
      await Bun.sleep(ttlMs * 0.6);
      queue.heartbeat({ leaseId: packet.leaseId, nodeId });
      await Bun.sleep(ttlMs * 0.6);
      submit(packet);
      submit(packet); // duplicate
    } else {
      submit(packet);
    }
  }
  return null;
}

/**
 * Deliberately wrong: look, then claim, with no transaction. The race harness must
 * catch this giving one task to two nodes, or its passes would mean nothing.
 */
function brokenClaim(queue: Queue, nodeId: string): unknown {
  const task = queue.db.query<{ id: number }, []>("SELECT id FROM tasks WHERE state = 'open' LIMIT 1").get();
  if (!task) return null;
  queue.db.query("UPDATE tasks SET state = 'leased' WHERE id = ?").run(task.id);
  return { taskId: task.id, nodeId };
}

if (import.meta.main) {
  const [path, ttlMs, nodeId] = process.argv.slice(2) as [string, string, string];
  let now: number | null = null;
  const clock: Clock = () => now ?? Date.now();
  let queue: Queue;
  try {
    queue = new Queue(path, { ttlMs: Number(ttlMs), clock });
  } catch (error) {
    console.error(`${nodeId} could not open the queue: ${error}`);
    process.exit(1);
  }
  process.on("message", async (request: Request) => {
    now = request.now;
    process.send!(await perform(queue, nodeId, request));
  });
  process.on("disconnect", () => process.exit(0));
  process.send!("ready");
}
