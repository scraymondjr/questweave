# QuestWeave architecture

How the QuestWeave engine is put together after the decentralized build. Choices and their reasons are in [DECISIONS.md](DECISIONS.md); the product spec is [SPEC.md](SPEC.md).

## Shape

Naming: user-facing text calls a research cause a **Quest**. The protocol and code call it `cause`, and so does this document.

A **cause hub** is one process that owns one SQLite file and one Ed25519 key. It runs a cause: it holds the charter, hands out leases, checks what comes back, and publishes a signed bundle of what was verified. **Workers** are separate processes with their own keys. They call the hub and read sources at their publishers; the hub never calls a worker or another hub. **A second hub** learns from the first only by reading its bundle from files.

```
worker ──signed HTTP request──▶ Hub A (127.0.0.1) ──export──▶ bundle folder ──import──▶ Hub B
worker ◀──signed reply─────────                               (plain files)
```

## Layers

One folder per layer under `src/`. A layer may import only the layers listed for it; nothing imports upward. `bun run check:deps` enforces this table (it lives in `scripts/check-deps.ts`).

| Layer | Folder | What it does | May import |
|---|---|---|---|
| N0 | `protocol/` | Canonical JSON, hashes, keys, signed envelopes, ULIDs, object types, text normalizer and deterministic checkers, log chain verifier, trust function, signed reviews, readings and their four-question review, the section rule, rulebook version, bundle verifier. Pure: no I/O, no database. | nothing |
| L0 | `store/` | SQLite file, schema, transactions, the hash-chained event log | N0 |
| L1 | `charter/` | Causes, deliverables, parts; loading a cause config; refusing a charter with no deliverable | L0, N0 |
| L2 | `queue/` | Tasks, leases, results, retry cap, hard deadline, sibling rule | L0, L1, N0 |
| L3 | `evidence/` | Pinned sources, claims, links, part coverage, bundle import | L0, L1, N0 |
| L4 | `checks/` | Deterministic check receipts, blind review packets, seeded claims, human audit outcomes, scores, and people's standing (pause, suspend, appeal) | L0–L3, N0 |
| L5 | `allocation/` | Plans tasks from open parts, sets priorities, decides what a node is offered | L0–L4, N0 |
| L6 | `causes/<name>/` | A cause plug-in: one config object. **Type imports only**, from L1, L3, L4 | types of L1, L3, L4 |
| L7 | `api/` | The hub: verifies signed requests, routes them, signs replies; the HTTP server | L0–L5, N0 |
| L8 | `surfaces/` | Read-only outputs: the commons bundle, its README and Markdown view, metrics from the log | L0, L3, N0 |
| — | `site/` | The website: Quests, how answers are checked, running a node, and the API from [API.md](API.md). It knows only what the hub passes it, and shows how many questions are answered, never which | — |
| — | `origin/` | Reads a source at its publisher and checks its text against the pinned hash | N0 |
| — | `node/` | A worker: HTTP client, scripted work, and work done by a contributor's own model command. Imports no hub code, as a stranger would | N0, `origin/` |
| — | `app/` | Composition root: wires layers, loads plug-ins, CLI entry points (`hub-main`, `admin`) | everything |
| — | `queue.ts` | The M1 entry point, kept importable: `Queue` composes store, charter and queue | L0, L1, L2 |

Edge rules, each checked and each proved to fail when broken:

- **No upward import**, and no package import except the PDF reader in `origin/`: each layer has a fixed list of built-in modules.
- **Core never imports a cause.** Only `app/plugins.ts` names the plug-ins. A cause cannot import another cause, and may only `import type` from the core.
- **Checks and allocation cannot read what a worker wrote beside its claims.** The words `results`, `payload`, `note(s)` and `board` may not appear in their code. They work from claims, snapshots and their own tables.
- **Surfaces do not write**: no SQL write statement and no store write call in `surfaces/`. (They do write bundle files to a folder.)
- **The protocol layer does no I/O.** Only `node/` and `app/` may make an outbound request; a hub only answers.
- **No domain term in a core layer.** The term list (legal and identity-check vocabulary) is kept in the check script, not in the core.

## Protocol objects

- **Canonical JSON** (RFC 8785 style): object keys sorted by UTF-16 code unit, no white space, `JSON.stringify` scalars, non-finite numbers and `undefined` refused. One function, `canonical()`, is the only way bytes are produced for hashing or signing.
- **Content id**: `sha256:<64 hex>` of bytes. An object's id is the hash of `canonical({type, v, body})`.
- **Key id**: `ed25519:<base64url of the 32-byte public key>`. Keys come from `node:crypto`.
- **Envelope**: `{type, v, body, signer, sig}`. `sig` is the Ed25519 signature (base64url) over the same bytes the id is the hash of.
- **Public uids**: causes, deliverables, parts, tasks, leases and seeded claims have a ULID beside their integer key. Results, claims, snapshots, receipts, review packets and manifests are content ids. Events refer to uids, never to local integers.
- **Person**: `p-<number>`, chosen by the operator, or the key id itself on a hub with open registration. `key_people` ties each key to one person for good, and `person.bind` logs it.
- **Review statement**: `ClaimReview` with body `{hub, claim, rubric, answer, model, model_version}`, signed by the reviewer beside the result and published in the bundle.
- **Reading review statement**: `ReadingReview` with body `{hub, claim, rubric, section: {start, end}, answers, model, model_version}`: all four answers with their words, and which bytes the reviewer was shown.
- **Task spec**: `tasks.spec` is canonical JSON and `tasks.spec_hash` its id, so a worker can show which instructions it was given.
- **Result**: `results.payload` is canonical JSON, `payload_hash` its id, `sig` the node's signature and `signed` the exact signed text, so the signature can be re-checked later (`admin status` does).
- **Claim body** (portable, no cause id): `{snapshot, quote, start, end, proposition, evidence_type, class, normalizer, terms?, stance?, table?, reading?}`. `snapshot` is the SHA-256 of the pinned text; `start`/`end` are UTF-8 byte offsets into it. Class `D` is settled by deterministic checks; class `S` also needs blind review.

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
| No re-lease | on | A person is never again given a task whose lease one of their keys let lapse or released |
| Active-lease cap | 1 per key | A key holds one lease at a time |
| Sibling rule | always | A person never gets two tasks from one replica group, whichever key asks. Reviews are siblings of the work they review, so nobody reviews their own claim or the same claim twice |
| Reserved task | seeded claims | Offered only to the person it was made for |
| Drawn reviewer | one lease length (`--ttl`) per person | Each real review draws its own order of the people who could do it. The first may take it at once, and one more after each wait, so asking first gains nothing and nobody absent blocks it |
| Revoked lease | pause, suspend | The task reopens and no attempt is used up |

Task states: `open`, `leased`, `submitted`, `verified`, `rejected`, `parked`.

## Checking a claim

1. **Deterministic checks** (`snapshot_hash@1`, `quote_offset_match@1`): the snapshot text on disk hashes to the id the claim names, and the bytes at `start..end` equal the quote after `text-v1` normalization (Unicode NFC, runs of white space become one space, trimmed). A claim with a `table` field states totals and must also pass `table_sum@1`: the pinned comma-separated table is re-read, the rows its filter selects must be exactly the rows cited, and each total must be their exact sum in whole hundredths; its proposition has one fixed wording. A task may ask for a table total in `params.table`, and the hub refuses a claim that answers any other question. Each run stores a content-addressed receipt. Fail → `rejected`. Pass → `checked`; class D claims are then `verified`.
2. **Blind review** (class S): the cause sets how many reviewers. Each gets a packet built by a pure function from the claim, the snapshot bytes and the rubric — fields `claim`, `excerpt`, `rubric`, nothing else. Reviewers are people other than the author. Enough accept → `verified`; enough refuse → `rejected`; a split asks one more person. If that settles nothing, or a review is given back until it parks, the claim is `disputed` and waits for a human.
3. **Seeded claims** (canaries): a claim built from a real one with a term the quote does not contain, so its right answer is known. A person gets one as their first review and then one in N on average, at gaps that vary from 0 to 2(N−1) real reviews and come from a secret only the running hub holds. It has top priority, and they are never told which reviews were seeded. Task uids are fully random, so a task's age does not give it away either. While it is unanswered none of their keys gets a real review.
4. **Human audit**: `admin audit` records a named person's decision, which settles the claim.

### Readings

A claim with a `reading` field, `{question, quotes, leaves_open}`, answers the question of a `reading` task; its `proposition` is the reading. The hub refuses one whose question or source is not its task's, and `reading_quotes@1` checks every quote. It is always class S, and is reviewed differently:

| | Term claim | Reading |
|---|---|---|
| Task types | `review` | `reading`, then `reading_review`; the scripted worker asks for neither |
| Shown | The quote and 400 bytes on each side | The whole section around all quotes |
| Asked | One question set by the cause | Four questions set by the protocol, each with exact words that code looks up |
| Outcome | The reviewer's answer | Worked out by code: a fault refuses; else any `cannot_tell` leaves it open; else it accepts |
| Known answers | Seeded by the engine from other claims, always false | Planted from the operator's file, good and false |

**The section** runs from the last line at or before the first quote that begins with one of the source's `section_starts` (exact text, in `manifest.json`) to the next such line after the last quote. Without one before the quotes it is 4,000 bytes on each side, widened to whole lines. The rule is published with the source, so a verifier works it out again.

**`cannot_tell`** counts for neither side and brings in one more person. After three of them the claim is `disputed`.

**Planted readings** come from `--planted <file>`. The hub says in its ready line how many are loaded. With none it still takes readings, but gives out no review of them and settles none.

- A newcomer answers one good and one false one, in random order, before any real reading. After that one in N is planted on average, at varying gaps, but only while a real one they could take is waiting.
- Each is used up once somebody gives a definite answer, and nobody sees one twice. When none are left, reviews of readings stop until the operator adds more.
- A wrong answer takes away all review rights. The way back is three right answers that include both kinds. Three wrong among the last ten and the person gets no more.

The file, `planted-claims-v1`, must be outside the repository and readable by its owner only:

```json
{"format": "planted-claims-v1", "cause": "garden-guide", "claims": [{
  "id": "dropped-exception", "status": "confirmed", "expected": "refuse", "fault": "leaves out onion seed",
  "source": "seed-rules", "question": "<the task's question, unchanged>",
  "reading": "<text>", "quotes": ["<exact text, found once in the source>"], "leaves_open": "nothing found"}]}
```

`status` is `confirmed` or `unconfirmed`; the hub refuses unconfirmed ones and needs at least one confirmed good and one confirmed false. `fault` is only for false ones. A malformed file stops the hub. `bun run check:planted --cause <name> --file <path>` checks a file and prints it for a person to read.

### Tests the hub makes, and the exam

The hub also makes tests from its own verified readings, so that no person has to write every one (`src/protocol/spoil.ts`).

- **A good one** is the verified reading as it stands. **A false one** has one word changed that a quote bears out: a number, must to may, or before to after.
- **Nobody gets one from a claim they wrote, reviewed or built on**, and each claim gives a person at most one good and three false.
- **They are only as sure as the claim.** Accepting a changed fact counts as a failed test. Refusing the good one does not touch the right to review, because the refuser may be right; it only costs a place in the exam. The bundle's planted counts leave all of them out.
- **An idle reviewer who has not passed the exam is given one.** The operator's confirmed tests are not used up this way.

**The exam** (`exam` in `src/protocol/trust.ts`) decides who may propose follow-up questions: the last 12 known answers, at most one wrong, at least three right of each kind, and the right to review readings. It is worked out again each time, so failing a test takes it away at once.

`GET /claims` leaves readings out, since a verified one may come back as a test.

### Tests made from a source

Quests in a Quest line need no private file. The hub makes its first tests from the pinned text (`src/protocol/starter.ts`): a good one is a sentence of the source word for word, a false one is such a sentence with one fact changed. Notices, captions and pointers to other sections are left out.

- **They can be reused**, once for each person, so they do not run out.
- **They are easy, and can be told from real work.** They keep out a model that cannot compare two sentences, not somebody who means to cheat.

### Follow-up questions

A cause with `followUps: {deliverable, atOnce}` in its config adds its own questions, with nobody outside asked (`src/allocation/direction.ts`). **There is no limit on how many**: it goes on until people agree that the goal, the deliverable's `doneCondition`, is reached. `atOnce` is how many added questions may be waiting for an answer. What it costs is bounded by the cap each contributor sets on their own node.

| Step | Who | Rule |
|---|---|---|
| **Propose** | Someone idle who passes the exam now | One task per verified reading by somebody else that leaves something open, or any while the last round about the goal found something missing. Two unanswered at a time, one more for each answered |
| **Screen** | People who may review readings, drawn as reviewers are, never the proposer | Three questions, and a fourth about a new source; as many must agree as review a claim. No agreement refuses it |
| **Read** | The hub | Only for a new source, once approved: it reads the source at its address and pins it if the text has the fingerprint the proposer gave. Else the question is refused |
| **Choose** | Code | Only while the proposer still passes and the parent is verified. After three each, nobody has more than a third of those adopted. Weight 1/(1 + their adopted questions), drawn with the hub's secret; the log keeps the candidates and weights |
| **Answer** | Anyone, as for any reading | The question becomes a part of `deliverable`; the answer links to its parent as `follows_up` |

Newcomers do none of the first two. What they write in `leaves_open` can only prompt a proposal by someone who passed. **A new source** is proposed as its record, made by the proposer's own node. Screeners read it at its address, through `GET /sources/<id>`, before the hub does, so an unscreened proposal cannot make the hub fetch anything. Only public `https` addresses, 500 to 600,000 bytes of text, and no copy is handed out. Once pinned, the hub makes tests from it too, so tests do not run out as a Quest grows.

**The goal** is asked about once the first questions are settled, then after every five new answers, or after any if nothing else is under way. Three people who say yes end the Quest; two who say no do not, and what they miss goes to proposers. Only people who pass the exam are asked: ending a Quest steers it, and whoever is asked sees every answer, so none of those can test them later. When people who had not passed were asked, about 1 in 12 simulated swarms ran out of tests and stopped. A Quest nobody has added to for 7 days closes without its goal, so that it does not hold a place for ever.

**Dead ends** (refused, unanswerable or fallen questions) are shown to proposers, so that nobody walks the same path twice.

The log holds every step (`proposal.offer`, `.make`, `.refuse`, `.screen`, `.close`, `.adopt`, `goal.answer`, `goal.close`).

### Designs

`src/allocation/designs.ts`. A Quest with `designs` in its settings asks for designs besides answers. Whenever a person of the level it names asks for work, code gives them, by turns with their other work, something to judge, else to attack, else to propose:

| Step | Who | Rule |
|---|---|---|
| **Propose** | Level 4 | Built on at least one verified answer of the Quest. One design under attack for each person. Handed one in, a person is asked again only once a design broke or three more answers are verified |
| **Attack** | Level 4, not its author | One kind each time, once per person and design. Two people for each kind |
| **Judge** | Level 4, neither the attacker nor the author | Three questions if it is said to work, two if the design is said to hold. Two who agree settle it. A declined or careless attempt, or an attack nobody settles within 3 days, counts for nothing, and somebody else tries that kind |
| **Settle** | Code | An attack that works breaks a design, as does the rejection of an answer it rests on. It stands once two people failed with each kind |
| **Rank** | Code | Standing before under attack before broken, then by kinds survived, then by failed attacks. People are asked whether the goal is reached only once designs by as many people stand as the Quest wants. Until then a quiet Quest stays open |

**A goal can be changed while a Quest runs** (`Charter.amend`): the goal, and the rules for follow-ups and designs, but not the questions or how answers are checked. The log keeps the old and new goal (`charter.amend`).

**Levels** (`tierOf` in `src/protocol/tier.ts`) are pure functions of the log and of settled answers, and are never stored. **So are the states of designs and attacks**, so what a suspended person made, tried or said stops counting at once, and counts again if they are reinstated. At least four trusted people are needed: an author, an attacker and two judges. **Known limit:** more attacks tried means a higher rank among designs that stand, so an older design has an edge. The log holds every step (`design.make`, `.close`, `attack.make`, `.weigh`, `.close`).

**Cold-start simulation, run when a cause could add nine questions at most** (`test/swarm-sim.ts`: scripted people, seven starting questions, room for nine more, honest people wrong 5% of the time; 12 runs a row, so rough figures):

| People | Loop started | Questions added, average | Junk among them, all runs |
|---|---|---|---|
| 8, two patient cheats | 12 of 12 | 9.0 | 0 of 108 |
| 8, three patient cheats | 12 of 12 | 8.3 | 6 of about 100 |
| 8, four patient cheats | 12 of 12 | 6.6 | 19 of about 79 |
| 8, four who accept everything | 7 of 12 | 4.3 | 0 of about 52 |

A patient cheat reviews honestly, passes the exam, then proposes questions the source cannot answer and approves such. With four honest people the loop started in 5 of 6 runs, with five in 6 of 6.

### Readings that rest on earlier ones

A task template with `restsOn` opens once each template it names has a verified claim, and hands those claims to the node in `params.premises`. The claim lists the ones it used in `reading.rests_on`, so the links are part of its id. Its own quotes come from one source, the task's.

- The hub refuses a claim that names none, names one its task did not offer, or names one no longer verified.
- Reviewers see the claims it rests on, and answer the four questions about those and the quotes together (`combined-four-questions@2`).
- **It is settled only while planted readings for a combined question are loaded**, at least one good and one false. In the file they look like any other; the hub fills in `rests_on` with the claims verified at that moment, so write them to hold whatever wording those have.
- Export withholds a claim if one it rests on is not in the bundle. Nothing reopens it by itself when a premise falls.

### Levels

Each claim shows the highest level it reached, in the bundle and its `VIEW.md`:

| Level | Meaning |
|---|---|
| quote checked | Code found the exact words in the pinned source. All term claims stop here |
| total recomputed | Code also recomputed the figures from the cited rows |
| reading reviewed | Two people's nodes accepted the reading, blind |
| human confirmed | A person agreed, by `admin audit`. The hub's word; the bundle does not name them |

### Scores and standing

**Scores.** Each person has a work score and a review score, both `(1 + good) / (2 + good + bad)`; a failed seeded claim counts as 4 bad. Work inputs are deterministic checks on the person's own claims and human audits of them. Review inputs are seeded claims and human audits of their reviews. Agreement between reviewers is never an input. Each input is a `trust.input` event, so both scores can be recomputed from the log.

**Review rights for term claims** need a review score of at least 0.4 and, after a failed seeded claim, three reviews found right since. Without them a person is offered seeded claims only, and their votes on claims still open are dropped and replaced.

**Standing.** `admin pause`, `suspend`, `appeal`, `deny-appeal` and `reinstate` each append a `person.*` event with a public reason; the hub reads them on every request and lists them at `/v1/decisions`.

| | Pause | Suspend |
|---|---|---|
| Access | None for its days | None until reinstated |
| Live leases | Revoked | Revoked |
| Their votes | Dropped; claims that needed them reopen | Same |
| Their own class S claims | Untouched | All reviews set aside; reviewed afresh by people with no part in them |
| Their own class D claims | Untouched | Checks re-run |

A claim a human settled stays settled. Reinstating brings back neither votes nor scores.

## Causes

A cause is one config object (`CauseConfig`): key, charter text, deliverables with parts, task templates, labels, rubric, review policy, and the folder of its pinned snapshots. `Charter.load` refuses a config with no deliverable, or a deliverable with no part, and logs the refusal.

- `causes/kyc/` — the Rule Map wedge for 31 CFR 1020.220 and 31 U.S.C. 5318(l), the structure of the Fourth Amendment chapter, five reading questions about what the texts say, and a sixth that combines three of their answers. Deliverables: an evidence base and a rights report. No bill. Leads are listed unranked; the two chapter questions are open parts with nothing answered.
- `causes/kyc/quests.ts`, `causes/citizen-doge/` — **Quest lines**: lists of Quests on one subject. `src/app/quests.ts` turns each one that has questions into a cause of its own with its own pinned sources; the others hold only a title and a purpose. See [Quests](QUESTS.md).
- `causes/fixture/` — a small unrelated cause (a gardening guide, with one reading question) that proves the core is not tied to the first one.

### Snapshots

**The repository holds links and fingerprints, not sources.** `manifest.json` gives each source's URL, retrieval time, SHA-256 of raw bytes and text, extraction method, rights status, and optionally `section_starts`, `not_safe_to_quote` and `copy_kept`. `copy_kept` says why a copy is handed out after all; only then are its files committed, served by the hub and put in a bundle.

| Who needs a text | Where it comes from |
|---|---|
| Node | The source's own link, given by `GET /v1/sources/<id>`; kept in `--sources <folder>` if given |
| Hub | The link, when a Quest starts; then its private database, to check quotes. Never handed out |
| Verifier, importing hub | The links in `sources.jsonl`: `bun run fetch:originals`, then `--texts <folder>` or `--sources <folder>` |
| Tests and acceptance checks | Local files that `bun run fetch:snapshots --restore` got once |

- **`src/origin/` does the reading**: public https addresses only, 30 MB and 60 s at most, a plain client name, and no way round a refusal. Only the text's hash has to match, since many pages differ in their markup on every visit.
- **If a source is gone or has changed**, the Quest waits, the hub says why and tries again hourly, and the next Quest starts. A node hands the task back, and stops for its owner after three such sources.
- `bun run fetch:snapshots [cause folder]` pins new sources and writes `gaps.json`. `bun run verify:snapshots` re-hashes local files; for HTML sources it also re-runs the extraction. The hub, both verifiers and import refuse a claim that quotes a source marked `not_safe_to_quote: true`.

## Hub API

`bun run hub --data <folder> --cause <kyc|fixture> [--port N] [--ttl ms] [--max-lease ms] --allow people.json [--planted <file>]`. Binds 127.0.0.1 unless given `--host`. Prints one JSON line when ready.

**With `--quests <line,line>`** in place of `--cause`, the hub works on up to three Quests (`src/app/board.ts`). A finished one is exported to `commons/<key>/` and the next ready one starts. What is live follows from the database, so a restart changes nothing. `/` serves a public page (`src/surfaces/public-page.ts`).

**To be reached from outside:** `--host 0.0.0.0 --public-url <https address>`, and `--caller-header <name>` only behind a proxy that sets that header. The hub then takes 600 requests a minute from one address, and 120 refused requests a minute from strangers in all; past that it answers 429, unsigned.

**With `--sign-up <owner/name>`** the hub reads that public repository's issues labelled `node` every five minutes and enrols the key ids in them (`src/app/enrol.ts`). Beside its sources, it is the only thing a hub asks for.

| Rule | Value |
|---|---|
| One account | One person id and one key, so one node |
| Account age | At least 90 days |
| Places | 30; the rest wait in the order they signed up |
| A key somebody already has | Refused |
| Kept in `sign-ups.json`, readable by its owner only | Account number, its creation date, person id, keys. Not the account name |

`people.json` maps a person to their keys: `{"p-1": ["ed25519:…"], "p-2": ["ed25519:…", "ed25519:…"]}`. If it is missing, unreadable, malformed or empty the hub exits. It is read at start, so restart the hub after a change. `--dev-open-registration` instead lets any key register as its own person, and the hub warns that independence is not guaranteed.

Every POST body is a signed envelope whose body carries `hub` (the hub's key id), `ts` (ms) and `nonce` (16–64 URL-safe characters). Every reply is a `Reply` envelope signed by the hub, carrying `in_reply_to` (the request's id).

The routes, the fields and the refusals are in [API.md](API.md). Each refusal is logged as `request.reject`.

A result that is validly signed but late, for a dead lease, or from the wrong node gets HTTP 200 with `accepted: false` and the queue's reason, as in M1.

## Connecting a model to a worker

The engine calls no model. A contributor gives the worker a local command after `--`; the worker runs it once per call, with no shell, writes one JSON request to its stdin and reads one JSON object from its stdout.

```sh
bun run worker --url <hub url> --hub <hub key> --key <key file> --name <label> \
  --max-calls 20 --call-timeout 120000 --max-usd 1 -- <command> [arguments]
```

**Request** (`model-command-v2`): `kind` (`work`, `review`, `reading` or `reading_review`), `directions` (the worker's own rules), `reply` (the fields wanted), `untrusted_data`, and on a retry `problem_with_previous_reply`. `untrusted_data` holds `{instruction, snapshot: {id, text}}` for work and only `{claim, excerpt, rubric}` for a review. A `reading` also gets the `question`; a `reading_review` gets `{claim, excerpt}`, and the four questions stand in `directions`. Both get `earlier_results`, `[{number, question, result, quotes}]`, if the reading builds on some.

**Reply**, exit code 0:

| Field | Work | Review |
|---|---|---|
| `quote` | exact text that occurs once in the snapshot; `null` if no passage fits | — |
| `proposition` | exactly `The quoted passage mentions "<term>".`, as `directions` gives it | — |
| `answer`, `reason` | — | one of `rubric.answers`; one sentence |
| `model`, `model_version` | what really answered; stored on the result | same |
| `cost_usd` | dollars this call cost; required if `--max-usd` is set | same |

| Field | Reading | Reading review |
|---|---|---|
| `reading` | the answer; `null` if the model cannot tell | — |
| `quotes`, `leaves_open` | exact texts that each occur once; text | — |
| `rests_on` | numbers of the `earlier_results` used; only if some were given | — |
| `answers` | — | all four, each `{answer, words}` |

`model`, `model_version` and `cost_usd` are the same for every kind. The worker locates the quote, computes the byte offsets and runs the protocol checks before it submits. It never repairs a quote. A refused reply is retried, up to 3 calls per lease; then the task is released with the reason. The model's review answer is submitted as given.

| Limit | What happens |
|---|---|
| `--max-calls` (20) | The worker stops; retries count |
| `--call-timeout` ms (120000) | The command and its process group are killed, and the worker stops |
| `--max-usd` (none) | Checked between calls, so one call can overshoot it. If a call reports no cost, including one that failed, the worker stops |
| Hard lease deadline | The call is killed 1 s before it and the task is released |
| No proper reply in 3 calls | The worker stops, so a broken command does not use up every task's attempts |

Limits count from zero each time the worker starts. Exit code 0 means the queue was empty or a limit was reached, 2 a bad flag or refused registration, 4 a fault to look at.

**Run the command without tools, file access or network access beyond the model itself.** Snapshot and task text come from other people and may contain instructions aimed at a model. Labelling them as data helps but does not stop a model from obeying them. The command inherits the worker's environment and working folder. [`examples/claude-adapter.ts`](../examples/claude-adapter.ts) shows one way to wrap a CLI; it has been tested only against a fake CLI.

`bun run accept:model-stub` shows the whole loop with a stub in place of a model.

### Running it for others

The `Dockerfile` is the whole hub; CI builds it, starts it and restarts it. It needs one always-on machine and a disk, and nothing from any particular host.

| Needs | Why |
|---|---|
| A disk at `/data` | The hub's key, database, sign-ups and published findings. **Back it up**: a hub that loses its key is a different hub, and every node must be pointed at the new one |
| `PUBLIC_URL` | Its own https address, shown to nodes. The host's proxy does the https |
| `TUNNEL_TOKEN` | Optional. The container then opens a Cloudflare Tunnel and listens to nothing else, so what Cloudflare refuses costs nothing here. Use `CALLER_HEADER=Cf-Connecting-Ip` |
| `CALLER_HEADER` | The header in which the host's proxy names the caller, on Fly `Fly-Client-IP` as in `fly.toml`. Without it all nodes share one limit of 600 requests a minute, which 30 nodes can reach |
| Exactly one copy running | SQLite has one writer |

With 30 stub nodes on one machine the hub used 5 s of processor time in 107 s and 111 MB of memory, so the smallest server is enough.

## Commons bundle (`commons-bundle-v3`)

`bun run admin export --data <folder> --cause <key>` writes a folder:

| File | Content |
|---|---|
| `manifest.json` | Signed `CommonsManifest` envelope: hub key, cause key, charter hash, counts, review policy, how reviewers did on planted readings, log checkpoint, and every other file with its SHA-256 |
| `claims.jsonl` | One verified claim per line: id, portable body and level |
| `sources.jsonl` | The snapshots those claims quote: URL, retrieval date, hashes, rights status |
| `links.jsonl` | Links between claims, with every `rests_on` of a signed claim |
| `receipts.jsonl` | The deterministic check receipts |
| `reviews.jsonl` | The signed review statements behind each class S claim |
| `people.jsonl` | The person id of each key that wrote or reviewed a claim |
| `snapshots/<hex>.txt` | Snapshot text, only for a source with `copy_kept` and open rights |
| `README.md` | The format, in enough detail to write a verifier |
| `VIEW.md` | The claims as readable Markdown |

`tools/verify-bundle.mjs` checks a bundle using Node built-ins only and no engine code: the signature, each file hash, each object id, it re-runs each receipt against the snapshot text, and it needs, for every class S claim, two accepting signed reviews by different people who are not its author. For a reading it also works out the section again and checks all four answers and their words; for a text that is not in the bundle, give `--texts <folder>`; without it the tool says how many claims' quotes were not checked. Bundles of versions 1 and 2 are refused. Export leaves out, and lists as `withheld`, any verified claim that would fail this. `admin import` does the same inside a hub (and the same code path refuses a bundle whose signer is not the hub the operator expected), then stores the claims as `imported` with the origin hub. Imported claims do not count as verified on the importing hub.

## Operator status page

`bun run admin status --data <folder> --page <file.html> --every 10` writes one HTML file and rewrites it every 10 seconds until stopped: what needs the operator, progress, every claim and its review count, scores, and which models answered. Without `--every` it writes the page once.

**It is for the operator only**, because it shows how people did on reviews with a known answer. The hub never serves it, the file is readable by its owner only, and `admin` refuses to write it into the folder the hub serves. It has no script, and claim text is shown as plain text. The hub is not told what a model call cost, so the page cannot show it.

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
- **Enrolment is an operator's allow-list, or one public account for one person.** Neither proves two humans: somebody with several old accounts counts as several people. No invite chain, no proof of personhood, no tiers.
- **Hubs do not talk to each other.** No discovery, no sync.
- **No challenges or rulings**; a disputed claim waits for the operator's audit, and appeals have no uninvolved person to hear them yet.
- **An importing hub takes the exporting hub's word for who its reviewers are.** It checks their signatures and person ids, not that they are real, separate people. A hub could make up keys and sign with them.
- **The rulebook is not signed by its author**, only hashed in the hub's signed description.

## Known limits

- `table_sum@1` gives no total when a cited key stands on two rows of the table or an amount is blank or has more than two decimals; such rows need a person. It shows that a total matches the pinned table, not that the table is right.
- An importer or standalone verifier from before `rests_on` refuses a bundle that has it.
- An importer or standalone verifier from before `table_sum@1` refuses a bundle that carries table claims; it does not pass them unchecked.
- Class E claims (several independent workers must agree) are not built; only D and S.
- With few people the sibling rule can leave a review with nobody allowed to take it; it waits. Reopening a suspended person's claim needs two people who never touched it.
- Reviews a person gave on claims settled before they failed a seeded claim stand, until an operator pauses or suspends them.
- Seeded term claims are always false, so a reviewer who refuses everything passes them all. Only planted readings catch that, so only causes with readings do.
- The words behind an answer are only shown to be in the text, not to support the answer.
- Someone who keeps track can guess at planted readings: a newcomer's first two always are, and a task's question has only one real reading at a time. Someone who answers `cannot_tell` to all sees the whole set.
- **A test the hub made can be looked up once its claim is published**: the bundle holds the good text, and a false one differs from it by a word. Export after people have sat the exam, not before. A changed word is also an easy fault to spot; the operator's confirmed tests cover subtler ones.
- **The exam shows skill, not good intent.** Someone patient can pass it honestly and then steer. Screening, the third-of-all limit and the weights bound that; they do not stop a group. In the trust simulation, records of any kind stopped helping once 20 to 30% of people were patient attackers.
- **A review of a follow-up's answer can be told from most tests**, because the operator's planted readings answer the first questions only. Tests the hub makes from verified follow-ups narrow this; they do not close it.
- The adoption draw uses the hub's secret, so outsiders can see the candidates and weights but not redo the draw.
- With few people the loop can stall: a proposal needs two screeners beside its proposer, and an answer two reviewers beside its author. The exam needs about six verified readings by others.
- A planted combined reading rests on every claim its question offers. A real one that lists fewer, or in another order, can be told from it.
- The exporting hub sets `section_starts`. A verifier shows that reviewers saw the section that rule gives, not that the rule is a good one.
- A bundle exported before a suspension still shows the claims it reopened; export again.
- Publishing real reviews lets a reviewer work out afterwards which of their past reviews were seeded.
- **A source can change or vanish.** Its claims keep their quote and fingerprint, but nobody new can check them against the link. A web archive or a preservation network is a [later idea](ROADMAP.md#later-ideas).
- A page that looks different by country, or a publisher that refuses some networks, stops the nodes there. Three handed-back attempts park a task.
- The PDF reader is pinned to one version, because another could split lines differently and so change the fingerprint.
- Scores are recomputed by scanning the person's `trust.input` events on each use.
- The nonce table is pruned after 2 minutes; the 60 s time window is what stops older replays.
- Quotas per person and payload size limits beyond 20 claims per result are not built. Request limits are per address and kept in memory.
- **Findings of a Quest come out only when it finishes**, because publishing one earlier would give away tests made from it.
