// N0. Every protocol object is {type, v, body, signer, sig}. Its id is the hash
// of canonical({type, v, body}); the signature covers those same bytes and sits
// outside the id, so several parties can sign one object.
import { canonical } from "./canonical.ts";
import { contentId } from "./hash.ts";
import { type KeyPair, signText, verifyText } from "./keys.ts";

export interface Envelope<B = unknown> {
  type: string;
  v: number;
  body: B;
  signer: string;
  sig: string;
}

function signedText(type: string, v: number, body: unknown): string {
  return canonical({ type, v, body });
}

export function objectId(type: string, v: number, body: unknown): string {
  return contentId(signedText(type, v, body));
}

export function seal<B>(pair: KeyPair, type: string, v: number, body: B): Envelope<B> {
  return { type, v, body, signer: pair.id, sig: signText(pair, signedText(type, v, body)) };
}

export type Opened =
  | { ok: true; envelope: Envelope<Record<string, unknown>>; id: string }
  | { ok: false; reason: "malformed" | "bad_signature"; signer?: string };

/** Checks shape and signature. Says nothing about who the signer is allowed to be. */
export function open(value: unknown): Opened {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "malformed" };
  const { type, v, body, signer, sig } = value as Record<string, unknown>;
  if (typeof type !== "string" || typeof v !== "number" || typeof signer !== "string") {
    return { ok: false, reason: "malformed" };
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, reason: "malformed", signer };
  let text: string;
  try {
    text = signedText(type, v, body);
  } catch {
    return { ok: false, reason: "malformed", signer };
  }
  if (!verifyText(signer, text, sig)) return { ok: false, reason: "bad_signature", signer };
  return {
    ok: true,
    envelope: { type, v, body: body as Record<string, unknown>, signer, sig: sig as string },
    id: contentId(text),
  };
}
