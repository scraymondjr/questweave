# QuestWeave decisions and spec interpretations

Naming: a **Quest** in user-facing text is a `cause` in the protocol and code; this record uses `cause`.

## M1 Core queue

### Data
- **cause_id is on every table**, including those whose field list in the spec omits it (parts, task_parts, leases, results, events), because the spec also says "cause_id on every row". Composite foreign keys make SQLite itself refuse cross-cause links. On `events` it is null when the refused request named no known cause.
- **Ids are integers** counted by SQLite, and times are integer milliseconds.
- **Deliverable kind, task type and branch are opaque strings.** The core never interprets them.
- **`results` has no tokens or cost yet.** Submitting does not need them; M4 (metrics) adds them.
- **Tasks have no instruction or input field**, because the spec's task table has none. A work packet is the task row plus its parts. M2 will probably need one.
- **A cause may exist without a deliverable.** Refusing such a charter is the M2 check.

### Leases
- **A lease is expired once now >= expires_at.** At exactly the deadline it is already lost.
- **Expiry is applied by the next operation, not by a timer.** Every node operation first expires all overdue leases, in the same transaction. `expireStale()` does the same on demand. Until something runs, an overdue row still reads `active`.
- **"Expired leases are reclaimed first"** means they are expired before a task is picked, as in the spec's allocation rule. Returned tasks get no special priority: the order is priority, then oldest task.
- **The clock is read after the write lock is won.** A submit that waited for the lock past its deadline is late.
- **The clock is wall time** (`Date.now`), shared by processes on one machine. If the system clock is set back, live leases last longer; an expired lease never revives.
- **A heartbeat sets the deadline to now + TTL.** There is one TTL per opened queue and no maximum total lease time.
- **A node may hold several leases**, and nothing limits how often a task is retried or stops a node re-leasing a task it released. Limits can come with allocation (M5).

### Results and refusals
- **An accepted result puts the task in state `submitted`, not done.** Only checked outcomes count, and checking is M3.
- **Node operations return refusals; create operations throw `QueueError`.** A refusal is an expected answer to a node, while a bad create is a caller mistake.
- **A submit without model, version or payload is refused, but the lease is kept** so the node can correct it. A release without a reason is treated the same way.
- **Every refused submit, heartbeat, release and task creation is logged.** Other invalid create calls only throw.
- **A refused result's payload is not kept**, only its reason, node, model and version.

### Event log
- **Every state change is logged, including heartbeats**, so lease history can be replayed from the log alone. The scripts do this as an independent check.
- **Append-only is enforced by triggers** against UPDATE, DELETE and INSERT OR REPLACE from any connection. They cannot stop someone with the file from dropping the table or triggers.

### Storage and tooling
- **WAL mode, BEGIN IMMEDIATE for every write, 5 s busy timeout.** After 5 s of waiting for the lock an operation throws `SQLITE_BUSY` and changes nothing. A partial unique index also forbids two active leases on one task.
- **No HTTP layer.** It was optional, and nothing in M1 needs it.
- **Dev dependencies are `typescript` and `@types/bun` only**, both needed by `bun run typecheck`. There are no runtime dependencies.
- **`package.json` has no name**, so the project name stays only in `src/name.ts`.

## Decentralized build

Built from [BRIEF-DECENTRALIZED.md](BRIEF-DECENTRALIZED.md). The result is described in [ARCHITECTURE.md](ARCHITECTURE.md). Where this section and the M1 section disagree, this one is newer.

### What changed in M1's own files
- **`src/queue.ts` is now a thin entry point** over `store/`, `charter/` and `queue/`. `new Queue(path, {ttlMs})` and every M1 method behave as before. `src/schema.ts` moved to `src/store/schema.ts`.
- **Events name objects by public uid**, e.g. `lease:<ULID>`, not by local integer (seam 3). Three M1 files were edited for that alone: `test/queue.test.ts` (three expectations gained the new fields: uids, spec, payload hash, attempt, hard deadline), `scripts/cluster.ts` (its independent log replay keys on task uid) and `scripts/accept-m1.ts` (one comparison). No M1 assertion was weakened or removed.
- **`scripts/mutants-m1.ts` points at the new files** and copies `snapshots/` and `tools/` into its throwaway tree, because the full test suite now needs them. Same 13 mutants.
- **Every hardening rule is off unless a policy is passed**, so M1's "a node may hold several leases" and "nothing limits retries" stay true for `new Queue(...)`. The hub passes a policy.
- **A database file written by M1 is refused** (it has tables but not `PRAGMA user_version` 2). There is no migration; nothing was ever deployed.

### Layers
- **`node/` and `app/` sit outside the L0–L8 table.** A worker imports the protocol only, as a stranger's client would. `app/` is the one place that may name a cause.
- **`api/` imports the store and evidence, and `checks/` imports the charter,** which the design table did not list. Both point downward. The hub needs the store for the nonce table and the log; checks read the cause's review policy.
- **The pure parts of checking live in the protocol layer** (normalizer, the two checkers, chain verifier, trust function, bundle verifier), so a worker and an outside verifier use the same code as the hub without importing hub layers.
- **"L4 must not read worker notes" is enforced by vocabulary**: the words `results`, `payload`, `note(s)`, `board` may not appear in `checks/` or `allocation/` code. Crude, but it cannot be got round by accident, and the tests separately prove no note reaches a packet.
- **"L8 does not write" means no database write.** Writing bundle files to a folder is its job.
- **The domain term list is deliberately broad** (it bans `law`, `court`, `bank`, `privacy`, `bill`, `warrant`, …) and so also bans some innocent words in core code and comments. That cost was accepted.

### Protocol
- **Canonical JSON follows RFC 8785 in what the engine uses**: sorted keys, no white space, ECMAScript number and string output. Numbers in engine objects are integers, so the RFC's float rules are met by `JSON.stringify`. Non-finite numbers and `undefined` are refused.
- **An object id hashes `{type, v, body}`**, and the signature covers the same bytes, so one object has one id whoever signs it.
- **ULIDs for things a hub creates; content ids for things anyone could re-derive.**
- **A claim's `snapshot` is the hash of the extracted text, not of the raw bytes**, because the quote offsets point into the text. The raw hash is kept on the source record.
- **Offsets are UTF-8 byte offsets**, half-open. Bytes are the same in every language; string indices are not.
- **The normalizer `text-v1`**: Unicode NFC, every run of white space becomes one space, trim. Both the quote and the snapshot slice are normalized before comparison. Nothing else is folded — not case, not quote marks, not dashes.
- **Replay protection is a nonce per signer plus a 60 s clock window.** Nonces are kept 2 minutes.
- **The exact signed text of each result is stored** (`results.signed`), since the signature covers the whole request, not only the payload.
- **Key files are plain JSON with mode 0600**, created outside the repo. No encryption at rest.

### Queue hardening
- **The retry cap counts lapses and releases alike.** At the cap the task becomes `parked` and is logged; nothing un-parks it yet.
- **"No immediate re-lease" is built as "never again"**: a node is not re-offered a task whose lease it lost or released. Simpler than a cool-off timer, and a task only one node can do will park rather than loop.
- **The hard deadline is grant time + `maxLeaseMs`**; a heartbeat sets the deadline to the earlier of now + TTL and that.
- **Hub defaults**: 3 attempts, one active lease per node, no re-lease.
- **Siblings share a `replica_group` string.** A node that ever held a lease in a group gets no other task of that group.

### Causes and evidence
- **Hub B runs the fixture cause** (a tomato-growing guide), not a second legal cause. It shows the core carries no domain knowledge and that claims import across unrelated causes.
- **A charter is also refused if a deliverable has no part or a template names no part.**
- **The KYC cause has two deliverables**: the evidence base (Rule Map rows, starting leads, open questions) and the rights report (chapter 1's parts). The bill is absent, not merely empty.
- **Only the five Rule Map rows have task templates.** The chapter's two questions are parts with no template: nothing in this build can produce an answer to them, by design.
- **The Rule Map tasks are class S with a mechanical rubric** (`terms-in-quote@1`: does the quoted passage contain the named terms). The proposition a worker submits is "the passage mentions X", never a reading of what the rule means. Scripted workers can do that honestly; anything more would need judgment this build must not fake.
- **Evidence labels are opaque strings to the core.** The cause lists the allowed ones; `rule_text` was added for quoting a rule or statute itself. The `legal_status` and `merits_strength` label sets are declared by the cause and used by nothing.
- **Rights status per source**: `public_domain` for U.S. government text (eCFR, U.S. Code, a federal court's own PDF); `quote_only` for opinions fetched from Cornell LII, whose pages add their own formatting and notices. Only `public_domain` and `open_license` text is shipped in a bundle.
- **HTML is reduced to text by `html-text-v1`** (drop script/style, line breaks in markup become spaces, block tags become line breaks, entities decoded) and the verifier re-runs it. **The one PDF uses `pdftotext -layout`**; the tool version is recorded and the verifier checks hashes only.
- **eCFR is fetched from its public renderer endpoint**, because the ordinary page returned an access-request page to a script. The attempt is in `gaps.json`. Justia and CourtListener returned 403 and were not pressed; LII was used.
- **A source is pinned only if its text contains an identity marker** chosen per source (a citation or caption), so a block page cannot be pinned by mistake.
- **Re-proposing an identical claim is a duplicate, not a second claim.**

### Checking and trust
- **Review answers are `supported` / `not_supported`.** (`unsupported` is a KYC merits label, so it was avoided.)
- **All reviewers accept → verified; none → rejected; split → `disputed`** until a human audit.
- **A seeded claim is a real checked claim with one term swapped for a decoy** that its quote does not contain. It lives in its own table, never among claims.
- **A node's first review is always seeded; after that every Nth, and only while real reviews are waiting.** The hub expires stale leases before deciding, so a node cannot dodge by letting a lease lapse (a test found that hole).
- **Trust = (1 + good) / (2 + good + bad)**, a failed seeded claim counting 4. Below 0.4, no reviews. Work tasks are still offered: deterministic checks guard those.
- **Reviewers gain trust only from seeded claims and human audits**, never from matching each other.
- **Not built**: class E (agreement of independent workers), task dependencies, random top-k selection, and the "sample verified claims for audit" step. `admin audit` records a human decision when one is made.

### Hub and bundle
- **Enrolment is an optional allow-list file of key ids.** Without it any key may register. Sign-up flows are out of scope.
- **A validly signed result for a dead lease gets HTTP 200 with `accepted: false`**, as the queue has always answered; only envelope-level faults get 4xx.
- **Read endpoints are unsigned requests**; their replies are signed, except snapshot text and bundle files, which are raw bytes checked by hash.
- **The hub serves any pinned snapshot's text locally, whatever its rights status**, because a worker cannot check a quote without it. Publishing is the bundle's job, and the bundle applies the rights rule.
- **The bundle carries a log checkpoint, not the log.** The log holds node activity that is not part of the commons.
- **Only `verified` claims are exported.** On import they become `imported`, keep their id, and record the origin hub; they do not count toward the importing hub's parts.
- **The importer must be told which hub key to expect.** A bundle that is perfectly self-consistent but signed by someone else is refused.
- **`tools/verify-bundle.mjs` duplicates about 150 lines of protocol code on purpose**, so it runs with the engine deleted.
- **A refused import is logged** (`bundle.refuse`) and stores nothing.
