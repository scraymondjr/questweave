// Reads the sources that a commons bundle links to but does not carry, for the
// standalone verifier and for an import:
//   bun run fetch:originals <bundle folder> <folder for the texts>
//   bun tools/verify-bundle.mjs <bundle folder> --texts <folder for the texts>
// Each text is checked against its fingerprint and saved under it. Exits 1 if one could not be read.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceText } from "../src/origin/index.ts";
import type { BundleSource } from "../src/protocol/index.ts";

const [bundle, folder] = process.argv.slice(2);
if (!bundle || !folder) {
  console.error("usage: bun run fetch:originals <bundle folder> <folder for the texts>");
  process.exit(2);
}
let failed = 0;
for (const line of readFileSync(join(bundle, "sources.jsonl"), "utf8").split("\n").filter(Boolean)) {
  const { body, text_file } = JSON.parse(line) as BundleSource;
  if (text_file !== null) continue;
  try {
    await sourceText(body, folder);
    console.log(`read     ${body.key}  ${body.text_sha256}`);
  } catch (error) {
    failed++;
    console.log(`FAILED   ${body.key}  ${(error as Error).message}`);
  }
}
process.exit(failed === 0 ? 0 : 1);
