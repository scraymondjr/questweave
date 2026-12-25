// Node side. A worker's only link to a hub: outbound HTTP requests, each signed
// with the node's own key. This file depends on the protocol library and the
// documented API, and on no hub code.
import { randomBytes } from "node:crypto";
import { contentId, type Envelope, type KeyPair, open, seal } from "../protocol/index.ts";

const API_VERSION = 1;

export interface Answer {
  status: number;
  /** The hub's signed reply body. */
  body: Record<string, unknown>;
}

export class HubClient {
  constructor(
    readonly url: string,
    /** The hub key this node expects to be talking to. */
    readonly hubId: string,
    readonly key: KeyPair,
  ) {}

  /** Builds a signed request envelope without sending it. */
  envelope(type: string, fields: Record<string, unknown>): Envelope<Record<string, unknown>> {
    return seal(this.key, type, API_VERSION, { hub: this.hubId, ts: Date.now(), nonce: randomBytes(16).toString("base64url"), ...fields });
  }

  /** Sends any JSON to a route and returns the reply, after checking the hub signed it. */
  async send(route: string, envelope: unknown): Promise<Answer> {
    const response = await fetch(`${this.url}/v1/${route}`, { method: "POST", body: JSON.stringify(envelope) });
    const opened = open(await response.json());
    if (!opened.ok || opened.envelope.signer !== this.hubId) throw new Error(`reply to ${route} is not signed by the expected hub`);
    return { status: response.status, body: opened.envelope.body };
  }

  register = (declared: Record<string, unknown>) =>
    this.send("register", this.envelope("Register", { declared, attestation: "I run this under my own provider terms." }));
  leaseNext = (filter: { causes?: string[]; types?: string[] } = {}) => this.send("lease/next", this.envelope("LeaseRequest", filter));
  heartbeat = (lease: string) => this.send("lease/heartbeat", this.envelope("Heartbeat", { lease }));
  release = (lease: string, reason: string) => this.send("lease/release", this.envelope("Release", { lease, reason }));
  result = (lease: string, payload: unknown, model: string, modelVersion: string) =>
    this.send("result", this.envelope("Result", { lease, payload, model, model_version: modelVersion }));

  /** Fetches a pinned snapshot by content id and checks the bytes against it before using them. */
  async snapshot(id: string): Promise<Uint8Array> {
    const response = await fetch(`${this.url}/v1/snapshots/${id}`);
    if (!response.ok) throw new Error(`snapshot ${id}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (contentId(bytes) !== id) throw new Error(`snapshot ${id}: the hub sent bytes with a different hash`);
    return bytes;
  }
}
