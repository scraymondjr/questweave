// L7: signed requests, registration, replay protection, pull-only leasing, and
// the real HTTP server on 127.0.0.1 with the outbound-only worker client.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_SKEW_MS, ROUTES, serveHub } from "../src/api/index.ts";
import { HubClient } from "../src/node/client.ts";
import { honestReview, type Packet, type TaskSpec, workClaim } from "../src/node/work.ts";
import { readOriginal } from "../src/origin/index.ts";
import { contentId, generateKeyPair, hexOf, isUlid, open, seal } from "../src/protocol/index.ts";
import { MAX_LEASE, ops, TTL, world } from "./helpers.ts";

test("a signed request from a registered node is accepted, and the reply is signed by the hub", () => {
  const w = world();
  const node = w.node();
  expect(node.register()).toMatchObject({ status: 200, body: { ok: true, registered: true, new: true, node: node.id, hub: w.hub.id } });
  expect(node.register().body.new).toBe(false);
  expect(ops(w, "node.register")).toHaveLength(1);
  const { status, reply } = w.hub.handle("lease/next", node.envelope("lease/next", {}));
  expect(status).toBe(200);
  const opened = open(reply);
  expect(opened.ok && opened.envelope.signer).toBe(w.hub.id);
  expect(open({ ...reply, body: { ...reply.body, ok: false } }).ok).toBe(false);
});

test("bad signature, wrong key, altered body, replay, stale time and wrong hub are all rejected and logged", () => {
  const w = world();
  const node = w.node();
  const other = w.node("other");
  node.register();
  other.register();
  const fresh = () => node.envelope("lease/heartbeat", { lease: "none" });
  const cases: [string, number, unknown][] = [];

  const forged = fresh();
  cases.push(["bad_signature", 401, { ...forged, sig: seal(generateKeyPair(), forged.type, forged.v, forged.body).sig }]); // wrong key signed it
  const stolen = fresh();
  cases.push(["bad_signature", 401, { ...stolen, signer: other.id }]); // signature moved under another node's name
  const altered = fresh();
  cases.push(["bad_signature", 401, { ...altered, body: { ...altered.body, lease: "another" } }]);
  cases.push(["bad_signature", 401, { ...fresh(), sig: "AAAA" }]);
  const replayed = fresh();
  expect(node.send("lease/heartbeat", replayed).status).toBe(200);
  cases.push(["replay", 409, replayed]);
  w.now += 1;
  cases.push(["stale", 401, (() => { w.now -= MAX_SKEW_MS + 2; const e = fresh(); w.now += MAX_SKEW_MS + 2; return e; })()]);
  cases.push(["stale", 401, (() => { w.now += MAX_SKEW_MS + 2; const e = fresh(); w.now -= MAX_SKEW_MS + 2; return e; })()]);
  const elsewhere = seal(node.key, "Heartbeat", 1, { ...fresh().body, hub: generateKeyPair().id });
  cases.push(["wrong_hub", 401, elsewhere]);
  cases.push(["unregistered", 401, w.node("stranger").envelope("lease/heartbeat", { lease: "none" })]);
  cases.push(["malformed", 400, node.envelope("result", { lease: "x" })]); // right signature, wrong route
  cases.push(["malformed", 400, seal(node.key, "Heartbeat", 1, { hub: w.hub.id, ts: w.now, nonce: "short" })]);
  cases.push(["malformed", 400, null]);
  cases.push(["malformed", 400, "not an envelope"]);
  cases.push(["malformed", 400, { type: "Heartbeat" }]);

  const before = ops(w, "request.reject").length;
  for (const [reason, status, raw] of cases) {
    const answer = node.send("lease/heartbeat", raw);
    expect([reason, answer.status, answer.body.ok, answer.body.error]).toEqual([reason, status, false, reason]);
  }
  const logged = ops(w, "request.reject").slice(before);
  expect(logged.map((event) => event.data.reason)).toEqual(cases.map(([reason]) => reason));
  expect(logged.every((event) => event.object === "request:Heartbeat")).toBe(true);
  // A rejected request changes nothing else: no lease, no nonce burned for the forger's victim.
  expect(w.engine.store.db.query("SELECT * FROM leases").all()).toEqual([]);
  expect(w.engine.store.verifyChain().ok).toBe(true);
});

test("the log never takes an attacker-chosen string as an actor", () => {
  const w = world();
  w.hub.handle("lease/next", { type: "LeaseRequest", v: 1, body: {}, signer: "owner", sig: "x" });
  w.hub.handle("lease/next", { type: "LeaseRequest", v: 1, body: {}, signer: "engine\n<script>", sig: "x" });
  expect(ops(w, "request.reject").map((event) => event.actor)).toEqual(["unknown", "unknown"]);
});

test("registration is refused for a key the operator has not enrolled", () => {
  const enrolled = generateKeyPair();
  const w = world(undefined, { allow: new Map([[enrolled.id, "p-1"]]) });
  const stranger = w.node("stranger");
  expect(stranger.register()).toMatchObject({ status: 403, body: { ok: false, error: "not_enrolled" } });
  expect(stranger.call("lease/next")).toMatchObject({ status: 401, body: { error: "unregistered" } });
  const member = w.node("member");
  Object.assign(member, { key: enrolled });
  expect(member.register().status).toBe(200);
  expect(member.lease()).not.toBeNull();
});

test("leasing is pull-only, filtered by cause and type, and sends public uids, never local ids", () => {
  const w = world();
  const node = w.node();
  node.register();
  expect(node.call("lease/next", { causes: ["no-such-cause"] }).body.lease).toBeNull();
  expect(node.call("lease/next", { types: ["no-such-type"] }).body.lease).toBeNull();
  const leased = node.call("lease/next", { causes: ["garden-guide"], types: ["note_fact"] }).body as Record<string, any>;
  expect(leased.lease).toMatchObject({ node: node.id, hub: w.hub.id, ttl_ms: TTL, expires_at: w.now + TTL, hard_deadline: w.now + MAX_LEASE, attempt: 1 });
  expect(isUlid(leased.lease.uid) && isUlid(leased.task.uid) && leased.parts.every((part: { uid: string }) => isUlid(part.uid))).toBe(true);
  expect(leased.lease.spec_hash).toMatch(/^sha256:/);
  expect(leased.task.spec).toMatchObject({ role: "work", instruction: expect.any(String), inputs: [{ snapshot: expect.stringMatching(/^sha256:/) }] });
  const wire = JSON.stringify(leased);
  expect(wire).not.toMatch(/"(id|leaseId|causeId|deliverableId|cause_id|task_id)"/);
  // One active lease per node under the hub's policy.
  expect(node.call("lease/next").body.lease).toBeNull();
});

test("heartbeat, release and result go through the same signed path; only the holder may use a lease", () => {
  const w = world();
  const [a, b] = [w.node("a"), w.node("b")];
  a.register();
  b.register();
  const leased = a.lease()!;
  w.now += 400;
  expect(a.call("lease/heartbeat", { lease: leased.lease.uid }).body).toMatchObject({ action: "continue", expires_at: w.now + TTL, ttl_ms: TTL });
  expect(b.call("lease/heartbeat", { lease: leased.lease.uid }).body).toMatchObject({ action: "stop", reason: "not_holder" });
  expect(b.result(leased.lease.uid, { claims: [] }).body).toMatchObject({ accepted: false, reason: "not_holder" });
  expect(b.call("lease/release", { lease: leased.lease.uid, reason: "mine now" }).body).toMatchObject({ released: false, reason: "not_holder" });
  expect(a.call("lease/release", { lease: leased.lease.uid, reason: "" }).body).toMatchObject({ released: false, reason: "missing_reason" });
  expect(a.call("result", { lease: leased.lease.uid, payload: {}, model: "m" }).body).toMatchObject({ accepted: false, reason: "missing_model" });
  expect(a.call("lease/release", { lease: leased.lease.uid, reason: "source unreadable" }).body).toMatchObject({ released: true });
  expect(a.result(leased.lease.uid, { claims: [] }).body).toMatchObject({ accepted: false, reason: "lease_released" });
});

test("a late result from a node whose lease ran out is rejected and logged; the task goes to another node", () => {
  const w = world();
  const [slow, quick] = [w.node("slow"), w.node("quick")];
  slow.register();
  quick.register();
  const leased = slow.lease(["note_fact"])!;
  const claim = slow.claimFor(leased);
  w.now += TTL; // exactly at the deadline is already too late
  expect(slow.result(leased.lease.uid, { claims: [claim] }).body).toMatchObject({ accepted: false, reason: "lease_expired" });
  expect(ops(w, "result.reject").at(-1)).toMatchObject({ actor: slow.id, object: `lease:${leased.lease.uid}` });
  expect(w.engine.evidence.claims(w.causeId)).toEqual([]);
  expect(slow.lease(["note_fact"])!.task.uid).not.toBe(leased.task.uid); // not handed back to the node that lost it
  const retry = quick.lease(["note_fact"])!;
  expect(retry.task.uid).toBe(leased.task.uid);
  expect(retry.lease.attempt).toBe(2);
  expect(quick.result(retry.lease.uid, { claims: [quick.claimFor(retry)] }).body.accepted).toBe(true);
});

test("heartbeats cannot hold a lease past the hard deadline", () => {
  const w = world();
  const node = w.node();
  node.register();
  const leased = node.lease()!;
  let last = 0;
  for (let i = 0; i < 6; i++) {
    w.now += TTL - 100;
    const beat = node.call("lease/heartbeat", { lease: leased.lease.uid }).body;
    if (beat.action !== "continue") break;
    last = beat.expires_at as number;
  }
  expect(last).toBe(leased.lease.hard_deadline!);
  expect(node.call("lease/heartbeat", { lease: leased.lease.uid }).body).toMatchObject({ action: "stop", reason: "lease_expired" });
});

test("an accepted result keeps the node's signature and the exact text it covers", () => {
  const w = world();
  const node = w.node();
  node.register();
  const step = node.step(["note_fact"])!;
  expect(step.reply).toMatchObject({ accepted: true, result: expect.stringMatching(/^sha256:/), payload_hash: expect.stringMatching(/^sha256:/), log: w.engine.store.head() });
  const row = w.engine.store.db.query<{ payload: string; payload_hash: string; sig: string; signed: string }, []>("SELECT * FROM results").get()!;
  expect(row.payload_hash).toBe(contentId(row.payload));
  expect(row.sig).toMatch(/^[A-Za-z0-9_-]{86}$/);
  expect(w.hub.auditResultSignatures()).toEqual({ signed: 1, unsigned: 0, problems: [] });
  expect(ops(w, "result.accept")[0]!.data).toMatchObject({ signed: true, payload_hash: row.payload_hash });
  // Swap the stored payload after the fact: the stored signature no longer matches it.
  w.engine.store.db.run("UPDATE results SET payload_hash = ?", [contentId("{}")]);
  expect(w.hub.auditResultSignatures().problems[0]).toContain("signed payload differs");
});

test("a review whose published statement is not signed by the reviewer is refused, and the lease is kept", () => {
  const w = world();
  const [worker, reviewer] = [w.node("worker"), w.node("reviewer")];
  worker.register();
  reviewer.register();
  worker.step(["note_fact"]);
  const leased = reviewer.lease(["review"])!;
  const send = (review_sig: unknown) => reviewer.call("result", { lease: leased.lease.uid, payload: { answer: "not_supported" }, model: "scripted", model_version: "1", review_sig }).body;
  for (const sig of [undefined, "x", seal(reviewer.key, "ClaimReview", 1, { answer: "not_supported" }).sig]) expect(send(sig)).toMatchObject({ accepted: false, reason: "bad_review_signature" });
  expect(reviewer.result(leased.lease.uid, { answer: "not_supported" }).body.accepted).toBe(true);
});

// --- The real HTTP server ---

const dir = mkdtempSync(join(tmpdir(), "hub-http-"));
const w = world();
mkdirSync(join(dir, "commons", "snapshots"), { recursive: true });
writeFileSync(join(dir, "commons", "manifest.json"), '{"hello":"commons"}');
writeFileSync(join(dir, "secret.txt"), "outside the commons folder");
const server = serveHub(w.hub, { port: 0, commonsDir: join(dir, "commons") });
const url = `http://127.0.0.1:${server.port}`;
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true });
});

test("HTTP: the hub listens on loopback only and describes itself in a signed document", async () => {
  expect(server.hostname).toBe("127.0.0.1");
  const info = open(await (await fetch(`${url}/v1/hub`)).json());
  if (!info.ok) throw new Error("unsigned hub info");
  expect(info.envelope.signer).toBe(w.hub.id);
  const rules = new Uint8Array(await (await fetch(`${url}/v1/protocol`)).arrayBuffer());
  const text = new TextDecoder().decode(rules);
  for (const word of [...Object.keys(ROUTES), "paused", "suspended", "not_enrolled", "replay", "stale", "wrong_hub"]) expect(text).toContain(word);
  expect(info.envelope.body.protocol).toEqual({ version: "10", sha256: contentId(rules) });
  expect(info.envelope.body).toMatchObject({ api: 1, causes: [{ key: "garden-guide", charter_hash: w.loaded.cause.charterHash }] });
});

test("HTTP: the example client in docs/API.md, which uses no code of this repository, registers and takes work", async () => {
  w.now = Date.now(); // the client signs with the real clock
  const key = join(dir, "example.key");
  writeFileSync(key, JSON.stringify(generateKeyPair()));
  const child = Bun.spawn([process.execPath, "examples/api-client.mjs", "ask"], { env: { ...process.env, HUB_URL: url, HUB_KEY: w.hub.id, NODE_KEY: key }, stdout: "pipe", stderr: "pipe" });
  expect(await new Response(child.stdout).text()).toMatch(/^registered: true\nquestion: .+\?\nhanded back: true\n$/);
  for (const path of Object.keys(ROUTES)) expect(readFileSync("docs/API.md", "utf8")).toContain(`/v1/${path}`);
});

test("HTTP: a worker registers, pulls work, fetches its snapshot by hash, and submits, all outbound and signed", async () => {
  w.now = Date.now(); // the client signs with the real clock
  const client = new HubClient(url, w.hub.id, generateKeyPair());
  expect((await client.register({ model: "scripted" })).status).toBe(200);
  const leased = (await client.leaseNext({ types: ["note_fact"] })).body as unknown as { lease: { uid: string }; task: { spec: TaskSpec } };
  const id = leased.task.spec.inputs![0]!.snapshot;
  const text = await client.snapshot(id);
  expect(contentId(text)).toBe(id);
  expect((await client.heartbeat(leased.lease.uid)).body.action).toBe("continue");
  const reply = await client.result(leased.lease.uid, { claims: [workClaim(leased.task.spec, id, text)] }, "scripted", "1");
  expect(reply.body).toMatchObject({ accepted: true, claims: [{ ok: true }] });
  // A second worker reviews over HTTP too.
  const reviewer = new HubClient(url, w.hub.id, generateKeyPair());
  await reviewer.register({});
  const review = (await reviewer.leaseNext({ types: ["review"] })).body as unknown as { lease: { uid: string }; review: Packet };
  const answer = honestReview(review.review, await reviewer.snapshot(review.review.claim.snapshot));
  expect((await reviewer.review(review.lease.uid, review.review, answer, "scripted", "1")).body.accepted).toBe(true);
});

test("HTTP: bad requests get an error status and a signed, logged refusal", async () => {
  const client = new HubClient(url, w.hub.id, generateKeyPair());
  const envelope = client.envelope("LeaseRequest", {});
  expect(await client.send("lease/next", envelope)).toMatchObject({ status: 401, body: { error: "unregistered" } });
  expect(await client.send("lease/next", { ...envelope, sig: envelope.sig.replace(/^./, (c) => (c === "A" ? "B" : "A")) })).toMatchObject({ status: 401, body: { error: "bad_signature" } });
  const raw = await fetch(`${url}/v1/lease/next`, { method: "POST", body: "{not json" });
  expect(raw.status).toBe(400);
  expect((await fetch(`${url}/v1/nope`, { method: "POST", body: "{}" })).status).toBe(404);
  expect((await fetch(`${url}/elsewhere`)).status).toBe(404);
  expect((await fetch(`${url}/v1/lease/next`, { method: "POST", body: "x".repeat(1_000_001) })).status).toBe(413);
});

test("HTTP: a worker refuses a reply that the hub it expects did not sign", async () => {
  const wrongHub = new HubClient(url, generateKeyPair().id, generateKeyPair());
  await expect(wrongHub.register({})).rejects.toThrow("not signed by the expected hub");
});

test("HTTP: snapshots are served by content id, and a client rejects bytes that do not match", async () => {
  const id = w.engine.evidence.sources(w.causeId)[0]!.snapshot;
  const response = await fetch(`${url}/v1/snapshots/${id}`);
  expect(contentId(new Uint8Array(await response.arrayBuffer()))).toBe(id);
  expect((await fetch(`${url}/v1/snapshots/sha256:${"0".repeat(64)}`)).status).toBe(404);
  expect((await fetch(`${url}/v1/snapshots/not-an-id`)).status).toBe(404);
  // A hub (or anything in between) that answers with other bytes is caught by the node itself.
  const liar = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => (request.url.includes("/sources/") ? Response.json(w.hub.source(id)) : new Response("other bytes")) });
  try {
    const client = new HubClient(`http://127.0.0.1:${liar.port}`, w.hub.id, generateKeyPair());
    await expect(client.snapshot(id)).rejects.toThrow("different hash");
  } finally {
    await liar.stop(true);
  }
});

test("HTTP: a source without a kept copy is linked to, not handed out; a node reads it itself and takes only the pinned text", async () => {
  const text = new TextEncoder().encode("Water the beds at dawn.\n");
  const id = contentId(text);
  const body = { key: "linked", title: "Linked", url: "https://localhost/beds.txt", retrieved_at: "2026-12-28T00:00:00.000Z", raw_sha256: id, text_sha256: id, extraction: "as-is", normalizer: "text-v1", rights_status: "quote_only" };
  w.engine.evidence.pinSnapshot(w.causeId, body, text);
  expect((await fetch(`${url}/v1/snapshots/${id}`)).status).toBe(404);
  expect((await fetch(`${url}/v1/sources/sha256:${"0".repeat(64)}`)).status).toBe(404);
  const reply = open(await (await fetch(`${url}/v1/sources/${id}`)).json());
  expect(reply.ok && reply.envelope.body.source).toEqual(body);
  // The link comes from the hub, so a node follows it only to a public address.
  await expect(new HubClient(url, w.hub.id, generateKeyPair()).snapshot(id)).rejects.toThrow("not a public https address");
  for (const link of ["http://example.org/", "https://127.0.0.1/", "https://[::1]/", "https://printer.local/", "https://example.org:8443/", "file:///etc/hosts"]) await expect(readOriginal({ ...body, url: link })).rejects.toThrow("not a public https address");
  // What it read before it finds in its own folder, and a file that was changed there is not used.
  const folder = mkdtempSync(join(tmpdir(), "sources-"));
  const client = new HubClient(url, w.hub.id, generateKeyPair(), undefined, folder);
  writeFileSync(join(folder, `${hexOf(id)}.txt`), text);
  expect(await client.snapshot(id)).toEqual(text);
  writeFileSync(join(folder, `${hexOf(id)}.txt`), "Water them at noon.\n");
  await expect(client.snapshot(id)).rejects.toThrow("not a public https address");
  rmSync(folder, { recursive: true });
});

test("HTTP: the commons folder is served read-only and nothing outside it is reachable", async () => {
  expect(await (await fetch(`${url}/v1/commons/manifest.json`)).text()).toBe('{"hello":"commons"}');
  for (const path of ["../secret.txt", "..%2Fsecret.txt", "snapshots/../../secret.txt", "%2e%2e/secret.txt", "", "snapshots"]) {
    expect((await fetch(`${url}/v1/commons/${path}`)).status).toBe(404);
  }
});

test("HTTP: only verified and imported claims are listed publicly", async () => {
  const listed = open(await (await fetch(`${url}/v1/claims`)).json());
  if (!listed.ok) throw new Error("unsigned");
  const all = w.engine.evidence.claims(w.causeId);
  expect(all.some((claim) => claim.status === "checked")).toBe(true);
  expect((listed.envelope.body.claims as { status: string }[]).every((claim) => claim.status === "verified")).toBe(true);
});
