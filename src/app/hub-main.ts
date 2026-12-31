// A cause hub as one process: bun src/app/hub-main.ts --data <dir> --cause <name>
//   or, for the Quests of one or more Quest lines, of which at most three are live: --quests <line,line> in place of --cause
//   --allow <file: JSON object from person id to that person's node keys>
//   [--planted <private file of planted readings, outside the repository>]
//   [--port 0] [--ttl 600000] [--max-lease <ms>]
// To be reached from outside: --host 0.0.0.0 --public-url <https address> [--caller-header <name>, only behind a proxy that sets it]
// To let people sign up by an issue in a public repository, in place of --allow or beside it: --sign-up <owner/name>
// It does not start without a readable allow-list. For development only,
// --dev-open-registration in place of --allow lets any key register.
// It listens on 127.0.0.1 unless told otherwise and prints one JSON line when ready.
// It serves requests; it never opens a connection to a node or to another hub.
// It asks for two things only: a source it has no copy of, at its publisher, and,
// with --sign-up, the public list of sign-ups.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hub, serveHub } from "../api/index.ts";
import { site } from "../site/index.ts";
import { readAllowList } from "./allow-list.ts";
import { flags, need } from "./args.ts";
import { Board } from "./board.ts";
import { dataPaths, hasReadings, HUB_POLICY, loadOrCreateKey, loadPlanted, loadPlugin, openEngine, readApproved, readRules, readSources, ROOT } from "./engine.ts";
import { loadEnrolment, MIN_ACCOUNT_AGE_MS, PLACES, readSignUps, taken, waiting } from "./enrol.ts";
import { lineUp } from "./quests.ts";
import { QUEST_LINES, plugin } from "./plugins.ts";

const REPOSITORY = "https://github.com/scraymondjr/questweave";
const args = flags(process.argv.slice(2));
const openRegistration = "dev-open-registration" in args;
const signUp = args["sign-up"];
if (openRegistration ? "allow" in args || signUp !== undefined : !("allow" in args) && signUp === undefined) {
  console.error("give --allow <file> or --sign-up <owner/name>, or --dev-open-registration for a development hub, and not both");
  process.exit(2);
}
let allow: Map<string, string> | "any" = "any";
if (openRegistration) {
  console.error(
    "WARNING: DEVELOPMENT HUB, open registration. Any key may join and each key counts as its own person, so one person can review their own work with a second key. INDEPENDENCE IS NOT GUARANTEED; do not publish what this hub verifies.",
  );
} else {
  try {
    allow = "allow" in args ? readAllowList(args.allow!) : new Map();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
}
const dir = need(args, "data");
mkdirSync(dir, { recursive: true });
const paths = dataPaths(dir);
/** A development hub is for trying things out: it has no ten answers and three days to wait for. */
const TRIAL_TIER_RULES = { accepted: 2, share: 0.5, days: 1 };
const key = loadOrCreateKey(paths.key);
const ttlMs = Number(args.ttl ?? 600_000);
const maxLeaseMs = args["max-lease"] === undefined ? ttlMs * 12 : Number(args["max-lease"]);
const engine = openEngine(paths.db, { ttlMs, hubId: key.id, policy: { ...HUB_POLICY, maxLeaseMs }, tierRules: openRegistration ? TRIAL_TIER_RULES : undefined });
/** What is worked on, as the ready line reports it. */
let working: Record<string, unknown>;
let board: Board | undefined;
const lines = args.quests?.split(",").map((name) => QUEST_LINES[name]!) ?? [];
if ("quests" in args) {
  if (lines.includes(undefined as never) || "cause" in args || "planted" in args) {
    console.error(`--quests takes some of: ${Object.keys(QUEST_LINES).join(",")}; and neither --cause nor --planted beside it`);
    process.exit(2);
  }
  board = new Board(engine, lineUp(lines), key, paths.commons, (line) => console.error(line));
  await board.refresh();
  working = { quests: args.quests, live: board.view().filter((quest) => quest.state === "live").map((quest) => quest.key) };
} else {
  const cause = plugin(need(args, "cause"));
  const { texts, problems } = await readSources(engine, cause);
  for (const problem of problems) console.error(problem);
  const loaded = loadPlugin(engine, cause, texts);
  let planted: string | undefined;
  if (hasReadings(cause)) {
    let problem: string | null = "no --planted file was given";
    if (args.planted !== undefined) {
      try {
        const read = loadPlanted(engine, cause, loaded, args.planted);
        if (read.set.unconfirmed.length > 0) console.error(`planted claims: refused ${read.set.unconfirmed.length} that no person has confirmed: ${read.set.unconfirmed.join(", ")}`);
        problem = read.problem;
      } catch (error) {
        console.error((error as Error).message);
        process.exit(2);
      }
    }
    const { loaded: count, unused } = engine.checks.plantedCount(loaded.cause.causeId);
    planted = problem ? `NONE LOADED: ${problem}. No reading claim will be settled` : `${count} loaded, ${unused} not yet used`;
    if (problem) console.error(`WARNING: planted claims: ${planted}.`);
  } else if (args.planted !== undefined) {
    console.error("--planted was given, but this cause asks for no readings");
    process.exit(2);
  }
  working = {
    cause: loaded.cause.causeUid,
    charter_hash: loaded.cause.charterHash,
    snapshots_pinned: loaded.snapshots.filter((s) => s.ok).length,
    snapshots_refused: loaded.snapshots.filter((s) => !s.ok).map((s) => s.key),
    tasks_planned: loaded.planned,
    planted_claims: planted,
  };
}
const hub = new Hub({ ...engine, key, allow, live: board && (() => board.live()), rules: readRules() });

const signUps = join(dir, "sign-ups.json");
let enrolment = loadEnrolment(signUps);
if (signUp !== undefined) {
  for (const { person, keys } of Object.values(enrolment.accounts)) if (person) for (const id of keys) hub.enrol(id, person);
}
const api = readFileSync(join(ROOT, "docs/API.md"), "utf8");
const trust = readFileSync(join(ROOT, "docs/NODE-TRUST.md"), "utf8");
const trustPicture = readFileSync(join(ROOT, "docs/images/node-trust.svg"), "utf8");
const page = (path: string) =>
  site(
    {
      lines,
      quests: board!.view(),
      minAccountDays: MIN_ACCOUNT_AGE_MS / 86_400_000,
      hub: hub.id,
      url: args["public-url"] ?? `http://127.0.0.1:${server.port}`,
      repository: REPOSITORY,
      places: signUp === undefined ? null : { taken: taken(enrolment), all: PLACES, waiting: waiting(enrolment) },
      api,
      trust,
      trustPicture,
    },
    path,
  );
const server = serveHub(hub, { port: Number(args.port ?? 0), host: args.host, callerHeader: args["caller-header"], commonsDir: paths.commons, page: board && page });

console.log(
  JSON.stringify({
    ready: true,
    hub: hub.id,
    protocol: hub.rulebook,
    url: `http://127.0.0.1:${server.port}`,
    pid: process.pid,
    ...working,
    enrolled: allow === "any" ? "any" : { people: new Set(allow.values()).size, keys: allow.size },
    independence: allow === "any" ? "NOT GUARANTEED: open registration, each key counts as its own person" : "by person, as the allow-list states",
  }),
);

/** Runs something now and then again after each wait. A failure is reported and tried again. */
const again = async (everyMs: number, run: () => unknown) => {
  for (;;) {
    try {
      await run();
    } catch (error) {
      console.error((error as Error).message);
    }
    await Bun.sleep(everyMs);
  }
};
void again(60_000, () => (board ? board.refresh() : Promise.all(engine.charter.causes().map((cause) => readApproved(engine, cause.id)))));
if (signUp !== undefined) {
  void again(300_000, async () => {
    enrolment = await readSignUps({ repo: signUp, path: signUps, known: (id) => (allow as Map<string, string>).has(id), admit: (id, person) => hub.enrol(id, person) });
  });
}

const stop = () => {
  void server.stop(true).then(() => {
    engine.store.close();
    process.exit(0);
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
