// M1 acceptance check: scripted nodes, each its own process, on a real file and
// the real clock. Prints what happens; exits non-zero if any check fails.
import { PROJECT_NAME } from "../src/name.ts";
import { audit, Cluster, type Node } from "./cluster.ts";
import { preciseNow } from "./node.ts";

const TTL_MS = 500;
let failures = 0;
const say = (line: string) => console.log(line);
function check(name: string, ok: boolean) {
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}

const cluster = await Cluster.start("process", 2, TTL_MS);
try {
  const [one, two] = cluster.nodes as [Node, Node];
  const { causeId, partId } = cluster.plan();
  const addTask = (partIds: number[]) => one.request({ do: "createTask", causeId, type: "scripted", partIds });
  say(`${PROJECT_NAME} M1 acceptance: lease TTL ${TTL_MS} ms, real clock`);
  say(`${one.id} is pid ${one.process?.pid}, ${two.id} is pid ${two.process?.pid}, sharing ${cluster.path}`);

  say("\n1. A task naming no part");
  const rejected = await addTask([]);
  say(`  createTask with no parts -> ${rejected.error ?? "accepted"}`);
  check("rejected", rejected.error === "no_part");

  say("\n2. Two nodes race for one task");
  await addTask([partId]);
  const start = preciseNow() + 20;
  const race = await Promise.all([one.leaseNext(start), two.leaseNext(start)]);
  say(`  ${one.id} -> ${JSON.stringify(race[0])}`);
  say(`  ${two.id} -> ${JSON.stringify(race[1])}`);
  const won = race.filter((packet) => packet !== null);
  check("exactly one node got the lease", won.length === 1);
  const winner = race[0] ? one : two;
  if (won[0]) check("the winner's result is accepted", (await winner.submit(won[0].leaseId)).accepted);

  say("\n3. A node takes a lease and vanishes");
  await addTask([partId]);
  const lost = await one.leaseNext();
  if (!lost) throw new Error("no lease to lose");
  one.process!.kill("SIGSTOP");
  say(`  ${one.id} leased task ${lost.task.id} (lease ${lost.leaseId}), then its process was frozen`);
  check(`${two.id} cannot take the task while the lease lives`, (await two.leaseNext()) === null);
  let taken = await two.leaseNext();
  const giveUpAt = Date.now() + TTL_MS * 10;
  while (!taken && Date.now() < giveUpAt) {
    await Bun.sleep(10);
    taken = await two.leaseNext();
  }
  say(`  ${two.id} got ${JSON.stringify(taken)}, ${Date.now() - lost.expiresAt} ms after the deadline`);
  check("the expired lease is marked expired", cluster.leaseState(lost.leaseId) === "expired");
  check(`the task returned to the queue and ${two.id} leased it`, taken?.task.id === lost.task.id);

  say("\n4. The vanished node comes back with a late result");
  one.process!.kill("SIGCONT");
  const late = await one.submit(lost.leaseId);
  say(`  ${one.id} submits lease ${lost.leaseId} -> ${JSON.stringify(late)}`);
  check("the late result is rejected", !late.accepted && late.reason === "lease_expired");
  const logged = cluster.queue.events().at(-1);
  check("the rejection is in the event log", logged?.op === "result.reject" && logged.object === `lease:${lost.leaseUid}`);
  if (taken) check(`${two.id}'s result is accepted`, (await two.submit(taken.leaseId)).accepted);

  say("\n5. Event log");
  for (const line of cluster.logTail(100)) say(`  ${line}`);
  const { problems } = audit(cluster.queue);
  for (const problem of problems) say(`  ${problem}`);
  check("replaying the log shows no overlapping or overdue lease", problems.length === 0);
} catch (error) {
  failures++;
  say(`  FAIL  stopped early: ${error}`);
} finally {
  await cluster.close();
}
say(failures === 0 ? "\nM1 ACCEPTED" : `\nM1 NOT ACCEPTED: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
