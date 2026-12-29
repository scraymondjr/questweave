// The operator's status page: what it shows, and who can get at it.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths } from "../src/app/engine.ts";
import { reviewTrust, workTrust } from "../src/protocol/index.ts";
import { type PageInput, statusPage } from "../src/surfaces/index.ts";
import { finished } from "./helpers.ts";

const tmp = mkdtempSync(join(tmpdir(), "status-page-"));
afterAll(() => rmSync(tmp, { recursive: true }));

const quiet: PageInput = {
  at: 0, everySeconds: null, log: { ok: true }, signatureProblems: 0, causes: [], tasks: [], people: [], models: [],
  canaries: { refused: 0, fooled: 0 }, planted: { right: 0, wrong: 0, cannot_tell: 0 },
};

test("text written by a node cannot become markup, and the page allows no script", () => {
  const evil = `<script>alert("x")</script><img src=x onerror='y'>`;
  const claim = { uid: "sha256:1", status: "checked", question: evil, proposition: evil, rests_on: 0, reviews: 0 };
  const page = statusPage({ ...quiet, causes: [{ key: evil, progress: [{ deliverable: evil, done: 0, total: 1 }], claims: [claim] }], models: [{ model: evil, model_version: evil, n: 1 }] });
  expect(page).not.toContain("<script");
  expect(page).not.toContain("<img");
  expect(page).toContain("default-src 'none'");
});

test("what needs the operator is said first, and nothing is said when nothing does", () => {
  expect(statusPage(quiet)).toContain("Nothing needs you.");
  const review = reviewTrust([{ area: "review", kind: "canary", good: false, ref: "c" }]);
  const page = statusPage({
    ...quiet, log: { ok: false }, signatureProblems: 1,
    causes: [{ key: "q", progress: [], claims: [{ uid: "sha256:1", status: "disputed", question: null, proposition: "p", rests_on: 0, reviews: 3 }] }],
    tasks: [{ type: "work", state: "parked", n: 2 }],
    people: [{ person: "p-1", standing: { state: "suspended" }, work: workTrust([]), review }],
  });
  for (const line of ["log does not verify", "1 stored result with", "1 disputed claim", "2 parked tasks", "p-1 is suspended", "p-1 failed a test"]) expect(page).toContain(line);
});

test("admin writes the page for its owner only, and never into the folder the hub serves", () => {
  const w = finished();
  const data = join(tmp, "hub");
  mkdirSync(data);
  const paths = dataPaths(data);
  w.engine.store.db.query("VACUUM INTO ?").run(paths.db);
  writeFileSync(paths.key, JSON.stringify(w.key), { mode: 0o600 });
  w.close();
  mkdirSync(paths.commons);
  const admin = (page: string) => Bun.spawnSync([process.execPath, "src/app/admin.ts", "status", "--data", data, "--page", page], { cwd: join(import.meta.dir, "..") });
  const page = join(tmp, "status.html");
  // A file that others can read is replaced by one they cannot.
  writeFileSync(page, "old", { mode: 0o644 });
  expect(admin(page).exitCode).toBe(0);
  expect(statSync(page).mode & 0o777).toBe(0o600);
  const text = readFileSync(page, "utf8");
  for (const shown of ["garden-guide", "Nothing needs you.", 'class="verified"', "scripted"]) expect(text).toContain(shown);
  const served = join(paths.commons, "status.html");
  const refused = admin(served);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr.toString()).toContain("serves to nodes");
  expect(existsSync(served)).toBe(false);
});
