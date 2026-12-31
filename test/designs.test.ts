// Designs: only people who earned level 4 propose, attack and weigh; two who agree
// settle an attack; one that works breaks a design, and one that held stands.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNSETTLED_MS } from "../src/allocation/index.ts";
import { Board, QUIET_MS } from "../src/app/board.ts";
import { questsOf } from "../src/app/quests.ts";
import { QUEST_LINES } from "../src/app/plugins.ts";
import { attackFrom, attackRequest, designFrom, designRequest, weighingFrom, weighRequest } from "../src/node/model-task.ts";
import { type Answered, ATTACK_TASK, type Design, DESIGN_TASK, designProblem, EXAM_LENGTH, objectId, CLAIM, tierOf, TRUST_OP, type TrustInput, WEIGH_TASK } from "../src/protocol/index.ts";
import { site } from "../src/site/index.ts";
import { Store } from "../src/store/index.ts";
import { type Leased, ops, team, type TestNode, type World } from "./helpers.ts";

const DAY = 86_400_000;
const known = (right: number, wrong = 0): TrustInput[] => Array.from({ length: right + wrong }, (_, i) => ({ area: "review", kind: "canary", good: i >= wrong, ref: `t-${i}`, expected: i % 2 ? "accept" : "refuse" }));
const answers = (accepted: number, refused = 0, days = 3): Answered[] => Array.from({ length: accepted + refused }, (_, i) => ({ accepted: i < accepted, at: (i % days) * DAY }));

test("each level needs the one below it, and level 4 good answers on several days", () => {
  expect(tierOf([], answers(50))).toBe(1);
  expect(tierOf(known(4), answers(50))).toBe(2);
  expect(tierOf(known(EXAM_LENGTH), answers(9))).toBe(3);
  expect(tierOf(known(EXAM_LENGTH), answers(10))).toBe(4);
  expect(tierOf(known(EXAM_LENGTH), answers(10, 3))).toBe(3); // too many refused
  expect(tierOf(known(EXAM_LENGTH), answers(30, 0, 2))).toBe(3); // too few days
  // One failed test now: everything is lost at once, whatever came before.
  expect(tierOf([...known(EXAM_LENGTH), { area: "review", kind: "canary", good: false, ref: "x", expected: "refuse" }], answers(50))).toBe(1);
});

const plan = questsOf(QUEST_LINES.kyc!).find((quest) => quest.key === "kyc-worldwide")!;
const NAMES = ["ann", "ben", "cat", "dan", "new"] as const;
type Name = (typeof NAMES)[number];
type Swarm = World & { nodes: Record<Name, TestNode>; claims: string[] };

/** Four trusted people and a newcomer, and ten checked answers from each. */
function swarm(): Swarm {
  const w = team<Name>({ "p-1": ["ann"], "p-2": ["ben"], "p-3": ["cat"], "p-4": ["dan"], "p-5": ["new"] }, plan.plugin) as Swarm;
  const snapshot = w.engine.evidence.sources(w.causeId)[0]!.snapshot;
  const answer = (node: TestNode, i: number, at: number) => {
    const body = { snapshot, quote: "x", start: 0, end: 1, proposition: `Result ${i} of ${node.name}`, evidence_type: "official_text", class: "S" as const, normalizer: "text-v1", reading: { question: `Question ${i}?`, quotes: [{ quote: "x", start: 0, end: 1 }], leaves_open: "nothing found" } };
    const uid = objectId(CLAIM, 1, body);
    w.engine.store.insert("INSERT INTO claims (uid, cause_id, body, snapshot, class, status, node_id, created_at) VALUES (?, ?, ?, ?, 'S', 'verified', ?, ?)", uid, w.causeId, JSON.stringify(body), snapshot, node.id, at);
    return uid;
  };
  w.claims = [];
  w.engine.store.write((now) => {
    for (const [n, name] of (["ann", "ben", "cat", "dan"] as const).entries()) {
      for (const input of known(EXAM_LENGTH)) w.engine.store.log(now, w.causeId, "engine", TRUST_OP, `person:p-${n + 1}`, null, { ...input });
      for (let i = 0; i < 10; i++) w.claims.push(answer(w.nodes[name], i, now - (i % 3) * DAY));
    }
  });
  return w;
}
const design = (w: Swarm, title: string, more: Partial<Design> = {}): Design => ({ title, how: "A.", stops: "B.", holds: "C.", weak: "D.", rests_on: [w.claims[0]!], ...more });
const hand = (node: TestNode, leased: Leased, given: object) => node.call("result", { lease: leased.lease.uid, payload: given, model: "scripted", model_version: "1" }).body as Record<string, { ok: boolean; problem?: string }>;
const YES = { follows: "yes", reaches_aim: "yes", worse: "yes", tried: "yes", holds: "yes" };
/** Everyone attacks and weighs what they are given until nothing is left. `works` says whether an attack does. */
function fight(w: Swarm, works: (kind: string) => boolean, agreed = YES): number {
  let done = 0;
  for (let quiet = 0; quiet < 4; ) {
    for (const name of ["ann", "ben", "cat", "dan"] as const) {
      const node = w.nodes[name];
      const leased = node.lease([ATTACK_TASK, WEIGH_TASK]);
      quiet = leased ? 0 : quiet + 1;
      if (!leased) continue;
      done++;
      const yes = leased.task.type === ATTACK_TASK && works((leased.task.spec.params!.kind as { key: string }).key);
      const reply = hand(node, leased, leased.task.type === WEIGH_TASK ? { answers: agreed } : { attack: { works: yes ? "yes" : "no", steps: "Tried it.", effect: yes ? "It broke." : "" } });
      expect(reply[leased.task.type]).toBeDefined();
    }
  }
  return done;
}
const states = (w: Swarm) => w.engine.designs.list(w.causeId).map((row) => row.state);

test("a newcomer is given nothing about designs; a trusted person proposes, others try every attack in vain, and it stands", () => {
  const w = swarm();
  expect(w.nodes.new.lease([DESIGN_TASK, ATTACK_TASK, WEIGH_TASK])).toBeNull();
  expect(w.nodes.ann.register().body.tier).toBe(4);
  expect(w.nodes.new.register().body.tier).toBe(1);
  const task = w.nodes.ann.lease([DESIGN_TASK])!;
  expect((task.task.spec.params!.answers as unknown[]).length).toBe(40);
  expect(hand(w.nodes.ann, task, { design: design(w, "One") }).design).toEqual({ ok: true });
  // One at a time, and never against oneself, nor a say about attacks on it.
  expect(w.nodes.ann.lease([DESIGN_TASK])).toBeNull();
  expect(w.nodes.ann.lease([ATTACK_TASK])).toBeNull();
  const attack = w.nodes.ben.lease([ATTACK_TASK])!;
  expect(JSON.stringify(attack.task.spec)).not.toContain("p-1");
  expect(JSON.stringify(attack.task.spec)).not.toContain(w.nodes.ann.id);
  hand(w.nodes.ben, attack, { attack: { works: "no", steps: "Tried it.", effect: "" } });
  expect(states(w)).toEqual(["open"]);
  expect(fight(w, () => false)).toBe(35); // three others, four kinds each, and two referees for all twelve
  expect(states(w)).toEqual(["standing"]);
  // With nothing new to go by, the same person is not asked again.
  expect(w.nodes.ann.lease([DESIGN_TASK])).toBeNull();
  expect(w.engine.store.verifyChain().ok).toBe(true);
  w.close();
});

test("an attack that two agree on breaks a design, one they refuse does not, and a broken one can be repaired", () => {
  const w = swarm();
  hand(w.nodes.ann, w.nodes.ann.lease([DESIGN_TASK])!, { design: design(w, "One") });
  fight(w, (kind) => kind === "launder");
  expect(states(w)).toEqual(["broken"]);
  const next = w.nodes.ben.lease([DESIGN_TASK])!;
  const shown = (next.task.spec.params!.designs as { id: string; state: string; broken_by: unknown[] }[])[0]!;
  expect(shown).toMatchObject({ state: "broken", broken_by: [{ works: "yes", effect: "It broke." }] });
  expect(hand(w.nodes.ben, next, { design: design(w, "Two", { revises: shown.id }) }).design).toEqual({ ok: true });
  fight(w, () => true, { ...YES, worse: "no" });
  expect(states(w)).toEqual(["broken", "standing"]);
  // An answer it rests on that is only being reviewed again leaves it standing.
  w.engine.evidence.setStatus(w.causeId, w.claims[0]!, "checked", "p-9", {});
  expect(states(w)).toEqual(["broken", "standing"]);
  // If the answer falls, so does the design.
  w.engine.evidence.setStatus(w.causeId, w.claims[0]!, "rejected", "p-9", {});
  w.nodes.cat.lease([ATTACK_TASK]);
  expect(states(w)).toEqual(["broken", "broken"]);
  w.close();
});

test("an attacker may decline", () => {
  const w = swarm();
  hand(w.nodes.ann, w.nodes.ann.lease([DESIGN_TASK])!, { design: design(w, "One") });
  // One who declines has not tried, and it says nothing for the design.
  hand(w.nodes.dan, w.nodes.dan.lease([ATTACK_TASK])!, { attack: { works: "cannot_tell", steps: "I would rather not.", effect: "" } });
  expect(w.engine.designs.attacks(w.engine.designs.list(w.causeId)[0]!.id).map((attack) => attack.state)).toEqual(["void"]);
  w.close();
});

test("a failed attack counts for a design only if two others find it an honest try", () => {
  const w = swarm();
  hand(w.nodes.ann, w.nodes.ann.lease([DESIGN_TASK])!, { design: design(w, "One") });
  fight(w, () => false, { ...YES, tried: "no" });
  const [row] = w.engine.designs.list(w.causeId);
  expect(new Set(w.engine.designs.attacks(row!.id).map((attack) => attack.state))).toEqual(new Set(["void"]));
  expect(row!.state).toBe("open");
  w.close();
});

test("an attack that nobody settles counts for nothing, and another person tries that kind", () => {
  const w = swarm();
  hand(w.nodes.ann, w.nodes.ann.lease([DESIGN_TASK])!, { design: design(w, "One") });
  hand(w.nodes.ben, w.nodes.ben.lease([ATTACK_TASK])!, { attack: { works: "yes", steps: "This.", effect: "That." } });
  expect(w.nodes.ann.lease([WEIGH_TASK])).toBeNull();
  hand(w.nodes.cat, w.nodes.cat.lease([WEIGH_TASK])!, { answers: YES });
  const [row] = w.engine.designs.list(w.causeId);
  const [first] = w.engine.designs.attacks(row!.id);
  expect(first!.state).toBe("pending");
  w.now += UNSETTLED_MS;
  expect(w.engine.designs.attacks(row!.id)[0]!.state).toBe("void");
  expect(w.nodes.dan.lease([WEIGH_TASK])).toBeNull();
  fight(w, () => false);
  const tried = w.engine.designs.attacks(row!.id).filter((attack) => attack.kind === first!.kind);
  expect(tried.map((attack) => attack.state)).toEqual(["void", "held", "held"]);
  expect(states(w)).toEqual(["standing"]);
  w.close();
});

test("a level lost after the task was given counts, and nothing a suspended person did does", () => {
  const w = swarm();
  const leased = w.nodes.ann.lease([DESIGN_TASK])!;
  w.engine.store.write((now) => w.engine.store.log(now, w.causeId, "engine", TRUST_OP, "person:p-1", null, { area: "review", kind: "canary", good: false, ref: "x", expected: "refuse" }));
  expect(hand(w.nodes.ann, leased, { design: design(w, "One") }).design).toEqual({ ok: false, problem: "you may not do this now" });
  hand(w.nodes.ben, w.nodes.ben.lease([DESIGN_TASK])!, { design: design(w, "Two") });
  hand(w.nodes.cat, w.nodes.cat.lease([DESIGN_TASK])!, { design: design(w, "Three", { rests_on: [w.claims[11]!] }) });
  fight(w, () => false);
  const before = states(w);
  w.engine.standing.suspend({ person: "p-3", by: "p-9", ground: "forged-records", reason: "Made up." });
  expect(before).toHaveLength(2);
  const left = w.engine.designs.list(w.causeId);
  expect(left.map((row) => row.body.title)).toEqual(["Two"]);
  expect(w.engine.designs.attacks(left[0]!.id).every((attack) => attack.person !== "p-3")).toBe(true);
  expect(left[0]!.state).toBe("open");
  w.close();
});

test("asking again while at work uses up no chance to design", () => {
  const w = swarm();
  w.nodes.ann.lease(["reading"]);
  for (let i = 0; i < 3; i++) w.nodes.ann.lease([DESIGN_TASK]);
  expect(w.engine.store.db.query("SELECT count(*) AS n FROM tasks WHERE type = ?").get(DESIGN_TASK)).toEqual({ n: 0 });
  w.engine.queue.revokeLeases("p-1", "test");
  expect(w.nodes.ann.lease([DESIGN_TASK])).not.toBeNull();
  w.close();
});

test("what a model says becomes a design, an attack and a weighing, or is refused with a reason", () => {
  const w = swarm();
  const { spec } = w.nodes.ann.lease([DESIGN_TASK])!.task;
  const said = { title: " One ", how: "A.", stops: "B.", holds: "C.", weak: "D.", rests_on: [2, 2], repairs: null };
  const made = designFrom(said, spec);
  expect(made).toMatchObject({ ok: true, value: { title: "One", rests_on: [w.claims[1]!] } });
  expect(designFrom({ ...said, rests_on: [99] }, spec)).toMatchObject({ ok: false });
  expect(designFrom({ ...said, repairs: 1 }, spec)).toMatchObject({ ok: false });
  expect(designFrom({ ...said, how: "x".repeat(3_000) }, spec)).toMatchObject({ ok: false });
  const offer = spec.params as never;
  for (const [bad, why] of [[{ rests_on: ["sha256:none"] }, "not one of the answers"], [{ revises: "x" }, "broken design"], [{ title: "Two\nlines" }, "one line"], [{ extra: 1 }, "not known"]] as const) expect(designProblem({ ...design(w, "One"), ...bad }, offer)).toContain(why);
  expect(JSON.stringify(designRequest(spec))).toContain("Result 0 of ann");
  expect(attackFrom({ works: "no", steps: " Tried. ", effect: "" })).toEqual({ ok: true, value: { works: "no", steps: "Tried.", effect: "" } });
  expect(attackFrom({ works: "yes", steps: "This.", effect: "" })).toMatchObject({ ok: false });
  
  const shown = { params: { goal: "g", design: {}, answers: [], kind: { name: "Unmask", aim: "Find out." }, attack: { works: "yes", steps: "s", effect: "e" }, questions: [{ key: "follows", question: "Do they?" }] }, instruction: "x" } as never;
  expect(weighingFrom({ answers: {} }, shown)).toMatchObject({ ok: false });
  expect(JSON.stringify(attackRequest(shown))).toContain("Unmask");
  expect(JSON.stringify(weighRequest(shown))).toContain("Do they?");
  w.close();
});

test("designs are ranked by how they held up, shown as text, and the goal is asked about only once enough stand", async () => {
  const w = swarm();
  const board = new Board(w.engine, [plan], w.key, join(tmpdir(), "no-commons"));
  await board.refresh();
  expect(board.view()[0]).toMatchObject({ state: "live", asked: 11, designs: [] });
  // Quiet for a week with every first question settled: without its designs it is not done.
  w.engine.direction.firstSettled = () => true;
  w.engine.store.db.run("UPDATE tasks SET state = 'cancelled' WHERE for_person IS NULL");
  w.now += QUIET_MS;
  expect(board.view()[0]!.state).toBe("live");
  hand(w.nodes.ann, w.nodes.ann.lease([DESIGN_TASK])!, { design: design(w, "Weak") });
  fight(w, (kind) => kind === "unmask");
  for (const [name, title] of [["ann", "<b>One</b>"], ["ben", "Two"], ["cat", "Three"]] as const) {
    expect(w.engine.designs.enough(w.causeId)).toBe(false);
    hand(w.nodes[name], w.nodes[name].lease([DESIGN_TASK])!, { design: design(w, title) });
    if (name === "ann") {
      // Still under attack: behind any that stands, before any that broke.
      expect(board.view()[0]!.designs!.map((d) => [d.number, d.state])).toEqual([[2, "open"], [1, "broken"]]);
    }
    fight(w, () => false);
  }
  expect(w.engine.designs.enough(w.causeId)).toBe(true);
  // One whose answer is being reviewed again does not count until that is settled.
  w.engine.evidence.setStatus(w.causeId, w.claims[0]!, "checked", "p-9", {});
  expect(w.engine.designs.enough(w.causeId)).toBe(false);
  w.engine.evidence.setStatus(w.causeId, w.claims[0]!, "verified", "p-9", {});
  expect(board.view()[0]!.designs!.map((d) => [d.number, d.state, d.survived])).toEqual([[2, "standing", 4], [3, "standing", 4], [4, "standing", 4], [1, "broken", 0]].map(([n, s, k]) => [n, s, s === "broken" ? expect.any(Number) : k]) as never);
  const page = site({ lines: [{ name: plan.line, goal: "g" }], quests: board.view(), trustPicture: "<style></style>" } as never, "/quests/kyc-worldwide")!.body;
  for (const text of ["Rank 1, design 2", "Out, design 1", "Users are exposed", "Standing"]) expect(page).toContain(text);
  expect(page).not.toContain("<b>One</b>");
  expect(page).not.toContain("p-1");
  w.close();
});

test("a running Quest takes a new goal and logs it, but not new questions", () => {
  const w = swarm();
  const { config } = plan.plugin!;
  const [findings] = config.deliverables;
  const changed = { ...config, deliverables: [{ ...findings!, doneCondition: "Done when it rains" }] };
  expect(() => w.engine.charter.load(changed)).toThrow("different charter");
  expect(w.engine.charter.load(changed, true).causeId).toBe(w.causeId);
  expect(w.engine.charter.config(w.causeId)!.deliverables[0]!.doneCondition).toBe("Done when it rains");
  expect(ops(w, "charter.amend")).toHaveLength(1);
  expect(() => w.engine.charter.load({ ...changed, templates: config.templates!.slice(1) }, true)).toThrow("different charter");
  w.close();
});

test("a database of the version before gets the new tables and keeps its log", () => {
  const dir = mkdtempSync(join(tmpdir(), "migrate-"));
  const path = join(dir, "hub.sqlite");
  new Store(path).close();
  const old = new Database(path);
  for (const table of ["weighings", "attacks", "designs"]) old.run(`DROP TABLE ${table}`);
  old.run("PRAGMA user_version = 6");
  old.close();
  const store = new Store(path);
  expect(store.db.query("SELECT count(*) AS n FROM designs").get()).toEqual({ n: 0 });
  expect(store.events().map((event) => event.op)).toContain("log.migrate");
  expect(store.verifyChain().ok).toBe(true);
  store.close();
  new Store(path).close();
  rmSync(dir, { recursive: true });
});
