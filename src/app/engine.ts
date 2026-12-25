// Composition root. The one place that knows every layer and wires cause
// plug-ins into the core; no core layer imports a cause.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Allocator } from "../allocation/index.ts";
import type { CauseConfig, LoadedCause } from "../charter/index.ts";
import { Charter } from "../charter/index.ts";
import { Checks } from "../checks/index.ts";
import { Evidence, readManifest, snapshotBody, type SnapshotCheck, verifySnapshot } from "../evidence/index.ts";
import { generateKeyPair, isKeyId, type KeyPair } from "../protocol/index.ts";
import { LeaseQueue, type QueuePolicy } from "../queue/index.ts";
import { type Clock, Store } from "../store/index.ts";

export const ROOT = join(import.meta.dir, "../..");

/** Lease limits a hub runs with unless told otherwise. */
export const HUB_POLICY: Partial<QueuePolicy> = { maxAttempts: 3, noReLease: true, maxActiveLeases: 1 };

export interface Engine {
  store: Store;
  charter: Charter;
  queue: LeaseQueue;
  evidence: Evidence;
  checks: Checks;
  allocator: Allocator;
}

export function openEngine(path: string, options: { ttlMs: number; policy?: Partial<QueuePolicy>; clock?: Clock; hubId?: string; actor?: string }): Engine {
  const store = new Store(path, { clock: options.clock, hubId: options.hubId });
  const charter = new Charter(store, options.actor);
  const queue = new LeaseQueue(store, charter, { ttlMs: options.ttlMs, policy: options.policy, actor: options.actor });
  const evidence = new Evidence(store, charter);
  const checks = new Checks(store, charter, queue, evidence);
  const allocator = new Allocator(store, charter, queue, evidence, checks);
  return { store, charter, queue, evidence, checks, allocator };
}

/** What a cause plug-in module exports. */
export interface Plugin {
  config: CauseConfig;
  /** Folder of pinned snapshots, relative to the repository root. */
  snapshots: string;
}

export interface LoadedPlugin {
  cause: LoadedCause;
  snapshots: SnapshotCheck[];
  planned: number;
}

/**
 * Loads a cause from its plug-in: the charter (refused if it names no
 * deliverable), then each pinned snapshot that verifies against its recorded
 * hashes, then the first plan. A snapshot that does not verify is not pinned.
 */
export function loadPlugin(engine: Engine, plugin: Plugin, root = ROOT): LoadedPlugin {
  const cause = engine.charter.load(plugin.config);
  const dir = join(root, plugin.snapshots);
  const snapshots = readManifest(dir).snapshots.map((record) => {
    const check = verifySnapshot(dir, record);
    if (check.ok && check.text) engine.evidence.pinSnapshot(cause.causeId, snapshotBody(record), check.text);
    return check;
  });
  const planned = engine.allocator.plan(cause.causeId).length;
  return { cause, snapshots, planned };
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
