// Two attacks by people who know the code: telling a seeded review from a real
// one before reading it, and getting a partner's claims to review by asking first.
import { expect, test } from "bun:test";
import { REVIEW_TYPE } from "../src/checks/index.ts";
import { type Leased, ops, random, REVIEW_WAIT, team, type TestNode, type World } from "./helpers.ts";

const PEOPLE = { "p-1": ["ann"], "p-2": ["ben"], "p-3": ["cat"], "p-4": ["dan"], "p-5": ["eve"] } satisfies Record<string, string[]>;
type Name = "ann" | "ben" | "cat" | "dan" | "eve";
const swarm = () => team<Name>(PEOPLE as Record<string, Name[]>, undefined, random());
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const time = (uid: string) => [...uid.slice(0, 10)].reduce((n, c) => n * 32 + ALPHABET.indexOf(c), 0);
const isReal = (w: World, leased: Leased) =>
  w.engine.store.db.query<{ kind: string }, [string]>("SELECT kind FROM review_tasks WHERE task_uid = ?").get(leased.task.uid)!.kind === "claim";

/** Ann does one task honestly, passing any seeded review she must answer first. Returns false when there is no work left. */
function annWorks(ann: TestNode): boolean {
  for (;;) {
    const step = ann.step();
    if (!step) return false;
    if (step.kind === "work") return true;
  }
}

test("a review's ids do not tell a seeded claim from a real one", () => {
  const near = { seeded: 0, real: 0 };
  const seen = { seeded: 0, real: 0 };
  for (let round = 0; round < 20; round++) {
    const w = swarm();
    for (let i = 0; i < 6 && annWorks(w.nodes.ann); i++) {
      w.now += 20;
      for (const node of [w.nodes.ben, w.nodes.cat, w.nodes.dan, w.nodes.eve]) {
        const step = node.step([REVIEW_TYPE]);
        if (!step) continue;
        const kind = isReal(w, step.leased) ? "real" : "seeded";
        seen[kind]++;
        // The tell: a seeded task used to be made in the request that handed it out.
        if (Math.abs(time(step.leased.lease.uid) - time(step.leased.task.uid)) <= 5) near[kind]++;
      }
    }
    w.close();
  }
  expect(seen.seeded).toBeGreaterThan(20);
  expect(seen.real).toBeGreaterThan(20);
  expect(near).toEqual({ seeded: 0, real: 0 });
});

test("which review is seeded does not follow a fixed count", () => {
  const gaps = new Set<number>();
  for (let round = 0; round < 60; round++) {
    const w = swarm();
    const count = new Map<string, number>();
    while (annWorks(w.nodes.ann)) {
      w.now += REVIEW_WAIT * 5;
      for (const name of ["ben", "cat"] as const) {
        for (let step = w.nodes[name].step([REVIEW_TYPE]); step; step = w.nodes[name].step([REVIEW_TYPE])) {
          if (isReal(w, step.leased)) count.set(name, (count.get(name) ?? 0) + 1);
          else {
            if (count.has(name)) gaps.add(count.get(name)!);
            count.set(name, 0);
          }
        }
      }
    }
    w.close();
  }
  expect(gaps.size).toBeGreaterThan(1);
});

test("asking first does not get two partners the reviews of a friend's claims", () => {
  let partners = 0;
  let seats = 0;
  for (let round = 0; round < 40; round++) {
    const w = swarm();
    const before = () => ops(w, "review.record").length;
    if (!annWorks(w.nodes.ann)) throw new Error("no work");
    // Many tries each: a run of seeded reviews can use up a few. The partners ask again and again before anybody else does.
    for (let i = 0; i < 20; i++) for (const node of [w.nodes.ben, w.nodes.cat]) node.step([REVIEW_TYPE]);
    partners += before();
    for (let i = 0; i < 20; i++) for (const node of [w.nodes.dan, w.nodes.eve]) node.step([REVIEW_TYPE]);
    for (let i = 0; i < 20; i++) for (const node of [w.nodes.ben, w.nodes.cat]) node.step([REVIEW_TYPE]);
    seats += before();
    w.close();
  }
  expect(seats).toBe(80); // nobody had to wait out an absent person
  // By chance the partners get about half. Before the fix they got every one.
  expect(partners / seats).toBeLessThan(0.7);
});

test("a review waits for the person drawn for it, then opens to the next", () => {
  const w = swarm();
  annWorks(w.nodes.ann);
  const others = [w.nodes.ben, w.nodes.cat, w.nodes.dan, w.nodes.eve];
  const real = (node: TestNode) => {
    for (;;) {
      const step = node.step([REVIEW_TYPE]);
      if (!step || isReal(w, step.leased)) return step;
    }
  };
  const ben = real(others[0]!);
  const cat = real(others[1]!);
  // With everyone else silent, both reviews still get done once the wait has passed for each absent person.
  w.now += REVIEW_WAIT * others.length;
  const late = [ben ?? real(others[0]!), cat ?? real(others[1]!)];
  expect(late.every((step) => step !== null)).toBe(true);
  w.close();
});
