// Shared by the decentralized-build tests: an in-memory hub with an injected
// clock, and scripted nodes that sign real envelopes and call the hub's request
// handler directly (the HTTP wrapper is tested separately).
import { randomBytes } from "node:crypto";
import { Hub, type Route, ROUTES } from "../src/api/index.ts";
import { type Engine, HUB_POLICY, loadPlugin, type LoadedPlugin, openEngine, type Plugin, readRules } from "../src/app/engine.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { type ClaimBody, type Draw, type Envelope, generateKeyPair, type KeyPair, open, REVIEW, reviewBody, seal, secretDraw } from "../src/protocol/index.ts";
import { honestReview, type Packet, type TaskSpec, workClaim } from "../src/node/work.ts";

export const PLUGINS = { fixture, kyc };
export const TTL = 1_000;
export const MAX_LEASE = 4_000;
/** How long a review waits for each person drawn for it: as long as a lease lasts. */
export const REVIEW_WAIT = TTL;
/**
 * Tests of other rules say themselves who reviews what, so by default anyone may take any
 * review and every Nth is seeded. This turns on what a hub really does, with its own secret.
 */
export const random = () => ({ reviewWaitMs: REVIEW_WAIT, draw: secretDraw() });
export const FIXED = { reviewWaitMs: 0, draw: (_key: string, below: number) => Math.floor((below - 1) / 2) };

export interface World {
  engine: Engine;
  hub: Hub;
  key: KeyPair;
  loaded: LoadedPlugin;
  causeId: number;
  now: number;
  node: (name?: string, key?: KeyPair) => TestNode;
  close: () => void;
}

export function world(plugin: Plugin = fixture, options: { allow?: Map<string, string>; load?: boolean; reviewWaitMs?: number; draw?: Draw } = {}): World {
  const key = generateKeyPair();
  const w = { now: 1_800_000_000_000 } as World;
  w.key = key;
  w.engine = openEngine(":memory:", { ttlMs: TTL, hubId: key.id, policy: { ...HUB_POLICY, maxLeaseMs: MAX_LEASE }, clock: () => w.now, reviewWaitMs: options.reviewWaitMs ?? FIXED.reviewWaitMs, draw: options.draw ?? FIXED.draw });
  if (options.load !== false) {
    w.loaded = loadPlugin(w.engine, plugin);
    w.causeId = w.loaded.cause.causeId;
  }
  w.hub = new Hub({ ...w.engine, key, allow: options.allow ?? "any", rules: readRules() });
  w.node = (name = "node", key) => new TestNode(w, name, key);
  w.close = () => w.engine.store.close();
  return w;
}

export interface Leased {
  lease: { uid: string; ttl_ms: number; expires_at: number; hard_deadline: number | null; attempt: number; task: string };
  task: { uid: string; type: string; branch: string | null; spec: TaskSpec };
  parts: { uid: string; name: string }[];
  review?: Packet;
}

export class TestNode {
  constructor(
    readonly world: World,
    readonly name: string,
    readonly key: KeyPair = generateKeyPair(),
  ) {}
  get id(): string {
    return this.key.id;
  }

  envelope(route: Route, fields: Record<string, unknown>, key: KeyPair = this.key): Envelope<Record<string, unknown>> {
    const body = { hub: this.world.hub.id, ts: this.world.now, nonce: randomBytes(16).toString("base64url"), ...fields };
    return seal(key, ROUTES[route], 1, body);
  }

  /** Sends anything to a route; returns the status and the hub's reply body after checking its signature. */
  send(route: Route, raw: unknown): { status: number; body: Record<string, unknown> } {
    const { status, reply } = this.world.hub.handle(route, JSON.parse(JSON.stringify(raw)));
    const opened = open(reply);
    if (!opened.ok || opened.envelope.signer !== this.world.hub.id) throw new Error("reply not signed by the hub");
    return { status, body: opened.envelope.body };
  }

  call = (route: Route, fields: Record<string, unknown> = {}) => this.send(route, this.envelope(route, fields));
  register = () => this.call("register", { declared: { model: "scripted", model_version: "1" } });
  lease = (types?: string[]): Leased | null => {
    const { body } = this.call("lease/next", { types });
    if (!body.lease) return null;
    const leased = body as unknown as Leased;
    if (leased.review) this.packets.set(leased.lease.uid, leased.review);
    return leased;
  };
  private readonly packets = new Map<string, Packet>();
  /** Hands in a result; for a review it also signs the statement a bundle publishes. */
  result = (lease: string, payload: unknown) => {
    const packet = this.packets.get(lease);
    const { answer } = (payload ?? {}) as { answer?: string };
    const review_sig = packet && answer !== undefined ? seal(this.key, REVIEW, 1, reviewBody(this.world.hub.id, packet, answer, "scripted", "1")).sig : undefined;
    return this.call("result", { lease, payload, model: "scripted", model_version: "1", review_sig });
  };

  snapshotOf(leased: Leased): { id: string; text: Uint8Array } {
    const id = leased.task.spec.inputs![0]!.snapshot;
    return { id, text: this.world.engine.evidence.snapshotText(id)! };
  }

  /** The claim an honest scripted worker would submit for this lease. */
  claimFor(leased: Leased): ClaimBody {
    const { id, text } = this.snapshotOf(leased);
    return workClaim(leased.task.spec, id, text)!;
  }

  /** Leases once and does the task honestly. Returns what happened, or null if there was nothing to lease. */
  step(types?: string[], notes = `private note of ${this.name}`): { leased: Leased; kind: "work" | "review"; reply: Record<string, unknown>; answer?: string } | null {
    const leased = this.lease(types);
    if (!leased) return null;
    if (leased.review) {
      const review = honestReview(leased.review, this.snapshotOf(leased).text);
      return { leased, kind: "review", answer: review.answer, reply: this.result(leased.lease.uid, { ...review, notes }).body };
    }
    return { leased, kind: "work", reply: this.result(leased.lease.uid, { claims: [this.claimFor(leased)], notes }).body };
  }
}

/** A hub with an allow-list: person -> names of the nodes they run. All nodes are registered. */
export function team<N extends string>(people: Record<string, N[]>, plugin: Plugin = fixture, options: { reviewWaitMs?: number; draw?: Draw } = {}): World & { nodes: Record<N, TestNode> } {
  const members = Object.entries<N[]>(people).flatMap(([person, names]) => names.map((name) => ({ person, name, key: generateKeyPair() })));
  const w = world(plugin, { ...options, allow: new Map(members.map(({ key, person }) => [key.id, person])) });
  const nodes = Object.fromEntries(members.map(({ name, key }) => [name, w.node(name, key)])) as Record<N, TestNode>;
  for (const node of Object.values<TestNode>(nodes)) node.register();
  return Object.assign(w, { nodes });
}

/** Every node takes turns until a whole round passes with nothing to lease. Returns the number of steps taken. */
export function drain(nodes: TestNode[], types?: string[]): number {
  let steps = 0;
  for (let quiet = 0; quiet < nodes.length; ) {
    for (const node of nodes) {
      if (node.step(types)) {
        steps++;
        quiet = 0;
      } else quiet++;
    }
    if (steps > 500) throw new Error("drain did not settle");
  }
  return steps;
}

/** A hub whose cause has been worked to completion by three honest nodes. */
export function finished(plugin: Plugin = fixture): World & { nodes: TestNode[] } {
  const w = world(plugin);
  const nodes = ["a", "b", "c"].map((name) => w.node(name));
  for (const node of nodes) node.register();
  drain(nodes);
  return Object.assign(w, { nodes });
}

export const ops = (w: World, op: string) =>
  w.engine.store
    .events()
    .filter((event) => event.op === op)
    .map((event) => ({ ...event, data: JSON.parse(event.after ?? "{}") as Record<string, unknown> }));
