// Checks a private file of planted readings and prints it for a person to read:
//   bun run check:planted --cause <name> --file <path>
// Nothing is changed or sent. Exits 1 if the file is malformed, or could not
// be used by a hub yet, for example because no person has confirmed its claims.
import { join } from "node:path";
import { flags, need } from "../src/app/args.ts";
import { ROOT } from "../src/app/engine.ts";
import { readPlanted, unusable } from "../src/app/planted.ts";
import { plugin } from "../src/app/plugins.ts";
import { readManifest, verifySnapshot } from "../src/evidence/index.ts";

const args = flags(process.argv.slice(2));
const { config, snapshots } = plugin(need(args, "cause"));
const dir = join(ROOT, snapshots);
const { snapshots: records } = readManifest(dir);
const text = (key: string) => {
  const record = records.find((r) => r.key === key && !r.not_safe_to_quote);
  return record ? verifySnapshot(dir, record).text : null;
};
try {
  const set = readPlanted(need(args, "file"), { config, text });
  for (const entry of set.entries) {
    console.log(`\n${entry.id}  [${entry.status}]  right answer: ${entry.expected.toUpperCase()}${entry.fault ? `  (${entry.fault})` : ""}`);
    console.log(`  Question: ${entry.question}\n  Reading:  ${entry.reading}`);
    for (const quote of entry.quotes) console.log(`  Quote:    "${quote.replace(/\s+/g, " ")}"`);
    console.log(`  Open:     ${entry.leaves_open}`);
  }
  const problem = unusable(set);
  console.log(`\n${set.entries.length} well formed: ${set.confirmed.length} confirmed, ${set.unconfirmed.length} not confirmed by a person`);
  if (problem) {
    console.log(`NOT USABLE YET: ${problem}`);
    process.exit(1);
  }
  console.log("USABLE: a hub will load the confirmed ones");
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
