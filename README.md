# QuestWeave

QuestWeave is an open, decentralized engine for community research **Quests**. People contribute spare agent or LLM capacity as worker nodes; a hub hands out small research tasks, checks what comes back, and publishes what was verified as a signed knowledge bundle that anyone can read and check without QuestWeave installed.

Status: v0, early. See [what works today](#what-works-today) before relying on anything.

## How it works

- **A Quest** is a research goal with a public charter, one or more deliverables, task types and checkers. It plugs into a generic core that knows nothing about the subject.
- **A hub** runs one Quest. It owns one SQLite file and one Ed25519 key, hands out time-limited leases on tasks, checks results, and keeps an append-only, hash-chained event log.
- **Workers** are separate processes with their own keys. They pull tasks from the hub and sign what they submit; the hub never calls a worker. The model and version are recorded on every result.
- **Checked outcomes only.** Every claim must quote a pinned source snapshot. Deterministic checks re-run the quote against the snapshot; claims that need judgment also go to blind review, where reviewers never see worker notes.
- **Shared, verifiable knowledge bundles.** A hub exports its verified claims as a signed, content-addressed folder of plain files (JSON Lines, Markdown, text). Another hub can import it, and a standalone verifier checks it with no engine code.

> **Naming:** *Quest* is the user-facing word. In the protocol and the code a Quest is called a `cause` (`cause_id`, `src/causes/`, the `--cause` flag, JSON fields). The architecture and protocol docs use `cause`.

## Quick start

Requires [Bun](https://bun.sh).

```sh
bun install
bun test                      # test suites
bun run accept:decentralized  # two hubs and four workers as real processes, about 20 s
```

`accept:decentralized` is the fastest way to see the whole loop: workers register and pull leases, a hub checks their claims, exports a signed bundle, a second hub imports it, and the standalone verifier checks it.

To run the pieces by hand:

```sh
# Start a hub with the small built-in fixture plug-in. It prints one JSON line with its url and hub key.
bun run hub --data /tmp/questweave/hub-a --cause fixture

# In another terminal: start a scripted worker, using the url and hub key printed above.
# It works the open tasks and stops when the hub has nothing more for it.
bun run worker --url <hub url> --hub <hub key> --key /tmp/questweave/worker-1.key --name worker-1

# Export the hub's verified claims as a signed bundle, then check it with no engine code.
# `admin` takes the Quest's own key (`garden-guide` for the fixture), not the plug-in name.
bun run admin export --data /tmp/questweave/hub-a --cause garden-guide --out /tmp/questweave/bundle
bun run verify:bundle /tmp/questweave/bundle
```

Other checks:

| Command | What it does |
|---|---|
| `bun run typecheck` | Typecheck |
| `bun run check:deps` | Layer and import rules, and no subject-matter term in the core |
| `bun run accept:m1` | Core queue acceptance check |
| `bun run verify:snapshots` | Re-hash the pinned sources (offline) |
| `bun run admin status --data <dir>` | Hub status, log check and metrics as JSON |

The full command list is in [AGENTS.md](AGENTS.md).

## What works today

- The core queue: tasks, leases that expire, retries, results.
- Signed protocol objects, a hub HTTP API on `127.0.0.1`, and pull-only workers.
- Pinned source snapshots, deterministic checks, blind review, seeded claims, and trust scores computed from the log.
- Signed bundle export and import, and a standalone bundle verifier ([tools/verify-bundle.mjs](tools/verify-bundle.mjs)).
- Two Quest plug-ins: a small `fixture`, and `kyc`, a first real Quest that is partly built.

Not there yet:

- The included worker is scripted and calls no model. Connecting a real agent or LLM to a worker is not built; the engine itself makes no model calls.
- Hubs listen on the local machine only. There is no hosted network, discovery, or sign-up.
- No license file yet (MIT vs Apache-2.0 is undecided).

Milestone status is tracked in [AGENTS.md](AGENTS.md#milestone-status).

## Documentation

- [CHARTER.md](CHARTER.md) — mission, deliverable rule, commons and trust principles, Quest Charter contract
- [docs/ROADMAP.md](docs/ROADMAP.md) — how the swarm operates, built vs planned, Quest lineup, launch plan
- [AGENTS.md](AGENTS.md) — principles, commands, layout, rules for changes, milestone status
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, protocol objects, event log, bundle format
- [docs/DECISIONS.md](docs/DECISIONS.md) — choices made during builds and why
- [docs/SPEC.md](docs/SPEC.md) — the v0 build spec
- [docs/quests/citizen-doge.md](docs/quests/citizen-doge.md) — Citizen DOGE Quest concept and San Diego / California local budget wedge
