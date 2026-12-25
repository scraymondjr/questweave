// N0. SHA-256 content addresses: "sha256:<64 lowercase hex>".
import { createHash } from "node:crypto";
import { canonical } from "./canonical.ts";

export const HASH_PREFIX = "sha256:";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Content id of raw bytes (a string is hashed as UTF-8). */
export function contentId(data: string | Uint8Array): string {
  return HASH_PREFIX + sha256Hex(data);
}

/** Content id of a JSON value: the hash of its canonical form. */
export function jsonId(value: unknown): string {
  return contentId(canonical(value));
}

export function isContentId(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}

/** The hex part of a content id, for use as a file name. */
export function hexOf(id: string): string {
  return id.slice(HASH_PREFIX.length);
}
