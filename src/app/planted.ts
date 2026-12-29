// The operator's planted readings: readings of the cause's own questions whose
// right answer a person has settled, some good and some false. Reviewers get them
// mixed in with real ones. The file is private: it lives outside the repository
// and its content is never committed, logged or published.
// Format planted-claims-v1:
//   {"format": "planted-claims-v1", "cause": "<cause key>", "claims": [{
//      "id": "<any name>", "status": "confirmed" | "unconfirmed",
//      "expected": "accept" | "refuse", "fault": "<what is wrong; only with refuse>",
//      "source": "<snapshot key>", "question": "<the task's question, unchanged>",
//      "reading": "<text>", "quotes": ["<exact text, found once in the source>"],
//      "leaves_open": "<text>"}]}
// For a question that combines earlier answers, the hub fills in which claims it rests on.
// Anything malformed is an error, so that a hub given a bad file does not start.
// An unconfirmed entry is well formed but refused: a person must confirm it first.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { CauseConfig } from "../charter/index.ts";
import { checkersFor, type ClaimBody, claimProblem, contentId, NORMALIZER, READING_TASK, runChecker } from "../protocol/index.ts";

const REPO = realpathSync(join(import.meta.dir, "../..")) + sep;
export const PLANTED_FORMAT = "planted-claims-v1";
const FIELDS = ["id", "status", "expected", "source", "question", "reading", "quotes", "leaves_open"];

export interface PlantedEntry {
  id: string;
  status: "confirmed" | "unconfirmed";
  expected: "accept" | "refuse";
  fault?: string;
  source: string;
  question: string;
  reading: string;
  quotes: string[];
  leaves_open: string;
}

export interface PlantedSet {
  entries: PlantedEntry[];
  /** Ready for reviewers. */
  confirmed: { body: ClaimBody; expected: PlantedEntry["expected"]; partKeys: string[]; restsOn: string[] }[];
  /** Ids of the entries refused because nobody has confirmed them. */
  unconfirmed: string[];
}

export interface PlantedFor {
  config: CauseConfig;
  /** The pinned text of a source by its key, or null. */
  text: (source: string) => Uint8Array | null;
}

/** Reads and checks the whole file, or throws saying what is wrong with it. */
export function readPlanted(path: string, { config, text }: PlantedFor): PlantedSet {
  const refuse = (why: string): never => {
    throw new Error(`planted claims ${path}: ${why}`);
  };
  let file: { format?: unknown; cause?: unknown; claims?: unknown } | null = null;
  try {
    if (realpathSync(path).startsWith(REPO)) refuse("it is inside the repository; keep it outside, so that it is never committed");
    if (statSync(path).mode & 0o077) refuse("other users of this machine can read it; run chmod 600 on it");
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as Error).message.startsWith("planted claims ")) throw error;
    refuse(`cannot be read as JSON (${(error as Error).message})`);
  }
  if (file?.format !== PLANTED_FORMAT) refuse(`the format is ${JSON.stringify(file?.format)}; only ${PLANTED_FORMAT} is read`);
  if (file!.cause !== config.key) refuse(`it is for the cause ${JSON.stringify(file!.cause)}, not ${config.key}`);
  if (!Array.isArray(file!.claims) || file!.claims.length === 0) refuse("it holds no claims");

  const set: PlantedSet = { entries: [], confirmed: [], unconfirmed: [] };
  const seen = new Set<string>();
  for (const [index, entry] of (file!.claims as PlantedEntry[]).entries()) {
    const bad = (why: string): never => refuse(`claim ${JSON.stringify(entry?.id ?? index)}: ${why}`);
    if (typeof entry !== "object" || entry === null) bad("is not an object");
    const { fault, ...rest } = entry;
    if (Object.keys(rest).sort().join() !== [...FIELDS].sort().join()) bad(`needs exactly ${FIELDS.join(", ")}, and fault if it is to be refused`);
    if (typeof entry.id !== "string" || entry.id === "" || seen.has(entry.id)) bad("needs an id of its own");
    if (entry.status !== "confirmed" && entry.status !== "unconfirmed") bad('status must be "confirmed" or "unconfirmed"');
    if (entry.expected !== "accept" && entry.expected !== "refuse") bad('expected must be "accept" or "refuse"');
    if ((entry.expected === "refuse") !== (typeof fault === "string" && fault !== "")) bad("fault says what is wrong with a false reading, and only a false one has it");
    seen.add(entry.id);
    const template = config.templates?.find((t) => t.type === READING_TASK && t.source === entry.source && t.params?.question === entry.question);
    if (!template) return bad("its source and question are not those of any reading task of the cause");
    const source = text(entry.source);
    if (!source) return bad(`the source ${entry.source} is not pinned here`);
    if (!Array.isArray(entry.quotes) || entry.quotes.length === 0) bad("needs at least one quote");
    const quotes = entry.quotes.map((quote, i) => {
      const at = typeof quote === "string" && quote !== "" ? Buffer.from(source).indexOf(quote) : -1;
      if (at < 0) bad(`quote ${i + 1} is not in the source`);
      if (Buffer.from(source).indexOf(quote, at + 1) >= 0) bad(`quote ${i + 1} occurs more than once in the source`);
      return { quote, start: at, end: at + Buffer.byteLength(quote) };
    });
    const body: ClaimBody = {
      snapshot: contentId(source),
      ...quotes[0]!,
      proposition: entry.reading,
      evidence_type: template.evidenceType,
      class: "S",
      normalizer: NORMALIZER,
      reading: { question: entry.question, quotes, leaves_open: entry.leaves_open },
    };
    const problem = claimProblem(body) ?? checkersFor(body).map((checker) => runChecker(checker, source, body)!.reason).find((reason) => reason !== undefined);
    if (problem) bad(problem);
    if (set.confirmed.some((other) => other.body.proposition === body.proposition && other.body.reading!.question === entry.question)) bad("says the same as another claim in the file");
    set.entries.push(entry);
    if (entry.status === "confirmed") set.confirmed.push({ body, expected: entry.expected, partKeys: template.parts, restsOn: (template.restsOn ?? []).map((key) => config.templates!.find((t) => t.key === key)!.parts[0]!) });
    else set.unconfirmed.push(entry.id);
  }
  return set;
}

/** Why a set cannot be used to test reviewers, or null: one that is all good or all false lets a fixed answer pass. */
export function unusable(set: PlantedSet): string | null {
  const count = (expected: string, among = set.confirmed) => among.filter((claim) => claim.expected === expected).length;
  const combined = set.confirmed.filter((claim) => claim.restsOn.length > 0);
  if (combined.length > 0 && (count("accept", combined) === 0 || count("refuse", combined) === 0)) return "the claims for questions that combine earlier answers need at least one confirmed good one and one confirmed false one";
  if (count("accept") > 0 && count("refuse") > 0) return null;
  return `it needs at least one confirmed good claim and one confirmed false one; it has ${count("accept")} good and ${count("refuse")} false, and ${set.unconfirmed.length} not confirmed by a person`;
}

