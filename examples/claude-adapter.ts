// An example model command for a worker, using an installed Claude Code CLI:
//   bun run worker --url <hub url> --hub <hub key> --key <file> --max-calls 1 --max-usd 0.25 -- bun examples/claude-adapter.ts <model>
// It is the contributor's own code, not part of the engine. The CLI uses whatever
// sign-in its owner set up; check that your provider's terms allow automated use.
// Every tool, MCP server, setting and skill is turned off, and it runs in an empty
// folder, because the text it is sent is untrusted. Adapt it for any other CLI.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const model = process.argv[2];
if (!model) throw new Error("usage: claude-adapter.ts <model>");
const cwd = mkdtempSync(join(tmpdir(), "model-command-"));
try {
  const child = Bun.spawn(
    [
      "claude", "--print", "--output-format", "json", "--model", model,
      "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
      "--system-prompt", "You get one JSON request. Follow its directions and answer with one JSON object that has the fields in reply. No other text, no code fence.",
    ],
    { cwd, stdin: new Blob([await Bun.stdin.text()]), stdout: "pipe", stderr: "inherit" },
  );
  const run = JSON.parse(await new Response(child.stdout).text()) as { result?: string; total_cost_usd?: number; modelUsage?: Record<string, unknown> };
  let answer: Record<string, unknown> = {};
  try {
    answer = JSON.parse((run.result ?? "").trim().replace(/^```(?:json)?\n([\s\S]*)\n```$/, "$1"));
  } catch {
    // Pass on the model and cost alone: the worker then counts the cost and asks again.
    console.error("the model did not answer with JSON");
  }
  // Model and cost come from the CLI's own report, never from what the model says about itself.
  const used = Object.keys(run.modelUsage ?? {}).join("+");
  console.log(JSON.stringify({ ...answer, model, model_version: used, cost_usd: run.total_cost_usd }));
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
