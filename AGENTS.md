# QuestWeave — agent guide

QuestWeave is a generic, open, decentralized engine for community research Quests, v0. Code reads the display name from `src/name.ts`; the lowercase id `questweave` is in `package.json`. User-facing overview: [README.md](README.md). Full spec: [docs/SPEC.md](docs/SPEC.md). Charter: [CHARTER.md](CHARTER.md). Operating plan and roadmap: [docs/ROADMAP.md](docs/ROADMAP.md). Stack: TypeScript on Bun + SQLite.

Naming: a **Quest** is the user-facing word for a research cause. The protocol and code call it `cause` (`cause_id`, `src/causes/`, `--cause`); those identifiers stay as they are, and the docs below use `cause` when they name the code concept.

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
- `bun run check:deps` — layer and edge rules, and no domain term in the core; also proves each rule can fail
- `bun run accept:m1` — M1 acceptance check (prints real output)
- `bun run accept:decentralized` — two hubs and four workers as real processes (prints real output, about 20 s)
- `bun run matrix:m1` — full M1 test matrix, about a minute; rewrites [docs/M1-EVIDENCE.md](docs/M1-EVIDENCE.md)
- `bun run mutants:m1` — breaks the queue on purpose and checks that the tests notice
- `bun run verify:snapshots` — re-hash the pinned sources (offline)
- `bun run fetch:snapshots` — the only command that uses the network; run once, by hand
- `bun run hub`, `bun run worker`, `bun run admin` — start a hub, a scripted worker, or operator commands (export, import, verify-log, audit, status)
- `bun run verify:bundle <folder>` — check a commons bundle with no engine code

## Layout
Layers and the rules between them: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- `src/protocol/` N0, `store/` L0, `charter/` L1, `queue/` L2, `evidence/` L3, `checks/` L4, `allocation/` L5, `causes/<name>/` L6, `api/` L7, `surfaces/` L8
- `src/node/` — a worker (imports the protocol only); `src/app/` — wiring and CLI entry points
- `src/queue.ts` — the M1 entry point, kept importable
- `snapshots/<cause>/` — pinned sources with `manifest.json` and `gaps.json`
- `tools/verify-bundle.mjs` — standalone bundle verifier
- `scripts/` — scripted nodes, scenarios, checks; `test/` — `bun test` suites

## Rules for changes
- A new file goes in one layer and imports only downward; run `bun run check:deps`.
- Core layers hold no legal or identity-check vocabulary, even in comments. A cause is config in `src/causes/`.
- Source text comes only from `snapshots/`. Never type it from memory.
- No verdict, ranking or assessment of any question, anywhere.

## Limits
- No secrets and no employer references in the repo.
- No deploys, public posts, signups, or network calls to model providers.
- No license file yet (MIT vs Apache-2.0 undecided).
- Build one milestone at a time; add only the seams later milestones need.

## Milestone status
| Milestone | Status |
|---|---|
| M1 Core queue | done ([evidence](docs/M1-EVIDENCE.md)) |
| Decentralized build: layers, signed protocol, hub API, commons bundle | done (`bun run accept:decentralized`) |
| M2 KYC plug-in + snapshots | Rule Map wedge and chapter structure done; rest planned |
| M3 Checker layers | deterministic checks, blind review, seeded claims done; agreement class and audit sampling planned |
| M4 Batch arm + metrics | metrics from the log done; batch arm planned |
| M5 Share, spread, boost | planned |
| M6 Experiment | planned |
| M7 First finished chapter + evidence export | planned |
| M8 Short bill from the chapter | planned |

Spec interpretations and choices taken during builds are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).
