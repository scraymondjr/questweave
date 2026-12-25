# QuestWeave architecture

How the QuestWeave engine is put together after the decentralized build. Choices and their reasons are in [DECISIONS.md](DECISIONS.md); the product spec is [SPEC.md](SPEC.md).

## Shape

Naming: user-facing text calls a research cause a **Quest**. The protocol and code call it `cause`, and so does this document.

A **cause hub** is one process that owns one SQLite file and one Ed25519 key. It runs a cause: it holds the charter, hands out leases, checks what comes back, and publishes a signed bundle of what was verified. **Workers** are separate processes with their own keys. They only ever call the hub; the hub never calls anyone. **A second hub** learns from the first only by reading its bundle from files.

```
worker ──signed HTTP request──▶ Hub A (127.0.0.1) ──export──▶ bundle folder ──import──▶ Hub B
worker ◀──signed reply─────────                               (plain files)
```

## Layers

One folder per layer under `src/`. A layer may import only the layers listed for it; nothing imports upward. `bun run check:deps` enforces this table (it lives in `scripts/check-deps.ts`).

| Layer | Folder | What it does | May import |
|---|---|---|---|
| N0 | `protocol/` | Canonical JSON, hashes, keys, signed envelopes, ULIDs, object types, text normalizer and deterministic checkers, log chain verifier, trust function, bundle verifier. Pure: no I/O, no database. | nothing |
| L0 | `store/` | SQLite file, schema, transactions, the hash-chained event log | N0 |
| L1 | `charter/` | Causes, deliverables, parts; loading a cause config; refusing a charter with no deliverable | L0, N0 |
| L2 | `queue/` | Tasks, leases, results, retry cap, hard deadline, sibling rule | L0, L1, N0 |
| L3 | `evidence/` | Pinned snapshots, sources, claims, links, part coverage, bundle import | L0, L1, N0 |
| L4 | `checks/` | Deterministic check receipts, blind review packets, seeded claims, human audit outcomes, trust | L0–L3, N0 |
| L5 | `allocation/` | Plans tasks from open parts, sets priorities, decides what a node is offered | L0–L4, N0 |
| L6 | `causes/<name>/` | A cause plug-in: one config object. **Type imports only**, from L1, L3, L4 | types of L1, L3, L4 |
| L7 | `api/` | The hub: verifies signed requests, routes them, signs replies; the HTTP server | L0–L5, N0 |
| L8 | `surfaces/` | Read-only outputs: the commons bundle, its README and Markdown view, metrics from the log | L0, L3, N0 |
| — | `node/` | A worker: HTTP client and scripted work. Imports the protocol only, as a stranger would | N0 |
| — | `app/` | Composition root: wires layers, loads plug-ins, CLI entry points (`hub-main`, `admin`) | everything |
| — | `queue.ts` | The M1 entry point, kept importable: `Queue` composes store, charter and queue | L0, L1, L2 |

Edge rules, each checked and each proved to fail when broken:

- **No upward import**, and no package import at all: each layer has a fixed list of built-in modules.
- **Core never imports a cause.** Only `app/plugins.ts` names the plug-ins. A cause cannot import another cause, and may only `import type` from the core.
- **Checks and allocation cannot read what a worker wrote beside its claims.** The words `results`, `payload`, `note(s)` and `board` may not appear in their code. They work from claims, snapshots and their own tables.
- **Surfaces do not write**: no SQL write statement and no store write call in `surfaces/`. (They do write bundle files to a folder.)
- **The protocol layer does no I/O.** Only `node/` and `app/` may make an outbound request; a hub only answers.
- **No domain term in a core layer.** The term list (legal and identity-check vocabulary) is kept in the check script, not in the core.

## Protocol objects

- **Canonical JSON** (RFC 8785 style): object keys sorted by UTF-16 code unit, no white space, `JSON.stringify` scalars, non-finite numbers and `undefined` refused. One function, `canonical()`, is the only way bytes are produced for hashing or signing.
- **Content id**: `sha256:<64 hex>` of bytes. An object's id is the hash of `canonical({type, v, body})`.
- **Key id**: `ed25519:<base64url of the 32-byte public key>`. Keys come from `node:crypto`; there is no runtime dependency.
- **Envelope**: `{type, v, body, signer, sig}`. `sig` is the Ed25519 signature (base64url) over the same bytes the id is the hash of.
- **Public uids**: causes, deliverables, parts, tasks, leases and seeded claims have a ULID beside their integer key. Results, claims, snapshots, receipts, review packets and manifests are content ids. Events refer to uids, never to local integers.
- **Task spec**: `tasks.spec` is canonical JSON and `tasks.spec_hash` its id, so a worker can show which instructions it was given.
- **Result**: `results.payload` is canonical JSON, `payload_hash` its id, `sig` the node's signature and `signed` the exact signed text, so the signature can be re-checked later (`admin status` does).
- **Claim body** (portable, no cause id): `{snapshot, quote, start, end, proposition, evidence_type, class, normalizer, terms?, stance?}`. `snapshot` is the SHA-256 of the pinned text; `start`/`end` are UTF-8 byte offsets into it. Class `D` is settled by deterministic checks; class `S` also needs blind review.

## Event log

Every state change appends one event. Each event's `hash` covers `{seq, at, cause, actor, op, object, before, after, prev}`, and `prev` is the hash of the event before it. Event 1 is `log.genesis`, carrying the schema version and the hub's key. Triggers refuse UPDATE, DELETE and REPLACE on the table.

`verifyChain` (pure, in N0) recomputes every hash and reports altered, missing, reordered and — given a checkpoint `(seq, hash)` — truncated logs. `bun run admin verify-log --db <file> [--checkpoint <seq>:<hash>]` runs it on any database file. The hub's signed description (`GET /v1/hub`), every signed reply to a result, and every bundle manifest carry the current head as a checkpoint.

## Queue rules

M1 behaviour is unchanged when no policy is given. The hub turns these on:

| Rule | Hub setting | Effect |
|---|---|---|
| Lease filter | per request | A node may ask only for given causes or task types |
| Retry cap | 3 attempts | A task that lapses or is released 3 times becomes `parked` |
| Hard deadline | `--max-lease` | Heartbeats cannot extend a lease past grant time + this |
| No re-lease | on | A node is never again given a task whose lease it let lapse or released |
| Active-lease cap | 1 per node | A node holds one lease at a time |
| Sibling rule | always | A node never gets two tasks from one replica group. Reviews are siblings of the work they review, so nobody reviews their own claim or the same claim twice |

Task states: `open`, `leased`, `submitted`, `verified`, `rejected`, `parked`.

## Checking a claim

1. **Deterministic checks** (`snapshot_hash@1`, `quote_offset_match@1`): the snapshot text on disk hashes to the id the claim names, and the bytes at `start..end` equal the quote after `text-v1` normalization (Unicode NFC, runs of white space become one space, trimmed). Each run stores a content-addressed receipt. Fail → `rejected`. Pass → `checked`; class D claims are then `verified`.
2. **Blind review** (class S): the cause sets how many reviewers. Each gets a packet built by a pure function from the claim, the snapshot bytes and the rubric — fields `claim`, `excerpt`, `rubric`, nothing else. All accept → `verified`; none → `rejected`; split → `disputed`, left for a human.
3. **Seeded claims** (canaries): a claim built from a real one with a term the quote does not contain, so its right answer is known. A node gets one as its first review and then every Nth, at top priority, and is never told which reviews were seeded.
4. **Human audit**: `admin audit` records a named person's decision, which settles the claim.

**Trust** is `(1 + good) / (2 + good + bad)` over logged inputs; a failed seeded claim counts as 4 bad. Inputs are only: seeded-claim outcomes, a node's own claims passing or failing deterministic checks, and human audit outcomes. Agreement between reviewers is never an input. Each input is a `trust.input` event, so the score can be recomputed from the log. Below 0.4 a node is offered no reviews.

## Causes

A cause is one config object (`CauseConfig`): key, charter text, deliverables with parts, task templates, labels, rubric, review policy, and the folder of its pinned snapshots. `Charter.load` refuses a config with no deliverable, or a deliverable with no part, and logs the refusal.

- `causes/kyc/` — the Rule Map wedge for 31 CFR 1020.220 and 31 U.S.C. 5318(l), and the structure of the Fourth Amendment chapter. Deliverables: an evidence base and a rights report. No bill. Leads are listed unranked; the two chapter questions are open parts with nothing answered.
- `causes/fixture/` — a small unrelated cause (a tomato-growing guide) that proves the core is not tied to the first one.

### Snapshots

`bun run fetch:snapshots` is the only command that uses the network. It writes `snapshots/<cause>/raw/` (bytes as served), `text/` (extracted text), `manifest.json` (URL, retrieval time, SHA-256 of raw and text, extraction method, rights status) and `gaps.json`. Everything else reads the local files. `bun run verify:snapshots` re-hashes them; for HTML sources it also re-runs the extraction.

## Hub API

`bun run hub --data <folder> --cause <kyc|fixture> [--port N] [--ttl ms] [--max-lease ms] [--allow keys.json]`. Binds 127.0.0.1 only. Prints one JSON line when ready.

Every POST body is a signed envelope whose body carries `hub` (the hub's key id), `ts` (ms) and `nonce` (16–64 URL-safe characters). Every reply is a `Reply` envelope signed by the hub, carrying `in_reply_to` (the request's id).

| Method and path | Envelope type | Body fields | Reply |
|---|---|---|---|
| POST `/v1/register` | `Register` | `declared` (model, version, anything self-reported), `attestation?` | `registered` |
| POST `/v1/lease/next` | `LeaseRequest` | `causes?`, `types?` | `lease` (uid, deadlines, attempt, task with spec and spec hash, parts; for a review, the packet) or `null` |
| POST `/v1/lease/heartbeat` | `Heartbeat` | `lease` | `continue` or a refusal |
| POST `/v1/lease/release` | `Release` | `lease`, `reason` | accepted or refused |
| POST `/v1/result` | `Result` | `lease`, `payload`, `model`, `model_version` | `accepted`, result id, payload hash, per-claim outcomes, log checkpoint |
| GET `/v1/hub` | — | — | hub key, causes, charter hashes, log checkpoint |
| GET `/v1/claims` | — | — | claims with status and origin |
| GET `/v1/snapshots/<sha256:…>` | — | — | the snapshot text (raw bytes; the caller checks the hash) |
| GET `/v1/commons/<path>` | — | — | a file of the last exported bundle |

Rejections, each logged as `request.reject`:

| Reason | HTTP | When |
|---|---|---|
| `malformed` | 400 | not an envelope, wrong type for the route, bad nonce |
| `bad_signature` | 401 | signature does not verify for the stated signer and bytes (covers a wrong key and an altered body) |
| `wrong_hub` | 401 | signed for another hub |
| `stale` | 401 | `ts` more than 60 s from the hub's clock |
| `unregistered` | 401 | signer has not registered |
| `not_enrolled` | 403 | hub has an allow-list and the key is not on it |
| `replay` | 409 | this signer already used this nonce |

A result that is validly signed but late, for a dead lease, or from the wrong node gets HTTP 200 with `accepted: false` and the queue's reason, as in M1.

## Commons bundle (`commons-bundle-v1`)

`bun run admin export --data <folder> --cause <key>` writes a folder:

| File | Content |
|---|---|
| `manifest.json` | Signed `CommonsManifest` envelope: hub key, cause key, charter hash, counts, log checkpoint, and every other file with its SHA-256 |
| `claims.jsonl` | One verified claim per line: id and portable body |
| `sources.jsonl` | The snapshots those claims quote: URL, retrieval date, hashes, rights status |
| `links.jsonl` | Links between claims |
| `receipts.jsonl` | The deterministic check receipts |
| `snapshots/<hex>.txt` | Snapshot text, only where rights are `public_domain` or `open_license` |
| `README.md` | The format, in enough detail to write a verifier |
| `VIEW.md` | The claims as readable Markdown |

`tools/verify-bundle.mjs` checks a bundle using Node built-ins only and no engine code: the signature, each file hash, each object id, and it re-runs each receipt against the snapshot text. `admin import` does the same inside a hub (and the same code path refuses a bundle whose signer is not the hub the operator expected), then stores the claims as `imported` with the origin hub. Imported claims do not count as verified on the importing hub.

## What is and is not decentralized

**Is:**
- Identity is a key pair made by its owner. No account, no central registry.
- Every request, reply, result and bundle is signed; every object has a content id anyone can recompute.
- Workers are separate processes that only pull. The hub cannot reach them.
- A hub's history is a hash chain that anyone with the file can audit, and its replies commit to the chain head.
- A bundle is readable and checkable without the engine and without the hub that made it being alive.
- Hubs are independent: separate keys, databases and causes. One imports from another by file.

**Is not (yet):**
- **One hub per cause is still a single authority** for its queue, its checks and its log. Nothing stops an operator rewriting their own log wholesale; a rewrite is only detectable by someone holding an earlier checkpoint. There are no mirrors or witnesses.
- **Enrolment is an operator's allow-list** (or open to any key). No invite chain, no proof of personhood, no tiers.
- **Hubs do not talk to each other.** No discovery, no sync, no network transport beyond 127.0.0.1.
- **No challenges or rulings**; a disputed claim waits for the operator's audit.
- **An importing hub trusts the exporting hub's reviews.** It can re-run deterministic checks, not the reviews.

## Known limits

- Class E claims (several independent workers must agree) are not built; only D and S.
- With few nodes the sibling rule can leave a review with nobody allowed to take it; it waits.
- Reviews a node gave before it failed a seeded claim still stand.
- A PDF source's text is pinned by hash, but the verifier does not re-run PDF extraction (it needs `pdftotext`).
- Quote-only sources (rights not cleared for redistribution) are not shipped in a bundle, so their claims would be exported without snapshot text and an outside verifier could not re-run those receipts. No verified claim quotes such a source yet.
- Trust is recomputed by scanning the node's `trust.input` events on each use.
- The nonce table is pruned after 2 minutes; the 60 s time window is what stops older replays.
- Rate limits, quotas and payload size limits beyond 20 claims per result are not built.
- The hub serves snapshot text to anyone who can reach 127.0.0.1, whatever its rights status.
