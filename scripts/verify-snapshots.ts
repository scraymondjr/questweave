// Checks every pinned snapshot against its recorded hashes, from local files
// only: bun run verify:snapshots [folder ...]   (default: each cause's folder)
// Get the texts that the repository only links to first: bun run fetch:snapshots --restore
import { join } from "node:path";
import { readManifest, verifySnapshot } from "../src/evidence/index.ts";
import { ROOT } from "../src/app/engine.ts";
import { PLUGINS } from "../src/app/plugins.ts";

const dirs = process.argv.length > 2 ? process.argv.slice(2) : Object.values(PLUGINS).map((plugin) => join(ROOT, plugin.snapshots));
let bad = 0;
for (const dir of dirs) {
  console.log(dir);
  for (const record of readManifest(dir).snapshots) {
    const check = verifySnapshot(dir, record);
    if (!check.ok) bad++;
    console.log(`  ${check.ok ? "PASS" : "FAIL"}  ${record.key}  ${record.text_sha256}  (${record.extraction}, ${record.rights_status}, retrieved ${record.retrieved_at})`);
    console.log(`        ${record.url}`);
    for (const problem of check.problems) console.log(`        ${problem}`);
  }
}
console.log(bad === 0 ? "all snapshots verified" : `${bad} snapshot(s) failed. If files are missing, get them with: bun run fetch:snapshots --restore`);
process.exit(bad === 0 ? 0 : 1);
