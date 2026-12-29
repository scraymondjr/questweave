# QuestWeave — agent guide

QuestWeave is a generic, open, decentralized engine for community research Quests, v0. Code reads the display name from `src/name.ts`; the lowercase id `questweave` is in `package.json`. User-facing overview: [README.md](README.md). Full spec: [docs/SPEC.md](docs/SPEC.md). Charter: [CHARTER.md](CHARTER.md). Rulebook for nodes: [PROTOCOL.md](PROTOCOL.md). Operating plan and roadmap: [docs/ROADMAP.md](docs/ROADMAP.md). Stack: TypeScript on Bun + SQLite.

Naming: **QuestWeave** is the project; CitizenDOGE and KYC are **Quest lines**, two uses of it, never its name. A **Quest** is the user-facing word for a research cause. The protocol and code call it `cause` (`cause_id`, `src/causes/`, `--cause`); those identifiers stay as they are, and the docs below use `cause` when they name the code concept.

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
- `bun run accept:model-stub` — three workers running a stub in place of a model, to a verified bundle; once without planted readings and once with them
- `bun run accept:quests` — a hub and five stub workers as real processes, until every live Quest is answered (about 90 s)
- `bun run matrix:m1` — full M1 test matrix, about a minute; rewrites [docs/M1-EVIDENCE.md](docs/M1-EVIDENCE.md)
- `bun run mutants:m1` — breaks the queue on purpose and checks that the tests notice
- `bun run fetch:snapshots --restore` — run once after cloning: reads every linked source at its publisher onto this machine; tests and acceptance checks need the texts and use no network themselves
- `bun run fetch:snapshots` — pin new sources, by hand; takes a snapshot folder name (default `kyc`)
- `bun run verify:snapshots` — re-hash the pinned sources (offline)
- `bun run fetch:originals <bundle> <folder>` — read the sources a bundle links to, for `verify:bundle <bundle> --texts <folder>`
- `bun run hub`, `bun run worker`, `bun run admin` — start a hub, a worker (scripted, or your own model command after `--`), or operator commands (export, import, verify-log, audit, status, pause, suspend, appeal, deny-appeal, reinstate). A hub needs `--allow <file>`, `--sign-up <owner/name>`, or `--dev-open-registration` for development. Without `--planted <file>` it settles no reading. For Quest lines give `--quests kyc,citizen-doge` in place of `--cause`; they need no planted file
- `bun run check:planted --cause <name> --file <path>` — check a private file of planted readings and print it for a person to confirm
- `bun run verify:bundle <folder>` — check a commons bundle with no engine code

## Layout
Layers and the rules between them: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- `src/protocol/` N0, `store/` L0, `charter/` L1, `queue/` L2, `evidence/` L3, `checks/` L4, `allocation/` L5, `causes/<name>/` L6, `api/` L7, `surfaces/` L8, `site/` the website
- `src/origin/` — reads a source at its publisher; the only code with a runtime package (a PDF reader)
- `src/node/` — a worker (imports the protocol and `origin/` only); `src/app/` — wiring and CLI entry points
- `src/queue.ts` — the M1 entry point, kept importable
- `snapshots/<cause>/` — `manifest.json` (link and fingerprints of each source) and `gaps.json`; `raw/` and `text/` are gitignored except for sources with `copy_kept`
- `tools/verify-bundle.mjs` — standalone bundle verifier
- `scripts/` — scripted nodes, scenarios, checks; `test/` — `bun test` suites

## Rules for changes
- A new file goes in one layer and imports only downward; run `bun run check:deps`.
- Core layers hold no legal or identity-check vocabulary, even in comments. A cause is config in `src/causes/`.
- A change to what a node may do or must send changes [PROTOCOL.md](PROTOCOL.md) and its version.
- People are pseudonymous ids (`p-<number>`) in anything a node or bundle can see; never a name.
- Sources are linked to, not copied. Commit a copy only if the source cannot be read at its link and its rights are open, and say why in `copy_kept`.
- Source text comes only from the pinned texts. Never type it from memory. No claim quotes a source marked `not_safe_to_quote`.
- Planted readings for a real Quest never enter the repo, a log line or a test. A person confirms each one; never set `"status": "confirmed"` yourself. The set in `test/fixtures/` is for tests only.
- No verdict, ranking or assessment of any question, anywhere.

## Limits
- No secrets and no employer references in the repo.
- No deploys, public posts, signups, or network calls to model providers. Exception: a trial the owner approved, with a spending cap, run by hand and never by tests or CI.
- Code is Apache-2.0 ([LICENSE](LICENSE)); it does not cover `snapshots/`, where each source keeps the rights status in its `manifest.json`.
- Build one milestone at a time; add only the seams later milestones need.

## Milestone status
| Milestone | Status |
|---|---|
| M1 Core queue | done ([evidence](docs/M1-EVIDENCE.md)) |
| Decentralized build: layers, signed protocol, hub API, commons bundle | done (`bun run accept:decentralized`) |
| M2 KYC plug-in + snapshots | Rule Map wedge and chapter structure done; rest planned |
| M3 Checker layers | deterministic checks, blind review with a third reviewer, seeded claims, readings with four-question review and planted good and false ones, pause and suspension done; first readings by real models, agreement class and audit sampling planned |
| M4 Batch arm + metrics | metrics from the log done; batch arm planned |
| M5 Share, spread, boost | planned |
| M6 Experiment | planned |
| M7 First finished chapter + evidence export | planned |
| M8 Short bill from the chapter | planned |

Spec interpretations and choices taken during builds are recorded in [docs/DECISIONS.md](docs/DECISIONS.md).
