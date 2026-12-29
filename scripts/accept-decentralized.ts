// Decentralized acceptance check: bun run accept:decentralized
// Starts real, separate OS processes on this machine: Hub A (KYC cause), Hub B
// (the fixture cause, importing from Hub A's bundle), three honest scripted
// workers and one lazy, hostile one, all talking over HTTP on 127.0.0.1 with
// Ed25519-signed requests. No model is called and nothing leaves the machine.
// Prints what really happened; exits non-zero if any check fails.
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { openEngine, ROOT } from "../src/app/engine.ts";
import { PLUGINS } from "../src/app/plugins.ts";
import { readManifest, verifySnapshot } from "../src/evidence/index.ts";
import { PROJECT_NAME } from "../src/name.ts";
import { HubClient } from "../src/node/client.ts";
import type { Metrics } from "../src/surfaces/index.ts";
import { contentId, generateKeyPair, type KeyPair, MANIFEST, open, seal } from "../src/protocol/index.ts";
import { localTexts } from "./local-texts.ts";

const TTL_MS = 1500;
const MAX_LEASE_MS = 6000;
const BUN = process.execPath;
const src = (file: string) => join(ROOT, "src", file);

let failures = 0;
let checks = 0;
const say = (line = "") => console.log(line);
const show = (text: string, width = 250) => {
  for (const line of text.trim().split("\n")) say(`    ${line.length > width ? `${line.slice(0, width)}…` : line}`);
};
function check(name: string, ok: boolean) {
  checks++;
  if (!ok) failures++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}
const section = (title: string) => say(`\n${title}`);

async function run(args: string[], cwd = ROOT): Promise<{ code: number; out: string }> {
  const child = Bun.spawn([BUN, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out: out + err };
}
const lines = (out: string) =>
  out.trim().split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, any>];
    } catch {
      return [];
    }
  });

interface HubProcess {
  child: Subprocess;
  ready: Record<string, any>;
  url: string;
  id: string;
  data: string;
}
const started: Subprocess[] = [];
async function startHub(name: string, cause: string, data: string, extra: string[] = []): Promise<HubProcess> {
  const child = Bun.spawn([BUN, src("app/hub-main.ts"), "--data", data, "--cause", cause, "--port", "0", ...extra], { stdout: "pipe", stderr: "inherit" });
  started.push(child);
  const reader = child.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`${name} exited before it was ready`);
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const ready = JSON.parse(text.split("\n")[0]!);
  say(`  ${name} (pid ${child.pid}): ${text.trim()}`);
  return { child, ready, url: ready.url, id: ready.hub, data };
}
const admin = (...args: string[]) => run([src("app/admin.ts"), ...args]);
const worker = (hub: HubProcess, name: string, key: string, ...extra: string[]) =>
  [src("node/worker-main.ts"), "--url", hub.url, "--hub", hub.id, "--key", key, "--name", name, "--sources", sources, ...extra];
const getSigned = async (url: string) => {
  const opened = open(await (await fetch(url)).json());
  if (!opened.ok) throw new Error(`${url}: reply is not signed`);
  return opened.envelope;
};

const tmp = mkdtempSync(join(tmpdir(), "accept-decentralized-"));
const sources = localTexts(join(tmp, "sources"));
try {
  say(`${PROJECT_NAME} decentralized acceptance: lease TTL ${TTL_MS} ms, hard lease deadline ${MAX_LEASE_MS} ms, real clock, scratch folder ${tmp}`);

  // ---------------------------------------------------------------- 1
  section("1. Pinned source snapshots (local files only)");
  for (const [name, plugin] of Object.entries(PLUGINS)) {
    const dir = join(ROOT, plugin.snapshots);
    const copy = join(tmp, `snapshots-${name}`);
    cpSync(dir, copy, { recursive: true });
    for (const record of readManifest(dir).snapshots) {
      const good = verifySnapshot(dir, record);
      const path = join(copy, record.text_file);
      const bytes = readFileSync(path);
      const at = Math.floor(bytes.length / 2);
      bytes[at]! ^= 0x01;
      writeFileSync(path, bytes);
      const altered = verifySnapshot(copy, record);
      say(`  ${record.key}: ${record.text_sha256} (${record.rights_status}, retrieved ${record.retrieved_at.slice(0, 10)})`);
      check(`${record.key} verifies; a copy with one bit flipped at byte ${at} is detected`, good.ok && !altered.ok && altered.problems[0]!.includes("hashes to"));
    }
  }

  // ---------------------------------------------------------------- 2
  section("2. A charter with no deliverable");
  {
    const scratch = openEngine(":memory:", { ttlMs: 1000 });
    let refusal = "loaded";
    try {
      scratch.charter.load({ ...PLUGINS.kyc!.config, deliverables: [] });
    } catch (error) {
      refusal = (error as { code?: string }).code ?? String(error);
    }
    const logged = scratch.store.events().at(-1)!;
    say(`  load -> ${refusal}; event #${logged.seq} ${logged.op} ${logged.object} ${logged.after}`);
    check("refused with no_deliverable", refusal === "no_deliverable");
    check("the refusal is in the event log and no cause was created", logged.op === "charter.refuse" && scratch.charter.causes().length === 0);
    scratch.store.close();
  }

  // ---------------------------------------------------------------- 3
  section("3. Two cause hubs start as separate processes");
  const keys: Record<string, KeyPair> = {};
  for (const name of ["honest-1", "honest-2", "honest-3", "lazy"]) {
    keys[name] = generateKeyPair();
    writeFileSync(join(tmp, `${name}.key.json`), JSON.stringify(keys[name]), { mode: 0o600 });
  }
  const keyFile = (name: string) => join(tmp, `${name}.key.json`);
  writeFileSync(join(tmp, "enrolled.json"), JSON.stringify(Object.fromEntries(Object.values(keys).map((key, i) => [`p-${i + 1}`, [key.id]]))));
  const hubA = await startHub("Hub A", "kyc", join(tmp, "hub-a"), ["--ttl", `${TTL_MS}`, "--max-lease", `${MAX_LEASE_MS}`, "--allow", join(tmp, "enrolled.json")]);
  const mistyped = await run([src("app/hub-main.ts"), "--data", join(tmp, "hub-x"), "--cause", "kyc", "--allow", join(tmp, "enroled.json")]);
  say(`  a hub whose --allow path is mistyped -> exit ${mistyped.code}: ${mistyped.out.trim().slice(0, 120)}`);
  check("a hub with no readable allow-list does not start", mistyped.code !== 0 && !mistyped.out.includes('"ready"'));
  // Hub B only imports. No worker joins it, so it can run without an allow-list.
  const hubB = await startHub("Hub B", "fixture", join(tmp, "hub-b"), ["--ttl", `${TTL_MS}`, "--dev-open-registration"]);
  check("Hub A enrols four people; Hub B says that its open registration guarantees no independence", hubA.ready.enrolled.people === 4 && String(hubB.ready.independence).startsWith("NOT GUARANTEED"));
  check("two hub processes, two different Ed25519 hub keys", hubA.child.pid !== hubB.child.pid && hubA.id !== hubB.id && hubA.id.startsWith("ed25519:"));
  const infoA = await getSigned(`${hubA.url}/v1/hub`);
  const infoB = await getSigned(`${hubB.url}/v1/hub`);
  say(`  GET ${hubA.url}/v1/hub -> signed by ${infoA.signer}: ${JSON.stringify(infoA.body.causes)}`);
  say(`  GET ${hubB.url}/v1/hub -> signed by ${infoB.signer}: ${JSON.stringify(infoB.body.causes)}`);
  check("each hub's description is signed by its own key", infoA.signer === hubA.id && infoB.signer === hubB.id);
  check("Hub A pinned all 8 KYC snapshots and planned the 5 Rule Map tasks and 5 readings", hubA.ready.snapshots_pinned === 8 && hubA.ready.tasks_planned === 10);
  check("Hub A says that no planted claims are loaded, so that it will settle no reading", String(hubA.ready.planted_claims).startsWith("NONE LOADED"));
  check("the fixture cause loaded on Hub B through the same loader", (infoB.body.causes as { key: string }[])[0]!.key === "garden-guide" && hubB.ready.snapshots_pinned === 2);

  section("4. The KYC cause as loaded on Hub A");
  const dbA = () => new Database(join(hubA.data, "hub.sqlite"), { readonly: true });
  {
    const db = dbA();
    const deliverables = db.query<{ key: string; kind: string; priority: number; parts: number }, []>(
      "SELECT d.key, d.kind, d.priority, count(p.id) AS parts FROM deliverables d JOIN parts p ON p.deliverable_id = d.id GROUP BY d.id ORDER BY d.id",
    ).all();
    for (const d of deliverables) say(`  deliverable ${d.key} (kind ${d.kind}, priority ${d.priority}): ${d.parts} parts`);
    const parts = db.query<{ key: string }, []>("SELECT key FROM parts ORDER BY id").all().map((part) => part.key);
    show(parts.join("\n"));
    check("deliverables are the evidence base and the rights report; no bill", JSON.stringify(deliverables.map((d) => d.kind)) === '["evidence","report"]');
    check("18 parts: 5 Rule Map rows, 6 readings, leads, open questions, and the chapter's 5 parts", parts.length === 18 && parts.filter((key) => key.startsWith("reading/")).length === 6 && parts.filter((key) => key.startsWith("rule-map/")).length === 5);
    check("the chapter's two questions are open parts, and no claim or judgment exists yet", db.query("SELECT 1 FROM parts WHERE key LIKE 'chapter-1/question-%' AND status = 'open'").all().length === 2 && db.query("SELECT 1 FROM claims").all().length === 0);
    db.close();
  }

  // ---------------------------------------------------------------- 5
  section("5. Registration and signatures: who the hub will talk to");
  {
    const stranger = new HubClient(hubA.url, hubA.id, generateKeyPair());
    const refused = await stranger.register({ model: "unknown" });
    say(`  a key the operator never enrolled registers -> HTTP ${refused.status} ${refused.body.error}`);
    check("registration refused for an unenrolled key", refused.status === 403 && refused.body.error === "not_enrolled");
    const unregistered = await stranger.leaseNext();
    say(`  the same key asks for a lease anyway -> HTTP ${unregistered.status} ${unregistered.body.error}`);
    check("an unregistered key gets no lease", unregistered.status === 401 && unregistered.body.error === "unregistered" && !unregistered.body.lease);
  }

  section("6. The lazy node, part one: forged, replayed, tampered and late");
  const early = await run(worker(hubA, "lazy", keyFile("lazy"), "--mode", "lazy-early", "--types", "map_rule,describe_effect"));
  show(early.out);
  const did = (out: string, what: string) => lines(out).find((line) => line.did === what) ?? {};
  check("its registration (a signed request from an enrolled key) is accepted", did(early.out, "register").status === 200);
  check("a request signed by a different key is rejected (bad_signature)", did(early.out, "forged-signature").status === 401 && did(early.out, "forged-signature").error === "bad_signature");
  check("the same signed request sent twice is rejected the second time (replay)", did(early.out, "replay").first === 200 && did(early.out, "replay").second === 409 && did(early.out, "replay").error === "replay");
  check("a result altered after signing is rejected (bad_signature)", did(early.out, "tampered-result").status === 401 && did(early.out, "tampered-result").error === "bad_signature");
  check("a correctly signed result sent after the lease ran out is rejected (lease_expired)", did(early.out, "late-result").accepted === false && did(early.out, "late-result").reason === "lease_expired");

  // ---------------------------------------------------------------- 7
  section("7. Three honest workers pull, work and review");
  const honest = ["honest-1", "honest-2", "honest-3"].map((name) => {
    const child = Bun.spawn([BUN, ...worker(hubA, name, keyFile(name), "--idle", "12", "--poll", "150")], { stdout: "pipe", stderr: "pipe" });
    return { name, child, out: new Response(child.stdout).text() };
  });
  await Bun.sleep(400);
  // `ss` exists only on Linux; macOS ships `lsof`.
  const mac = process.platform === "darwin";
  const sockets = Bun.spawnSync(mac ? ["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"] : ["ss", "-ltnpH"]).stdout.toString();
  const listening = (pid: number) => sockets.split("\n").filter((line) => (mac ? line.split(/\s+/)[1] === `${pid}` : line.includes(`pid=${pid},`)));
  const onlyLoopback = (pid: number) => listening(pid).length > 0 && listening(pid).every((line) => line.split(/\s+/)[mac ? 8 : 3]!.startsWith("127.0.0.1:"));
  const outs: Record<string, string> = {};
  for (const { name, child, out } of honest) {
    outs[name] = await out;
    check(`${name} (pid ${child.pid}) finished cleanly`, (await child.exited) === 0);
  }
  for (const name of Object.keys(outs)) show(outs[name]!, 210);
  const all = Object.values(outs).flatMap(lines);
  const work = all.filter((line) => line.did === "work");
  const reviews = all.filter((line) => line.did === "review");
  say(`  ${work.length} work results and ${reviews.length} reviews submitted by the three workers`);
  check("every Rule Map task was worked, each after the worker verified the snapshot hash itself", work.length === 5 && work.every((line) => line.accepted && line.snapshot_verified && line.claims[0].ok));
  check("the task the lazy node let lapse was re-leased to an honest node as attempt 2", work.filter((line) => line.attempt === 2).length === 1);
  check("heartbeats were answered", work.every((line) => line.heartbeat === "continue"));
  show([...listening(hubA.child.pid), ...listening(hubB.child.pid)].join("\n"));
  check("pull-only: both hubs listen on 127.0.0.1 only, and no worker process listens on any port",
    onlyLoopback(hubA.child.pid) && onlyLoopback(hubB.child.pid) && honest.every(({ child }) => listening(child.pid).length === 0));

  section("8. The lazy node, part two: it reviews without looking");
  const late = await run(worker(hubA, "lazy", keyFile("lazy"), "--mode", "lazy-review"));
  show(late.out);
  check('it answered "supported" to its first review, and the hub took the answer without comment', did(late.out, "lazy-review").answer === "supported" && did(late.out, "lazy-review").accepted === true);
  {
    const next = did(late.out, "next-review-lease").lease;
    const db = dbA();
    const kind = next && db.query<{ kind: string }, [string]>("SELECT kind FROM review_tasks WHERE task_uid = ?").get(next.task)?.kind;
    db.close();
    check("its next request for a review got another seeded claim, which is its way back, and no real one", kind === "canary");
  }

  // ---------------------------------------------------------------- 9
  section("9. What Hub A recorded (operator status, from its database and event log)");
  const statusRun = await admin("status", "--data", hubA.data);
  const status = JSON.parse(statusRun.out);
  const m = status.metrics;
  const person = (name: string) => `p-${Object.keys(keys).indexOf(name) + 1}`;
  say(`  claims: ${JSON.stringify(status.claims)}; tasks: ${JSON.stringify(status.tasks)}`);
  say(`  progress: ${JSON.stringify(status.causes[0].progress)}`);
  say(`  requests rejected: ${JSON.stringify(m.requestsRejected)}; results rejected: ${JSON.stringify(m.results.rejected)}`);
  say(`  check receipts: ${JSON.stringify(m.checks)}; reviews of real claims: ${m.reviews}; seeded claims: ${JSON.stringify(m.canaries)}`);
  for (const [who, trust] of Object.entries(m.trust as Metrics["trust"])) {
    const { work, review } = trust;
    say(`  ${who}: work score ${work.score.toFixed(3)} (good ${work.good}, bad ${work.bad}); review score ${review.score.toFixed(3)} (good ${review.good}, failed seeded claims ${review.canaryFails}, may review: ${review.allowed})`);
  }
  const trust = (name: string) => (m.trust as Metrics["trust"])[person(name)]!.review;
  check("deterministic checks: 10 receipts, all pass (snapshot hash and quote/offset for each of 5 claims)", m.checks.pass === 10 && m.checks.fail === 0);
  check("blind review: 10 reviews of real claims, and all 5 claims verified", m.reviews === 10 && status.claims.verified === 5 && Object.keys(status.claims).length === 1);
  check("parts done: evidence base 5 of 13, rights report 2 of 5", JSON.stringify(status.causes[0].progress.map((p: any) => [p.done, p.total])) === "[[5,13],[2,5]]");
  {
    const db = dbA();
    const untouched = db.query<{ n: number }, []>("SELECT count(*) AS n FROM tasks WHERE type = 'reading' AND state = 'open' AND attempts = 0").get()!.n;
    db.close();
    check("the 5 readings are still open and never leased: a scripted worker does not claim to read", untouched === 5);
  }
  check("seeded claim catch: the lazy node accepted one and was caught", m.canaries.fooled === 1 && trust("lazy").canaryFails === 1);
  check("review rights: the lazy node lost them; every honest node keeps them and scores above 0.5", !trust("lazy").allowed && trust("lazy").owed === 3 && ["honest-1", "honest-2", "honest-3"].every((name) => trust(name).allowed && trust(name).score > 0.5 && trust(name).canaryFails === 0));
  check("every honest node met a seeded claim and refused it", m.canaries.refused >= 3);
  check("the rejections are in the log: 2 bad signatures (the forged request and the altered result), 1 replay, 1 unenrolled, 1 unregistered, 1 late result",
    m.requestsRejected.bad_signature === 2 && m.requestsRejected.replay === 1 && m.requestsRejected.not_enrolled === 1 && m.requestsRejected.unregistered === 1 && m.results.rejected.lease_expired === 1);
  check("every accepted result still carries a node signature that verifies", status.result_signatures.problems.length === 0 && status.result_signatures.signed === m.results.accepted && status.result_signatures.unsigned === 0);
  check("metrics from the log alone agree with the database", m.claims.byStatus.verified === status.claims.verified && JSON.stringify(m.parts.map((p: any) => [p.done, p.total])) === "[[5,13],[2,5]]");
  {
    const db = dbA();
    const marker = "private working note";
    const withNotes = db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM results WHERE payload LIKE ?").get(`%${marker}%`)!.n;
    const packets = db.query<{ body: string }, []>("SELECT body FROM review_packets").all();
    const leaked = packets.filter((packet) => packet.body.includes(marker) || packet.body.includes("notes")).length;
    const keysSeen = new Set(packets.flatMap((packet) => Object.keys(JSON.parse(packet.body))));
    say(`  results holding a worker's private note: ${withNotes}; review packets: ${packets.length}, fields ${JSON.stringify([...keysSeen].sort())}, holding any note: ${leaked}`);
    check("blind review: workers' notes are stored with their results and appear in no review packet", withNotes === 5 && packets.length > 5 && leaked === 0 && [...keysSeen].sort().join() === "claim,excerpt,rubric");
    const grants = db.query<{ actor: string }, []>("SELECT actor FROM events WHERE op = 'lease.grant'").all();
    const nodes = new Set(db.query<{ node_id: string }, []>("SELECT node_id FROM nodes").all().map((row) => row.node_id));
    check(`pull-only: all ${grants.length} leases were granted in answer to a registered node's own signed request`, grants.length > 0 && grants.every((grant) => nodes.has(grant.actor)));
    check("the tampered result left nothing behind", db.query("SELECT 1 FROM claims WHERE body LIKE '%made up after signing%'").all().length === 0);
    check("seeded claims are not stored as claims", db.query<{ n: number }, []>("SELECT count(*) AS n FROM claims").get()!.n === 5 && db.query<{ n: number }, []>("SELECT count(*) AS n FROM canaries").get()!.n >= 4);
    db.close();
  }

  // ---------------------------------------------------------------- 10
  section("10. Hash-chained event log audit");
  const logA = await admin("verify-log", "--db", join(hubA.data, "hub.sqlite"));
  const chain = JSON.parse(logA.out);
  say(`  Hub A log: ${chain.events} events, head ${chain.head}, ok ${chain.ok}`);
  check("Hub A's whole event log verifies", logA.code === 0 && chain.ok && chain.events === m.events);
  const tamperLog = async (name: string, sql: string[]) => {
    const copy = join(tmp, `tampered-log-${name}.sqlite`);
    const source = new Database(join(hubA.data, "hub.sqlite"));
    source.run(`VACUUM INTO '${copy}'`);
    source.close();
    const db = new Database(copy);
    for (const trigger of ["events_no_update", "events_no_delete", "events_no_replace"]) db.run(`DROP TRIGGER ${trigger}`);
    for (const statement of sql) db.run(statement);
    db.close();
    const result = await admin("verify-log", "--db", copy, "--checkpoint", `${chain.events}:${chain.head}`);
    const report = JSON.parse(result.out);
    say(`  tampered copy (${name}): exit ${result.code}, ${report.problem_count} problem(s), first: ${report.problems[0]}`);
    return result.code !== 0 && !report.ok;
  };
  check("a copy with one event's content altered is detected", await tamperLog("altered", [`UPDATE events SET after = replace(after, '"fooled":true', '"fooled":false') WHERE op = 'canary.outcome'`]));
  check("a copy with one event removed is detected", await tamperLog("removed", ["DELETE FROM events WHERE op = 'canary.outcome' AND after LIKE '%\"fooled\":true%'"]));
  check("a copy with two events swapped is detected", await tamperLog("reordered", ["UPDATE events SET seq = 9000000 WHERE seq = 40", "UPDATE events SET seq = 40 WHERE seq = 41", "UPDATE events SET seq = 41 WHERE seq = 9000000"]));
  check("a copy with its last events cut off is detected against the checkpoint", await tamperLog("truncated", [`DELETE FROM events WHERE seq > ${chain.events - 3}`]));

  // ---------------------------------------------------------------- 11
  section("11. Hub A exports a signed, content-addressed commons bundle");
  const exportRun = await admin("export", "--data", hubA.data, "--cause", "kyc-privacy-us-federal");
  const exported = JSON.parse(exportRun.out);
  say(`  manifest ${exported.manifestId} signed by ${exported.hub}`);
  say(`  counts ${JSON.stringify(exported.counts)}; files ${exported.files.join(", ")}`);
  check("export wrote 5 claims, 2 sources, 1 link, 10 receipts and 10 signed reviews", exportRun.code === 0 && JSON.stringify(exported.counts) === '{"claims":5,"sources":2,"links":1,"receipts":10,"reviews":10}');
  const served = await (await fetch(`${hubA.url}/v1/commons/manifest.json`)).text();
  check("Hub A serves the bundle it signed", served === readFileSync(join(hubA.data, "commons", "manifest.json"), "utf8") && JSON.parse(served).signer === hubA.id);
  // From here on the bundle is only a folder of files, copied away from Hub A.
  const bundle = join(tmp, "carried", "bundle");
  cpSync(join(hubA.data, "commons"), bundle, { recursive: true });
  cpSync(join(ROOT, "tools/verify-bundle.mjs"), join(tmp, "carried", "verify-bundle.mjs"));
  check("the bundle links to its sources and carries no copy of them", !existsSync(join(bundle, "snapshots")));
  const linked = await run([join(tmp, "carried", "verify-bundle.mjs"), bundle, "--hub", hubA.id], join(tmp, "carried"));
  check("without the source texts the verifier says that no quote was checked", linked.code === 0 && linked.out.includes("VERIFIED IN PART") && linked.out.includes("the quotes of 5 of 5 claims"));
  cpSync(sources, join(tmp, "carried", "sources"), { recursive: true });
  const bare = await run([join(tmp, "carried", "verify-bundle.mjs"), bundle, "--hub", hubA.id, "--texts", "sources"], join(tmp, "carried"));
  show(bare.out);
  check("the standalone verifier (no engine code, run from a folder holding only the bundle and the source texts) verifies it", bare.code === 0 && bare.out.includes("VERIFIED: ") && bare.out.includes("receipts re-run and agreeing: 10") && bare.out.includes("from different person ids: 5") && !bare.out.includes("WARNING"));
  show(readFileSync(join(bundle, "VIEW.md"), "utf8").split("\n").slice(9, 15).join("\n"), 230);

  section("11b. The operator suspends the lazy node's person while the hub runs");
  {
    const reason = "Acceptance check: a made-up case.";
    const suspend = (name: string) => admin("suspend", "--data", hubA.data, "--person", person(name), "--by", "p-90", "--ground", "dodging-checks", "--reason", reason);
    const done = JSON.parse((await suspend("lazy")).out);
    say(`  suspend ${person("lazy")} -> ${JSON.stringify(done.status)}, votes dropped ${done.votes_dropped}, claims reopened ${done.reopened.length}`);
    const lazy = new HubClient(hubA.url, hubA.id, keys.lazy!);
    const refused = await lazy.leaseNext();
    say(`  its next signed request -> HTTP ${refused.status} ${refused.body.error}: ${JSON.stringify((refused.body.why as { reason: string }).reason)}`);
    check("the running hub refuses the suspended person's key at once and says why", refused.status === 403 && refused.body.error === "suspended");
    const { decisions } = (await getSigned(`${hubA.url}/v1/decisions`)).body as { decisions: { object: string; after: string }[] };
    check("the decision and its reason are public", decisions.length === 1 && decisions[0]!.object === `person:${person("lazy")}` && decisions[0]!.after.includes(reason));
    check("no claim rested on that person, so none reopened", done.reopened.length === 0);
  }

  // ---------------------------------------------------------------- 12
  section("12. Hub A is stopped; Hub B imports from the files alone");
  hubA.child.kill("SIGTERM");
  await hubA.child.exited;
  let reachable = true;
  try {
    await fetch(`${hubA.url}/v1/hub`);
  } catch {
    reachable = false;
  }
  say(`  Hub A (pid ${hubA.child.pid}) exited; ${hubA.url} reachable: ${reachable}`);
  check("Hub A is not running", !reachable && hubA.child.exitCode !== null);
  const importRun = await admin("import", "--data", hubB.data, "--cause", "garden-guide", "--bundle", bundle, "--expect-hub", hubA.id, "--sources", sources);
  const imported = JSON.parse(importRun.out);
  say(`  import -> ok ${imported.ok}, imported ${imported.imported.length}, skipped ${imported.skipped.length}, links ${imported.links}, from hub ${imported.hub}`);
  check("Hub B verified the signature, every hash and every receipt, and imported 5 claims and 1 link", importRun.code === 0 && imported.ok && imported.imported.length === 5 && imported.skipped.length === 0 && imported.links === 1);
  const claimsB = (await getSigned(`${hubB.url}/v1/claims`)).body.claims as { id: string; status: string; origin_hub: string; cause: string }[];
  show(claimsB.map((claim) => JSON.stringify(claim)).join("\n"));
  check("the running Hub B now holds them as `imported`, attributed to Hub A, under its own (unrelated) cause",
    claimsB.length === 5 && claimsB.every((claim) => claim.status === "imported" && claim.origin_hub === hubA.id && claim.cause === "garden-guide"));
  check("the claim ids are the same on both hubs (content-addressed, cause-neutral)", JSON.stringify(claimsB.map((c) => c.id).sort()) === JSON.stringify([...imported.imported].sort()) &&
    JSON.stringify(claimsB.map((c) => c.id).sort()) === JSON.stringify(readFileSync(join(bundle, "claims.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).id).sort()));

  section("13. Tampered bundles offered to Hub B");
  const forge: Record<string, (dir: string) => void> = {
    "a claim's quote altered": (dir) => writeFileSync(join(dir, "claims.jsonl"), readFileSync(join(dir, "claims.jsonl"), "utf8").replace("date of birth", "date of death")),
    "a source's link changed": (dir) => writeFileSync(join(dir, "sources.jsonl"), readFileSync(join(dir, "sources.jsonl"), "utf8").replace("https://www.", "https://example.")),
    "claim altered, hashes fixed, manifest re-signed with another key": (dir) => {
      writeFileSync(join(dir, "claims.jsonl"), readFileSync(join(dir, "claims.jsonl"), "utf8").replace(/"proposition":"[^"]*"/, '"proposition":"Something the source never said."'));
      const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
      for (const file of manifest.body.files) file.sha256 = contentId(readFileSync(join(dir, file.path)));
      const forger = generateKeyPair();
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(seal(forger, MANIFEST, 1, { ...manifest.body, hub: forger.id })));
    },
    "manifest signature replaced": (dir) => {
      const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, sig: seal(generateKeyPair(), manifest.type, manifest.v, manifest.body).sig }));
    },
  };
  for (const [name, change] of Object.entries(forge)) {
    const dir = join(tmp, `forged-${Object.keys(forge).indexOf(name)}`);
    cpSync(bundle, dir, { recursive: true });
    change(dir);
    const attempt = await admin("import", "--data", hubB.data, "--cause", "garden-guide", "--bundle", dir, "--expect-hub", hubA.id);
    const report = JSON.parse(attempt.out);
    const tool = await run([join(tmp, "carried", "verify-bundle.mjs"), dir, "--hub", hubA.id], join(tmp, "carried"));
    say(`  ${name}: import exit ${attempt.code}, imported ${report.imported.length}; standalone verifier exit ${tool.code}`);
    say(`      ${report.problems[0]}`);
    check(`refused: ${name}`, attempt.code !== 0 && !report.ok && report.imported.length === 0 && tool.code !== 0);
  }
  const statusB = JSON.parse((await admin("status", "--data", hubB.data)).out);
  say(`  Hub B: claims ${JSON.stringify(statusB.claims)}; refusals logged ${statusB.metrics.ops["bundle.refuse"]}; log ok ${statusB.log.ok} (${statusB.log.events} events)`);
  check("Hub B still holds exactly the 5 good claims, logged all 4 refusals, and its own log verifies", statusB.claims.imported === 5 && Object.keys(statusB.claims).length === 1 && statusB.metrics.ops["bundle.refuse"] === 4 && statusB.log.ok);
  check("hubs never called each other: Hub B's only knowledge of Hub A is the bundle's signer", statusB.causes[0].sources.filter((s: any) => s.origin_hub === hubA.id).length === 2);

  section("14. Suspending someone whose reviews counted");
  {
    const honest = JSON.parse((await admin("suspend", "--data", hubA.data, "--person", person("honest-1"), "--by", "p-90", "--ground", "multiple-identities", "--reason", "Acceptance check: a made-up case.")).out);
    say(`  suspend ${person("honest-1")} -> votes dropped ${honest.votes_dropped}, claims reopened ${honest.reopened.length}`);
    const again = JSON.parse((await admin("export", "--data", hubA.data, "--cause", "kyc-privacy-us-federal", "--out", join(tmp, "after"))).out);
    say(`  export afterwards -> ${JSON.stringify(again.counts)}`);
    check("every claim that needed their work or review reopened and is out of the next bundle", honest.reopened.length > 0 && again.counts.claims === 5 - honest.reopened.length);
  }
} catch (error) {
  failures++;
  say(`  FAIL  stopped early: ${(error as Error).stack ?? error}`);
} finally {
  for (const child of started) child.kill("SIGTERM");
  await Promise.all(started.map((child) => child.exited));
  rmSync(tmp, { recursive: true, force: true });
}
say(failures === 0 ? `\nDECENTRALIZED BUILD ACCEPTED: ${checks} checks passed, 0 failed` : `\nNOT ACCEPTED: ${failures} of ${checks} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
