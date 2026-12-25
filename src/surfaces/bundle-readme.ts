// L8. The README written into every commons bundle. It is the format's
// documentation: enough to read and check the bundle with no engine at hand.
export const BUNDLE_README = `# Commons bundle (commons-bundle-v1)

This folder is a signed, content-addressed export of verified claims from one
cause hub. It needs no software from the hub that wrote it: the files are JSON
Lines, Markdown and plain text, and everything below can be checked with any
SHA-256 and Ed25519 implementation.

## Files

| File | Contents |
|---|---|
| \`manifest.json\` | Signed list of every other file with its SHA-256 and size |
| \`claims.jsonl\` | One verified claim per line |
| \`sources.jsonl\` | One pinned source snapshot per line |
| \`links.jsonl\` | Typed links between claims: \`{from, to, kind}\` |
| \`receipts.jsonl\` | One deterministic check receipt per line |
| \`snapshots/<hex>.txt\` | Snapshot text, only where its rights status is \`public_domain\` or \`open_license\` |
| \`VIEW.md\` | The claims as a readable page, generated from the JSONL |
| \`README.md\` | This file |

## Canonical JSON, ids and signatures

- **Canonical JSON** (RFC 8785 style): UTF-8, object keys sorted by UTF-16 code
  unit, no white space between tokens, numbers and strings written as
  ECMAScript's \`JSON.stringify\` writes them.
- **Object id**: \`"sha256:" + hex(SHA-256(canonical({"type": T, "v": V, "body": B})))\`.
- **Key id**: \`"ed25519:" + base64url(32-byte public key)\`, no padding.
- **Signature**: Ed25519 over the same canonical bytes as the id, base64url, no padding.

## How to check a bundle

1. Read \`manifest.json\`: \`{type: "CommonsManifest", v: 1, body, signer, sig}\`.
   Verify \`sig\` with the key in \`signer\` over \`canonical({type, v, body})\`.
   \`signer\` must equal \`body.hub\`, and must be the hub key you expected,
   learned somewhere other than this folder.
2. For each entry of \`body.files\`, the file's SHA-256 must equal \`sha256\`. No
   file other than \`manifest.json\` may be present unlisted.
3. Each line of \`claims.jsonl\` is \`{id, type: "EvidenceClaim", v: 1, body, status, parts, submitted_by}\`.
   Recompute the object id from \`type\`, \`v\`, \`body\`; it must equal \`id\`.
   The body names no cause: \`{snapshot, quote, start, end, proposition, evidence_type, class, normalizer, terms?, stance?}\`.
4. Each line of \`sources.jsonl\` is \`{id, type: "SourceSnapshot", v: 1, body, text_file}\`
   with body \`{key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status}\`.
   If \`text_file\` is not null, that file's SHA-256 must equal \`text_sha256\`.
   A claim's \`snapshot\` is the \`text_sha256\` of its source.
5. Each line of \`receipts.jsonl\` is \`{id, type: "CheckReceipt", v: 1, body}\` with
   body \`{claim, checker, inputs, outcome, reason?}\`. Re-run the checker and
   compare the outcome:
   - \`snapshot_hash@1\`: the snapshot text's SHA-256 equals the claim's \`snapshot\`.
   - \`quote_offset_match@1\`: bytes \`[start, end)\` of the snapshot text decode as
     UTF-8, do not begin or end with white space, and equal the claim's \`quote\`
     after both are normalized with \`text-v1\`.
6. **text-v1**: apply Unicode NFC, replace every run of white space (including
   U+00A0) with one space, trim both ends. Nothing else is changed.

A claim whose source has \`text_file: null\` cannot be re-checked from the bundle
alone; fetch the source's \`url\` yourself, or treat the claim as witnessed only.

## What the bundle does and does not say

- \`status: "verified"\` means: the deterministic checks above passed on the
  exporting hub, and (for class S claims) its blind reviewers accepted the claim
  under the hub's rubric. Review status is the exporting hub's; an importer can
  re-run the deterministic checks but not the reviews.
- \`body.checkpoint\` in the manifest is the head of the exporting hub's
  hash-chained event log when the bundle was written.
- Quoted source text keeps its own rights status, recorded per source.
`;
