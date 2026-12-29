// N0. Ed25519 identities from node:crypto. A node or hub id is its public key:
// "ed25519:<base64url of the 32 raw key bytes>". Signatures are base64url.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export const KEY_PREFIX = "ed25519:";

export interface KeyPair {
  /** Public: the identity. */
  id: string;
  /** Private seed, base64url. Never sent anywhere. */
  secret: string;
}

export function generateKeyPair(): KeyPair {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  return { id: KEY_PREFIX + jwk.x, secret: jwk.d as string };
}

export function isKeyId(value: unknown): value is string {
  return typeof value === "string" && /^ed25519:[A-Za-z0-9_-]{43}$/.test(value);
}

/** A person as published: a number and nothing else, so that no name can be put there. */
export function isPersonId(value: unknown): value is string {
  return typeof value === "string" && /^p-[0-9]{1,9}$/.test(value);
}

export function signText(pair: KeyPair, text: string): string {
  const key = createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", x: pair.id.slice(KEY_PREFIX.length), d: pair.secret },
    format: "jwk",
  });
  return sign(null, Buffer.from(text, "utf8"), key).toString("base64url");
}

/** False for a bad signature and for anything malformed; never throws. */
export function verifyText(id: unknown, text: string, sig: unknown): boolean {
  if (!isKeyId(id) || typeof sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  try {
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: id.slice(KEY_PREFIX.length) },
      format: "jwk",
    });
    return verify(null, Buffer.from(text, "utf8"), key, Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}
