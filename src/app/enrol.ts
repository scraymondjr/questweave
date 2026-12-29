// Composition root: sign-up without an operator. Someone who wants to run a node
// opens an issue in the public repository with their node's key id. The hub reads
// those issues and gives each account one person id, first come first served, up
// to a limit; the rest wait in line. One account is not proof of one human, but it
// has to be some months old, which makes a crowd of false people slow to raise.
// Which account has which person id is kept in a private file beside the database.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isKeyId } from "../protocol/index.ts";

/** At most this many nodes: one for each account, so that places go to as many different people as possible. */
export const PLACES = 30;
export const KEYS_EACH = 1;
export const MIN_ACCOUNT_AGE_MS = 90 * 86_400_000;
/** Ids below this are for people the operator lists by hand. */
const FIRST_PERSON = 101;
const LABEL = "node";
const PER_PAGE = 100;
/** Accounts looked up in one round. */
const LOOK_UPS = 3;

export interface Enrolment {
  /** Account id -> what is known of it. The account's name is not kept. */
  accounts: Record<string, { person: string | null; createdAt: number; keys: string[] }>;
}
interface Issue {
  body: string | null;
  user: { id: number; login: string; type: string } | null;
  pull_request?: unknown;
}
/** Reads one path of the repository host's public API. */
export type Read = (path: string) => Promise<unknown>;

export const publicApi: Read = async (path) => {
  const response = await fetch(`https://api.github.com${path}`, { headers: { accept: "application/vnd.github+json", "user-agent": "node-sign-up/1.0" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`sign-up list: HTTP ${response.status}`);
  return response.json();
};

export function loadEnrolment(path: string): Enrolment {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Enrolment) : { accounts: {} };
}

function save(path: string, enrolment: Enrolment): void {
  writeFileSync(`${path}.new`, JSON.stringify(enrolment, null, 2), { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export const taken = (enrolment: Enrolment) => Object.values(enrolment.accounts).filter((account) => account.person !== null).length;
const oldEnough = (account: { createdAt: number }, now: number) => now - account.createdAt >= MIN_ACCOUNT_AGE_MS;
export const waiting = (enrolment: Enrolment, now = Date.now()) => Object.values(enrolment.accounts).filter((account) => account.person === null && oldEnough(account, now)).length;

/**
 * Reads the sign-up issues once, oldest first, and calls `admit` for every key that
 * may now take part. A key already listed for somebody is never given to another.
 */
export async function readSignUps(options: { repo: string; path: string; read?: Read; now?: number; places?: number; known: (key: string) => boolean; admit: (key: string, person: string) => void }): Promise<Enrolment> {
  const { repo, path, read = publicApi, now = Date.now(), places = PLACES, known, admit } = options;
  const enrolment = loadEnrolment(path);
  const { accounts } = enrolment;
  const issues: Issue[] = [];
  for (let page = 1; ; page++) {
    const batch = (await read(`/repos/${repo}/issues?labels=${LABEL}&state=all&sort=created&direction=asc&per_page=${PER_PAGE}&page=${page}`)) as Issue[];
    issues.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  let lookedUp = 0;
  for (const { user, body, pull_request } of issues) {
    if (!user || user.type !== "User" || pull_request) continue;
    const keys = [...new Set((body ?? "").match(/ed25519:[A-Za-z0-9_\-+/=]+/g) ?? [])].filter(isKeyId);
    if (keys.length === 0) continue;
    const id = String(user.id);
    if (!accounts[id]) {
      // Those after this many wait for the next round: the public API allows few requests an hour.
      if (++lookedUp > LOOK_UPS) break;
      const { created_at } = (await read(`/users/${encodeURIComponent(user.login)}`)) as { created_at: string };
      accounts[id] = { person: null, keys: [], createdAt: Date.parse(created_at) };
    }
    const account = accounts[id]!;
    if (!oldEnough(account, now)) continue;
    if (account.person === null && taken(enrolment) < places) account.person = `p-${FIRST_PERSON + taken(enrolment)}`;
    if (account.person === null) continue;
    for (const key of keys) {
      if (account.keys.length >= KEYS_EACH || known(key) || Object.values(accounts).some((other) => other.keys.includes(key))) continue;
      account.keys.push(key);
      // Saved first: after a crash a key must not be free for somebody else to claim.
      save(path, enrolment);
      admit(key, account.person);
    }
  }
  save(path, enrolment);
  return enrolment;
}
