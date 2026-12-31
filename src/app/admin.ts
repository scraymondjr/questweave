// Hub operator commands. Each opens the hub's database directly (SQLite allows
// several processes), so they work whether or not the hub server is running.
//   bun src/app/admin.ts export     --data <dir> --cause <key> [--out <dir>]
//   bun src/app/admin.ts import     --data <dir> --cause <key> --bundle <dir> --expect-hub <ed25519:...> [--sources <folder of texts already read>]
//   bun src/app/admin.ts verify-log --db <file> [--checkpoint <seq>:<hash>]
//   bun src/app/admin.ts audit      --data <dir> --cause <key> --claim <id> --accept yes|no --by <name>
//   bun src/app/admin.ts status     --data <dir> [--page <file.html> [--every <seconds>]]
// Decisions about a person. Each is logged for good and published with its reason, so name nobody:
//   bun src/app/admin.ts pause       --data <dir> --person p-3 --by p-1 --ground repeated-failures|bad-approvals --reason <text> [--days 7]
//   bun src/app/admin.ts suspend     --data <dir> --person p-3 --by p-1 --ground multiple-identities|forged-records|dodging-checks --reason <text>
//   bun src/app/admin.ts appeal      --data <dir> --person p-3 --reason <text>
//   bun src/app/admin.ts deny-appeal --data <dir> --person p-3 --by p-2 --reason <text>
//   bun src/app/admin.ts reinstate   --data <dir> --person p-3 --by p-2 --reason <text>
// Every command prints one JSON document and exits non-zero on failure.
import { Database } from "bun:sqlite";
import { existsSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { Hub } from "../api/index.ts";
import { importBundle, readBundleDir } from "../evidence/index.ts";
import { sourceText } from "../origin/index.ts";
import { verifyBundle } from "../protocol/index.ts";
import { verifyLog } from "../store/index.ts";
import { exportBundle, metricsFromLog, type PageInput, statusPage } from "../surfaces/index.ts";
import { flags, need } from "./args.ts";
import { dataPaths, type Engine, HUB_POLICY, loadOrCreateKey, openEngine, readRules } from "./engine.ts";

const [command, ...rest] = process.argv.slice(2);
const args = flags(rest);
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

function open(): { engine: Engine; paths: ReturnType<typeof dataPaths>; causeId: () => number } {
  const paths = dataPaths(need(args, "data"));
  const engine = openEngine(paths.db, { ttlMs: 600_000, actor: "operator", policy: HUB_POLICY });
  const causeId = () => {
    const cause = engine.charter.causeByKey(need(args, "cause"));
    if (!cause) throw new Error(`no cause ${args.cause} in ${paths.db}`);
    return cause.id;
  };
  return { engine, paths, causeId };
}

function status(engine: Engine, hub: Hub) {
  const count = (sql: string) => engine.store.db.query<{ k: string; n: number }, []>(sql).all().map((row) => [row.k, row.n]);
  return {
    hub: hub.id,
    log: engine.store.verifyChain(),
    causes: engine.charter.causes().map((cause) => ({
      key: cause.key,
      uid: cause.uid,
      charter_hash: cause.charter_hash,
      progress: engine.allocator.progress(cause.id),
      follow_ups: engine.direction.proposals(cause.id).map(({ uid, person, state, parent, body }) => ({ uid, person, state, parent, ...body })),
      sources: engine.evidence.sources(cause.id).map((s) => ({ key: s.key, snapshot: s.snapshot, origin_hub: s.origin_hub })),
    })),
    tasks: Object.fromEntries(count("SELECT type || ' ' || state AS k, count(*) AS n FROM tasks GROUP BY 1 ORDER BY 1")),
    claims: Object.fromEntries(count("SELECT status AS k, count(*) AS n FROM claims GROUP BY 1 ORDER BY 1")),
    people: engine.store.db
      .query<{ person: string; keys: number }, []>("SELECT person, count(*) AS keys FROM key_people GROUP BY person ORDER BY person")
      .all()
      .map((row) => ({ ...row, standing: engine.standing.status(row.person), ...engine.checks.trust(row.person), may_propose: engine.checks.exam(row.person), tier: engine.checks.tier(row.person) })),
    result_signatures: hub.auditResultSignatures(),
    metrics: metricsFromLog(engine.store.events()),
  };
}

/** Where the status page may be written: not where the hub serves files to anyone who asks. */
function operatorPath(page: string, commons: string): string {
  const real = join(realpathSync(dirname(resolve(page))), basename(page));
  if (existsSync(commons) && real.startsWith(realpathSync(commons) + sep)) throw new Error(`${page} is in the folder the hub serves to nodes; write the page somewhere else`);
  return real;
}

/** Replaces the page in one step, readable by its owner only. */
function writePage(path: string, html: string): void {
  const next = `${path}.${process.pid}.new`;
  writeFileSync(next, html, { mode: 0o600 });
  renameSync(next, path);
}

function pageInput(engine: Engine, now: ReturnType<typeof status>, everySeconds: number | null): PageInput {
  const { db, clock } = engine.store;
  const reviews = new Map(
    db.query<{ subject: string; n: number }, []>("SELECT subject, count(*) AS n FROM reviews WHERE kind = 'claim' AND dropped IS NULL GROUP BY subject").all().map((row) => [row.subject, row.n]),
  );
  return {
    at: clock(),
    everySeconds,
    log: now.log,
    signatureProblems: now.result_signatures.problems.length,
    causes: engine.charter.causes().map((cause) => ({
      key: cause.key,
      progress: engine.allocator.progress(cause.id),
      followUps: engine.direction.proposals(cause.id).map(({ person, state, body }) => ({ person, state, question: body.question })),
      claims: engine.evidence.claims(cause.id).map(({ uid, status, body }) => ({
        uid, status, question: body.reading?.question ?? null, proposition: body.proposition, rests_on: body.reading?.rests_on?.length ?? 0, reviews: reviews.get(uid) ?? 0,
      })),
    })),
    tasks: db.query<{ type: string; state: string; n: number }, []>("SELECT type, state, count(*) AS n FROM tasks GROUP BY 1, 2 ORDER BY 1, 2").all(),
    people: now.people,
    models: db.query<{ model: string; model_version: string; n: number }, []>("SELECT model, model_version, count(*) AS n FROM results GROUP BY 1, 2 ORDER BY 3 DESC").all(),
    canaries: now.metrics.canaries,
    planted: now.metrics.planted,
  };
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
    const files = readBundleDir(need(args, "bundle"));
    const { ok: sound, sources } = verifyBundle(files, need(args, "expect-hub"));
    const texts = new Map<string, Uint8Array>();
    // Only links from the hub the operator expects are followed.
    for (const { body, text_file } of sound ? sources : []) {
      if (text_file !== null || engine.evidence.snapshotText(body.text_sha256)) continue;
      try {
        texts.set(body.text_sha256, await sourceText(body, args.sources));
      } catch (error) {
        console.error(`source ${body.key}: ${(error as Error).message}`);
      }
    }
    const report = importBundle(engine.evidence, causeId(), files, need(args, "expect-hub"), "operator", texts);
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
  case "pause":
  case "suspend":
  case "appeal":
  case "deny-appeal":
  case "reinstate": {
    const person = need(args, "person");
    const reason = need(args, "reason");
    const { engine } = open();
    const { standing } = engine;
    const decided = () => ({ person, reason, by: need(args, "by") });
    let effects: object = {};
    if (command === "pause") effects = standing.pause({ ...decided(), ground: need(args, "ground"), days: args.days === undefined ? undefined : Number(args.days) });
    else if (command === "suspend") effects = standing.suspend({ ...decided(), ground: need(args, "ground") });
    else if (command === "appeal") standing.appeal({ person, reason });
    else if (command === "deny-appeal") standing.denyAppeal(decided());
    else standing.reinstate(decided());
    // A bundle exported earlier still shows claims that were just reopened.
    print({ person, status: standing.status(person), ...effects, log: engine.store.head(), next: command === "pause" || command === "suspend" ? "export the bundle again" : undefined });
    break;
  }
  case "status": {
    const { engine, paths } = open();
    const hub = new Hub({ ...engine, key: loadOrCreateKey(paths.key), allow: "any", rules: readRules() });
    if (args.page === undefined) print(status(engine, hub));
    else {
      const page = operatorPath(args.page, paths.commons);
      const every = args.every === undefined ? null : Number(args.every);
      if (every !== null && !(every >= 1)) throw new Error("--every takes a number of seconds, at least 1");
      do {
        writePage(page, statusPage(pageInput(engine, status(engine, hub), every)));
        if (every === null) print({ page });
        else await Bun.sleep(every * 1000);
      } while (every !== null);
    }
    break;
  }
  default:
    console.error("usage: admin.ts export|import|verify-log|audit|status|pause|suspend|appeal|deny-appeal|reinstate [flags]; see the file header");
    ok = false;
}
process.exit(ok ? 0 : 1);
