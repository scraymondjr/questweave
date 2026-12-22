# Build brief: M1 Core queue

Read AGENTS.md and docs/SPEC.md first.

## Scope
Build milestone M1 only: "Causes, deliverables, parts, task-part links, leases in SQLite. Check: task naming no part rejected; expired lease returns to queue."

TypeScript on Bun + SQLite (use `bun:sqlite`). Keep it small.

Include:
1. Schema for causes, deliverables, parts, tasks, task_parts, leases, and the append-only events log (and a results table only as far as submitting a result needs). Every row carries cause_id where the spec says so.
2. Core operations as a plain TypeScript library: create cause/deliverable/part, create task (rejected unless it names at least one existing part of the same cause), lease_next (atomic claim; expired leases are reclaimed first), heartbeat, submit, release. Keep it a library; a thin HTTP layer is optional and only if trivial (the spec's HTTP/MCP server can come later).
3. Leases expire. Expiry must be judged by time passing, with a clock that tests can control (injected clock), not by real waiting only.
4. Lease state on submit: a submit from the lease holder while the lease is active is accepted; a submit after the lease expired (or after the task was re-leased to another node) is rejected and recorded in the events log. Record model and model_version on accepted results.
5. Concurrency: two nodes racing for one task must never both get it. Real test: separate processes (e.g. bun subprocesses or workers) racing against the same SQLite file.
6. A tiny CLI or scripted-node runner so `bun run accept:m1` runs the acceptance check end to end with scripted nodes and prints what happened: a task with no part is rejected; two scripted nodes race for one task and exactly one wins; a node takes a lease and vanishes, the lease expires, and the task returns to the queue and is leased by another node; the vanished node's late result is rejected. Exit non-zero if any check fails.

Do NOT build: KYC plug-in, snapshots, checkers, reviewers, allocation/arms, evidence export, HTTP/MCP server beyond a trivial optional one, UI, model calls of any kind. No domain knowledge in the core (task types are opaque strings). Only seams for later: keep the node operations as the small tool interface, and keep cause_id on rows.

## Tests (bun test)
- Task naming no part rejected; task naming an unknown part or a part of another cause rejected.
- Two processes racing for one open task: exactly one lease, many repetitions.
- Node vanishes: after TTL passes, lease marked expired and task open again and leasable; heartbeat before expiry keeps it.
- Late result after expiry rejected and logged; late result after re-lease to another node rejected; the new holder's result accepted.
- Release returns the task to the queue with a reason.
- Events are append-only.

## Rules
- Simplest reading of anything ambiguous; record each choice in docs/DECISIONS.md.
- Prefer small, focused changes. Ask before adding a dependency beyond dev types; prefer none (bun:sqlite and bun test are built in). No new top-level directories beyond src/, test/, scripts/.
- No secrets, no network calls, no model calls.
- Update the M1 row in AGENTS.md milestone status when done, and keep AGENTS.md commands accurate. Update src/name.ts only if needed; keep the project name there only.
- Run `bun test`, `bun run typecheck` and `bun run accept:m1` before finishing, and report their real output, plus anything unfinished.

## Proof, not claims
Spare no token. Test this end to end. Then again. Give irrefutable proof it works: build a test matrix (scenarios x conditions, e.g. race, expiry, late result, no-part x file DB / in-memory DB / separate processes), run the whole matrix, and put evidence in each cell (real logs/output). Try to break the race and expiry logic (repeat many times, vary timing). Report what failed as clearly as what passed.
