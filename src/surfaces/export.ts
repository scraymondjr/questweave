// L8. Writes the commons bundle: the verified claims of a cause, their sources,
// links, check receipts and signed reviews, as plain files with a signed manifest. This layer
// only reads the database. The bundle format is documented in the README it
// writes, so that the files can be read and checked with this engine deleted.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Evidence } from "../evidence/index.ts";
import {
  BUNDLE_FORMAT,
  type BundleClaim,
  type BundleReceipt,
  type BundleSource,
  CLAIM,
  claimLevel,
  contentId,
  hexOf,
  type KeyPair,
  LEVELS,
  MANIFEST,
  MANIFEST_FILE,
  type ManifestBody,
  objectId,
  type PlantedCounts,
  policyProblem,
  type PublishedPolicy,
  OPEN_RIGHTS,
  RECEIPT,
  type ReceiptBody,
  reviewProblems,
  seal,
  SNAPSHOT,
} from "../protocol/index.ts";
import type { Store } from "../store/index.ts";
import { BUNDLE_README } from "./bundle-readme.ts";

export interface ExportResult {
  dir: string;
  manifestId: string;
  hub: string;
  counts: Record<string, number>;
  files: string[];
  /** Verified claims left out because an outsider could not confirm their reviews, such as one a human settled. */
  withheld: { claim: string; reason: string }[];
}

const jsonl = (rows: unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");

/** Exports the locally verified claims of one cause into `dir`, replacing what was there. */
export function exportBundle(store: Store, evidence: Evidence, key: KeyPair, causeId: number, dir: string): ExportResult {
  if (store.hubId() !== key.id) throw new Error("the signing key is not this database's hub key");
  const cause = store.db
    .query<{ uid: string; key: string | null; charter: string; charter_hash: string | null; config: string | null }, [number]>(
      "SELECT uid, key, charter, charter_hash, config FROM causes WHERE id = ?",
    )
    .get(causeId);
  if (!cause) throw new Error(`no cause ${causeId}`);
  // Only claims this hub verified itself: imported claims stay the exporting hub's to publish.
  const own = evidence.claims(causeId, ["verified"]).filter((claim) => claim.origin_hub === null);
  const config = JSON.parse(cause.config ?? "{}") as { rubric?: { id: string; accept: string }; review?: { reviewers: number } };
  const policy: PublishedPolicy | null = config.rubric && config.review ? { rubric: config.rubric.id, accept: config.rubric.accept, reviewers: config.review.reviewers } : null;
  const statements = store.db
    .query<{ subject: string; statement: string }, [number]>("SELECT subject, statement FROM reviews WHERE cause_id = ? AND kind = 'claim' AND dropped IS NULL AND statement IS NOT NULL ORDER BY subject, node_id")
    .all(causeId)
    .map((row) => ({ claim: row.subject, review: JSON.parse(row.statement) as { signer: string } }));
  const withheld: ExportResult["withheld"] = [];
  const confirmed = new Map(
    store.db
      .query<{ object: string; accept: number }, [number]>("SELECT object, json_extract(after, '$.accept') AS accept FROM events WHERE op = 'audit.outcome' AND cause_id = ? ORDER BY seq")
      .all(causeId)
      .map((row) => [row.object, row.accept === 1]),
  );
  const sound = own.filter((claim) => {
    if (evidence.notSafeToQuote(claim.snapshot)) {
      withheld.push({ claim: claim.uid, reason: "its source is marked not safe to quote" });
      return false;
    }
    if (claim.class !== "S") return true;
    const reviews = statements.filter((row) => row.claim === claim.uid).map((row) => row.review);
    const starts = evidence.source(causeId, claim.snapshot)?.body.section_starts;
    const judged = { id: claim.uid, author: claim.node_id, body: claim.body, text: evidence.snapshotText(claim.snapshot), section_starts: starts, premises: evidence.restsOn(causeId, claim.body) };
    const why = policyProblem(policy) ?? reviewProblems(judged, reviews, (id) => store.personOf(id), policy!, key.id)[0];
    if (why) withheld.push({ claim: claim.uid, reason: why });
    return !why;
  });
  // In order of making, so what a claim rests on was judged before it.
  const verified: typeof own = [];
  for (const claim of sound) {
    if (claim.body.reading?.rests_on?.every((premise) => verified.some((other) => other.uid === premise)) ?? true) verified.push(claim);
    else withheld.push({ claim: claim.uid, reason: "a claim it rests on is not in the bundle" });
  }
  const claims: BundleClaim[] = verified.map((claim) => ({
    id: claim.uid,
    type: CLAIM,
    v: 1,
    body: claim.body,
    status: claim.status,
    level: claimLevel(claim.body, confirmed.get(`claim:${claim.uid}`) ?? false),
    parts: evidence.partsOf(claim.id).map(({ key: partKey, name, deliverable }) => ({ key: partKey, name, deliverable })),
    submitted_by: claim.node_id,
  }));
  const ids = new Set(verified.map((claim) => claim.uid));
  const used = new Set(verified.map((claim) => claim.snapshot));
  const files = new Map<string, string | Uint8Array>();
  const sources: BundleSource[] = evidence
    .sources(causeId)
    .filter((source) => used.has(source.snapshot))
    .map((source) => {
      const text = source.body.copy_kept && OPEN_RIGHTS.includes(source.rights_status) ? evidence.snapshotText(source.snapshot) : null;
      const textFile = text ? `snapshots/${hexOf(source.snapshot)}.txt` : null;
      if (text && textFile) files.set(textFile, text);
      return { id: objectId(SNAPSHOT, 1, source.body), type: SNAPSHOT, v: 1, body: source.body, text_file: textFile };
    });
  const receipts: BundleReceipt[] = store.db
    .query<{ uid: string; claim_uid: string; body: string }, [number]>("SELECT uid, claim_uid, body FROM checks WHERE cause_id = ? ORDER BY id")
    .all(causeId)
    .filter((row) => ids.has(row.claim_uid))
    .map((row) => ({ id: row.uid, type: RECEIPT, v: 1, body: JSON.parse(row.body) as ReceiptBody }));
  // Only class S claims rest on reviews; a claim that is left out takes its reviews with it.
  const needReview = new Set(verified.filter((claim) => claim.class === "S").map((claim) => claim.uid));
  const reviews = statements.filter((row) => needReview.has(row.claim)).map((row) => row.review);
  const keys = new Set([...claims.flatMap((claim) => claim.submitted_by ?? []), ...reviews.map((review) => review.signer)]);
  const people = [...keys].sort().map((id) => ({ key: id, person: store.personOf(id) }));
  const links = evidence.links(causeId).filter((link) => ids.has(link.from) && ids.has(link.to));

  files.set("claims.jsonl", jsonl(claims));
  files.set("sources.jsonl", jsonl(sources));
  files.set("links.jsonl", jsonl(links));
  files.set("receipts.jsonl", jsonl(receipts));
  files.set("reviews.jsonl", jsonl(reviews));
  files.set("people.jsonl", jsonl(people));
  files.set("README.md", BUNDLE_README);
  files.set("VIEW.md", view(cause.key ?? cause.uid, cause.charter, claims, sources, links));

  const counts = { claims: claims.length, sources: sources.length, links: links.length, receipts: receipts.length, reviews: reviews.length };
  const body: ManifestBody = {
    format: BUNDLE_FORMAT,
    hub: key.id,
    cause: { key: cause.key, uid: cause.uid, charter_hash: cause.charter_hash, charter: cause.charter },
    review: policy,
    planted: plantedCounts(store, causeId),
    created_at: store.clock(),
    checkpoint: store.head(),
    files: [...files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, content]) => ({ path, sha256: contentId(content), bytes: Buffer.byteLength(content) })),
    counts,
  };
  const manifest = seal(key, MANIFEST, 1, body);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, content] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  writeFileSync(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { dir, manifestId: objectId(MANIFEST, 1, body), hub: key.id, counts, files: [MANIFEST_FILE, ...files.keys()], withheld };
}

function plantedCounts(store: Store, causeId: number): PlantedCounts {
  const outcomes = store.db
    .query<{ after: string }, [number]>("SELECT after FROM events WHERE op = 'planted.outcome' AND cause_id = ?")
    .all(causeId)
    .map((row) => JSON.parse(row.after) as { expected: string; right: boolean | null; made?: boolean })
    .filter((outcome) => !outcome.made); // only answers a human confirmed are vouched for
  const count = (expected: string, right?: boolean) => outcomes.filter((o) => o.expected === expected && (right === undefined ? o.right !== null : o.right === right)).length;
  return {
    false_given: count("refuse"),
    false_caught: count("refuse", true),
    good_given: count("accept"),
    good_accepted: count("accept", true),
    cannot_tell: outcomes.filter((o) => o.right === null).length,
  };
}

function view(
  causeKey: string,
  charter: string,
  claims: BundleClaim[],
  sources: BundleSource[],
  links: { from: string; to: string; kind: string }[],
): string {
  const source = new Map(sources.map((s) => [s.body.text_sha256, s]));
  const out = [
    `# Evidence view: ${causeKey}`,
    "",
    "A readable rendering of `claims.jsonl`. The JSONL files are the record; this page is generated from them.",
    "",
    `> ${charter}`,
    "",
    `${claims.length} claims from ${sources.length} pinned sources. Each shows the highest level of checking it reached:`,
    "",
    "| Level | Meaning | Claims |",
    "|---|---|---|",
    ...Object.entries(LEVELS).map(([level, meaning]) => `| ${level} | ${meaning} | ${claims.filter((claim) => claim.level === level).length} |`),
    "",
  ];
  const byPart = new Map<string, BundleClaim[]>();
  for (const claim of claims) {
    for (const part of claim.parts) {
      const title = `${part.deliverable} / ${part.name}`;
      byPart.set(title, [...(byPart.get(title) ?? []), claim]);
    }
  }
  for (const [title, list] of [...byPart.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.push(`## ${title}`, "");
    for (const claim of list) {
      const from = source.get(claim.body.snapshot)!;
      const { reading } = claim.body;
      const quotes = reading?.quotes ?? [claim.body];
      out.push(
        `- **${claim.body.proposition.replace(/\s+/g, " ")}**`,
        `  - Level: **${claim.level}**`,
        ...(reading ? [`  - Question: ${reading.question}`] : []),
        ...quotes.map((quote) => `  - Quote: "${quote.quote.replace(/\s+/g, " ")}"`),
        ...(reading ? [`  - Leaves open: ${reading.leaves_open.replace(/\s+/g, " ")}`] : []),
        ...(reading?.rests_on ?? []).map((id) => `  - Rests on: ${claims.find((other) => other.id === id)!.body.proposition.replace(/\s+/g, " ")} (\`${id}\`)`),
        `  - Source: ${from.body.title}, <${from.body.url}>, retrieved ${from.body.retrieved_at}`,
        `  - Snapshot \`${claim.body.snapshot}\`, bytes ${quotes.map((quote) => `${quote.start} to ${quote.end}`).join(", ")}; label \`${claim.body.evidence_type}\`; class ${claim.body.class}`,
        `  - Claim \`${claim.id}\``,
        "",
      );
    }
  }
  if (links.length > 0) {
    out.push("## Links", "");
    for (const link of links) out.push(`- \`${link.from}\` ${link.kind} \`${link.to}\``);
    out.push("");
  }
  return `${out.join("\n")}\n`;
}
