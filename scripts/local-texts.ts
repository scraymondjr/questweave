// For the acceptance checks, which use no network: the pinned texts that
// `bun run fetch:snapshots --restore` put on this machine, copied to a folder under
// their hashes, as a worker that read them before would hold them.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../src/app/engine.ts";
import { PLUGINS } from "../src/app/plugins.ts";
import { readManifest } from "../src/evidence/index.ts";
import { hexOf } from "../src/protocol/index.ts";

export function localTexts(folder: string): string {
  mkdirSync(folder, { recursive: true });
  for (const { snapshots } of Object.values(PLUGINS)) {
    for (const { text_file, text_sha256 } of readManifest(join(ROOT, snapshots)).snapshots) copyFileSync(join(ROOT, snapshots, text_file), join(folder, `${hexOf(text_sha256)}.txt`));
  }
  return folder;
}
