// Node side. A worker's only link to a hub: outbound HTTP requests, each signed
// with the node's own key. Sources it reads where they were published. This file depends on the protocol library and the
// documented API, and on no hub code.
import { randomBytes } from "node:crypto";
import { readNew, sourceText } from "../origin/index.ts";
import { type ClaimBody, contentId, type Envelope, type KeyPair, open, READING_REVIEW, type ReadingAnswers, readingReviewBody, REVIEW, reviewBody, type Rulebook, seal, type SnapshotBody } from "../protocol/index.ts";

const API_VERSION = 1;
/** How long to wait when the hub says there are too many requests, and how often to try again. Its count starts afresh every minute. */
const BUSY_WAIT_MS = 10_000;
const BUSY_TRIES = 12;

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
    private readonly busyWaitMs = BUSY_WAIT_MS,
    /** Folder in which texts that were read are kept for next time. */
    private readonly sources?: string,
  ) {}

  /** Builds a signed request envelope without sending it. */
  envelope(type: string, fields: Record<string, unknown>): Envelope<Record<string, unknown>> {
    return seal(this.key, type, API_VERSION, { hub: this.hubId, ts: Date.now(), nonce: randomBytes(16).toString("base64url"), ...fields });
  }

  /** Sends any JSON to a route and returns the reply, after checking the hub signed it. */
  async send(route: string, envelope: unknown): Promise<Answer> {
    const post = (body: unknown) => fetch(`${this.url}/v1/${route}`, { method: "POST", body: JSON.stringify(body) });
    let response = await post(envelope);
    for (let i = 0; response.status === 429 && i < BUSY_TRIES; i++) {
      await Bun.sleep(this.busyWaitMs);
      // Signed again: the first one may be too old by now.
      const { type, body } = envelope as Envelope<Record<string, unknown>>;
      response = await post(this.envelope(type, { ...body, ts: Date.now(), nonce: randomBytes(16).toString("base64url") }));
    }
    const opened = open(await response.json());
    if (!opened.ok || opened.envelope.signer !== this.hubId) throw new Error(`reply to ${route} is not signed by the expected hub`);
    return { status: response.status, body: opened.envelope.body };
  }

  /** The hub's signed description of itself, including the rulebook it runs by. */
  info = () => this.read("hub");

  private async get(path: string): Promise<Response> {
    let response = await fetch(`${this.url}/v1/${path}`);
    for (let i = 0; response.status === 429 && i < BUSY_TRIES; i++) {
      await Bun.sleep(this.busyWaitMs);
      response = await fetch(`${this.url}/v1/${path}`);
    }
    return response;
  }

  private async read(path: string): Promise<Record<string, unknown>> {
    const opened = open(await (await this.get(path)).json());
    if (!opened.ok || opened.envelope.signer !== this.hubId) throw new Error(`the answer to ${path} is not signed by the expected hub`);
    return opened.envelope.body;
  }

  register = (declared: Record<string, unknown>, follows?: Rulebook) =>
    this.send("register", this.envelope("Register", { declared, follows, attestation: "I run this under my own provider terms." }));
  leaseNext = (filter: { causes?: string[]; types?: string[]; exclude?: string[] } = {}) => this.send("lease/next", this.envelope("LeaseRequest", filter));
  heartbeat = (lease: string) => this.send("lease/heartbeat", this.envelope("Heartbeat", { lease }));
  release = (lease: string, reason: string) => this.send("lease/release", this.envelope("Release", { lease, reason }));
  result = (lease: string, payload: unknown, model: string, modelVersion: string) =>
    this.send("result", this.envelope("Result", { lease, payload, model, model_version: modelVersion }));
  /** Hands in a review, with a signature over the statement that a bundle will publish: the claim, the answer and the model. */
  review = (lease: string, packet: { claim: ClaimBody; rubric: { id: string } }, payload: { answer: string; reason: string }, model: string, modelVersion: string) => {
    const { sig } = seal(this.key, REVIEW, 1, reviewBody(this.hubId, packet, payload.answer, model, modelVersion));
    return this.send("result", this.envelope("Result", { lease, payload, model, model_version: modelVersion, review_sig: sig }));
  };

  /** The same for a review of a reading: the signature covers all four answers and which bytes were shown. */
  readingReview = (lease: string, packet: Parameters<typeof readingReviewBody>[1], answers: ReadingAnswers, model: string, modelVersion: string) => {
    const { sig } = seal(this.key, READING_REVIEW, 1, readingReviewBody(this.hubId, packet, answers, model, modelVersion));
    return this.send("result", this.envelope("Result", { lease, payload: { answers }, model, model_version: modelVersion, review_sig: sig }));
  };

  /** Reads a page or document the hub does not know yet, to propose it. */
  newSource = (url: string, title: string) => readNew(url, title);

  /** Reads a source by the content id of its text: at its publisher, or from the hub if that keeps a copy. The text is checked against the id before it is used. */
  async snapshot(id: string): Promise<Uint8Array> {
    const source = (await this.read(`sources/${id}`)).source as SnapshotBody;
    if (source.text_sha256 !== id) throw new Error(`snapshot ${id}: the hub sent the record of another source`);
    if (!source.copy_kept) return sourceText(source, this.sources);
    const response = await this.get(`snapshots/${id}`);
    if (!response.ok) throw new Error(`snapshot ${id}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (contentId(bytes) !== id) throw new Error(`snapshot ${id}: the hub sent bytes with a different hash`);
    return bytes;
  }
}
