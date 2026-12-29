// Architecture check: bun run check:deps
// Fails on any import that points upward or breaks an edge rule, and on any
// domain term in a core layer. It then proves it can fail: each rule is broken
// on purpose in a throwaway copy of src/, and the check must catch it.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const SRC = join(import.meta.dir, "../src");

// Arrows mean "may import". Nothing points upward. N0 is importable by all.
const MAY_IMPORT: Record<string, string[]> = {
  protocol: [], //                                                        N0
  store: ["protocol"], //                                                 L0
  charter: ["store", "protocol"], //                                      L1
  queue: ["store", "charter", "protocol"], //                             L2
  evidence: ["store", "charter", "protocol"], //                          L3
  checks: ["store", "charter", "queue", "evidence", "protocol"], //       L4
  allocation: ["store", "charter", "queue", "evidence", "checks", "protocol"], // L5
  causes: ["charter", "evidence", "checks"], //                           L6 (types only)
  api: ["store", "charter", "queue", "evidence", "checks", "allocation", "protocol"], // L7
  surfaces: ["store", "evidence", "protocol"], //                         L8 (read-only)
  site: ["name.ts"], //                                                   outside: the website, which is only told what to show
  origin: ["protocol"], //                                                outside: reading a source at its publisher
  node: ["protocol", "origin"], //                                        outside: a worker
  app: ["protocol", "store", "charter", "queue", "evidence", "checks", "allocation", "causes", "api", "surfaces", "site", "node", "origin", "name.ts"], // composition root
  "queue.ts": ["store", "charter", "queue"], //                           the M1 entry point
  "name.ts": [],
};

// Built-in modules each layer may use. No layer may import a package, except that reading a PDF takes one.
const BUILTINS: Record<string, string[]> = {
  protocol: ["node:crypto"],
  store: ["bun:sqlite"],
  evidence: ["node:fs", "node:path"],
  api: ["node:fs", "node:path"],
  surfaces: ["node:fs", "node:path"],
  site: ["node:fs", "node:path"],
  origin: ["node:fs", "node:path", "unpdf"],
  node: ["node:fs", "node:crypto"],
  app: ["node:fs", "node:path", "bun:sqlite"],
  "queue.ts": ["bun:sqlite"],
};

/** Layers that must hold no domain knowledge. The term list lives here, not in the core. */
const CORE = ["protocol", "store", "charter", "queue", "evidence", "checks", "allocation", "api", "surfaces", "origin", "node", "queue.ts", "name.ts"];
const DOMAIN_TERMS: RegExp[] = [
  /kyc/i, /know your customer/i, /customer identification/i, /amendment/i, /constitution/i, /case[- ]law/i,
  /\bholdings?\b/i, /statut/i, /\bcourts?\b/i, /\blegal/i, /lawyer/i, /attorney/i, /precedent/i, /\bbank/i,
  /treasury/i, /\bcfr\b/i, /u\.s\.c/i, /patriot act/i, /\bmerits\b/i, /verdict/i, /plaintiff/i, /defendant/i,
  /privacy/i, /\blaws?\b/i, /judicial/i, /\bjudges?\b/i, /regulation/i, /legislat/i, /litigat/i, /\bbills?\b/i,
  /lawmaker/i, /third-party doctrine/i, /warrant/i,
  /\bvendor/i, /\bcontracts?\b/i, /procure/i, /sole[- ]source/i, /\bbudget/i, /san diego/i,
];

// Words that would mean a file is reaching for what a worker wrote beside its claims.
const WORKER_PRIVATE = /\bresults\b|payload|\bnotes?\b|board/i;
const SQL_WRITE = /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b|\.(write|log|insert|run|exec)\(/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : entry.name.endsWith(".ts") ? [path] : [];
  });
}

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

interface Import {
  target: string;
  typeOnly: boolean;
}
function imports(code: string): Import[] {
  const found: Import[] = [];
  for (const m of code.matchAll(/^(?:import|export)\s+(type\s+)?[\w*\s{},$]*?\s*from\s+["']([^"']+)["']/gm)) {
    found.push({ target: m[2]!, typeOnly: m[1] !== undefined });
  }
  for (const m of code.matchAll(/^import\s+["']([^"']+)["']/gm)) found.push({ target: m[1]!, typeOnly: false });
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)(\.)?/g)) found.push({ target: m[1]!, typeOnly: m[2] !== undefined });
  return found;
}

export function check(src: string): string[] {
  const problems: string[] = [];
  for (const file of files(src)) {
    const rel = relative(src, file).split(sep).join("/");
    const layer = rel.includes("/") ? rel.split("/")[0]! : rel;
    const say = (what: string) => problems.push(`${rel}: ${what}`);
    const allowed = MAY_IMPORT[layer];
    if (!allowed) {
      say("is in no known layer");
      continue;
    }
    const text = readFileSync(file, "utf8");
    const code = stripComments(text);
    for (const { target, typeOnly } of imports(code)) {
      if (!target.startsWith(".")) {
        if (!(BUILTINS[layer] ?? []).includes(target)) say(`imports ${target}, which layer ${layer} may not use`);
        continue;
      }
      const to = relative(src, resolve(dirname(file), target)).split(sep).join("/");
      const toLayer = to.includes("/") ? to.split("/")[0]! : to;
      if (toLayer === layer) {
        if (layer === "causes" && to.split("/")[1] !== rel.split("/")[1]) say(`imports another cause (${to})`);
        continue;
      }
      if (toLayer === "causes" && layer !== "app") say(`core imports a cause (${to}); only the composition root may`);
      else if (!allowed.includes(toLayer)) say(`imports ${toLayer} (${to}); ${layer} may import only: ${allowed.join(", ") || "nothing"}`);
      else if (layer === "causes" && !typeOnly) say(`imports core code (${to}); a cause may depend on core interfaces only (import type)`);
    }
    if (layer === "protocol" && /\bfetch\(|\bBun\.|readFile|writeFile/.test(code)) say("does I/O; the protocol layer must not");
    if (layer !== "node" && layer !== "app" && layer !== "origin" && /\bfetch\(/.test(code)) say("makes an outbound request; a hub only answers");
    if ((layer === "checks" || layer === "allocation") && WORKER_PRIVATE.test(code)) {
      say(`mentions ${code.match(WORKER_PRIVATE)![0]}; ${layer} must not read what a worker wrote beside its claims`);
    }
    if (rel === "checks/packet.ts" && imports(code).some((i) => !/\/(charter|protocol)\//.test(i.target))) {
      say("the review packet builder may import only charter types and the protocol");
    }
    if (layer === "surfaces" && SQL_WRITE.test(code)) say(`writes (${code.match(SQL_WRITE)![0]}); surfaces are read-only`);
    if (rel === "surfaces/metrics.ts" && imports(code).some((i) => !i.target.includes("/protocol/"))) {
      say("metrics must be computed from the event log alone");
    }
    if (CORE.includes(layer)) {
      for (const term of DOMAIN_TERMS) {
        const hit = text.match(term);
        if (hit) say(`domain term "${hit[0]}" in a core layer`);
      }
    }
  }
  return problems;
}

/** Each probe breaks one rule in a copy of src/; the check must then report a problem that mentions `expect`. */
const PROBES: { name: string; file: string; add: string; expect: string }[] = [
  { name: "an import that points upward (store -> queue)", file: "store/store.ts", add: 'import { LeaseQueue } from "../queue/index.ts";', expect: "imports queue" },
  { name: "the queue importing the checks above it", file: "queue/queue.ts", add: 'import type { Checks } from "../checks/index.ts";', expect: "imports checks" },
  { name: "checks reading worker notes", file: "checks/checks.ts", add: 'const leak = "SELECT payload FROM results";', expect: "must not read what a worker wrote" },
  { name: "the review packet builder reaching the database", file: "checks/packet.ts", add: 'import type { Store } from "../store/index.ts";', expect: "review packet builder" },
  { name: "the allocator reading unverified results", file: "allocation/allocator.ts", add: 'const peek = "SELECT * FROM results";', expect: "must not read what a worker wrote" },
  { name: "a surface writing to a table", file: "surfaces/export.ts", add: 'const wipe = (s: Store) => s.db.query("DELETE FROM claims");', expect: "surfaces are read-only" },
  { name: "core importing a cause", file: "allocation/allocator.ts", add: 'import { config } from "../causes/kyc/index.ts";', expect: "core imports a cause" },
  { name: "a cause importing core code", file: "causes/fixture/index.ts", add: 'import { Charter } from "../../charter/index.ts";', expect: "core interfaces only" },
  { name: "a cause importing another cause", file: "causes/fixture/index.ts", add: 'import type {} from "../kyc/index.ts";', expect: "imports another cause" },
  { name: "the protocol layer doing I/O", file: "protocol/hash.ts", add: 'import { readFileSync } from "node:fs";', expect: "imports node:fs" },
  { name: "a worker importing hub code", file: "node/client.ts", add: 'import { Hub } from "../api/index.ts";', expect: "imports api" },
  { name: "a hub layer reading sources itself", file: "evidence/import.ts", add: 'import { sourceText } from "../origin/index.ts";', expect: "imports origin" },
  { name: "a hub layer calling out", file: "api/hub.ts", add: 'const call = () => fetch("http://127.0.0.1:1/");', expect: "a hub only answers" },
  { name: "a domain term in the core (KYC)", file: "queue/queue.ts", add: "// KYC tasks go first", expect: 'domain term "KYC"' },
  { name: "a domain term in the core (Fourth Amendment)", file: "evidence/evidence.ts", add: 'const topic = "Fourth Amendment";', expect: "domain term" },
  { name: "a domain term in the core (vendor)", file: "protocol/table.ts", add: "// one total per vendor", expect: 'domain term "vendor"' },
  { name: "the website reaching into the hub", file: "site/site.ts", add: 'import type { Store } from "../store/index.ts";', expect: "imports store" },
  { name: "a runtime package dependency", file: "api/server.ts", add: 'import express from "express";', expect: "imports express" },
];

if (import.meta.main) {
  const problems = check(SRC);
  const layers = Object.keys(MAY_IMPORT).filter((layer) => !layer.endsWith(".ts"));
  console.log(`check:deps: ${files(SRC).length} files in ${layers.length} layers (${layers.join(", ")})`);
  for (const problem of problems) console.log(`  FAIL  ${problem}`);
  console.log(problems.length === 0 ? "  PASS  no upward import, no broken edge rule, no domain term in a core layer" : `  ${problems.length} problem(s)`);

  console.log("\nCan the check fail? Each rule broken on purpose in a copy of src/:");
  let missed = 0;
  const copy = mkdtempSync(join(tmpdir(), "check-deps-"));
  try {
    for (const probe of PROBES) {
      rmSync(join(copy, "src"), { recursive: true, force: true });
      cpSync(SRC, join(copy, "src"), { recursive: true });
      const path = join(copy, "src", probe.file);
      writeFileSync(path, `${readFileSync(path, "utf8")}\n${probe.add}\n`);
      const caught = check(join(copy, "src")).find((problem) => problem.startsWith(`${probe.file}:`) && problem.includes(probe.expect));
      if (!caught) missed++;
      console.log(`  ${caught ? "PASS  caught" : "FAIL  missed"}: ${probe.name}${caught ? `\n          -> ${caught}` : ""}`);
    }
  } finally {
    rmSync(copy, { recursive: true });
  }
  const ok = problems.length === 0 && missed === 0;
  console.log(ok ? `\ncheck:deps OK (${PROBES.length}/${PROBES.length} deliberate violations caught)` : "\ncheck:deps FAILED");
  process.exit(ok ? 0 : 1);
}
