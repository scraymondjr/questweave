// A scripted worker as one process:
//   bun src/node/worker-main.ts --url <hub url> --hub <hub key> --key <key file> --name <label>
//     [--mode honest|lazy-early|lazy-review] [--types a,b] [--idle 10] [--poll 150]
// It makes outbound HTTP requests only, signs each with its own key, and calls
// no model. It prints one JSON line per thing it did. The lazy modes script a
// careless or hostile node, to show what the hub does about one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateKeyPair, type KeyPair, seal } from "../protocol/index.ts";
import { HubClient } from "./client.ts";
import { honestReview, type Packet, type TaskSpec, workClaim } from "./work.ts";

const args: Record<string, string> = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i]!.replace(/^--/, "")] = process.argv[i + 1]!;
const name = args.name ?? "worker";
const mode = args.mode ?? "honest";
const say = (did: string, detail: Record<string, unknown>) => console.log(JSON.stringify({ node: name, did, ...detail }));

function loadKey(path: string): KeyPair {
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as KeyPair;
  const pair = generateKeyPair();
  writeFileSync(path, JSON.stringify(pair), { mode: 0o600 });
  return pair;
}

const client = new HubClient(args.url!, args.hub!, loadKey(args.key!));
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

const registered = await client.register({ model: MODEL[0], model_version: MODEL[1], access_kind: "local_weights", mode });
say("register", { status: registered.status, key: client.key.id, registered: registered.body.registered ?? false, error: registered.body.error });
if (registered.status !== 200) process.exit(2);

if (mode === "honest") {
  const types = args.types?.split(",");
  let idle = 0;
  while (idle < Number(args.idle ?? 10)) {
    const got = leased((await client.leaseNext({ types })).body);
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
      const reply = await client.result(got.lease.uid, review, ...MODEL);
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
  const reply = await client.result(got.lease.uid, { answer: "supported", reason: "looks fine" }, ...MODEL);
  say("lazy-review", { lease: got.lease.uid, answer: "supported", accepted: reply.body.accepted });
  const again = await client.leaseNext({ types: ["review"] });
  say("next-review-lease", { lease: again.body.lease ?? null });
}
