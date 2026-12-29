// L8. The README written into every commons bundle. It is the format's
// documentation: enough to read and check the bundle with no engine at hand.
export const BUNDLE_README = `# Commons bundle (commons-bundle-v3)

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
| \`links.jsonl\` | Typed links between claims: \`{from, to, kind}\`; \`rests_on\` ones repeat what the claims say |
| \`receipts.jsonl\` | One deterministic check receipt per line |
| \`reviews.jsonl\` | One signed review per line, for class S claims |
| \`people.jsonl\` | Which person id runs each key: \`{key, person}\` |
| \`snapshots/<hex>.txt\` | Snapshot text, only for a source with \`copy_kept\`; any other is read at its \`url\` |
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
3. Each line of \`claims.jsonl\` is \`{id, type: "EvidenceClaim", v: 1, body, status, level, parts, submitted_by}\`.
   Recompute the object id from \`type\`, \`v\`, \`body\`; it must equal \`id\`.
   The body names no cause: \`{snapshot, quote, start, end, proposition, evidence_type, class, normalizer, terms?, stance?, table?, reading?}\`.
   With \`reading\`, \`{question, quotes: [{quote, start, end}], leaves_open}\`, the claim
   is a **reading**: \`proposition\` answers \`question\` from the \`quotes\`, the first of
   which is also the claim's own quote. "The passage does not answer this." is an
   answer too. If \`reading\` also has \`rests_on\`, 1 to 10 different claim ids, the
   answer builds on those claims as well as on its quotes. Each must be in the bundle,
   and \`links.jsonl\` must hold exactly those as links of kind \`rests_on\`.
   A reading is class \`S\` and has no \`terms\` or \`table\`.
   \`level\` must be \`"reading reviewed"\` for a reading, \`"total recomputed"\` with
   \`table\`, else \`"quote checked"\`; or, for any of them, \`"human confirmed"\`.
4. Each line of \`sources.jsonl\` is \`{id, type: "SourceSnapshot", v: 1, body, text_file}\`
   with body \`{key, title, url, retrieved_at, raw_sha256, text_sha256, extraction, normalizer, rights_status, section_starts?, not_safe_to_quote?, copy_kept?}\`.
   \`copy_kept\` says why the hub hands out its own copy of the text.
   No claim may quote a source with \`not_safe_to_quote: true\`.
   If \`text_file\` is not null, that file's SHA-256 must equal \`text_sha256\`.
   A claim's \`snapshot\` is the \`text_sha256\` of its source.
5. Each line of \`receipts.jsonl\` is \`{id, type: "CheckReceipt", v: 1, body}\` with
   body \`{claim, checker, inputs, outcome, reason?}\`. Re-run the checker and
   compare the outcome:
   - \`snapshot_hash@1\`: the snapshot text's SHA-256 equals the claim's \`snapshot\`.
   - \`quote_offset_match@1\`: bytes \`[start, end)\` of the snapshot text decode as
     UTF-8, do not begin or end with white space, and equal the claim's \`quote\`
     after both are normalized with \`text-v1\`.
   - \`table_sum@1\`: required for a claim whose body has \`table\`:
     \`{key, where: [{column, op, value}], rows, sums: [{column, total}]}\`. Read the
     snapshot text as an RFC 4180 comma-separated table whose first record is the
     header. Select the records that pass every \`where\` test (\`equals\` or
     \`starts_with\`, exact and case-sensitive). \`rows\` must list the \`key\` cell of
     each, once, in table order; every total must equal the exact decimal sum of its
     column over them, written with two decimals; \`[start, end)\` must be the first
     of those records without its line break; and \`proposition\` must be
     "Where <column> equals|starts with <JSON string> and ...: <column> sums to
     <total> and ... over <n> row(s) (<key> <row>, <row>)." with "row" for one.
     It fails if the table is malformed, a named column is absent or repeated, no
     record matches, a selected record's key is blank or stands on two records of
     the table, or an amount is not \`-?digits\` with at most two decimals.
   - \`reading_quotes@1\`: required for a reading: every one of its quotes passes the
     test of \`quote_offset_match@1\` at its own offsets.
   Every claim needs a receipt from each checker that applies to it.
6. **text-v1**: apply Unicode NFC, replace every run of white space (including
   U+00A0) with one space, trim both ends. Nothing else is changed.

7. **Reviews.** The manifest's \`body.review\` is \`{rubric, accept, reviewers}\`,
   with \`reviewers\` at least 2. Each line of \`reviews.jsonl\` is
   \`{type: "ClaimReview", v: 1, body, signer, sig}\` with body
   \`{hub, claim, rubric, answer, model, model_version}\`, signed by the reviewer's own
   key. For every claim whose \`class\` is \`S\` and that is not a reading: each review must verify, name this
   hub, this claim and this rubric; the reviewers and the claim's \`submitted_by\` must
   all have a line in \`people.jsonl\`; no person may appear twice or be the author;
   at least \`reviewers\` answers must equal \`accept\`, and fewer than that may differ.
8. **Reviews of readings.** The same rules about people hold, but the line is
   \`{type: "ReadingReview", v: 1, body, signer, sig}\` with body
   \`{hub, claim, rubric, section: {start, end}, answers, model, model_version}\` and
   \`rubric\` is \`reading-four-questions@2\`. \`answers\` has exactly these four, each
   \`{answer, words}\`:

   | Key | Question | To accept | Words for "yes" from | Words for "no" from |
   |---|---|---|---|---|
   | \`supported\` | Do the quotes alone support every part of the reading? | yes | quotes | reading |
   | \`answers_question\` | Does the reading answer the question asked? | yes | reading | reading |
   | \`adds_or_changes\` | Would the reading mislead about what the source says? | no | reading or quotes | quotes |
   | \`limit_unmentioned\` | Does the section hold a limit that makes the reading wrong as an answer, and that goes unmentioned? | no | section | section |

   - For a reading with \`rests_on\`, \`rubric\` is \`combined-four-questions@2\`: the same keys and
     answers, but \`supported\` asks whether the quotes and the earlier results together
     support the reading. Words said above to come from the quotes or the section may
     then also come from the \`proposition\` or a quote of a claim it rests on.
   - \`answer\` is \`yes\`, \`no\` or \`cannot_tell\`. A yes or no has 1 to 5 \`words\`, each
     found in the place named, both normalized with \`text-v1\`; \`cannot_tell\` has none.
   - \`section\` must be what this rule gives: from the last line at or before the
     first quote that begins with one of the source's \`section_starts\`, to the next
     such line at or after the end of the last quote, or the end of the text. With no
     such line before the quotes: 4000 bytes on each side, widened to whole lines
     (without the last line break).
   - A review **refuses** if any answer is the opposite of the one to accept;
     otherwise it is undecided if any is \`cannot_tell\`; otherwise it **accepts**. At
     least \`reviewers\` must accept and fewer than that refuse.

A claim whose source has \`text_file: null\` cannot be re-checked from the bundle
alone, nor can the section and the words reviewers took from it; read the source at its \`url\`, make its
text by the \`extraction\` named, and compare the hash with \`text_sha256\`; or treat the claim as witnessed only.
\`html-text-v1\` and \`pdfjs-text-v1\` are in the hub's repository, where \`bun run fetch:originals\` does all this.
If the page has changed since \`retrieved_at\`, a web archive may still have it.

## What the bundle does and does not say

- \`status: "verified"\` means: the deterministic checks above passed on the
  exporting hub, and (for class S claims) enough blind reviewers accepted the claim
  under the hub's rubric. The deterministic checks can be re-run and the reviews'
  signatures checked. Whether a reviewer was right cannot be read from a bundle.
- \`level\` says how far the checking went. **"quote checked" says only that the words
  are there.** A reading says what a text states, never whether it is right or good.
- A claim that \`rests_on\` others is no surer than they are. Reviewers judged whether it
  follows from them, not again whether each of them is right.
- \`body.planted\` in the manifest counts how reviewers did on readings whose right
  answer the hub knew: false ones given and caught, good ones given and accepted.
- **What you cannot check, and take the hub's word for:** the planted counts; that a
  person agreed with a claim shown as "human confirmed"; that two person ids are two
  different humans; that a key belongs to the person named; that nobody signed with a
  key the hub made up; that reviewers judged blind; that a reviewer used the model
  they state; and that the hub left nothing out, such as claims it withheld.
- A person id equal to a key means the hub had open registration and knew no more
  than the key. Two such ids may well be one person.
- \`body.checkpoint\` in the manifest is the head of the exporting hub's
  hash-chained event log when the bundle was written.
- Quoted source text keeps its own rights status, recorded per source.
`;
