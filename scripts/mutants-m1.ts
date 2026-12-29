// Checks the tests: breaks the queue in one way at a time, in a throwaway copy,
// and expects `bun test` to fail. Exits non-zero if a broken queue passes.
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
// The queue library is split into layers; each mutation names the file it breaks.
const STORE = "src/store/store.ts";
const QUEUE = "src/queue/queue.ts";
const SCHEMA = "src/store/schema.ts";

const mutants: { name: string; file: string; from: string; to: string }[] = [
  { name: "unchanged code (must pass)", file: QUEUE, from: "", to: "" },
  { name: "claim without taking the write lock first", file: STORE, from: "fn((this.txNow = this.clock()))).immediate()", to: "fn((this.txNow = this.clock()))).deferred()" },
  { name: "clock read before the lock is won", file: STORE, from: "return this.db.transaction(() => fn((this.txNow = this.clock()))).immediate()", to: "const now = (this.txNow = this.clock()); return this.db.transaction(() => fn(now)).immediate()" },
  { name: "lease lives 1 ms too long", file: QUEUE, from: "expires_at <= ?", to: "expires_at < ?" },
  { name: "node operations do not expire leases", file: QUEUE, from: "      this.expireStaleAt(now);\n", to: "" },
  { name: "expired task does not return to the queue", file: QUEUE, from: 'this.endLease(now, lease, "expired", "open")', to: 'this.endLease(now, lease, "expired", "submitted")' },
  { name: "dead leases still accepted", file: QUEUE, from: 'if (lease.state !== "active")', to: "if (false)" },
  { name: "anyone may use a lease", file: QUEUE, from: "if (lease.node_id !== input.nodeId)", to: "if (false)" },
  { name: "heartbeat does not extend the lease", file: QUEUE, from: ".run(now, expiresAt, lease.id)", to: ".run(now, lease.expires_at, lease.id)" },
  { name: "task with no part allowed", file: QUEUE, from: "if (partIds.length === 0)", to: "if (false)" },
  { name: "part of another cause not checked", file: QUEUE, from: "WHERE id = ? AND cause_id = ?", to: "WHERE id = ? AND 0 < ?" },
  { name: "no retry when creating the database", file: STORE, from: "performance.now() > giveUpAt", to: "true" },
  { name: "events can be deleted", file: SCHEMA, from: "BEFORE DELETE ON events\nBEGIN SELECT RAISE(ABORT, 'events is append-only')", to: "BEFORE DELETE ON events\nBEGIN SELECT 1" },
  { name: "events can be replaced", file: SCHEMA, from: "WHERE seq = NEW.seq)", to: "WHERE 0)" },
];

/** Returns the first test that failed and why, or null if all passed. */
async function testMutant({ file, from, to }: (typeof mutants)[number]): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "queue-mutant-"));
  try {
    for (const name of ["src", "scripts", "test", "snapshots", "tools", "docs", "examples", "PROTOCOL.md", "package.json", "tsconfig.json"]) {
      cpSync(join(root, name), join(dir, name), { recursive: true });
    }
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    if (from) {
      const source = await Bun.file(join(dir, file)).text();
      if (source.split(from).length !== 2) throw new Error(`mutation text must occur once: ${from}`);
      await Bun.write(join(dir, file), source.replace(from, () => to));
    }
    // A long timeout, so that a slow machine is not mistaken for a caught mutant.
    const child = Bun.spawn([process.execPath, "test", "--bail", "--timeout", "120000"], { cwd: dir, stdout: "ignore", stderr: "pipe" });
    const output = await new Response(child.stderr).text();
    if ((await child.exited) === 0) return null;
    const failed = output.match(/^\(fail\) .*$/m)?.[0];
    if (!failed) throw new Error(`tests did not run: ${output}`);
    return `${failed}\n    ${output.match(/^error: .*$/m)?.[0] ?? "(no message)"}`;
  } finally {
    rmSync(dir, { recursive: true });
  }
}

let wrong = 0;
const queue = [...mutants];
// Three at a time: each test run starts up to eight processes of its own.
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let mutant = queue.shift(); mutant; mutant = queue.shift()) {
      const failed = await testMutant(mutant);
      const ok = (mutant.from !== "") === (failed !== null);
      if (!ok) wrong++;
      console.log(`[${ok ? "PASS" : "FAIL"}] ${mutant.name}\n    ${failed ?? "all tests passed"}`);
    }
  }),
);
console.log(wrong === 0 ? `\nAll ${mutants.length - 1} broken versions were caught` : `\n${wrong} wrong`);
process.exit(wrong === 0 ? 0 : 1);
