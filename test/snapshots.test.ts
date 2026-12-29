// L3: pinned snapshots. Uses only the local files; nothing here touches the network.
import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../src/app/engine.ts";
import { PLUGINS } from "../src/app/plugins.ts";
import * as kyc from "../src/causes/kyc/index.ts";
import { readManifest, snapshotBody, verifySnapshot, verifySnapshotDir } from "../src/evidence/index.ts";
import { contentId, htmlToText, OPEN_RIGHTS, tidyLines } from "../src/protocol/index.ts";
import { ops, world } from "./helpers.ts";

const DIR = join(ROOT, kyc.snapshots);
const manifest = readManifest(DIR);

function withCopy<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "snapshots-"));
  try {
    cpSync(DIR, dir, { recursive: true });
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const flip = (path: string, at: number) => {
  const bytes = readFileSync(path);
  bytes[at]! ^= 0x01;
  writeFileSync(path, bytes);
};

test("all eight targets are pinned, each with URL, retrieval date, both hashes, extraction and rights status", () => {
  expect(manifest.snapshots.map((record) => record.key)).toEqual([
    "cfr-31-1020-220", "usc-31-5318", "shultz-416-us-21", "miller-425-us-435",
    "skinner-489-us-602", "carpenter-585-us-296", "nsbu-ca11-24-10736", "rfpa-12-usc-ch35",
  ]);
  for (const record of manifest.snapshots) {
    expect(record.url).toMatch(/^https:\/\/(www\.ecfr\.gov|www\.govinfo\.gov|tile\.loc\.gov|www\.supremecourt\.gov|media\.ca11\.uscourts\.gov)\//);
    expect(Number.isNaN(Date.parse(record.retrieved_at))).toBe(false);
    expect(record.raw_sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(record.text_sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(["html-text-v1", "pdfjs-text-v1"]).toContain(record.extraction);
    expect(record.rights_status).toBe("public_domain");
  }
  // They may be copied, but are linked to like any other source.
  expect(OPEN_RIGHTS).toContain("public_domain");
  expect(manifest.snapshots.filter((record) => record.copy_kept)).toEqual([]);
  const gaps = JSON.parse(readFileSync(join(DIR, "gaps.json"), "utf8")) as { gaps: unknown[]; refused: { tried: { outcome: string }[] }[] };
  expect(gaps.gaps).toEqual([]);
  expect(gaps.refused.flatMap((entry) => entry.tried).length).toBeGreaterThanOrEqual(5);
});

test("a snapshot whose text is not safe to quote is flagged, says so in its title and lead, and no task quotes it", () => {
  const unsafe = manifest.snapshots.filter((record) => record.note?.includes("NOT SAFE TO QUOTE")).map((record) => record.key);
  expect(unsafe).toEqual(["shultz-416-us-21"]);
  expect(manifest.snapshots.filter((record) => record.not_safe_to_quote).map((record) => record.key)).toEqual(unsafe);
  const { leads } = kyc.config.extra as { leads: { source: string; name: string }[] };
  for (const key of unsafe) {
    expect(manifest.snapshots.find((record) => record.key === key)!.title).toContain("not safe to quote");
    expect(leads.find((lead) => lead.source === key)!.name).toContain("not safe to quote");
    expect(kyc.config.templates!.map((template) => template.source)).not.toContain(key);
  }
});

test("the repository holds no copy of a source but those marked as kept, and those are free to copy", () => {
  const tracked = new Set(Bun.spawnSync(["git", "ls-files", "snapshots"], { cwd: ROOT }).stdout.toString().split("\n"));
  for (const { snapshots } of Object.values(PLUGINS)) {
    for (const record of readManifest(join(ROOT, snapshots)).snapshots) {
      expect(tracked.has(`${snapshots}/${record.text_file}`)).toBe(record.copy_kept !== undefined);
      expect(tracked.has(`${snapshots}/${record.raw_file}`)).toBe(record.copy_kept !== undefined);
      if (record.copy_kept) expect([...OPEN_RIGHTS, "fixture_original"]).toContain(record.rights_status);
    }
  }
});

test("every pinned snapshot verifies from the local files", () => {
  const checks = verifySnapshotDir(DIR);
  expect(checks).toHaveLength(8);
  for (const check of checks) expect(check).toMatchObject({ ok: true, problems: [] });
});

test("a one-byte change to any snapshot's text is detected", () => {
  withCopy((dir) => {
    for (const record of manifest.snapshots) {
      const size = readFileSync(join(dir, record.text_file)).length;
      for (const at of [0, Math.floor(size / 2), size - 1]) {
        flip(join(dir, record.text_file), at);
        const check = verifySnapshot(dir, record);
        expect(check.ok).toBe(false);
        expect(check.text).toBeNull();
        expect(check.problems[0]).toContain(`text file ${record.text_file} hashes to`);
        flip(join(dir, record.text_file), at);
      }
      expect(verifySnapshot(dir, record).ok).toBe(true);
    }
  });
});

test("a one-byte change to the retrieved bytes is detected", () => {
  withCopy((dir) => {
    for (const record of manifest.snapshots) {
      flip(join(dir, record.raw_file), 100);
      expect(verifySnapshot(dir, record).problems[0]).toContain(`raw file ${record.raw_file} hashes to`);
    }
  });
});

test("truncated, appended-to, swapped and missing files are detected", () => {
  withCopy((dir) => {
    const [a, b] = manifest.snapshots as [(typeof manifest.snapshots)[0], (typeof manifest.snapshots)[0]];
    const size = readFileSync(join(dir, a.text_file)).length;
    truncateSync(join(dir, a.text_file), size - 1);
    expect(verifySnapshot(dir, a).ok).toBe(false);
    cpSync(join(DIR, a.text_file), join(dir, a.text_file));
    writeFileSync(join(dir, a.text_file), "\n", { flag: "a" });
    expect(verifySnapshot(dir, a).ok).toBe(false);
    cpSync(join(DIR, a.text_file), join(dir, a.text_file));
    expect(verifySnapshot(dir, a).ok).toBe(true);
    renameSync(join(dir, a.text_file), join(dir, "swap"));
    renameSync(join(dir, b.text_file), join(dir, a.text_file));
    renameSync(join(dir, "swap"), join(dir, b.text_file));
    expect(verifySnapshot(dir, a).ok).toBe(false);
    expect(verifySnapshot(dir, b).ok).toBe(false);
    rmSync(join(dir, a.text_file));
    expect(verifySnapshot(dir, a).problems).toContain(`text file ${a.text_file} is missing`);
    // A text held elsewhere serves as well, if it is the pinned one.
    expect(verifySnapshot(dir, a, new Uint8Array(readFileSync(join(DIR, a.text_file)))).ok).toBe(true);
    expect(verifySnapshot(dir, a, new Uint8Array(readFileSync(join(DIR, b.text_file)))).ok).toBe(false);
    // The bytes as served may be missing, but not where a copy is kept.
    cpSync(join(DIR, a.text_file), join(dir, a.text_file));
    rmSync(join(dir, a.raw_file));
    expect(verifySnapshot(dir, a).ok).toBe(true);
    expect(verifySnapshot(dir, { ...a, copy_kept: "for this test" }).ok).toBe(false);
  });
});

test("editing the manifest's hash to match altered text is caught by re-running the extraction", () => {
  withCopy((dir) => {
    const record = manifest.snapshots.find((r) => r.extraction === "html-text-v1")!;
    const path = join(dir, record.text_file);
    writeFileSync(path, readFileSync(path, "utf8").replace("1020.220", "1020.221"));
    const forged = { ...record, text_sha256: contentId(readFileSync(path)) };
    expect(verifySnapshot(dir, forged).problems).toEqual(["the text is not what html-text-v1 extracts from the raw bytes"]);
  });
});

test("html-text-v1 is deterministic and documented step by step", () => {
  const html = `<!doctype html><html><head><title>T</title><style>p{}</style></head><body>
    <!-- gone --><script>var x = "<p>no</p>";</script>
    <h1>Rule&nbsp;1 &amp; 2</h1><p>First   <b>bold</b>\n line.</p><ul><li>one</li><li>two &#167; &#x2014; &sect;</li></ul>
    <div>caf&eacute; e&#769; &unknown;</div></body></html>`;
  const text = htmlToText(new TextEncoder().encode(html));
  expect(text).toBe("Rule 1 & 2\nFirst bold line.\none\ntwo \u00a7 \u2014 \u00a7\ncaf\u00e9 \u00e9 &unknown;\n");
  expect(htmlToText(new TextEncoder().encode(html))).toBe(text);
  expect(tidyLines("a \u00a0 b\r\n\r\n\tc\f d")).toBe("a b\nc\nd\n");
});

test("the hub pins only text that matches its recorded hash; a mismatch is refused and logged", () => {
  const w = world(kyc);
  expect(w.loaded.snapshots.every((check) => check.ok)).toBe(true);
  expect(w.engine.evidence.sources(w.causeId)).toHaveLength(8);
  expect(ops(w, "snapshot.pin")).toHaveLength(8);
  for (const record of manifest.snapshots) {
    const text = w.engine.evidence.snapshotText(record.text_sha256)!;
    expect(contentId(text)).toBe(record.text_sha256);
    expect(w.engine.evidence.sourceByKey(w.causeId, record.key)!.body).toEqual(snapshotBody(record));
  }
  const record = manifest.snapshots[0]!;
  const altered = new Uint8Array(readFileSync(join(DIR, record.text_file)));
  altered[10]! ^= 1;
  const fresh = world(kyc, { load: false });
  const cause = fresh.engine.charter.load(kyc.config);
  expect(() => fresh.engine.evidence.pinSnapshot(cause.causeId, snapshotBody(record), altered)).toThrow("text hashes to");
  expect(ops(fresh, "snapshot.refuse")[0]!.data).toMatchObject({ key: record.key, reason: "hash_mismatch" });
  expect(fresh.engine.evidence.sources(cause.causeId)).toEqual([]);
  expect(fresh.engine.evidence.snapshotText(record.text_sha256)).toBeNull();
});
