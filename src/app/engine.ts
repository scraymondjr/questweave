// Composition root. The one place that knows every layer and wires cause
// plug-ins into the core; no core layer imports a cause.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Allocator, Designs, Direction } from "../allocation/index.ts";
import type { CauseConfig, LoadedCause } from "../charter/index.ts";
import { Charter } from "../charter/index.ts";
import { Checks, Standing } from "../checks/index.ts";
import { Evidence, readManifest, snapshotBody, type SnapshotCheck, verifySnapshot } from "../evidence/index.ts";
import { sourceText } from "../origin/index.ts";
import { type Draw, generateKeyPair, isKeyId, type KeyPair, READING_TASK, secretDraw, type TierRules } from "../protocol/index.ts";
import { LeaseQueue, type QueuePolicy } from "../queue/index.ts";
import { type Clock, Store } from "../store/index.ts";
import { type PlantedSet, readPlanted, unusable } from "./planted.ts";

export const ROOT = join(import.meta.dir, "../..");

/** The rulebook for nodes that this build runs by. */
export const readRules = (): Uint8Array => new Uint8Array(readFileSync(join(ROOT, "PROTOCOL.md")));

/** Lease limits a hub runs with unless told otherwise. */
export const HUB_POLICY: Partial<QueuePolicy> = { maxAttempts: 3, noReLease: true, maxActiveLeases: 1 };

export interface Engine {
  store: Store;
  charter: Charter;
  queue: LeaseQueue;
  evidence: Evidence;
  checks: Checks;
  standing: Standing;
  direction: Direction;
  designs: Designs;
  allocator: Allocator;
}

export function openEngine(path: string, options: { ttlMs: number; policy?: Partial<QueuePolicy>; clock?: Clock; hubId?: string; actor?: string; reviewWaitMs?: number; draw?: Draw; tierRules?: TierRules }): Engine {
  const store = new Store(path, { clock: options.clock, hubId: options.hubId });
  const charter = new Charter(store, options.actor);
  const queue = new LeaseQueue(store, charter, { ttlMs: options.ttlMs, policy: options.policy, actor: options.actor });
  const evidence = new Evidence(store, charter);
  const draw = options.draw ?? secretDraw();
  const checks = new Checks(store, charter, queue, evidence, draw, options.tierRules);
  const standing = new Standing(store, queue, checks);
  const designs = new Designs(store, charter, queue, evidence, checks, standing, draw);
  const direction = new Direction(store, charter, queue, evidence, checks, standing, draw, designs);
  const allocator = new Allocator(store, charter, queue, evidence, checks, standing, options.reviewWaitMs ?? options.ttlMs, direction, designs);
  return { store, charter, queue, evidence, checks, standing, direction, designs, allocator };
}

/** What a cause plug-in module exports. */
export interface Plugin {
  config: CauseConfig;
  /** Folder of pinned snapshots, relative to the repository root. */
  snapshots: string;
  /** Keys of those it uses; left out, all of them. */
  sources?: string[];
}
/** The records of the pinned sources a plug-in uses. */
export const recordsOf = ({ snapshots, sources }: Plugin) => readManifest(join(ROOT, snapshots)).snapshots.filter((record) => sources?.includes(record.key) ?? true);

export interface LoadedPlugin {
  cause: LoadedCause;
  snapshots: SnapshotCheck[];
  planned: number;
}

/**
 * Reads, where they were published, the sources of a cause whose text is neither in
 * the repository nor in the database. `problems` says which could not be read.
 */
export async function readSources(engine: Engine, plugin: Plugin): Promise<{ texts: Map<string, Uint8Array>; problems: string[] }> {
  const dir = join(ROOT, plugin.snapshots);
  const texts = new Map<string, Uint8Array>();
  const problems: string[] = [];
  const missing = recordsOf(plugin).filter((record) => !existsSync(join(dir, record.text_file)) && !engine.evidence.snapshotText(record.text_sha256));
  await Promise.all(
    missing.map(async (record) => {
      try {
        texts.set(record.text_sha256, await sourceText(record));
      } catch (error) {
        problems.push(`source ${record.key}: ${(error as Error).message}`);
      }
    }),
  );
  return { texts, problems };
}

/**
 * Loads a cause from its plug-in: the charter (refused if it names no
 * deliverable), then each pinned snapshot that verifies against its recorded
 * hashes, then the first plan. A snapshot that does not verify is not pinned.
 * `texts` are those that were read at their sources, by content id.
 */
export function loadPlugin(engine: Engine, plugin: Plugin, texts = new Map<string, Uint8Array>(), amend = false): LoadedPlugin {
  const cause = engine.charter.load(plugin.config, amend);
  const dir = join(ROOT, plugin.snapshots);
  const records = recordsOf(plugin);
  const unsafe = plugin.config.templates?.find((t) => records.some((record) => record.key === t.source && record.not_safe_to_quote));
  if (unsafe) throw new Error(`template ${unsafe.key}: its source ${unsafe.source} is marked not safe to quote`);
  const snapshots = records.map((record) => {
    const check = verifySnapshot(dir, record, texts.get(record.text_sha256) ?? engine.evidence.snapshotText(record.text_sha256));
    if (check.ok && check.text) engine.evidence.pinSnapshot(cause.causeId, snapshotBody(record), check.text);
    return check;
  });
  const planned = engine.allocator.plan(cause.causeId).length;
  return { cause, snapshots, planned };
}

/** Reads for itself each source that people approved, so that questions about it can be asked. One that cannot be read, or reads otherwise here, is turned down. Returns how many it now holds. */
export async function readApproved(engine: Engine, causeId: number, read = sourceText): Promise<number> {
  let held = 0;
  for (const { id, source } of engine.direction.toRead(causeId)) {
    try {
      engine.evidence.pinSnapshot(causeId, source, await read(source));
      held++;
    } catch (error) {
      engine.direction.unreadable(causeId, id, (error as Error).message);
    }
  }
  return held;
}

/** Whether the cause asks for readings, and so needs planted ones to settle them. */
export const hasReadings = (plugin: Plugin): boolean => plugin.config.templates?.some((t) => t.type === READING_TASK) ?? false;

/**
 * Gives the hub the operator's planted readings from a private file. Throws if
 * the file is malformed. A set that could not catch a fixed answer is not
 * loaded; `problem` then says why, and the hub settles no reading.
 */
export function loadPlanted(engine: Engine, plugin: Plugin, loaded: LoadedPlugin, path: string): { set: PlantedSet; problem: string | null } {
  const { causeId } = loaded.cause;
  const set = readPlanted(path, { config: plugin.config, text: (key) => loaded.snapshots.find((s) => s.key === key && s.ok)?.text ?? null });
  const problem = unusable(set);
  if (!problem) {
    const ids = (keys: string[]) => keys.map((key) => engine.charter.partId(causeId, key)!);
    const plant = set.confirmed.map(({ body, expected, partKeys, restsOn }) => ({ body, expected, partIds: ids(partKeys), restsOn: ids(restsOn) }));
    engine.checks.plant(causeId, plant);
  }
  return { set, problem };
}

/** Reads a key pair from a file, creating it (readable by the owner only) if absent. */
export function loadOrCreateKey(path: string): KeyPair {
  if (existsSync(path)) {
    const pair = JSON.parse(readFileSync(path, "utf8")) as KeyPair;
    if (!isKeyId(pair.id) || typeof pair.secret !== "string") throw new Error(`${path} is not a key file`);
    return pair;
  }
  const pair = generateKeyPair();
  writeFileSync(path, `${JSON.stringify(pair)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return pair;
}

export const dataPaths = (dir: string) => ({ db: join(dir, "hub.sqlite"), key: join(dir, "hub.key.json"), commons: join(dir, "commons") });
