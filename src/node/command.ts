// Node side. Runs the contributor's own command once: JSON in on stdin, one JSON
// object back on stdout. The command is an argument array and no shell reads it.
// The worker holds no credential; the command uses whatever its owner set up.

/** A reply larger than this is refused. */
const MAX_REPLY_BYTES = 1_000_000;

export type Fault = "start" | "timeout" | "aborted" | "bad_reply";
export type Call = { ok: true; reply: Record<string, unknown> } | { ok: false; fault: Fault; reason: string };

const failed = (fault: Fault, reason: string): Call => ({ ok: false, fault, reason });

export async function runCommand(argv: string[], request: unknown, options: { timeoutMs: number; signal: AbortSignal }): Promise<Call> {
  if (options.signal.aborted) return failed("aborted", "stopped before the call");
  let child: Bun.Subprocess<Blob, "pipe", "inherit">;
  try {
    // Its own process group, so that stopping it also stops anything it started.
    child = Bun.spawn(argv, { stdin: new Blob([JSON.stringify(request)]), stdout: "pipe", stderr: "inherit", detached: true });
  } catch (error) {
    return failed("start", `the command could not be started: ${(error as Error).message}`);
  }
  const reader = child.stdout.getReader();
  const finished = async (): Promise<Call> => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.length;
      if (size > MAX_REPLY_BYTES) return failed("bad_reply", `the command wrote more than ${MAX_REPLY_BYTES} bytes`);
      chunks.push(next.value);
    }
    const code = await child.exited;
    if (code !== 0) return failed("bad_reply", `the command exited with code ${code}`);
    try {
      const reply: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof reply === "object" && reply !== null && !Array.isArray(reply)) return { ok: true, reply: reply as Record<string, unknown> };
    } catch {
      // Reported below, with the other ways of not being one JSON object.
    }
    return failed("bad_reply", "the reply was not one JSON object");
  };
  const stopped = Promise.withResolvers<Call>();
  const timer = setTimeout(() => stopped.resolve(failed("timeout", `the command ran longer than ${Math.round(options.timeoutMs)} ms`)), options.timeoutMs);
  const abort = () => stopped.resolve(failed("aborted", "the call was stopped"));
  options.signal.addEventListener("abort", abort);
  try {
    return await Promise.race([finished(), stopped.promise]);
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
    void reader.cancel().catch(() => {});
  }
}
