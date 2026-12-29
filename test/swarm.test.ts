// Nobody touches the hub after setup: the swarm makes its tests, lets people earn
// a say, and asks and answers its own questions, with bad nodes among them.
import { expect, test } from "bun:test";
import { runSwarm } from "./swarm-sim.ts";

const base = { questions: 7, planted: 4, error: 0, goal: 20, rounds: 260 };

test("five people who know the answers earn a say from a cold start, and then ask and answer new questions until the goal is reached", () => {
  const { adopted, answered, wrong, passed, ended } = runSwarm({ ...base, people: Array(5).fill("honest") });
  expect(passed.length).toBeGreaterThan(0);
  // Far more than it started with, and no more once it is done.
  expect(answered).toBeGreaterThanOrEqual(13);
  expect(adopted.length).toBeLessThan(35); // of the 53 there are to ask
  expect(ended).toBeGreaterThanOrEqual(20);
  expect(wrong).toBe(0);
});

test("careless nodes never earn a say, and one patient cheat among eight gets no junk question adopted", () => {
  const { adopted, passed, wrong } = runSwarm({ ...base, rounds: 120, people: ["careless", "careless", "junk", ...Array(5).fill("honest")] });
  expect(passed).not.toContain("p-1");
  expect(passed).not.toContain("p-2");
  expect(adopted.filter((row) => row.junk || ["p-1", "p-2"].includes(row.person))).toEqual([]);
  expect(wrong).toBe(0);
});
