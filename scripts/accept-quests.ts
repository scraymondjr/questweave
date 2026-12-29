// Quests acceptance check: bun run accept:quests [--keep <seconds>]
// A real hub process working on the quests of every line and five real worker
// processes, each running a STUB command (scripts/stub-model.ts) where a
// contributor's model would go. No model is called and nothing leaves the
// machine. What it verifies is output of the stub, not research. --keep leaves
// the hub up afterwards, to look at its page.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flags } from "../src/app/args.ts";
import { ROOT } from "../src/app/engine.ts";
import { PLUGINS } from "../src/app/plugins.ts";
import { generateKeyPair } from "../src/protocol/index.ts";
import { localTexts } from "./local-texts.ts";

const BUN = process.execPath;
let failures = 0;
const check = (name: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
};
const tmp = mkdtempSync(join(tmpdir(), "accept-quests-"));
const sources = localTexts(join(tmp, "sources"));
const names = ["1", "2", "3", "4", "5"].map((n) => `stub-${n}`);
const people = names.map((name, i) => {
  const key = generateKeyPair();
  writeFileSync(join(tmp, `${name}.key`), JSON.stringify(key), { mode: 0o600 });
  return [`p-${i + 1}`, [key.id]];
});
writeFileSync(join(tmp, "people.json"), JSON.stringify(Object.fromEntries(people)));
console.log("STUB RUN: the worker command is scripts/stub-model.ts. No model is called; this is not real research.");
const hub = Bun.spawn([BUN, "src/app/hub-main.ts", "--data", join(tmp, "hub"), "--quests", "kyc,citizen-doge", "--ttl", "10000", "--allow", join(tmp, "people.json")], { cwd: ROOT, stdout: "pipe", stderr: "inherit" });
try {
  const first = await hub.stdout.getReader().read();
  const ready = JSON.parse(new TextDecoder().decode(first.value).split("\n")[0]!) as { url: string; hub: string; live: string[] };
  check(`hub is up at ${ready.url} with ${ready.live.length} live quests: ${ready.live.join(", ")}`, ready.live.length === 3);
  const codes = await Promise.all(names.map(async (name) => {
    const child = Bun.spawn([BUN, "src/node/worker-main.ts", "--url", ready.url, "--hub", ready.hub, "--key", join(tmp, `${name}.key`), "--name", name, "--max-calls", "400", "--max-usd", "10", "--idle", "25", "--poll", "500", "--sources", sources, "--", BUN, "scripts/stub-model.ts", "good", "--cost", "0.01"], { cwd: ROOT, stdout: "pipe", stderr: "inherit" });
    const out = (await new Response(child.stdout).text()).trim().split("\n");
    console.log(`    ${out.at(-1)}`);
    return child.exited;
  }));
  check("every worker stopped because nothing was left to do", codes.every((code) => code === 0));
  const page = await (await fetch(ready.url)).text();
  const answered = [...page.matchAll(/(\d+) of (\d+) questions answered/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const asked = ready.live.map((key) => PLUGINS[key]!.config.templates!.length);
  check(`every question of the live quests is answered, with no test written by a person: ${answered.map(([a, b]) => `${a}/${b}`).join(", ")}`, answered.length === 3 && answered.every(([a, b], i) => a === b && b === asked[i]));
  const claims = await (await fetch(`${ready.url}/v1/claims`)).text();
  check("the hub does not give out readings that may come back as tests", !claims.includes('"status":"verified"'));
  const keep = Number(flags(process.argv.slice(2)).keep ?? 0);
  if (keep > 0) await Bun.sleep(keep * 1000);
} finally {
  hub.kill();
  await hub.exited;
  rmSync(tmp, { recursive: true });
}
console.log(failures === 0 ? "\naccept:quests OK (stub, not real research)" : `\naccept:quests FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
