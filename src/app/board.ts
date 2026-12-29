// Composition root: which quests are being worked on. At most a few at
// a time; when one is finished its results are published and the next one that is
// ready starts. Nobody has to decide it. What is live follows from the database
// alone, so a restart changes nothing. A Quest whose sources cannot be read at the
// moment waits, and the next one goes first.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MAX_TASKS_PER_TEMPLATE, templateGroup } from "../allocation/index.ts";
import type { Quest } from "../charter/index.ts";
import { type KeyPair, starters } from "../protocol/index.ts";
import type { SiteQuest } from "../site/index.ts";
import { exportBundle } from "../surfaces/index.ts";
import { type Engine, type LoadedPlugin, loadPlugin, type Plugin, readSources, recordsOf } from "./engine.ts";

export const LIVE_QUESTS = 3;
/** A Quest whose questions are answered stays open this long after the last piece of work, so that people can still ask what comes next. */
export const QUIET_MS = 7 * 86_400_000;

/** How long to leave a source alone that could not be read. */
export const RETRY_MS = 3_600_000;

/** Nothing is live until the first refresh. */
export class Board {
  private readonly loaded = new Map<string, number>();
  private readonly retryAt = new Map<string, number>();
  /** What each Quest asks, and of which sources. */
  private readonly asks: Map<string, Pick<SiteQuest, "questions" | "sources">>;

  constructor(
    private readonly engine: Engine,
    private readonly quests: Quest[],
    private readonly key: KeyPair,
    private readonly commonsDir: string,
    private readonly say: (line: string) => void = () => {},
  ) {
    const known = new Set(quests.map((quest) => quest.key));
    if (known.size !== quests.length) throw new Error("two quests have the same key");
    this.asks = new Map(quests.map((quest) => [quest.key, asksOf(quest)]));
  }

  /** Publishes what is finished and starts what there is room for. */
  async refresh(): Promise<void> {
    for (const quest of this.quests) if (!this.loaded.has(quest.key) && this.engine.charter.causeByKey(quest.key)) await this.start(quest);
    for (const quest of this.quests) {
      const causeId = this.loaded.get(quest.key);
      const dir = join(this.commonsDir, quest.key);
      if (causeId === undefined || !this.finished(causeId) || existsSync(dir)) continue;
      const { counts } = exportBundle(this.engine.store, this.engine.evidence, this.key, causeId, dir);
      this.say(`finished ${quest.key}: published ${counts.claims} findings`);
    }
    for (const quest of this.quests) {
      if (this.live().length >= LIVE_QUESTS) return;
      if (quest.plugin && !this.loaded.has(quest.key) && (await this.start(quest))) this.say(`started ${quest.key}`);
    }
  }

  live = (): number[] => [...this.loaded.values()].filter((causeId) => !this.finished(causeId));

  /** What the website shows. Nothing in it says which questions are answered: an answer may come back as a test. */
  view(): SiteQuest[] {
    return this.quests.map(({ key, line, title, place, level, summary, goal, plugin }) => {
      const causeId = this.loaded.get(key);
      const state = causeId === undefined ? (plugin ? "next" : "draft") : this.finished(causeId) ? "finished" : "live";
      const [progress] = causeId === undefined ? [] : this.engine.allocator.progress(causeId);
      const asked = progress?.total ?? plugin?.config.templates?.length ?? 0;
      return { key, line, title, place, level, summary, goal, state, answered: progress?.done ?? 0, asked, published: existsSync(join(this.commonsDir, key)), ...this.asks.get(key)! };
    });
  }

  /** False if a source cannot be read now. */
  private async start(quest: Quest): Promise<boolean> {
    const now = this.engine.store.clock();
    if (now < (this.retryAt.get(quest.key) ?? 0)) return false;
    const plugin = quest.plugin!;
    const { texts, problems } = await readSources(this.engine, plugin);
    if (problems.length > 0) {
      this.retryAt.set(quest.key, now + RETRY_MS);
      this.say(`${quest.key} waits: ${problems.join("; ")}`);
      return false;
    }
    const loaded = loadPlugin(this.engine, plugin, texts);
    const bad = loaded.snapshots.find((snapshot) => !snapshot.ok);
    if (bad) throw new Error(`Quest ${quest.key}: source ${bad.key} does not verify: ${bad.problems.join("; ")}`);
    loadStarters(this.engine, plugin, loaded);
    this.loaded.set(quest.key, loaded.cause.causeId);
    return true;
  }

  /**
   * Whether a Quest has nothing left to do: each of its first questions is
   * answered or was given up on, nothing is in flight, and the swarm has added
   * all the questions it may or has stopped asking.
   */
  private finished(causeId: number): boolean {
    const { store, charter, evidence, direction } = this.engine;
    const config = charter.config(causeId)!;
    // Tasks for one person only are tests and offers to propose: they hold nothing up.
    if (store.db.query("SELECT 1 FROM tasks WHERE cause_id = ? AND for_person IS NULL AND state IN ('open', 'leased', 'submitted') LIMIT 1").get(causeId)) return false;
    const tries = store.db.query<{ n: number; parked: number }, [number, string]>("SELECT count(*) AS n, coalesce(sum(state = 'parked'), 0) AS parked FROM tasks WHERE cause_id = ? AND replica_group = ?");
    const settled = config.templates!.every((template) => {
      if (template.parts.every((part) => evidence.verifiedForPart(charter.partId(causeId, part)!).length > 0)) return true;
      const { n, parked } = tries.get(causeId, templateGroup(template.key))!;
      return parked > 0 || n >= MAX_TASKS_PER_TEMPLATE;
    });
    if (!settled) return false;
    if (direction.proposals(causeId).filter((row) => row.state === "adopted").length >= (config.followUps?.max ?? 0)) return true;
    const { at } = store.db
      .query<{ at: number | null }, [number]>("SELECT max(r.submitted_at) AS at FROM results r JOIN leases l ON l.id = r.lease_id JOIN tasks t ON t.id = l.task_id WHERE t.cause_id = ? AND t.for_person IS NULL")
      .get(causeId)!;
    return store.clock() - (at ?? 0) >= QUIET_MS;
  }
}

function asksOf({ plugin }: Quest): Pick<SiteQuest, "questions" | "sources"> {
  if (!plugin) return { questions: [], sources: [] };
  const names = new Map(plugin.config.deliverables.flatMap(({ parts }) => parts.map((part) => [part.key, part.name])));
  return {
    questions: (plugin.config.templates ?? []).map(({ parts, source, params }) => ({ name: names.get(parts[0]!)!, question: String(params?.question), source: source! })),
    sources: recordsOf(plugin).map(({ key, title, url, retrieved_at, text_sha256 }) => ({ key, title, url, retrieved: retrieved_at.slice(0, 10), fingerprint: text_sha256 })),
  };
}

/** Gives the hub tests made from the cause's own sources, so that no person has to write or confirm any. Throws if there are too few to tell people apart. */
export function loadStarters(engine: Engine, plugin: Plugin, loaded: LoadedPlugin): number {
  const { causeId } = loaded.cause;
  const tests = loaded.snapshots.flatMap(({ key, text }) => {
    const template = plugin.config.templates?.find((t) => t.source === key);
    if (!template || !text) return [];
    const partIds = [engine.charter.partId(causeId, template.parts[0]!)!];
    return starters(text, template.evidenceType).map((test) => ({ ...test, partIds, restsOn: [], base: test.body.snapshot }));
  });
  for (const kind of ["accept", "refuse"]) if (tests.filter((test) => test.expected === kind).length < 4) throw new Error(`${plugin.config.key}: its sources give too few tests to accept or to refuse`);
  engine.checks.plant(causeId, tests);
  return tests.length;
}
