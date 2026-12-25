// The architecture check itself: clean on the real tree, and able to fail.
import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check } from "../scripts/check-deps.ts";

const SRC = join(import.meta.dir, "../src");

test("the source tree has no upward import, no broken edge rule and no domain term in a core layer", () => {
  expect(check(SRC)).toEqual([]);
});

test("the check fails on a bad layer import, a reviewer path reaching worker notes, and a domain term", () => {
  const copy = mkdtempSync(join(tmpdir(), "deps-"));
  try {
    const breakIt = (file: string, line: string) => {
      rmSync(join(copy, "src"), { recursive: true, force: true });
      cpSync(SRC, join(copy, "src"), { recursive: true });
      const path = join(copy, "src", file);
      writeFileSync(path, `${readFileSync(path, "utf8")}\n${line}\n`);
      return check(join(copy, "src"));
    };
    expect(breakIt("charter/charter.ts", 'import { LeaseQueue } from "../queue/index.ts";')).toEqual([
      "charter/charter.ts: imports queue (queue/index.ts); charter may import only: store, protocol",
    ]);
    expect(breakIt("checks/packet.ts", 'export const leak = (db: { query(sql: string): unknown }) => db.query("SELECT payload FROM results");')[0]).toContain(
      "checks must not read what a worker wrote beside its claims",
    );
    expect(breakIt("checks/checks.ts", "const b = board_notes;")[0]).toContain("mentions board");
    expect(breakIt("store/store.ts", "// handles Fourth Amendment claims")[0]).toContain('domain term "Amendment" in a core layer');
    expect(breakIt("surfaces/metrics.ts", 'import type { Store } from "../store/index.ts";')[0]).toContain("event log alone");
    expect(breakIt("api/hub.ts", 'import * as kyc from "../causes/kyc/index.ts";')[0]).toContain("core imports a cause");
  } finally {
    rmSync(copy, { recursive: true });
  }
});
