// L7. The hub's HTTP surface on 127.0.0.1. Nodes connect out to it; it opens no
// connection to anyone.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { isContentId } from "../protocol/index.ts";
import { type Hub, ROUTES, type Route } from "./hub.ts";

const MAX_BODY_BYTES = 1_000_000;

export interface ServerOptions {
  port: number;
  /** Folder with the latest exported bundle, served read-only under /v1/commons/. */
  commonsDir?: string;
  /** Address to listen on. Left out, only this machine can connect. */
  host?: string;
  /** Header in which a proxy in front of the hub names the caller. Set it only behind one: otherwise a caller could make it up. */
  callerHeader?: string;
  /** The website: the page at a path, or null if there is none. Left out, there is no website. */
  page?: (path: string) => { type: string; body: string } | null;
}

/** Requests one address may make in a minute, on a hub that others can reach. A worker makes one every few seconds, and several may share an address. */
export const REQUESTS_PER_MINUTE = 600;
/** Refused requests are logged for good, so strangers may cause only this many a minute altogether. */
export const REFUSED_PER_MINUTE = 120;

/** Counts per key in the current minute. */
class Minute {
  private at = 0;
  private counts = new Map<string, number>();
  add(key: string): number {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== this.at) [this.at, this.counts] = [now, new Map()];
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return count;
  }
  get(key: string): number {
    return Math.floor(Date.now() / 60_000) === this.at ? (this.counts.get(key) ?? 0) : 0;
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function serveHub(hub: Hub, options: ServerOptions): ReturnType<typeof Bun.serve> {
  const open = options.host !== undefined || options.callerHeader !== undefined;
  const callers = new Minute();
  const refused = new Minute();
  return Bun.serve({
    hostname: options.host ?? "127.0.0.1",
    port: options.port,
    maxRequestBodySize: MAX_BODY_BYTES,
    // Named fetch by Bun: this is the handler for incoming requests, not an outbound call.
    fetch: async (request, server) => {
      const path = new URL(request.url).pathname;
      const caller = (options.callerHeader && request.headers.get(options.callerHeader)) || server.requestIP(request)?.address || "unknown";
      if (open && callers.add(caller) > REQUESTS_PER_MINUTE) return json(429, { error: "too_many_requests" });
      if (!path.startsWith("/v1/")) {
        const page = request.method === "GET" && options.page?.(path);
        return page ? new Response(page.body, { headers: { "content-type": page.type, "cache-control": "max-age=60" } }) : json(404, { error: "not_found" });
      }
      const rest = path.slice(4);
      try {
        if (request.method === "GET") return get(hub, rest, options);
        if (request.method !== "POST" || !(rest in ROUTES)) return json(404, { error: "not_found" });
        const text = await request.text();
        if (text.length > MAX_BODY_BYTES) return json(413, { error: "too_large" });
        let raw: unknown = null;
        try {
          raw = JSON.parse(text);
        } catch {
          // Unparseable input is refused, and logged, as malformed.
        }
        // Only a key that is let in may still write to the log once strangers have used up their share.
        if (open && refused.get("all") >= REFUSED_PER_MINUTE && !hub.knows(raw)) return json(429, { error: "too_many_requests" });
        const { status, reply } = hub.handle(rest as Route, raw);
        if (status !== 200 && !hub.knows(raw)) refused.add("all");
        return json(status, reply);
      } catch (error) {
        console.error(`hub error on ${request.method} ${path}:`, error);
        return json(500, { error: "internal" });
      }
    },
  });
}

function get(hub: Hub, rest: string, options: ServerOptions): Response {
  if (rest === "hub") return json(200, hub.info());
  if (rest === "claims") return json(200, hub.claims());
  if (rest === "protocol") return new Response(hub.rules(), { headers: { "content-type": "text/markdown; charset=utf-8" } });
  if (rest === "decisions") return json(200, hub.decisions());
  if (rest.startsWith("sources/")) {
    const source = hub.source(decodeURIComponent(rest.slice("sources/".length)));
    return source ? json(200, source) : json(404, { error: "not_found" });
  }
  if (rest.startsWith("snapshots/")) {
    const id = decodeURIComponent(rest.slice("snapshots/".length));
    const bytes = isContentId(id) ? hub.snapshot(id) : null;
    if (!bytes) return json(404, { error: "not_found" });
    return new Response(bytes, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (rest.startsWith("commons/") && options.commonsDir) {
    const root = normalize(options.commonsDir);
    const file = normalize(join(root, decodeURIComponent(rest.slice("commons/".length))));
    if (file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile()) return new Response(readFileSync(file));
  }
  return json(404, { error: "not_found" });
}
