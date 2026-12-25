// A cause hub as one process: bun src/app/hub-main.ts --data <dir> --cause <name>
//   [--port 0] [--ttl 600000] [--max-lease <ms>] [--allow <file with a JSON list of node keys>]
// It listens on 127.0.0.1 and prints one JSON line when ready. It serves
// requests; it never opens a connection to a node or to another hub.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { Hub, serveHub } from "../api/index.ts";
import { flags, need } from "./args.ts";
import { dataPaths, HUB_POLICY, loadOrCreateKey, loadPlugin, openEngine } from "./engine.ts";
import { plugin } from "./plugins.ts";

const args = flags(process.argv.slice(2));
const dir = need(args, "data");
mkdirSync(dir, { recursive: true });
const paths = dataPaths(dir);
const key = loadOrCreateKey(paths.key);
const ttlMs = Number(args.ttl ?? 600_000);
const maxLeaseMs = args["max-lease"] === undefined ? ttlMs * 12 : Number(args["max-lease"]);
const engine = openEngine(paths.db, { ttlMs, hubId: key.id, policy: { ...HUB_POLICY, maxLeaseMs } });
const loaded = loadPlugin(engine, plugin(need(args, "cause")));
const allow = args.allow && existsSync(args.allow) ? (JSON.parse(readFileSync(args.allow, "utf8")) as string[]) : "any";
const hub = new Hub({ ...engine, key, allow });
const server = serveHub(hub, { port: Number(args.port ?? 0), commonsDir: paths.commons });

console.log(
  JSON.stringify({
    ready: true,
    hub: hub.id,
    url: `http://127.0.0.1:${server.port}`,
    pid: process.pid,
    cause: loaded.cause.causeUid,
    charter_hash: loaded.cause.charterHash,
    snapshots_pinned: loaded.snapshots.filter((s) => s.ok).length,
    snapshots_refused: loaded.snapshots.filter((s) => !s.ok).map((s) => s.key),
    tasks_planned: loaded.planned,
    enrolled: allow === "any" ? "any" : allow.length,
  }),
);

const stop = () => {
  void server.stop(true).then(() => {
    engine.store.close();
    process.exit(0);
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
