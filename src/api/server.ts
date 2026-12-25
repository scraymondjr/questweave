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
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function serveHub(hub: Hub, options: ServerOptions): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: options.port,
    // Named fetch by Bun: this is the handler for incoming requests, not an outbound call.
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      if (!path.startsWith("/v1/")) return json(404, { error: "not_found" });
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
        const { status, reply } = hub.handle(rest as Route, raw);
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
