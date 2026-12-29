// Fetches and pins a cause's source snapshots. Run once, by hand; name the
// cause's snapshot folder first (default: kyc):
//   bun run fetch:snapshots citizen-doge/worldwide
//   bun run fetch:snapshots            (keeps snapshots already pinned)
//   bun run fetch:snapshots --restore  (every cause: gets the texts that the repository only links to, onto this machine)
//   bun run fetch:snapshots --force    (re-fetches everything; hashes and dates change)
//   bun run fetch:snapshots --reextract  (no network: re-runs the extraction on the stored bytes)
// The repository keeps links and fingerprints. Texts and raw bytes stay on this
// machine (.gitignore), except those of a source with "copy_kept". It asks only official or
// public sources that need no account, with a plain client name, and it never
// works around a refusal: a source that says no is recorded and the next one is
// tried. Nothing here writes or repairs text; it saves what was retrieved.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PLUGINS } from "../src/app/plugins.ts";
import { readManifest, type SnapshotRecord } from "../src/evidence/index.ts";
import { CLIENT, extractText, readOriginal } from "../src/origin/index.ts";
import { AS_IS, contentId, HTML_TEXT, NORMALIZER, PDF_TEXT } from "../src/protocol/index.ts";

interface Attempt {
  url: string;
  kind: "html" | "pdf" | "csv";
  rights_status: string;
  note?: string;
}
interface Target {
  key: string;
  title: string;
  /** Plain identifiers (citation, docket number, party name as the source prints it) that must appear in the text, to catch an error page saved as the source. */
  expect: string[];
  attempts: Attempt[];
  /** Written to the manifest as they are; see docs/DECISIONS.md, "Readings". */
  section_starts?: string[];
  not_safe_to_quote?: true;
  /** Why the repository and the hub hand out a copy. Leave it out unless the source cannot be read at its link and its rights are open. */
  copy_kept?: string;
}

const GOV = "public_domain";
const PDF_NOTE = "Text read from the PDF's text layer with pdf.js (unpdf 3.1.0), then tidied line by line; the verifier does not re-run this extraction.";
/** Shared by the opinions: what the file holds besides the Court's opinions, and why it is open. */
const OPINION_RIGHTS =
  "The file also has the Reporter of Decisions' syllabus, which is not part of the opinion, and lists of counsel; no private publisher's headnotes were found. Work of the U.S. Government, 17 U.S.C. 105 (https://www.govinfo.gov/about/policies).";
const loc = (volume: number, page: number, note?: string): Attempt => {
  const item = `usrep${volume}${String(page).padStart(3, "0")}`;
  return {
    url: `https://tile.loc.gov/storage-services/service/ll/usrep/usrep${volume}/${item}/${item}.pdf`,
    kind: "pdf",
    rights_status: GOV,
    note: note && `U.S. Reports page scans from the Library of Congress, whose item record says "no known restrictions on use or reproduction" (https://www.loc.gov/item/${item}/). ${OPINION_RIGHTS} ${note} ${PDF_NOTE}`,
  };
};
const justia = (url: string): Attempt => ({ url, kind: "html", rights_status: "quote_only" });

const KYC: Target[] = [
  {
    key: "cfr-31-1020-220",
    title: "31 CFR 1020.220 (eCFR, as in force on 2026-12-23)",
    expect: ["1020.220"],
    section_starts: ["§ 1020.220 "],
    attempts: [
      { url: "https://www.ecfr.gov/api/renderer/v1/content/enhanced/2026-12-23/title-31?part=1020&section=1020.220", kind: "html", rights_status: GOV, note: "eCFR renderer API: the section as an HTML fragment, as in force on 2026-12-23, so that an amendment does not change what the link shows." },
      { url: "https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/xml/CFR-2025-title31-vol3-sec1020-220.xml", kind: "html", rights_status: GOV, note: "govinfo annual edition (XML), not the current eCFR text." },
    ],
  },
  {
    key: "usc-31-5318",
    title: "31 U.S.C. 5318 (2024 edition), which contains subsection (l)",
    expect: ["5318", "(l)"],
    // The subsections by their full headings, since "(i)" also numbers clauses; then the notes, which are not the statute.
    section_starts: [
      "(a) General Powers of Secretary.",
      "(b) Limitations on Summons Power.",
      "(c) Administrative Aspects of Summons.",
      "(d) Service of Summons.",
      "(e) Contumacy or Refusal.",
      "(f) Written and Signed Statement Required.",
      "(g) Reporting of Suspicious Transactions.",
      "(h) Anti-Money Laundering Programs.",
      "(i) Due Diligence for United States Private Banking and Correspondent Bank Accounts Involving Foreign Persons.",
      "(j) Prohibition on United States Correspondent Accounts With Foreign Shell Banks.",
      "(k) Bank Records Related to Anti-Money Laundering Programs.",
      "(l) Identification and Verification of Accountholders.",
      "(m) Applicability of Rules.",
      "(n) Reporting of Certain Cross-Border Transmittals of Funds.",
      "(o) Testing.",
      "(p) Sharing of Compliance Resources.",
      "(q) Interagency Coordination and Consultation.",
      "(Pub. L. 97",
      "Editorial Notes",
    ],
    attempts: [{ url: "https://www.govinfo.gov/content/pkg/USCODE-2024-title31/html/USCODE-2024-title31-subtitleIV-chap53-subchapII-sec5318.htm", kind: "html", rights_status: GOV }],
  },
  {
    key: "shultz-416-us-21",
    title: "California Bankers Ass'n v. Shultz, 416 U.S. 21 (1974) (scan; machine-read text not safe to quote)",
    expect: ["CALIFORNIA BANKERS ASSN. v. SHULTZ", "416 U. S.", "72-985"],
    not_safe_to_quote: true,
    attempts: [
      {
        url: "https://www.govinfo.gov/content/pkg/USREPORTS-416/pdf/USREPORTS-416-21.pdf",
        kind: "pdf",
        rights_status: GOV,
        note: `U.S. Reports page scans, 416 U.S. 21-99, from govinfo. ${OPINION_RIGHTS} NOT SAFE TO QUOTE from the text file: about one misread word per page, some of them figures and ordinary words that change the meaning ("crimp" for "crime", "810,000" for "$10,000"). Quote only from the page images in the PDF. ${PDF_NOTE}`,
      },
    ],
  },
  {
    key: "miller-425-us-435",
    title: "United States v. Miller, 425 U.S. 435 (1976)",
    expect: ["UNITED STATES v. MILLER", "425 U. S.", "74-1179"],
    attempts: [loc(425, 435, 'Pages 435-456. The machine-read text is good enough to quote if the quote is checked against the page image: 4 to 15 misreads in about 6,700 words, such as "coinmunications" and lost footnote marks.')],
  },
  {
    key: "skinner-489-us-602",
    title: "Skinner v. Railway Labor Executives' Ass'n, 489 U.S. 602 (1989)",
    expect: ["SKINNER v. RAILWAY LABOR EXECUTIVES' ASSN.", "489 U. S.", "87-1555"],
    attempts: [loc(489, 602, 'Pages 602-655. The machine-read text is good enough to quote if the quote is checked against the page image: 14 to 35 misreads in about 18,700 words, such as "T. L. 0." for "T. L. O." and lost footnote marks.')],
  },
  {
    key: "carpenter-585-us-296",
    title: "Carpenter v. United States, 585 U.S. 296 (2018), No. 16-402 (slip opinion)",
    expect: ["16\u2013402", "CARPENTER v. UNITED STATES"],
    attempts: [
      loc(585, 296),
      {
        url: "https://www.supremecourt.gov/opinions/17pdf/16-402_h315.pdf",
        kind: "pdf",
        rights_status: GOV,
        note: `Slip opinion from the Supreme Court's own site, issued before the final print, so it has slip page numbers and small wording differences from 585 U.S. 296-406 ("free from officious meddling" became "intermeddling"). Its text is digital, not scanned. The final version (https://www.govinfo.gov/content/pkg/USREPORTS-585/pdf/USREPORTS-585-296.pdf) was not pinned because its text layer drops letters throughout ("identifed", "affrmed"); check quotes against its page images. ${OPINION_RIGHTS} ${PDF_NOTE}`,
      },
    ],
  },
  {
    key: "nsbu-ca11-24-10736",
    title: "National Small Business United v. U.S. Dep't of the Treasury, No. 24-10736 (11th Cir. Dec. 16, 2025)",
    expect: ["24-10736", "NATIONAL SMALL BUSINESS UNITED", "12/16/2025"],
    attempts: [
      justia("https://law.justia.com/cases/federal/appellate-courts/ca11/24-10736/24-10736-2025-12-16.html"),
      { url: "https://www.courtlistener.com/?q=%2224-10736%22", kind: "html", rights_status: "quote_only" },
      { url: "https://media.ca11.uscourts.gov/opinions/pub/files/202410736.pdf", kind: "pdf", rights_status: GOV, note: `Published opinion PDF from the Eleventh Circuit's own site. ${PDF_NOTE}` },
    ],
  },
  {
    key: "rfpa-12-usc-ch35",
    title: "Right to Financial Privacy Act, 12 U.S.C. ch. 35 (2023 edition)",
    expect: ["CHAPTER 35", "3401"],
    section_starts: ["§34"],
    attempts: [{ url: "https://www.govinfo.gov/content/pkg/USCODE-2023-title12/html/USCODE-2023-title12-chap35.htm", kind: "html", rights_status: GOV }],
  },
];

const page = (url: string, rights_status: string, note: string): Attempt[] => [{ url, kind: "html", rights_status, note }];
const GAO = "Rights: GAO reports are works of the U.S. Government, 17 U.S.C. 105.";
const GAO_KEPT = "gao.gov refuses automated readers, and the report is in the public domain";
const pdf = (url: string, rights_status: string, note: string): Attempt[] => [{ url, kind: "pdf", rights_status, note: `${note} ${PDF_NOTE}` }];
const QUOTED = "Rights: quoted and linked to, not copied.";
/** One folder for each Quest. Official sources only, and none that names a private person as at fault. */
const KYC_WORLDWIDE: Target[] = [
  { key: "gao-20-574", title: "GAO-20-574, Anti-Money Laundering: Opportunities Exist to Increase Law Enforcement Use of Bank Secrecy Act Reports, and Banks' Costs to Comply with the Act Varied (2020)", expect: ["GAO-20-574", "What GAO Found"], copy_kept: GAO_KEPT, attempts: page("https://www.gao.gov/products/gao-20-574", GOV, GAO) },
  { key: "gao-18-263", title: "GAO-18-263, Bank Secrecy Act: Derisking along the Southwest Border Highlights Need for Regulators to Enhance Retrospective Reviews (2018)", expect: ["GAO-18-263", "What GAO Found"], copy_kept: GAO_KEPT, attempts: page("https://www.gao.gov/products/gao-18-263", GOV, GAO) },
  { key: "gao-25-106500", title: "GAO-25-106500, Currency Transaction Reports (2024)", expect: ["167 million CTRs"], attempts: page("https://files.gao.gov/reports/GAO-25-106500/index.html", GOV, GAO) },
  { key: "unodc-laundered-2011", title: "UN Office on Drugs and Crime, UNODC estimates that criminals may have laundered US$ 1.6 trillion in 2009 (2011)", expect: ["Less than 1 per cent"], attempts: page("https://www.unodc.org/unodc/en/press/releases/2011/October/unodc-estimates-that-criminals-may-have-laundered-usdollar-1.6-trillion-in-2009.html", "quote_only", QUOTED) },
  { key: "eca-sr-2021-13", title: "European Court of Auditors, Special report 13/2021: EU efforts to fight money laundering in the banking sector", expect: ["institutional fragmentation"], attempts: page("https://op.europa.eu/webpub/eca/special-reports/fight-money-laundering-13-2021/en/index.html", "quote_only", QUOTED) },
  { key: "eba-op-2016-07", title: "European Banking Authority, Opinion on customer due diligence measures for customers who are asylum seekers (EBA-Op-2016-07)", expect: ["asylum seekers", "EBA"], attempts: pdf("https://www.eba.europa.eu/sites/default/files/documents/10180/1359456/4d12c223-105f-4cf0-a533-a8dae1f6047e/EBA-Op-2016-07%20%28Opinion%20on%20Customer%20Due%20Diligence%20on%20Asylum%20Seekers%29.pdf", "quote_only", QUOTED) },
  { key: "gao-07-737", title: "GAO-07-737, Personal Information: Data Breaches Are Frequent, but Evidence of Resulting Identity Theft Is Limited; However, the Full Extent Is Unknown (2007)", expect: ["GAO-07-737", "24 largest"], attempts: page("https://www.gao.gov/assets/a262904.html", GOV, "Work of the U.S. Government, 17 U.S.C. 105.") },
  { key: "opc-idscan-2026", title: "Office of the Privacy Commissioner of Canada, investigation into a data breach involving stolen identification details (21 September 2026)", expect: ["IDScan.net", "opened an investigation"], attempts: page("https://www.priv.gc.ca/en/opc-news/news-and-announcements/2026/nr-c_260921/", "quote_only", QUOTED) },
];
const WASTE_WORLDWIDE: Target[] = [
  { key: "gao-improper-payments-2025", title: "GAO-26-108694, Payment Integrity: Agencies' Estimated Improper Payments Increased to $186 Billion in Fiscal Year 2025", expect: ["GAO-26-108694", "What GAO Found"], copy_kept: GAO_KEPT, attempts: page("https://www.gao.gov/products/gao-26-108694", GOV, GAO) },
  { key: "gao-fraud-estimate-2024", title: "GAO-24-105833, Fraud Risk Management: 2018-2022 Data Show Federal Government Loses an Estimated $233 Billion to $521 Billion Annually to Fraud", expect: ["GAO-24-105833", "What GAO Found"], copy_kept: GAO_KEPT, attempts: page("https://www.gao.gov/products/gao-24-105833", GOV, GAO) },
  { key: "gao-26-108505", title: "GAO-26-108505, 2026 annual report on duplication, overlap, fragmentation and cost savings", expect: ["610 open matters"], attempts: page("https://files.gao.gov/reports/GAO-26-108505/index.html", GOV, GAO) },
  { key: "co-auditor-2550s", title: "Colorado Office of the State Auditor, 2550S: Status of Audit Recommendations Not Fully Implemented as of June 30, 2025", expect: ["2550S", "1,200"], attempts: pdf("https://content.leg.colorado.gov/sites/default/files/documents/audits/2550S_annual_report_status_of_audit_recommendations_not_fully_implemented_2025-accessible.pdf", "quote_only", QUOTED) },
  { key: "toronto-follow-up-2026", title: "Toronto Auditor General, 2026 Consolidated Follow-up Report: Status of Outstanding Recommendations", expect: ["2026 Consolidated Follow-up Report"], attempts: pdf("https://www.toronto.ca/legdocs/mmis/2026/au/bgrd/backgroundfile-288920.pdf", "quote_only", QUOTED) },
  { key: "oag-canada-2025", title: "Auditor General of Canada, Indigenous Services Canada has made unsatisfactory progress in improving critical First Nations programs (21 October 2025)", expect: ["34 recommendations"], attempts: page("https://www.canada.ca/en/auditor-general/media-room/mr-20251021-e-44728.html", "quote_only", QUOTED) },
  { key: "nao-dwp-2026", title: "UK National Audit Office, Fraud and error in benefit expenditure: Report on Accounts of the Department for Work and Pensions, 2025-26", expect: ["38th year"], attempts: pdf("https://www.nao.org.uk/wp-content/uploads/2026/07/DWP-Report-on-Accounts-2025-26.pdf", "quote_only", QUOTED) },
  { key: "za-scoag-2026", title: "South Africa, Standing Committee on the Auditor-General, report on the Auditor-General's Integrated Annual Report 2025/26 (4 December 2026)", expect: ["certificate of debt"], attempts: pdf("https://static.pmg.org.za/261211agsareport1.pdf", "quote_only", `${QUOTED} Published by the Parliamentary Monitoring Group.`) },
  { key: "eca-annual-2024", title: "European Court of Auditors, 2024 EU audit in brief", expect: ["estimated level of error"], attempts: pdf("https://www.eca.europa.eu/ECAPublications/AR-2024-AIB/AR-2024-AIB_EN.pdf", "quote_only", QUOTED) },
];

const CAUSES: Record<string, Target[]> = { kyc: KYC, "kyc/worldwide": KYC_WORLDWIDE, "citizen-doge/worldwide": WASTE_WORLDWIDE };
if (process.argv.includes("--restore")) {
  let failed = 0;
  for (const plugin of Object.values(PLUGINS)) {
    const dir = join(import.meta.dir, "..", plugin.snapshots);
    for (const record of readManifest(dir).snapshots.filter((r) => !existsSync(join(dir, r.text_file)))) {
      try {
        const { raw, text } = await readOriginal(record);
        for (const file of [record.raw_file, record.text_file]) mkdirSync(dirname(join(dir, file)), { recursive: true });
        // Many pages differ in their markup on every visit; only the bytes that were pinned are kept beside the text.
        if (contentId(raw) === record.raw_sha256) writeFileSync(join(dir, record.raw_file), raw);
        writeFileSync(join(dir, record.text_file), text);
        console.log(`restored ${record.key}`);
      } catch (error) {
        failed++;
        console.log(`FAILED   ${record.key}  ${(error as Error).message}`);
      }
    }
  }
  process.exit(failed === 0 ? 0 : 1);
}

const cause = process.argv[2]?.startsWith("--") === false ? process.argv[2] : "kyc";
if (!CAUSES[cause]) throw new Error(`no fetch targets for "${cause}"; known: ${Object.keys(CAUSES).join(", ")}`);
const TARGETS = CAUSES[cause];
const DIR = join(import.meta.dir, "../snapshots", cause);

if (process.argv.includes("--reextract")) {
  const manifest = JSON.parse(readFileSync(join(DIR, "manifest.json"), "utf8")) as { snapshots: SnapshotRecord[] };
  for (const record of manifest.snapshots) {
    if (record.extraction === AS_IS) continue;
    const raw = new Uint8Array(readFileSync(join(DIR, record.raw_file)));
    if (contentId(raw) !== record.raw_sha256) throw new Error(`${record.key}: stored bytes no longer match raw_sha256`);
    const text = await extractText(record.extraction, raw);
    writeFileSync(join(DIR, record.text_file), text);
    record.text_sha256 = contentId(text);
    console.log(`re-extracted ${record.key}  ${record.text_sha256}`);
  }
  writeFileSync(join(DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  process.exit(0);
}

const force = process.argv.includes("--force");
mkdirSync(join(DIR, "raw"), { recursive: true });
if (TARGETS.some((target) => target.attempts.some((attempt) => attempt.kind !== "csv"))) mkdirSync(join(DIR, "text"), { recursive: true });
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
      const rawFile = `raw/${target.key}.${attempt.kind !== "html" ? attempt.kind : attempt.url.endsWith(".xml") ? "xml" : "html"}`;
      writeFileSync(join(DIR, rawFile), raw);
      const extraction = attempt.kind === "pdf" ? PDF_TEXT : attempt.kind === "csv" ? AS_IS : HTML_TEXT;
      const text = await extractText(extraction, raw);
      const missing = target.expect.filter((marker) => !text.includes(marker));
      if (missing.length > 0) {
        tried.push({ url: attempt.url, at, outcome: `HTTP 200 but the page is not the source (no "${missing.join('", "')}"); ${raw.length} bytes discarded` });
        await Bun.file(join(DIR, rawFile)).delete();
        continue;
      }
      // A table is quoted as served, so its raw file is also its text file.
      const textFile = attempt.kind === "csv" ? rawFile : `text/${target.key}.txt`;
      if (textFile !== rawFile) writeFileSync(join(DIR, textFile), text);
      pinned = {
        key: target.key,
        title: target.title,
        url: attempt.url,
        retrieved_at: at,
        raw_sha256: contentId(raw),
        text_sha256: contentId(text),
        extraction,
        normalizer: NORMALIZER,
        rights_status: attempt.rights_status,
        section_starts: target.section_starts,
        not_safe_to_quote: target.not_safe_to_quote,
        copy_kept: target.copy_kept,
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
writeFileSync(gapsPath, `${JSON.stringify({ ...before, gaps, refused }, null, 2)}\n`);
console.log(`\n${snapshots.length} pinned, ${gaps.length} gaps. Wrote ${manifestPath}`);
