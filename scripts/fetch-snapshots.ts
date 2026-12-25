// Fetches and pins the KYC cause's source snapshots. Run once, by hand:
//   bun run fetch:snapshots            (keeps snapshots already pinned)
//   bun run fetch:snapshots --force    (re-fetches everything; hashes and dates change)
//   bun run fetch:snapshots --reextract  (no network: re-runs html-text-v1 on the stored bytes)
// This is the only command that uses the network. It asks only official or
// public sources that need no account, with a plain client name, and it never
// works around a refusal: a source that says no is recorded and the next one is
// tried. Nothing here writes or repairs text; it saves what was retrieved.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HTML_TEXT, htmlToText, type SnapshotRecord, tidyLines } from "../src/evidence/index.ts";
import { contentId, NORMALIZER } from "../src/protocol/index.ts";

const DIR = join(import.meta.dir, "../snapshots/kyc");
const PDF_TEXT = "pdftotext-layout-v1";
const CLIENT = "snapshot-fetch/1.0";

interface Attempt {
  url: string;
  kind: "html" | "pdf";
  rights_status: string;
  note?: string;
}
interface Target {
  key: string;
  title: string;
  /** Plain identifiers (citation, docket number, party name as the source prints it) that must appear in the text, to catch an error page saved as the source. */
  expect: string[];
  attempts: Attempt[];
}

const GOV = "public_domain";
const LII_NOTE =
  "Page hosted by Cornell LII. The opinion text is a U.S. government work; the page also carries LII's own navigation and notes, so the snapshot is treated as quote-only.";
const lii = (path: string): Attempt => ({ url: `https://www.law.cornell.edu/supremecourt/text/${path}`, kind: "html", rights_status: "quote_only", note: LII_NOTE });
const justia = (url: string): Attempt => ({ url, kind: "html", rights_status: "quote_only" });

const TARGETS: Target[] = [
  {
    key: "cfr-31-1020-220",
    title: "31 CFR 1020.220 (eCFR, current version at retrieval)",
    expect: ["1020.220"],
    attempts: [
      { url: "https://www.ecfr.gov/current/title-31/section-1020.220", kind: "html", rights_status: GOV },
      { url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/current/title-31?part=1020&section=1020.220", kind: "html", rights_status: GOV, note: "eCFR renderer API: the section as an HTML fragment." },
      { url: "https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/xml/CFR-2025-title31-vol3-sec1020-220.xml", kind: "html", rights_status: GOV, note: "govinfo annual edition (XML), not the current eCFR text." },
    ],
  },
  {
    key: "usc-31-5318",
    title: "31 U.S.C. 5318 (2024 edition), which contains subsection (l)",
    expect: ["5318", "(l)"],
    attempts: [{ url: "https://www.govinfo.gov/content/pkg/USCODE-2024-title31/html/USCODE-2024-title31-subtitleIV-chap53-subchapII-sec5318.htm", kind: "html", rights_status: GOV }],
  },
  {
    key: "shultz-416-us-21",
    title: "California Bankers Ass'n v. Shultz, 416 U.S. 21 (1974)",
    expect: ["416 U.S. 21", "Shultz"],
    attempts: [lii("416/21")],
  },
  {
    key: "miller-425-us-435",
    title: "United States v. Miller, 425 U.S. 435 (1976)",
    expect: ["425 U.S. 435", "Miller"],
    attempts: [lii("425/435")],
  },
  {
    key: "skinner-489-us-602",
    title: "Skinner v. Railway Labor Executives' Ass'n, 489 U.S. 602 (1989)",
    expect: ["489 U.S. 602", "SKINNER"],
    attempts: [justia("https://supreme.justia.com/cases/federal/us/489/602/"), lii("489/602")],
  },
  {
    key: "carpenter-585-us-296",
    title: "Carpenter v. United States, 585 U.S. 296 (2018), No. 16-402",
    expect: ["16\u2013402", "CARPENTER v. UNITED STATES"],
    attempts: [justia("https://supreme.justia.com/cases/federal/us/585/16-402/"), lii("16-402")],
  },
  {
    key: "nsbu-ca11-24-10736",
    title: "National Small Business United v. U.S. Dep't of the Treasury, No. 24-10736 (11th Cir. Dec. 16, 2025)",
    expect: ["24-10736", "NATIONAL SMALL BUSINESS UNITED", "12/16/2025"],
    attempts: [
      justia("https://law.justia.com/cases/federal/appellate-courts/ca11/24-10736/24-10736-2025-12-16.html"),
      { url: "https://www.courtlistener.com/?q=%2224-10736%22", kind: "html", rights_status: "quote_only" },
      { url: "https://media.ca11.uscourts.gov/opinions/pub/files/202410736.pdf", kind: "pdf", rights_status: GOV, note: `Published opinion PDF from the Eleventh Circuit's own site. Text extracted with "pdftotext -layout -enc UTF-8" (${pdfVersion()}), then tidied line by line; this extraction is not re-run by the verifier.` },
    ],
  },
  {
    key: "rfpa-12-usc-ch35",
    title: "Right to Financial Privacy Act, 12 U.S.C. ch. 35 (2023 edition)",
    expect: ["CHAPTER 35", "3401"],
    attempts: [{ url: "https://www.govinfo.gov/content/pkg/USCODE-2023-title12/html/USCODE-2023-title12-chap35.htm", kind: "html", rights_status: GOV }],
  },
];

function pdfVersion(): string {
  const run = Bun.spawnSync(["pdftotext", "-v"]);
  return (run.stderr.toString() + run.stdout.toString()).split("\n")[0]!.trim() || "pdftotext not found";
}

function pdfToText(path: string): string {
  const run = Bun.spawnSync(["pdftotext", "-layout", "-enc", "UTF-8", path, "-"]);
  if (run.exitCode !== 0) throw new Error(`pdftotext failed: ${run.stderr.toString().trim()}`);
  return tidyLines(run.stdout.toString("utf8"));
}

if (process.argv.includes("--reextract")) {
  const manifest = JSON.parse(readFileSync(join(DIR, "manifest.json"), "utf8")) as { snapshots: SnapshotRecord[] };
  for (const record of manifest.snapshots) {
    if (record.extraction !== HTML_TEXT) continue;
    const raw = new Uint8Array(readFileSync(join(DIR, record.raw_file)));
    if (contentId(raw) !== record.raw_sha256) throw new Error(`${record.key}: stored bytes no longer match raw_sha256`);
    const text = htmlToText(raw);
    writeFileSync(join(DIR, record.text_file), text);
    record.text_sha256 = contentId(text);
    console.log(`re-extracted ${record.key}  ${record.text_sha256}`);
  }
  writeFileSync(join(DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  process.exit(0);
}

const force = process.argv.includes("--force");
mkdirSync(join(DIR, "raw"), { recursive: true });
mkdirSync(join(DIR, "text"), { recursive: true });
const manifestPath = join(DIR, "manifest.json");
const kept: SnapshotRecord[] = existsSync(manifestPath) && !force ? JSON.parse(readFileSync(manifestPath, "utf8")).snapshots : [];
const gapsPath = join(DIR, "gaps.json");
const before = existsSync(gapsPath) && !force ? JSON.parse(readFileSync(gapsPath, "utf8")) : { gaps: [], refused: [] };
const snapshots: SnapshotRecord[] = [];
const gaps: unknown[] = [];
const refused: unknown[] = [...before.refused];

for (const target of TARGETS) {
  const have = kept.find((record) => record.key === target.key);
  if (have) {
    snapshots.push(have);
    console.log(`kept     ${target.key}  ${have.text_sha256}`);
    continue;
  }
  const tried: { url: string; at: string; outcome: string }[] = [];
  let pinned: SnapshotRecord | null = null;
  for (const attempt of target.attempts) {
    const at = new Date().toISOString();
    try {
      const response = await fetch(attempt.url, { headers: { "User-Agent": CLIENT }, redirect: "follow", signal: AbortSignal.timeout(60_000) });
      if (!response.ok) {
        tried.push({ url: attempt.url, at, outcome: `HTTP ${response.status}` });
        continue;
      }
      const raw = new Uint8Array(await response.arrayBuffer());
      const rawFile = `raw/${target.key}.${attempt.kind === "pdf" ? "pdf" : attempt.url.endsWith(".xml") ? "xml" : "html"}`;
      writeFileSync(join(DIR, rawFile), raw);
      const text = attempt.kind === "pdf" ? pdfToText(join(DIR, rawFile)) : htmlToText(raw);
      const missing = target.expect.filter((marker) => !text.includes(marker));
      if (missing.length > 0) {
        tried.push({ url: attempt.url, at, outcome: `HTTP 200 but the page is not the source (no "${missing.join('", "')}"); ${raw.length} bytes discarded` });
        await Bun.file(join(DIR, rawFile)).delete();
        continue;
      }
      const textFile = `text/${target.key}.txt`;
      writeFileSync(join(DIR, textFile), text);
      pinned = {
        key: target.key,
        title: target.title,
        url: attempt.url,
        retrieved_at: at,
        raw_sha256: contentId(raw),
        text_sha256: contentId(text),
        extraction: attempt.kind === "pdf" ? PDF_TEXT : HTML_TEXT,
        normalizer: NORMALIZER,
        rights_status: attempt.rights_status,
        raw_file: rawFile,
        text_file: textFile,
        note: attempt.note,
      };
      break;
    } catch (error) {
      tried.push({ url: attempt.url, at, outcome: `error: ${(error as Error).message}` });
    }
  }
  if (pinned) {
    snapshots.push(pinned);
    if (tried.length > 0) refused.push({ key: target.key, pinned_from: pinned.url, tried });
    console.log(`pinned   ${target.key}  ${pinned.text_sha256}  ${pinned.url}`);
  } else {
    gaps.push({ key: target.key, title: target.title, tried });
    console.log(`GAP      ${target.key}`);
  }
  for (const t of tried) console.log(`           tried ${t.url} -> ${t.outcome}`);
}

writeFileSync(manifestPath, `${JSON.stringify({ snapshots }, null, 2)}\n`);
writeFileSync(gapsPath, `${JSON.stringify({ gaps, refused }, null, 2)}\n`);
console.log(`\n${snapshots.length} pinned, ${gaps.length} gaps. Wrote ${manifestPath}`);
