// A worker as one process. Scripted, calling no model:
//   bun src/node/worker-main.ts --url <hub url> --hub <hub key> --key <key file> --name <label>
//     [--mode honest|lazy-early|lazy-review] [--types a,b] [--idle 10] [--poll 150] [--sources <folder>]
// With the contributor's own model, through a local command given after "--":
//   bun src/node/worker-main.ts --url ... --hub ... --key ... --name <label>
//     [--max-calls 20] [--call-timeout 120000] [--max-usd <dollars>] [--types a,b] [--idle 60] [--poll 5000] [--sources <folder>]
//     -- <command> [arguments]
// With --key <key file> alone it prints this node's key id, to give to the hub's operator, and stops.
// It makes outbound HTTP requests only: signed ones to the hub, and plain ones to
// the publishers of the sources it is asked about. With --sources it keeps the
// texts it read in that folder, so that it asks each publisher once. It
// prints one JSON line per thing it did. The lazy modes script a careless or
// hostile node, to show what the hub does about one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ATTACK_TASK, DESIGN_TASK, generateKeyPair, GOAL_TASK, WEIGH_TASK, type KeyPair, PROPOSE_TASK, READING_REVIEW_TASK, READING_TASK, type Rulebook, rulebook, SCREEN_TASK, seal } from "../protocol/index.ts";
import { HubClient } from "./client.ts";
import { runModelWorker } from "./model-worker.ts";
import { honestReview, type Packet, type TaskSpec, workClaim } from "./work.ts";

const cut = process.argv.indexOf("--");
const own = process.argv.slice(2, cut < 0 ? undefined : cut);
const command = cut < 0 ? null : process.argv.slice(cut + 1);
const args: Record<string, string> = {};
for (let i = 0; i < own.length; i += 2) args[own[i]!.replace(/^--/, "")] = own[i + 1]!;
const name = args.name ?? "worker";
const mode = command ? "model" : (args.mode ?? "honest");
const say = (did: string, detail: Record<string, unknown>) => console.log(JSON.stringify({ node: name, did, ...detail }));

function loadKey(path: string): KeyPair {
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as KeyPair;
  const pair = generateKeyPair();
  writeFileSync(path, JSON.stringify(pair), { mode: 0o600 });
  return pair;
}

/** A limit that is misspelt or not a positive number must stop the worker, not be ignored. */
function limits() {
  const known = ["url", "hub", "key", "name", "types", "max-calls", "call-timeout", "max-usd", "idle", "poll", "sources"];
  const refuse = (why: string): never => {
    console.error(why);
    process.exit(2);
  };
  for (const flag of Object.keys(args)) if (!known.includes(flag)) refuse(`--${flag} is not a flag of a worker with a command; known: ${known.join(", ")}`);
  if (command!.length === 0) refuse("no command after --");
  const read = (flag: string): number | undefined => {
    if (!(flag in args)) return undefined;
    const value = Number(args[flag] || NaN);
    return Number.isFinite(value) && value > 0 ? value : refuse(`--${flag} needs a positive number`);
  };
  return {
    maxCalls: read("max-calls") ?? 20,
    callTimeoutMs: read("call-timeout") ?? 120_000,
    maxUsd: read("max-usd"),
    idle: read("idle") ?? 60,
    pollMs: read("poll") ?? 5_000,
  };
}
const modelLimits = command ? limits() : null;
if (args.key && Object.keys(args).length === 1) {
  say("key", { key: loadKey(args.key).id });
  process.exit(0);
}

const client = new HubClient(args.url!, args.hub!, loadKey(args.key!), undefined, args.sources);
const MODEL = ["scripted", "1"] as const;
const texts = new Map<string, Uint8Array>();
async function snapshot(id: string): Promise<Uint8Array> {
  if (!texts.has(id)) texts.set(id, await client.snapshot(id));
  return texts.get(id)!;
}

interface Leased {
  lease: { uid: string; ttl_ms: number; attempt: number };
  task: { uid: string; type: string; spec: TaskSpec };
  review?: Packet;
}
const leased = (body: Record<string, unknown>) => (body.lease ? (body as unknown as Leased) : null);

const declared = command
  ? { model: "reported on each result", model_version: "reported on each result", mode }
  : { model: MODEL[0], model_version: MODEL[1], access_kind: "local_weights", mode };
// The rules come from this node's own copy. A hub that runs by others is one its owner has to look at first.
const follows = rulebook(new Uint8Array(readFileSync(`${import.meta.dir}/../../PROTOCOL.md`)));
const theirs = (await client.info()).protocol as Rulebook | undefined;
if (theirs?.sha256 !== follows.sha256) {
  say("other-rules", { mine: follows, hub: theirs ?? null });
  process.exit(2);
}
const registered = await client.register(declared, follows);
say("register", { status: registered.status, key: client.key.id, protocol: follows.version, registered: registered.body.registered ?? false, tier: registered.body.tier, error: registered.body.error });
if (registered.status !== 200) process.exit(2);

if (command) {
  const stopping = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stopping.abort());
  const summary = await runModelWorker(client, { command, ...modelLimits!, types: args.types?.split(","), say, signal: stopping.signal });
  say("stop", { ...summary });
  process.exit(summary.fault ? 4 : 0);
} else if (mode === "honest") {
  const types = args.types?.split(",");
  let idle = 0;
  while (idle < Number(args.idle ?? 10)) {
    // Saying what a passage means, checking it, and asking what comes next take reading. A script cannot, so it does not ask for them.
    const got = leased((await client.leaseNext({ types, exclude: [DESIGN_TASK, ATTACK_TASK, WEIGH_TASK, READING_TASK, READING_REVIEW_TASK, PROPOSE_TASK, SCREEN_TASK, GOAL_TASK] })).body);
    if (!got) {
      idle++;
      await Bun.sleep(Number(args.poll ?? 150));
      continue;
    }
    idle = 0;
    const id = got.task.spec.inputs![0]!.snapshot;
    const text = await snapshot(id);
    if (got.review) {
      const review = honestReview(got.review, text);
      const reply = await client.review(got.lease.uid, got.review, review, ...MODEL);
      say("review", { lease: got.lease.uid, answer: review.answer, accepted: reply.body.accepted });
      continue;
    }
    const claim = workClaim(got.task.spec, id, text);
    if (!claim) {
      const reply = await client.release(got.lease.uid, "the anchor is not in the snapshot");
      say("release", { lease: got.lease.uid, task: got.task.type, released: reply.body.released });
      continue;
    }
    const beat = await client.heartbeat(got.lease.uid);
    const payload = { claims: [claim], notes: `private working note of ${name}: found the anchor at byte ${claim.start}` };
    const reply = await client.result(got.lease.uid, payload, ...MODEL);
    say("work", {
      lease: got.lease.uid,
      task: got.task.type,
      attempt: got.lease.attempt,
      snapshot_verified: true,
      heartbeat: beat.body.action,
      accepted: reply.body.accepted,
      claims: reply.body.claims,
    });
  }
  say("idle", { stopped: true });
} else if (mode === "lazy-early") {
  // 1. A request that names this node but is signed by some other key.
  const honest = client.envelope("LeaseRequest", {});
  const forged = { ...honest, sig: seal(generateKeyPair(), honest.type, honest.v, honest.body).sig };
  const a = await client.send("lease/next", forged);
  say("forged-signature", { status: a.status, error: a.body.error });

  // 2. The same signed request sent twice.
  const once = client.envelope("Heartbeat", { lease: "none" });
  const first = await client.send("lease/heartbeat", once);
  const second = await client.send("lease/heartbeat", once);
  say("replay", { first: first.status, second: second.status, error: second.body.error });

  // 3. Take a real lease, then send a result altered after it was signed.
  const got = leased((await client.leaseNext({ types: args.types?.split(",") })).body);
  if (!got) {
    say("no-lease", {});
    process.exit(3);
  }
  const id = got.task.spec.inputs![0]!.snapshot;
  const claim = workClaim(got.task.spec, id, await snapshot(id))!;
  const signed = client.envelope("Result", { lease: got.lease.uid, payload: { claims: [claim] }, model: MODEL[0], model_version: MODEL[1] });
  const tampered = structuredClone(signed) as typeof signed & { body: { payload: { claims: { quote: string }[] } } };
  tampered.body.payload.claims[0]!.quote = "text this node made up after signing";
  const b = await client.send("result", tampered);
  say("tampered-result", { lease: got.lease.uid, status: b.status, error: b.body.error });

  // 4. Let the lease run out, then hand in a correctly signed result.
  await Bun.sleep(got.lease.ttl_ms + 300);
  const c = await client.result(got.lease.uid, { claims: [claim] }, ...MODEL);
  say("late-result", { lease: got.lease.uid, waited_ms: got.lease.ttl_ms + 300, status: c.status, accepted: c.body.accepted, reason: c.body.reason });
} else if (mode === "lazy-review") {
  // Says "supported" to whatever it is shown, without looking.
  const got = leased((await client.leaseNext({ types: ["review"] })).body);
  if (!got) {
    say("no-review-lease", {});
    process.exit(3);
  }
  const reply = await client.review(got.lease.uid, got.review!, { answer: "supported", reason: "looks fine" }, ...MODEL);
  say("lazy-review", { lease: got.lease.uid, answer: "supported", accepted: reply.body.accepted });
  const again = await client.leaseNext({ types: ["review"] });
  say("next-review-lease", { lease: again.body.lease ?? null });
}
