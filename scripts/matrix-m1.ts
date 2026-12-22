// Runs the whole M1 matrix at full repetition and writes the evidence to
// docs/M1-EVIDENCE.md. Exits non-zero if any cell fails. Cells run in a few
// parallel lanes; the CPU-heavy process races share one lane so they get the cores.
import { cpus } from "node:os";
import { join } from "node:path";
import { CONDITIONS, type Condition } from "./cluster.ts";
import { SCENARIOS } from "./scenarios.ts";

interface Cell {
  key: string;
  condition: Condition;
  status: "PASS" | "FAIL" | "n/a";
  summary: string;
  log: string[];
  seconds: string;
}

async function runCell(key: string, condition: Condition): Promise<Cell> {
  const { rounds, run } = SCENARIOS[key]!;
  const started = performance.now();
  const cell = (status: Cell["status"], summary: string, log: string[] = []): Cell => ({
    key,
    condition,
    status,
    summary,
    log,
    seconds: ((performance.now() - started) / 1000).toFixed(1),
  });
  try {
    const outcome = await run(condition, rounds.full);
    return typeof outcome === "string" ? cell("n/a", outcome) : cell("PASS", outcome.summary, outcome.log);
  } catch (error) {
    return cell("FAIL", (error as Error).message);
  }
}

async function runLane(condition: Condition, keys: string[]): Promise<Cell[]> {
  const command = [process.execPath, import.meta.path, condition, ...keys];
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`lane ${condition} crashed: ${output}`);
  const cells: Cell[] = JSON.parse(output);
  for (const { key, status, seconds, summary, log } of cells) {
    console.log(`[${status}] ${key} / ${condition} (${seconds}s): ${summary}`);
    for (const line of log) console.log(`    ${line}`);
  }
  return cells;
}

const [laneCondition, ...laneKeys] = process.argv.slice(2);
if (laneCondition) {
  const cells: Cell[] = [];
  for (const key of laneKeys) cells.push(await runCell(key, laneCondition as Condition));
  console.log(JSON.stringify(cells));
  process.exit(0);
}

const keys = Object.keys(SCENARIOS);
const mostlyWaiting = ["deadline-race", "vanish"];
const cells = (
  await Promise.all([
    runLane("memory", keys),
    runLane("file", keys),
    runLane("process", mostlyWaiting),
    runLane("process", keys.filter((key) => !mostlyWaiting.includes(key))),
  ])
).flat();

const conditions = Object.keys(CONDITIONS) as Condition[];
const find = (key: string, condition: Condition) =>
  cells.find((cell) => cell.key === key && cell.condition === condition)!;
const count = (status: Cell["status"]) => cells.filter((cell) => cell.status === status).length;
const verdict = `${count("PASS")} passed, ${count("FAIL")} failed, ${count("n/a")} not applicable`;
const report = [
  "# M1 evidence",
  "",
  "Written by `bun run matrix:m1`; do not edit by hand.",
  "",
  `Run ${new Date().toISOString()} on Bun ${Bun.version}, ${process.platform}, ${cpus().length} CPUs: **${verdict}**.`,
  "",
  `| Scenario | ${conditions.map((c) => CONDITIONS[c]).join(" | ")} |`,
  "|---|---|---|---|",
  ...keys.map((key) => {
    const row = conditions.map((c) => find(key, c)).map((cell) => `**${cell.status}** ${cell.summary.split("\n")[0]}`);
    return `| ${SCENARIOS[key]!.title} (\`${key}\`) | ${row.join(" | ")} |`;
  }),
  "",
  "## Output per cell",
  "",
  ...keys
    .flatMap((key) => conditions.map((c) => find(key, c)))
    .filter((cell) => cell.status !== "n/a")
    .flatMap(({ key, condition, status, seconds, summary, log }) => [
      `### ${key} / ${condition}: ${status} (${seconds}s)`,
      "",
      "```text",
      summary,
      ...log,
      "```",
      "",
    ]),
];
await Bun.write(join(import.meta.dir, "../docs/M1-EVIDENCE.md"), report.join("\n"));
console.log(`\n${verdict}`);
process.exit(count("FAIL") === 0 ? 0 : 1);
