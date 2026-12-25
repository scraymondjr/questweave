// L3. Importing another hub's commons bundle. The bundle is a folder of files;
// the exporting hub is never contacted. Everything is verified through N0
// before a single row is written, and deterministic receipts are re-run here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runChecker, verifyBundle } from "../protocol/index.ts";
import type { Evidence } from "./evidence.ts";

/** Reads every file under a folder into memory, keyed by its path with "/" separators. */
export function readBundleDir(dir: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const walk = (folder: string, prefix: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isDirectory()) walk(join(folder, entry.name), `${prefix}${entry.name}/`);
      else files.set(prefix + entry.name, new Uint8Array(readFileSync(join(folder, entry.name))));
    }
  };
  walk(dir, "");
  return files;
}

export interface ImportReport {
  ok: boolean;
  problems: string[];
  hub: string | null;
  manifest: string | null;
  imported: string[];
  alreadyHeld: string[];
  /** Claims left out because their snapshot text was neither in the bundle nor pinned here. */
  skipped: { claim: string; reason: string }[];
  links: number;
}

/**
 * Imports the verified claims of a bundle into a cause as `imported`: checked
 * here by code, with the exporting hub's review status foreign. `expectHub`
 * is the key the importer already trusts to have signed it. A bundle with any
 * problem is refused whole, and the refusal logged.
 */
export function importBundle(
  evidence: Evidence,
  causeId: number,
  files: Map<string, Uint8Array>,
  expectHub: string,
  actor = "owner",
): ImportReport {
  const store = evidence.store;
  const bundle = verifyBundle(files, expectHub);
  const report: ImportReport = {
    ok: bundle.ok,
    problems: bundle.problems,
    hub: bundle.manifest?.hub ?? null,
    manifest: bundle.manifestId,
    imported: [],
    alreadyHeld: [],
    skipped: [],
    links: 0,
  };
  return store.write((now) => {
    if (!bundle.ok || !bundle.manifest) {
      store.log(now, causeId, actor, "bundle.refuse", `bundle:${bundle.manifestId ?? "unreadable"}`, null, {
        expected_hub: expectHub,
        problems: bundle.problems.slice(0, 20),
      });
      return report;
    }
    const hub = bundle.manifest.hub;
    for (const source of bundle.sources) {
      const text = bundle.texts.get(source.body.text_sha256);
      if (text) evidence.pinSnapshot(causeId, source.body, text, hub);
      else evidence.recordSource(causeId, source.body, hub);
    }
    const held = new Set<string>();
    for (const claim of bundle.claims) {
      let rerun: string = bundle.reruns.get(claim.id) ?? "unavailable";
      if (rerun === "unavailable") {
        // The bundle may not carry this text; a copy pinned here with the same hash serves as well.
        const local = evidence.snapshotText(claim.body.snapshot);
        const receipts = bundle.receipts.filter((receipt) => receipt.body.claim === claim.id);
        if (local && receipts.every((receipt) => runChecker(receipt.body.checker, local, claim.body)?.outcome === receipt.body.outcome)) {
          rerun = "pass_local_snapshot";
        }
      }
      if (rerun === "unavailable") {
        report.skipped.push({ claim: claim.id, reason: "snapshot text is not in the bundle or pinned here, so its checks cannot be re-run" });
        continue;
      }
      const receipts = bundle.receipts.filter((receipt) => receipt.body.claim === claim.id).map((receipt) => receipt.id);
      const { uid, added } = evidence.insertImported(causeId, claim.body, hub, {
        manifest: bundle.manifestId,
        rerun,
        receipts,
        foreign_status: claim.status,
      });
      (added ? report.imported : report.alreadyHeld).push(uid);
      held.add(uid);
    }
    for (const link of bundle.links) {
      if (held.has(link.from) && held.has(link.to) && evidence.link(causeId, link.from, link.to, link.kind, actor)) report.links++;
    }
    store.log(now, causeId, actor, "bundle.import", `bundle:${bundle.manifestId}`, null, {
      hub,
      checkpoint: bundle.manifest.checkpoint,
      imported: report.imported.length,
      already_held: report.alreadyHeld.length,
      skipped: report.skipped.length,
      links: report.links,
    });
    return report;
  });
}
