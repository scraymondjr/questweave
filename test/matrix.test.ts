// The M1 matrix with few repetitions; `bun run matrix:m1` runs the full counts.
import { describe, test } from "bun:test";
import { CONDITIONS, type Condition } from "../scripts/cluster.ts";
import { SCENARIOS } from "../scripts/scenarios.ts";

for (const condition of Object.keys(CONDITIONS) as Condition[]) {
  describe(CONDITIONS[condition], () => {
    for (const { title, rounds, run } of Object.values(SCENARIOS)) {
      test(
        title,
        async () => {
          const outcome = await run(condition, rounds.quick);
          if (typeof outcome === "string") console.log(`  n/a: ${title}: ${outcome}`);
        },
        20_000,
      );
    }
  });
}
