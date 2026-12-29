// N0. html-text-v1: the documented, deterministic extraction of a page's text
// from its retrieved bytes. It keeps all visible text in document order,
// including site navigation; it does not try to find "the document".
//
//  1. Decode the bytes as UTF-8 (invalid sequences become U+FFFD).
//  2. Drop comments and the whole of <head>, <script>, <style>, <noscript>,
//     <svg> and <template> elements.
//  3. Turn every line break in the markup into a space (in HTML a line break
//     is only white space), then replace every remaining tag with a line break
//     if it is a block-level tag (list below), otherwise with nothing.
//  4. Decode character references: decimal, hexadecimal, and the named ones
//     listed below. Unknown names are left as written.
//  5. Apply Unicode NFC; within each line turn runs of white space into one
//     space and trim; drop empty lines; join lines with "\n"; end with "\n".
export const HTML_TEXT = "html-text-v1";
/** The text layer of a PDF as pdf.js reads it, page by page, then step 5. Made in origin/, since it needs a package. */
export const PDF_TEXT = "pdfjs-text-v1";
/** The bytes as served are the text. */
export const AS_IS = "as-is";

const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main",
  "nav", "ol", "option", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "ul",
]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", sect: "\u00a7", para: "\u00b6",
  mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  hellip: "\u2026", copy: "\u00a9", reg: "\u00ae", deg: "\u00b0", middot: "\u00b7", bull: "\u2022",
  ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009", shy: "\u00ad", laquo: "\u00ab", raquo: "\u00bb",
  frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be", times: "\u00d7", eacute: "\u00e9", dagger: "\u2020",
};

export function htmlToText(bytes: Uint8Array): string {
  let html = new TextDecoder("utf-8").decode(bytes);
  html = html.replace(/<!--[\s\S]*?-->/g, " ");
  html = html.replace(/<(head|script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, " ");
  html = html.replace(/[\r\n\f]+/g, " ");
  html = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (_tag, name: string) => (BLOCK.has(name.toLowerCase()) ? "\n" : ""));
  html = html.replace(/<![^>]*>/g, " ");
  html = html.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref] ?? whole;
    const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
  return tidyLines(html);
}

/** Step 5 alone; also applied to text that some other tool extracted. */
export function tidyLines(text: string): string {
  const lines = text
    .normalize("NFC")
    .split(/\r\n|\r|\n|\f/)
    .map((line) => line.replace(/[\s\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]+/g, " ").trim())
    .filter((line) => line !== "");
  return `${lines.join("\n")}\n`;
}
