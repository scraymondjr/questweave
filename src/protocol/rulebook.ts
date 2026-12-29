// N0. Which rulebook a hub runs by and a node follows: the version written in
// PROTOCOL.md and the hash of the whole file.
import { contentId, isContentId } from "./hash.ts";

export interface Rulebook {
  version: string;
  sha256: string;
}

export function rulebook(file: Uint8Array): Rulebook {
  const version = /^Version: ([0-9]+)$/m.exec(new TextDecoder().decode(file))?.[1];
  if (version === undefined) throw new Error('the rulebook has no line "Version: <number>"');
  return { version, sha256: contentId(file) };
}

/** What a node says it follows, or null if it did not say so properly. */
export function asRulebook(value: unknown): Rulebook | null {
  const { version, sha256 } = (value ?? {}) as Record<string, unknown>;
  return typeof version === "string" && /^[0-9]{1,9}$/.test(version) && isContentId(sha256) ? { version, sha256 } : null;
}
