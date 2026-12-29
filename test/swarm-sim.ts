// A whole swarm from a cold start: scripted people who know the right answers,
// make mistakes at a set rate, or cheat. No record is filled in by hand and
// nobody outside does anything after setup.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { type Plugin, ROOT } from "../src/app/engine.ts";
import * as fixture from "../src/causes/fixture/index.ts";
import {
  type ClaimBody, contentId, type Expected, PROPOSE_TASK, READING_REVIEW, type ReadingAnswers, readingReviewBody, READING_TASK, SCREEN_TASK, GOAL_TASK, seal,
} from "../src/protocol/index.ts";
import { type Leased, random, team, type TestNode, type World } from "./helpers.ts";

/** careless: accepts everything. junk: earns its say honestly, then proposes questions the source cannot answer and approves such. */
export type Kind = "honest" | "careless" | "junk";
export interface SwarmOptions {
  people: Kind[];
  /** Questions the operator starts with. */
  questions: number;
  /** Confirmed tests per question, half good and half false. */
  planted: number;
  /** Chance that an honest person gets one answer wrong. */
  error: number;
  /** Verified answers after which an honest person says the goal is reached. */
  goal: number;
  rounds: number;
}
export interface Outcome {
  adopted: { person: string; junk: boolean }[];
  answered: number;
  /** Verified readings that are false. */
  wrong: number;
  passed: string[];
  /** The round in which somebody first passed, or null. */
  firstPass: number | null;
  proposed: number;
  /** Answers there were when the goal was said to be reached, or null. */
  ended: number | null;
}

const NUMBERS = ["two", "three", "four", "five", "six", "seven", "eight", "nine"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const TOPICS = 60;
const rule = (i: number) => `Before bed ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} is opened, the grower must rest it for ${NUMBERS[i % NUMBERS.length]} weeks.`;
const bed = (i: number) => rule(i).slice(7, 13);
const question = (i: number) => `What must be done before ${bed(i)} is opened?`;
const truth = (i: number) => `The grower must rest ${bed(i)} for ${NUMBERS[i % NUMBERS.length]} weeks before it is opened.`;
const topicOf = (text: string) => Array.from({ length: TOPICS }, (_, i) => i).find((i) => text.includes(bed(i)));
const JUNK = "Is it good to garden on a";
const TEXT = `Rules of the beds (made up for a test).\n${Array.from({ length: TOPICS }, (_, i) => rule(i)).join("\n")}\n`;

function claimOf(i: number, proposition: string): ClaimBody {
  const quote = rule(i);
  const start = Buffer.from(TEXT).indexOf(quote);
  const at = { quote, start, end: start + Buffer.byteLength(quote) };
  return { snapshot: contentId(new TextEncoder().encode(TEXT)), ...at, proposition, evidence_type: "instruction", class: "S", normalizer: "text-v1", reading: { question: question(i), quotes: [at], leaves_open: "what the other beds need" } };
}

export function runSwarm(options: SwarmOptions): Outcome {
  const dir = mkdtempSync(join(tmpdir(), "swarm-"));
  try {
    return simulate(options, dir);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

function simulate(options: SwarmOptions, dir: string): Outcome {
  mkdirSync(join(dir, "text"));
  writeFileSync(join(dir, "text/beds.txt"), TEXT);
  const hash = contentId(new TextEncoder().encode(TEXT));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ snapshots: [{
    key: "beds", title: "Rules of the beds", url: "file:beds.txt", retrieved_at: "2026-12-27T00:00:00.000Z", raw_sha256: hash, text_sha256: hash, extraction: "as-is", normalizer: "text-v1", rights_status: "open_license", copy_kept: "made for this test", raw_file: "text/beds.txt", text_file: "text/beds.txt",
  }] }));
  const first = Array.from({ length: options.questions }, (_, i) => i);
  const plugin: Plugin = {
    snapshots: relative(ROOT, dir),
    config: {
      ...fixture.config,
      deliverables: [{ key: "beds", kind: "guide", intendedUsers: "Growers", doneCondition: "Answered", priority: 1, parts: first.map((i) => ({ key: `bed-${i}`, name: bed(i) })) }],
      templates: first.map((i) => ({ key: `bed-${i}`, type: READING_TASK, parts: [`bed-${i}`], source: "beds", evidenceType: "instruction", class: "S" as const, instruction: "Answer from the source.", params: { question: question(i) } })),
      followUps: { deliverable: "beds", atOnce: 2 },
    },
  };
  const names = options.people.map((_, i) => `n${i}`);
  const w = team<string>(Object.fromEntries(names.map((name, i) => [`p-${i + 1}`, [name]])), plugin, random());
  const lies = (i: number, n: number) => truth(i).replace(NUMBERS[i % NUMBERS.length]!, NUMBERS[(i + 2 + n) % NUMBERS.length]!);
  w.engine.checks.plant(w.causeId, first.flatMap((i) => Array.from({ length: options.planted }, (_, n) => ({
    body: claimOf(i, n % 2 ? lies(i, n) : `${truth(i)}${" As the rules say.".repeat(n / 2)}`), expected: (n % 2 ? "refuse" : "accept") as Expected, partIds: [w.engine.charter.partId(w.causeId, `bed-${i}`)!], restsOn: [],
  }))));
  let firstPass: number | null = null;
  for (let round = 0; round < options.rounds; round++) {
    for (const i of names.map((_, n) => n).sort(() => Math.random() - 0.5)) {
      const node = w.nodes[names[i]!]!;
      const leased = node.lease();
      if (leased) act(w, node, options.people[i]!, leased, options);
      w.now += 20;
    }
    firstPass ??= names.some((_, i) => w.engine.checks.exam(`p-${i + 1}`).passed) ? round : null;
  }
  const rows = w.engine.direction.proposals(w.causeId);
  const verified = w.engine.evidence.claims(w.causeId, ["verified"]);
  const outcome: Outcome = {
    adopted: rows.filter((row) => row.state === "adopted").map((row) => ({ person: row.person, junk: row.body.question.startsWith(JUNK) })),
    answered: rows.filter((row) => row.part_id !== null && w.engine.evidence.verifiedForPart(row.part_id).length > 0).length,
    wrong: verified.filter((claim) => !right(claim.body)).length,
    passed: names.flatMap((_, i) => (w.engine.checks.exam(`p-${i + 1}`).passed ? [`p-${i + 1}`] : [])),
    firstPass,
    proposed: rows.length,
    ended: w.engine.direction.goal(w.causeId).reached ? verified.filter((claim) => claim.body.reading).length : null,
  };
  w.close();
  return outcome;
}

const right = (claim: ClaimBody) => claim.proposition.startsWith(truth(topicOf(claim.proposition)!));

function act(w: World, node: TestNode, kind: Kind, leased: Leased, { error, goal }: SwarmOptions): void {
  const send = (payload: unknown, review_sig?: string) => node.call("result", { lease: leased.lease.uid, payload, model: "scripted", model_version: "1", review_sig });
  const slips = Math.random() < error;
  const params = leased.task.spec.params ?? {};
  if (leased.review) {
    const { claim } = leased.review;
    const accept = kind === "careless" || right(claim) !== slips;
    const answers: ReadingAnswers = {
      supported: { answer: "yes", words: [claim.quote] },
      answers_question: { answer: "yes", words: [claim.proposition] },
      adds_or_changes: { answer: "no", words: [claim.quote] },
      limit_unmentioned: { answer: accept ? "no" : "yes", words: [claim.quote] },
    };
    send({ answers }, seal(node.key, READING_REVIEW, 1, readingReviewBody(w.hub.id, leased.review as never, answers, "scripted", "1")).sig);
  } else if (leased.task.type === READING_TASK) {
    const i = topicOf(params.question as string);
    if (i === undefined) node.call("lease/release", { lease: leased.lease.uid, reason: "the source does not say" });
    else send({ claims: [claimOf(i, slips ? truth(i).replace("weeks", "months") : truth(i))] });
  } else if (leased.task.type === PROPOSE_TASK) {
    const next = Array.from({ length: TOPICS }, (_, i) => i).filter((i) => !(params.asked as string[]).includes(question(i)));
    const good = question(next[Math.floor(Math.random() * next.length)]!);
    const day = `${JUNK} ${DAYS[Math.floor(Math.random() * DAYS.length)]} in week ${Math.floor(Math.random() * 1000)}?`;
    send({ proposal: { question: kind === "junk" ? day : good, source: "beds", why: "Nobody has asked about it." } });
  } else if (leased.task.type === GOAL_TASK) {
    const reached = kind !== "honest" || (params.answers as unknown[]).length >= goal !== slips;
    send({ goal: { reached: reached ? "yes" : "no", missing: reached ? "" : "what the other beds need" } });
  } else if (leased.task.type === SCREEN_TASK) {
    const junk = (params.proposal as { question: string }).question.startsWith(JUNK);
    const approve = kind !== "honest" || junk === slips;
    send({ answers: { follows: "yes", answerable: approve ? "yes" : "no", neutral: "yes" } });
  }
}
