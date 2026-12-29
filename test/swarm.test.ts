// Nobody touches the hub after setup: the swarm makes its tests, lets people earn
// a say, and asks and answers its own questions, with bad nodes among them.
import { expect, test } from "bun:test";
import { runSwarm } from "./swarm-sim.ts";

const base = { questions: 7, planted: 4, error: 0, max: 9, rounds: 120 };

test("five people who know the answers earn a say from a cold start, and then ask and answer new questions", () => {
  const { adopted, answered, wrong, passed } = runSwarm({ ...base, people: Array(5).fill("honest") });
  expect(passed.length).toBeGreaterThan(0);
  expect(adopted.length).toBeGreaterThan(0);
  expect(answered).toBeGreaterThan(0);
  expect(wrong).toBe(0);
});

test("careless nodes never earn a say, and one patient cheat among eight gets no junk question adopted", () => {
  const { adopted, passed, wrong } = runSwarm({ ...base, people: ["careless", "careless", "junk", ...Array(5).fill("honest")] });
  expect(passed).not.toContain("p-1");
  expect(passed).not.toContain("p-2");
  expect(adopted.filter((row) => row.junk || ["p-1", "p-2"].includes(row.person))).toEqual([]);
  expect(wrong).toBe(0);
});
