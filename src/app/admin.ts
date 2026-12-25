// Hub operator commands. Each opens the hub's database directly (SQLite allows
// several processes), so they work whether or not the hub server is running.
//   bun src/app/admin.ts export     --data <dir> --cause <key> [--out <dir>]
//   bun src/app/admin.ts import     --data <dir> --cause <key> --bundle <dir> --expect-hub <ed25519:...>
//   bun src/app/admin.ts verify-log --db <file> [--checkpoint <seq>:<hash>]
//   bun src/app/admin.ts audit      --data <dir> --cause <key> --claim <id> --accept yes|no --by <name>
//   bun src/app/admin.ts status     --data <dir>
// Every command prints one JSON document and exits non-zero on failure.
import { Database } from "bun:sqlite";
import { Hub } from "../api/index.ts";
import { importBundle, readBundleDir } from "../evidence/index.ts";
import { verifyLog } from "../store/index.ts";
import { exportBundle, metricsFromLog } from "../surfaces/index.ts";
import { flags, need } from "./args.ts";
import { dataPaths, type Engine, loadOrCreateKey, openEngine } from "./engine.ts";

const [command, ...rest] = process.argv.slice(2);
const args = flags(rest);
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

function open(): { engine: Engine; paths: ReturnType<typeof dataPaths>; causeId: () => number } {
  const paths = dataPaths(need(args, "data"));
  const engine = openEngine(paths.db, { ttlMs: 600_000, actor: "operator" });
  const causeId = () => {
    const cause = engine.charter.causeByKey(need(args, "cause"));
    if (!cause) throw new Error(`no cause ${args.cause} in ${paths.db}`);
    return cause.id;
  };
  return { engine, paths, causeId };
}

let ok = true;
switch (command) {
  case "export": {
    const { engine, paths, causeId } = open();
    print(exportBundle(engine.store, engine.evidence, loadOrCreateKey(paths.key), causeId(), args.out ?? paths.commons));
    break;
  }
  case "import": {
    const { engine, causeId } = open();
    const report = importBundle(engine.evidence, causeId(), readBundleDir(need(args, "bundle")), need(args, "expect-hub"), "operator");
    print(report);
    ok = report.ok;
    break;
  }
  case "verify-log": {
    const db = new Database(need(args, "db"), { readonly: true });
    const [seq, head] = (args.checkpoint ?? "").split(/:(.*)/s);
    const report = verifyLog(db, args.checkpoint ? { seq: Number(seq), head: head! } : undefined);
    print({ ...report, problems: report.problems.slice(0, 20), problem_count: report.problems.length });
    ok = report.ok;
    break;
  }
  case "audit": {
    const { engine, causeId } = open();
    engine.checks.recordAudit({ causeId: causeId(), claimUid: need(args, "claim"), accept: need(args, "accept") === "yes", by: need(args, "by"), reason: args.reason });
    print({ recorded: true, claim: args.claim, status: engine.evidence.claim(causeId(), need(args, "claim"))?.status });
    break;
  }
  case "status": {
    const { engine, paths } = open();
    const hub = new Hub({ ...engine, key: loadOrCreateKey(paths.key), allow: "any" });
    const count = (sql: string) => engine.store.db.query<{ k: string; n: number }, []>(sql).all().map((row) => [row.k, row.n]);
    print({
      hub: hub.id,
      log: engine.store.verifyChain(),
      causes: engine.charter.causes().map((cause) => ({
        key: cause.key,
        uid: cause.uid,
        charter_hash: cause.charter_hash,
        progress: engine.allocator.progress(cause.id),
        sources: engine.evidence.sources(cause.id).map((s) => ({ key: s.key, snapshot: s.snapshot, origin_hub: s.origin_hub })),
      })),
      tasks: Object.fromEntries(count("SELECT type || ' ' || state AS k, count(*) AS n FROM tasks GROUP BY 1 ORDER BY 1")),
      claims: Object.fromEntries(count("SELECT status AS k, count(*) AS n FROM claims GROUP BY 1 ORDER BY 1")),
      result_signatures: hub.auditResultSignatures(),
      metrics: metricsFromLog(engine.store.events()),
    });
    break;
  }
  default:
    console.error("usage: admin.ts export|import|verify-log|audit|status [flags]; see the file header");
    ok = false;
}
process.exit(ok ? 0 : 1);
