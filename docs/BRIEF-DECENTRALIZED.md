# Build brief: decentralized swarm engine (on top of M1)

You (Claude Code, running `claude-fable-5-2`) do ALL implementation for this build: code, schema, config, fetching and pinning public source snapshots, tests, fixes, and repo docs. Work only inside `/workspace/swarm-engine`. Do not touch other folders in `/workspace`, except reading the two design docs named below and writing scratch files under `/tmp`. Do not kill processes you did not start.

## Read first
1. `/workspace/swarm-engine-logs/fable-decentralized-arch.md` — your own decentralized architecture design (topology A′: federated cause hubs + signed content-addressed commons; seams 1–14; acyclic L0–L8 + N0; trust from canaries, deterministic checks and human audits only).
2. `/workspace/swarm-engine-logs/fable-vision-review.md` — your own direction review (verification is the bottleneck; KYC Rule Map wedge; trimmed M2; acyclic boundaries and edge rules).
3. `AGENTS.md`, `docs/SPEC.md` (corrected spec), `docs/DECISIONS.md`, `docs/BRIEF-M2.md` (the earlier M2 brief; M2 was never built), `docs/M1-EVIDENCE.md`.
4. `src/queue.ts`, `src/schema.ts`, `scripts/*`, `test/*`.

Current state: M1 (core queue) is done and committed. `bun test` = 54 pass, 0 fail; `bun run typecheck` and `bun run accept:m1` pass. M2 has only a brief. Build on M1 and keep every M1 guarantee: a task naming no part is refused; one active lease per task (DB index); expired leases are reclaimed; a late result from a vanished worker is rejected; the event log is append-only; concurrent processes cannot double-claim. Existing M1 callers import from `src/queue.ts`; keep that path working (for example by re-exporting from it) so M1 tests and scripts keep passing unchanged, or update them only where a documented decision requires it.

## Scope note
The design docs phase the HTTP API, signatures and a second hub into v1. The owner has now asked to "build it out", so this build brings those pieces forward as a local, single-machine reference implementation: real separate processes over local HTTP on 127.0.0.1, scripted workers, no deployment. Still out of scope: open sign-up, invite chains, the full tier ladder, mirrors and witnesses, challenges and rulings, trace commons, share/spread/boost arms, the M6 experiment, bill drafting, any model call, and any verdict or legal assessment.

## What to build

### 1. Acyclic L0–L8 architecture
Split `src/queue.ts` into strict acyclic layers, following the design docs' layer table and edge rules:
- **N0 protocol** — canonical JSON, SHA-256 content ids, Ed25519 sign/verify, envelope shapes. No I/O, no dependency on any layer.
- **L0 store** — SQLite connection, transactions, schema/migrations, hash-chained event log.
- **L1 charter** — causes, deliverables, parts, cause loading and the no-deliverable refusal.
- **L2 queue** — tasks, leases, results, replication as sibling tasks.
- **L3 evidence** — sources, pinned snapshots, portable claims, links.
- **L4 checks** — deterministic checkers, blind review queue structurally isolated from worker notes, seeded canaries, node trust scoring.
- **L5 allocation** — planner/allocator that reads verified state only.
- **L6 causes/*** — cause plug-ins/config: the KYC cause and a tiny non-legal fixture cause.
- **L7 api** — federated cause-hub HTTP server and pull-based worker client.
- **L8 surfaces** — signed content-addressed commons export/import, metrics derived from the event log.
- Add `bun run check:deps`: it fails on any import that points upward or breaks an edge rule (including L4 reading worker notes/board, L8 writing, core importing a cause), and fails if legal/KYC domain terms appear in core layers (N0, L0–L5, L7, L8). Keep the term list in the check, not in the core. Show that the check can fail (a deliberate bad import or term is detected).

### 2. Decentralized protocol and queue seams (design doc section 6, seams 1–14)
- One canonical JSON helper (RFC 8785 style: sorted keys, no insignificant whitespace) used for every hash and signature.
- SHA-256 content-addressed ids (`sha256:<hex>`).
- Public uids beside integer keys (ULID or content hash); events reference uids, not bare integer ids, for new events.
- Hashed task spec (`tasks.spec`, `tasks.spec_hash`), including the task instruction/input field M2 needed.
- Result hash (`results.payload_hash`) and nullable `results.sig`.
- Hash-chained append-only event log (`prev_hash`, `hash`, genesis event) plus a chain-integrity verifier that detects an altered, removed or reordered event.
- Portable claim bodies without `cause_id` in the hashed body; causes point at claims through parts/manifests.
- Ed25519 node identity using built-in crypto (WebCrypto or `node:crypto`), no new runtime dependencies. Node ids are key-shaped (`ed25519:<...>`). Signed result/request envelopes are verified by the hub; a bad signature, wrong key, replayed nonce or altered body is rejected and logged.
- Queue hardening: `leaseNext` filtered by cause and task type; retry cap with `parked` at the cap; hard lease deadline that heartbeats cannot extend past; no immediate re-lease of a task to the node that released it or let it expire; optional per-node active-lease cap; replication as sibling tasks in a `replica_group` (a node does not get a second sibling of a group it already worked); wider task states (`parked`, `verified`, `rejected`, `cancelled`) alongside the existing ones.

### 3. Verification, canaries and the KYC Rule Map wedge
- Load causes from plug-ins/config. Refuse a charter with no deliverable, and log the refusal.
- KYC cause configured for the **KYC Rule Map wedge** (31 CFR 1020.220 and 31 U.S.C. 5318(l)) plus the Fourth Amendment chapter structure (its parts and open questions). Declare the report and evidence-base deliverables only (no bill deliverable, per the trimmed M2 recommendation). Starting-lead cases stay unranked leads; no verdict, ranking or assessment anywhere.
- Pinned local source snapshots fetched only from official or public sources that need no account, token or sign-up (eCFR, govinfo, Cornell LII, Justia, CourtListener public pages). Each snapshot records URL, retrieval date, SHA-256 and rights status where known, and a check detects altered content. Save retrieved bytes as-is or a documented extraction, and record which. Targets: 31 CFR 1020.220, 31 U.S.C. 5318(l), and the starting leads in the spec's chapter table (Shultz, Miller, Skinner, Carpenter, NSBU 11th Cir., RFPA 12 U.S.C. ch. 35). If a source cannot be obtained that way, record it as a gap with the URLs tried and what happened. Never reconstruct or type legal text from memory or from the spec's summaries. Fetching is a separate command run once; tests and acceptance use only the local files.
- Deterministic checkers: pinned snapshot hash, and exact quote/offset match against the snapshot text (with a documented normalizer). A bad quote, wrong offset or altered snapshot fails.
- Blind review: review packets are built only from the claim, snapshot and rubric; the review path is structurally unable to read worker notes (prove it in tests and in `check:deps`).
- Seeded bad claims (canaries): known-bad claims mixed into work/review, with the expected answer known to the hub; a node that passes a canary it should fail is caught.
- Node trust scoring computed strictly from canary detection, deterministic check outcomes and human/audit outcomes — never from peer agreement. A canary failure lowers trust. Record the inputs in the event log so the score is reproducible.

### 4. Federated cause-hub HTTP server and commons export/import
- Local HTTP cause-hub server (`Bun.serve`, 127.0.0.1) for pull-based workers. Workers make outbound-only HTTP requests; the hub never calls a worker and hubs never call hubs.
- Endpoints for: node registration (Ed25519 public key) with a challenge or signed requests; lease next by cause/type; heartbeat; submit a signed result; fetch a pinned snapshot by hash; serve the signed commons bundle. Document the API.
- Signed, content-addressed commons bundle export: JSONL (claims, sources, links, check receipts) + Markdown (README and a readable view) + a manifest with SHA-256 hashes and the hub's Ed25519 signature. The bundle must be readable and checkable with the engine deleted (document the format).
- Standalone importer/verifier: a second cause hub imports verified claims from Hub A's bundle (a file, not Hub A's server), checks every hash and the signature, re-runs deterministic receipts, and records claims as imported. Tampered bundles, bad signatures or altered claims are refused.

### 5. End-to-end verification and acceptance
- Keep `bun test`, `bun run typecheck`, `bun run check:deps` and `bun run accept:m1` passing.
- Add `bun run accept:decentralized`, which starts real separate processes: Hub A (KYC cause), Hub B (a second cause importing from Hub A), and independent Ed25519-signed worker processes — honest workers plus a lazy/adversarial worker that fails a seeded canary and submits a tampered and a late result — over local HTTP. It must prove, with printed real output: pull-only leasing; signature verification (good accepted, bad/tampered/replayed rejected); canary catch and trust penalty; deterministic checks and blind review; hash-chained event log audit (and detection of a tampered copy); signed commons export from Hub A; independent cryptographic import into Hub B with Hub A stopped; the KYC cause loaded with its deliverables and parts; a charter with no deliverable refused; each pinned snapshot verified and an altered copy detected; the fixture cause loaded. Exit non-zero if any check fails.
- Also keep or add `bun run accept:m2` only if useful; not required.
- Update `AGENTS.md` (commands, layout, milestone status), `docs/DECISIONS.md` (every choice and spec interpretation) and add `docs/ARCHITECTURE.md` (layers, dependency rules, protocol, API, bundle format, what is and is not decentralized yet, known limits).
- Commit locally in clean, focused commits. Do not push.

## Rules
- Simplest reading of anything ambiguous; record each choice in `docs/DECISIONS.md`.
- No runtime dependencies if avoidable; dev types only if needed.
- No model calls from the engine or from tests, paid or free. All workers are scripted local processes.
- No secrets, no employer or job-search mention, no license file, nothing pushed or published, no sign-ups, no deploys, no contact with anyone.
- If you hit a usage limit or cannot continue, stop and say exactly where you stopped.

## Proof, not claims
Test end to end, then again. Before finishing run `bun test`, `bun run typecheck`, `bun run check:deps`, `bun run accept:m1` and `bun run accept:decentralized`, and report their real output and exact test counts (list skipped or n/a tests separately). Try to break things: one-byte snapshot changes, altered bundles, forged signatures, replayed requests, a tampered event log, a reviewer path reaching worker notes, a bad layer import. Report what failed as clearly as what passed, list pinned sources (URL, date, hash) and gaps, and list anything unfinished.
