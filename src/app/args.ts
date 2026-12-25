// Composition root: "--name value" command-line flags.
export function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const next = argv[i + 1];
    out[arg.slice(2)] = next === undefined || next.startsWith("--") ? "true" : argv[++i]!;
  }
  return out;
}

export function need(args: Record<string, string>, name: string): string {
  const value = args[name];
  if (value === undefined) throw new Error(`missing --${name}`);
  return value;
}
