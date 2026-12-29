// Reads a source at its publisher's address and checks it against the pinned
// fingerprint, so that neither the repository nor the hub has to hand out a copy.
// The only code that asks a third party for anything, and the only code that uses
// a package: pdf.js, which reads the text of a PDF the same way on every machine.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDocumentProxy } from "unpdf";
import { AS_IS, contentId, hexOf, HTML_TEXT, htmlToText, isPublic, newSource, PDF_TEXT, type SnapshotBody, SOURCE_TEXT, tidyLines } from "../protocol/index.ts";

/** What the publisher sees. It names no person and no project. */
export const CLIENT = "snapshot-fetch/1.0";
const TIMEOUT_MS = 60_000;
const MAX_BYTES = 30_000_000;
const MAX_REDIRECTS = 5;

async function download(url: string): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let at = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // The link may come from someone else.
    if (!isPublic(at)) throw new Error(`${at.href} is not a public https address`);
    const response = await fetch(at, { headers: { "User-Agent": CLIENT }, redirect: "manual", signal });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (next) {
      at = new URL(next, at);
      continue;
    }
    if (!response.ok) throw new Error(`${at.href} answers HTTP ${response.status}`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body ?? []) {
      size += part.length;
      if (size > MAX_BYTES) throw new Error(`${at.href} is larger than ${MAX_BYTES} bytes`);
      parts.push(part);
    }
    return new Uint8Array(Buffer.concat(parts));
  }
  throw new Error(`${url} redirects too often`);
}

async function pdfText(raw: Uint8Array): Promise<string> {
  // A copy, because pdf.js takes the bytes over.
  const pdf = await getDocumentProxy(raw.slice());
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    pages.push(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
  }
  return tidyLines(pages.join("\n"));
}

/** The text that claims quote, made from the bytes as served by the extraction a source names. */
export async function extractText(extraction: string, raw: Uint8Array): Promise<string> {
  if (extraction === HTML_TEXT) return htmlToText(raw);
  if (extraction === PDF_TEXT) return pdfText(raw);
  if (extraction === AS_IS) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  throw new Error(`unknown extraction ${extraction}`);
}

/** Reads a source at its link. Throws if it cannot be read or its text is not the pinned one; only the text has to match, since many pages differ in their markup on every visit. */
export async function readOriginal({ url, extraction, text_sha256 }: SnapshotBody): Promise<{ raw: Uint8Array; text: Uint8Array }> {
  const raw = await download(url);
  const text = new TextEncoder().encode(await extractText(extraction, raw));
  if (contentId(text) !== text_sha256) throw new Error(`${url} no longer has the text that was pinned`);
  return { raw, text };
}

/** The same, looking first in a folder of texts named by their hash, and leaving the text there for next time. */
export async function sourceText(source: SnapshotBody, folder?: string): Promise<Uint8Array> {
  if (folder === undefined) return (await readOriginal(source)).text;
  const path = join(folder, `${hexOf(source.text_sha256)}.txt`);
  if (existsSync(path)) {
    const held = new Uint8Array(readFileSync(path));
    if (contentId(held) === source.text_sha256) return held;
  }
  const { text } = await readOriginal(source);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, text);
  return text;
}

/** Reads a page or document that nobody has recorded yet, and makes its record. */
export async function readNew(url: string, title: string): Promise<{ source: SnapshotBody; text: Uint8Array }> {
  const raw = await download(url);
  const start = new TextDecoder().decode(raw.subarray(0, 1024)).trimStart();
  const extraction = start.startsWith("%PDF-") ? PDF_TEXT : /^<(?:!doctype html|html|\?xml|!--)/i.test(start) ? HTML_TEXT : AS_IS;
  const text = new TextEncoder().encode(await extractText(extraction, raw));
  if (text.length < SOURCE_TEXT.min || text.length > SOURCE_TEXT.max) throw new Error(`${url} has ${text.length} bytes of text; a source needs ${SOURCE_TEXT.min} to ${SOURCE_TEXT.max}`);
  return { source: newSource({ title, url, retrieved_at: new Date().toISOString(), raw_sha256: contentId(raw), text_sha256: contentId(text), extraction }), text };
}
