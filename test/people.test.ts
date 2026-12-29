// Who counts as someone else: the allow-list ties keys to people, and everything
// about independence is decided by person. The first tests replay attacks that
// worked before people existed in the engine.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/api/index.ts";
import { readAllowList } from "../src/app/allow-list.ts";
import { generateKeyPair } from "../src/protocol/index.ts";
import { drain, ops, team, world, type World } from "./helpers.ts";

const ROOT = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "people-"));
afterAll(() => rmSync(tmp, { recursive: true }));
let files = 0;
const file = (text: string) => {
  const path = join(tmp, `list-${files++}.json`);
  writeFileSync(path, text);
  return path;
};
const statuses = (w: World) => Object.fromEntries(w.engine.evidence.claims(w.causeId).map((claim) => [claim.class, claim.status]));

test("ATTACK: one person with three keys cannot get a claim that needs review verified", () => {
  const w = team({ "p-1": ["k1", "k2", "k3"] });
  drain(Object.values(w.nodes));
  // The class D claim is settled by code. The class S claim waits for two other people.
  expect(statuses(w)).toEqual({ S: "checked", D: "verified" });
  expect(w.engine.store.db.query("SELECT 1 FROM reviews").all()).toEqual([]);
  expect(w.engine.store.db.query("SELECT 1 FROM tasks WHERE type = 'review' AND state = 'open'").all()).toHaveLength(2);
});

test("a second key of someone who already reviewed a claim is not offered it again; other people are", () => {
  const w = team({ "p-1": ["worker"], "p-2": ["r1", "r2"], "p-3": ["r3"] });
  const { worker, r1, r2, r3 } = w.nodes;
  worker.step(["note_fact"]);
  drain([r1, r2], ["review"]);
  expect(statuses(w)).toEqual({ S: "checked" });
  expect(ops(w, "review.record").map((event) => event.actor)).toHaveLength(1);
  drain([r3], ["review"]);
  expect(statuses(w)).toEqual({ S: "verified" });
});

test("a second key does not get round a seeded claim, nor an unhelpful score", () => {
  const w = team({ "p-1": ["worker"], "p-2": ["k1", "k2", "k3"] });
  const { worker, k1, k2, k3 } = w.nodes;
  worker.step(["note_fact"]);
  const seeded = k1.lease(["review"])!;
  expect(seeded.review!.claim.terms).toEqual(["submarine"]);
  expect(k2.lease(["review"])).toBeNull(); // no real review while the seeded one is out
  w.now += 1_000;
  expect(k2.lease(["review"])!.review!.claim.terms).toEqual(["submarine"]); // lapsing it earned a fresh one
  expect(w.engine.checks.trust("p-2")).toEqual(w.engine.checks.trust(w.engine.store.personOf(k3.id)));
});

test("a seeded claim is offered to the person it was made for and to nobody else", () => {
  const w = team({ "p-1": ["worker"], "p-2": ["slow"], "p-3": ["other"] });
  w.nodes.worker.step(["note_fact"]);
  const mine = w.nodes.slow.lease(["review"])!;
  w.now += 1_000; // it lapses and goes back to the queue
  const theirs = w.nodes.other.lease(["review"])!;
  expect(theirs.task.uid).not.toBe(mine.task.uid);
});

test("a key stays with its person: a list that moves it is refused, and one taken off the list stops working", () => {
  const w = team({ "p-1": ["a"], "p-2": ["b"] });
  const { a, b } = w.nodes;
  expect(() => w.engine.store.bindPerson(a.id, "p-2")).toThrow("already belongs to person p-1");
  w.hub = new Hub({ ...w.engine, key: w.key, allow: new Map([[a.id, "p-1"]]), rules: w.hub.rules() });
  expect(a.call("lease/next").status).toBe(200);
  expect(b.call("lease/next")).toMatchObject({ status: 403, body: { error: "not_enrolled" } });
});

test("open registration, for development, counts each key as its own person and says so", () => {
  const w = world();
  const node = w.node();
  node.register();
  expect(w.engine.store.personOf(node.id)).toBe(node.id);
  expect(w.hub.info().body.registration).toBe("open-development");
  expect(team({ "p-1": ["a"] }).hub.info().body.registration).toBe("allow-list");
});

const key = () => generateKeyPair().id;
const BAD_LISTS: [string, () => string, string][] = [
  ["a mistyped path", () => join(tmp, "no-such-file.json"), "cannot be read"],
  ["a folder", () => tmp, "cannot be read"],
  ["an empty file", () => file(""), "is not JSON"],
  ["broken JSON", () => file('{"p-1": ['), "is not JSON"],
  ["the old list of keys", () => file(JSON.stringify([key()])), "from person to keys"],
  ["null", () => file("null"), "from person to keys"],
  ["nobody in it", () => file("{}"), "names nobody"],
  ["a person with no keys", () => file('{"p-1": []}'), "has no list of keys"],
  ["a key that is not a key", () => file('{"p-1": ["ed25519:short"]}'), "not a key id"],
  ["a name in place of an id", () => file(JSON.stringify({ "alex-doe": [key()] })), "never a name"],
  ["one key under two people", () => { const k = key(); return file(JSON.stringify({ "p-1": [k], "p-2": [k] })); }, "listed twice"],
];

test("ATTACK: an allow-list that is mistyped, unreadable, malformed or empty is an error, never an open door", () => {
  for (const [name, path, why] of BAD_LISTS) expect(() => readAllowList(path()), name).toThrow(why);
  const [k1, k2, k3] = [key(), key(), key()];
  expect([...readAllowList(file(JSON.stringify({ "p-1": [k1, k2], "p-20": [k3] })))]).toEqual([[k1, "p-1"], [k2, "p-1"], [k3, "p-20"]]);
});

test("the hub process does not start on a bad allow-list or on none, and shouts when registration is open", async () => {
  const start = async (...flags: string[]) => {
    const child = Bun.spawn([process.execPath, join(ROOT, "src/app/hub-main.ts"), "--data", join(tmp, `hub-${files++}`), "--cause", "fixture", ...flags], { stdout: "pipe", stderr: "pipe" });
    const first = await child.stdout.getReader().read();
    child.kill("SIGTERM");
    return { out: new TextDecoder().decode(first.value), err: await new Response(child.stderr).text(), code: await child.exited };
  };
  for (const flags of [["--allow", join(tmp, "typo.json")], ["--allow", file("{}")], ["--allow"], [], ["--allow", file("{}"), "--dev-open-registration"]]) {
    expect(await start(...flags)).toMatchObject({ out: "", code: 2 });
  }
  const listed = await start("--allow", file(JSON.stringify({ "p-1": [key(), key()], "p-2": [key()] })));
  expect(JSON.parse(listed.out)).toMatchObject({ ready: true, enrolled: { people: 2, keys: 3 }, planted_claims: expect.stringContaining("NONE LOADED") });
  expect(listed.err).toContain("No reading claim will be settled");
  const open = await start("--dev-open-registration");
  expect(JSON.parse(open.out)).toMatchObject({ enrolled: "any", independence: expect.stringContaining("NOT GUARANTEED") });
  expect(open.err).toContain("INDEPENDENCE IS NOT GUARANTEED");
  // Planted readings: a good file is loaded, and a malformed one stops the hub.
  const garden = readFileSync(join(import.meta.dir, "fixtures/garden.planted.json"), "utf8");
  const [good, bad] = [file(garden), file(garden.replace("planted-claims-v1", "planted-claims-v9"))];
  for (const path of [good, bad]) chmodSync(path, 0o600);
  expect(JSON.parse((await start("--dev-open-registration", "--planted", good)).out).planted_claims).toBe("8 loaded, 8 not yet used");
  expect(await start("--dev-open-registration", "--planted", bad)).toMatchObject({ out: "", code: 2, err: expect.stringContaining("only planted-claims-v1") });
}, 180_000); // starts nine processes, each of which can take many seconds on a busy machine
