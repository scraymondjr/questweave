// Composition root: which quests are being worked on. At most a few at
// a time; when one is finished its results are published and the next one that is
// ready starts. Nobody has to decide it. What is live follows from the database
// alone, so a restart changes nothing. A Quest whose sources cannot be read at the
// moment waits, and the next one goes first.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Designs as DesignRules, Quest } from "../charter/index.ts";
import { ATTACK_TASK, DESIGN_TASK, GOAL_TASK, type KeyPair, type SnapshotBody, starters, WEIGH_TASK } from "../protocol/index.ts";
import type { SiteQuest } from "../site/index.ts";
import { exportBundle } from "../surfaces/index.ts";
import { type Engine, loadPlugin, readApproved, readSources, recordsOf } from "./engine.ts";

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
    for (const causeId of this.live()) if ((await readApproved(this.engine, causeId)) > 0) loadStarters(this.engine, causeId);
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
      const designs = plugin?.config.designs && this.designsOf(causeId, plugin.config.designs);
      const [progress] = causeId === undefined ? [] : this.engine.allocator.progress(causeId);
      const asked = progress?.total ?? plugin?.config.templates?.length ?? 0;
      const waiting = causeId === undefined ? 0 : this.engine.evidence.claims(causeId, ["checked"]).filter((claim) => claim.body.reading).length;
      return { key, line, title, place, level, summary, goal, state, reached: causeId !== undefined && this.engine.direction.goal(causeId).reached, answered: progress?.done ?? 0, asked, waiting, designs, attackKinds: plugin?.config.designs?.attacks.map((attack) => attack.name) ?? [], published: existsSync(join(this.commonsDir, key)), ...this.asksNow(key, causeId) };
    });
  }

  private designsOf(causeId: number | undefined, { attacks }: DesignRules): SiteQuest["designs"] {
    if (causeId === undefined) return [];
    const { designs } = this.engine;
    const rows = designs.list(causeId);
    return designs.ranked(causeId).map((row) => ({
      ...row.body,
      state: row.state,
      number: rows.findIndex((other) => other.id === row.id) + 1,
      repairs: rows.findIndex((other) => other.uid === row.body.revises) + 1 || null,
      restsOn: row.body.rests_on.length,
      survived: designs.survived(causeId, row).length,
      attacks: designs.attacks(row.id).map(({ kind, state, body }) => ({ name: attacks.find(({ key }) => key === kind)!.name, state, steps: body.steps, effect: body.effect })),
    }));
  }

  /** What it asks, with the questions and sources that were added since it started. */
  private asksNow(key: string, causeId: number | undefined): Pick<SiteQuest, "questions" | "sources"> {
    const { questions, sources } = this.asks.get(key)!;
    if (causeId === undefined) return { questions, sources };
    const known = new Set(sources.map((source) => source.key));
    return {
      questions: [...questions, ...this.engine.direction.proposals(causeId).filter((row) => row.state === "adopted").map(({ body }) => ({ name: null, question: body.question, source: body.source }))],
      sources: [...sources, ...this.engine.evidence.sources(causeId).filter((source) => !known.has(source.key)).map(({ body }) => sourceOf(body))],
    };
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
    const loaded = loadPlugin(this.engine, plugin, texts, true);
    const bad = loaded.snapshots.find((snapshot) => !snapshot.ok);
    if (bad) throw new Error(`Quest ${quest.key}: source ${bad.key} does not verify: ${bad.problems.join("; ")}`);
    loadStarters(this.engine, loaded.cause.causeId);
    this.loaded.set(quest.key, loaded.cause.causeId);
    return true;
  }

  /**
   * Whether a Quest is over: nothing is in flight, and either people agree that its
   * goal is reached, or its first questions are settled and nobody has added anything
   * for a while. One that may not add questions is over once those are settled.
   */
  private finished(causeId: number): boolean {
    const { store, charter, direction, designs } = this.engine;
    // Tasks for one person only are tests and offers to propose: they hold nothing up. Nor does a round about the goal that too few people are there for.
    if (store.db.query("SELECT 1 FROM tasks WHERE cause_id = ? AND for_person IS NULL AND type != ? AND state IN ('open', 'leased', 'submitted') LIMIT 1").get(causeId, GOAL_TASK)) return false;
    if (direction.goal(causeId).reached) return true;
    // Without the designs it asks for, a quiet Quest waits for people rather than closing.
    if (!direction.firstSettled(causeId) || !designs.enough(causeId)) return false;
    if (!charter.config(causeId)!.followUps) return true;
    const { at } = store.db
      .query<{ at: number | null }, [number, string, string, string]>("SELECT max(r.submitted_at) AS at FROM results r JOIN leases l ON l.id = r.lease_id JOIN tasks t ON t.id = l.task_id WHERE t.cause_id = ? AND (t.for_person IS NULL OR t.type IN (?, ?, ?))")
      .get(causeId, DESIGN_TASK, ATTACK_TASK, WEIGH_TASK)!;
    return store.clock() - (at ?? 0) >= QUIET_MS;
  }
}

const sourceOf = ({ key, title, url, retrieved_at, text_sha256 }: SnapshotBody) => ({ key, title, url, retrieved: retrieved_at.slice(0, 10), fingerprint: text_sha256 });

function asksOf({ plugin }: Quest): Pick<SiteQuest, "questions" | "sources"> {
  if (!plugin) return { questions: [], sources: [] };
  const names = new Map(plugin.config.deliverables.flatMap(({ parts }) => parts.map((part) => [part.key, part.name])));
  return {
    questions: (plugin.config.templates ?? []).map(({ parts, source, params }) => ({ name: names.get(parts[0]!)!, question: String(params?.question), source: source! })),
    sources: recordsOf(plugin).map(sourceOf),
  };
}

/** Gives the hub tests made from the sources a cause holds, those its people added too, so that no person has to write or confirm any. Throws if there are too few to tell people apart. */
export function loadStarters(engine: Engine, causeId: number): number {
  const config = engine.charter.config(causeId)!;
  const templates = config.templates ?? [];
  const tests = engine.evidence.sources(causeId).flatMap(({ key, snapshot, body }) => {
    const template = templates.find((t) => t.source === key) ?? templates[0]!;
    const text = engine.evidence.snapshotText(snapshot);
    if (!text || body.not_safe_to_quote) return [];
    const partIds = [engine.charter.partId(causeId, template.parts[0]!)!];
    return starters(text, template.evidenceType).map((test) => ({ ...test, partIds, restsOn: [], base: test.body.snapshot }));
  });
  for (const kind of ["accept", "refuse"]) if (tests.filter((test) => test.expected === kind).length < 4) throw new Error(`${config.key}: its sources give too few tests to accept or to refuse`);
  engine.checks.plant(causeId, tests);
  return tests.length;
}
