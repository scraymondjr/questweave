// N0. ULID: 48-bit millisecond time then 80 random bits, Crockford base32.
import { createHmac, randomBytes, randomInt } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulid(nowMs: number): string {
  let time = "";
  let rest = Math.max(0, Math.floor(nowMs)) % 2 ** 48;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[rest % 32] + time;
    rest = Math.floor(rest / 32);
  }
  let random = "";
  for (const byte of randomBytes(16)) random += ALPHABET[byte % 32];
  return time + random;
}

/** A uid in the same form whose time part is random too, for a row whose age its reader must not learn. */
export const blindUid = (): string => ulid(randomInt(2 ** 48 - 1));

export function isUlid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
}

/** Picks a whole number from 0 up to but not including `below`; the same key gives the same number. */
export type Draw = (key: string, below: number) => number;

/** A draw nobody else can repeat: its secret is never stored or sent. */
export function secretDraw(): Draw {
  const secret = randomBytes(32);
  return (key, below) => createHmac("sha256", secret).update(key).digest().readUInt32BE(0) % below;
}
