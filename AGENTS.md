# swarm-engine — agent guide

Generic, open swarm engine, v0. Working name (kept only in `src/name.ts`). Full spec: [docs/SPEC.md](docs/SPEC.md). Stack: TypeScript on Bun + SQLite.

## Principles
- Manage the work, not the workers: nodes pull tasks through leases; leases expire.
- Every task feeds a deliverable part; the queue rejects a task naming no part.
- Trust checked outcomes only; reviewers never see worker notes.
- Model-agnostic: model and version recorded on every result. The engine itself makes no model calls.
- Open by design: charter, evidence, rules and decision log are public-readable.
- The core has no domain knowledge; a cause plugs in charter, deliverables, task types and checkers.

## Commands
- `bun install` — install dependencies
- `bun test` — run tests
- `bun run typecheck` — typecheck
- `bun run accept:m1` — M1 acceptance check (prints real output)
- `bun run matrix:m1` — full M1 test matrix, about a minute; rewrites [docs/M1-EVIDENCE.md](docs/M1-EVIDENCE.md)
- `bun run mutants:m1` — breaks the queue on purpose and checks that the tests notice

## Layout
- `src/queue.ts` — the queue library; `src/schema.ts` — its tables
- `scripts/` — scripted nodes, test scenarios and the M1 checks; `test/` — `bun test` suites

## Limits
- No secrets and no employer references in the repo.
- No deploys, public posts, signups, or network calls to model providers.
- No license file yet (MIT vs Apache-2.0 undecided).
- Build one milestone at a time; add only the seams later milestones need.

## Milestone status
| Milestone | Status |
|---|---|
| M1 Core queue | done ([evidence](docs/M1-EVIDENCE.md)) |
| M2 KYC plug-in + snapshots | planned |
| M3 Checker layers | planned |
| M4 Batch arm + metrics | planned |
| M5 Share, spread, boost | planned |
| M6 Experiment | planned |
| M7 First finished chapter + evidence export | planned |
| M8 Short bill from the chapter | planned |

Spec interpretations and choices taken during builds are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).
