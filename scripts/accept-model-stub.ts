// Model worker acceptance check: bun run accept:model-stub
// Twice, for a cause without planted readings and for one with them: a real hub process on 127.0.0.1 and three real worker processes, each running a
// STUB command (scripts/stub-model.ts) where a contributor's model would go. No
// model is called and nothing leaves the machine. The claims it verifies are
// output of the stub, not research. Exits non-zero if any check fails.
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Plugin, ROOT } from "../src/app/engine.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { generateKeyPair } from "../src/protocol/index.ts";
import { localTexts } from "./local-texts.ts";

const BUN = process.execPath;
let failures = 0;
const check = (name: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
};
async function run(...args: string[]) {
  const child = Bun.spawn([BUN, ...args], { cwd: ROOT, stdout: "pipe", stderr: "inherit" });
  const out = await new Response(child.stdout).text();
  return { code: await child.exited, out };
}

/** Three workers finish every task of a cause. Readings are settled only if the hub has planted ones. */
async function stage(cause: string, { config }: Plugin, planted?: string) {
  const tmp = mkdtempSync(join(tmpdir(), "accept-model-stub-"));
  const data = join(tmp, "hub");
  const bundle = join(tmp, "bundle");
  const sources = localTexts(join(tmp, "sources"));
  const names = ["stub-1", "stub-2", "stub-3"];
  const people = names.map((name, i) => {
    const key = generateKeyPair();
    writeFileSync(join(tmp, `${name}.key`), JSON.stringify(key), { mode: 0o600 });
    return [`p-${i + 1}`, [key.id]];
  });
  writeFileSync(join(tmp, "people.json"), JSON.stringify(Object.fromEntries(people)));
  // The hub takes planted readings only from a private file outside the repository.
  if (planted) writeFileSync(join(tmp, "planted.json"), readFileSync(join(ROOT, planted)), { mode: 0o600 });
  const more = planted ? ["--planted", join(tmp, "planted.json")] : [];
  const hub = Bun.spawn([BUN, "src/app/hub-main.ts", "--data", data, "--cause", cause, "--ttl", "5000", "--allow", join(tmp, "people.json"), ...more], { cwd: ROOT, stdout: "pipe", stderr: "inherit" });
  try {
    const readings = config.templates!.filter((t) => t.type === "reading").length;
    // Without planted readings none is settled, so a question that builds on others never opens.
    const combined = config.templates!.filter((t) => t.restsOn).length;
    const settled = config.templates!.length - (planted ? 0 : readings);
    console.log(`\n${config.key}, ${planted ? "with" : "without"} planted readings`);
    const first = await hub.stdout.getReader().read();
    const ready = JSON.parse(new TextDecoder().decode(first.value).split("\n")[0]!) as { url: string; hub: string; tasks_planned: number; planted_claims: string };
    check(`hub is up with ${ready.tasks_planned} tasks; planted claims: ${ready.planted_claims}`, ready.tasks_planned === config.templates!.length - combined && ready.planted_claims.startsWith("NONE LOADED") === !planted);

    const workers = await Promise.all(
      names.map((name) =>
        run(
          "src/node/worker-main.ts", "--url", ready.url, "--hub", ready.hub, "--key", join(tmp, `${name}.key`), "--name", name,
          "--max-calls", "40", "--max-usd", "1", "--call-timeout", "10000", "--idle", "15", "--poll", "200", "--sources", sources,
          "--", BUN, "scripts/stub-model.ts", "good", "--cost", "0.01",
        ),
      ),
    );
    for (const { code, out } of workers) {
      const lines = out.trim().split("\n");
      for (const line of lines.filter((l) => /"did":"(work|review|release|stop)"/.test(l))) console.log(`    ${line.length > 230 ? `${line.slice(0, 230)}…` : line}`);
      check("worker ended with nothing left to lease, all cost reported", code === 0 && lines.at(-1)!.includes("nothing left to lease") && lines.at(-1)!.includes('"calls_without_cost":0'));
    }

    const db = new Database(join(data, "hub.sqlite"), { readonly: true });
    const claims = db.query<{ status: string; reading: number; n: number }, []>("SELECT status, json_extract(body, '$.reading') IS NOT NULL AS reading, count(*) AS n FROM claims GROUP BY 1, 2").all();
    const count = (status: string, reading: number) => claims.filter((c) => c.status === status && c.reading === reading).reduce((n, c) => n + c.n, 0);
    const models = db.query<{ model: string; model_version: string; n: number }, []>("SELECT model, model_version, count(*) AS n FROM results GROUP BY 1, 2").all();
    const log = (op: string) => db.query<{ after: string }, [string]>("SELECT after FROM events WHERE op = ?").all(op).map((row) => JSON.parse(row.after));
    const [canaries, plantedOutcomes] = [log("canary.outcome"), log("planted.outcome")];
    db.close();
    console.log(`\n  claims ${JSON.stringify(claims)}\n  results by model ${JSON.stringify(models)}`);
    check(`all ${config.templates!.length - readings} claims that are not readings are verified`, count("verified", 0) === config.templates!.length - readings);
    if (planted) check(`the reading is verified, after ${plantedOutcomes.length} planted ones were all judged rightly`, count("verified", 1) === readings && plantedOutcomes.length >= 4 && plantedOutcomes.every((o) => o.right));
    else check(`${readings - combined} readings are written and wait, unreviewed, for planted ones; ${combined} that builds on them stays closed`, count("checked", 1) === readings - combined && plantedOutcomes.length === 0);
    check("every result names the stub as its model and version", models.length === 1 && models[0]!.model === "stub-not-a-model" && models[0]!.model_version === "stub-1");
    check(`all ${canaries.length} seeded claims were refused`, canaries.length > 0 && canaries.every((c) => c.fooled === false));

    const exported = await run("src/app/admin.ts", "export", "--data", data, "--cause", config.key, "--out", bundle);
    const lines = readFileSync(join(bundle, "claims.jsonl"), "utf8").trim().split("\n");
    check(`the exported bundle holds ${lines.length} claims`, exported.code === 0 && lines.length === settled);
    const verified = await run("tools/verify-bundle.mjs", bundle, "--texts", sources);
    console.log(verified.out.trim().replace(/^/gm, "    "));
    check("tools/verify-bundle.mjs accepts the bundle", verified.code === 0 && verified.out.includes("VERIFIED: "));
  } finally {
    hub.kill();
    await hub.exited;
    rmSync(tmp, { recursive: true });
  }
}

console.log("STUB RUN: the worker command is scripts/stub-model.ts. No model is called; this is not real research.");
await stage("kyc", kyc);
await stage("fixture", fixture, "test/fixtures/garden.planted.json");
console.log(failures === 0 ? "\naccept:model-stub OK (stub, not real research)" : `\naccept:model-stub FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
