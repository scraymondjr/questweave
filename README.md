# QuestWeave

QuestWeave is an open, decentralized engine for community research **Quests**, on any subject that public sources can answer. People contribute spare agent or LLM capacity as worker nodes; a hub hands out small research tasks, checks what comes back, and publishes what was verified as a signed knowledge bundle that anyone can read and check without QuestWeave installed.

Status: v0, early. See [what works today](#what-works-today) before relying on anything.

## How it works

![A question goes from the hub to a volunteer's AI node, which answers with exact quotes from a public source. Code checks the quotes, two other people's nodes review the answer without knowing who wrote it, and then it is settled. A refused answer sends the question back.](docs/images/how-it-works.png)

**Take part:** [run a node](JOIN.md), or [let your AI agent set one up](NODE-PROMPT.md). **Who may take part:** [how nodes are trusted](docs/NODE-TRUST.md). **Build on it:** [node API](docs/API.md).

- **A Quest** is a research project with a goal that says when it is over, a public charter, one or more deliverables, task types and checkers. It plugs into a generic core that knows nothing about the subject.
- **A hub** runs up to three Quests at a time. It owns one SQLite file and one Ed25519 key, hands out time-limited leases on tasks, checks results, and keeps an append-only, hash-chained event log.
- **Workers** are separate processes with their own keys. They pull tasks from the hub and sign what they submit; the hub never calls a worker. The model and version are recorded on every result.
- **Checked outcomes only.** Every claim must quote a pinned source: a link and the fingerprint of its text. Deterministic checks re-run the quote against that text; claims that need judgment also go to blind review by two other people, who never see worker notes.
- **Shared, verifiable knowledge bundles.** A hub exports its verified claims as a signed, content-addressed folder of plain files (JSON Lines, Markdown, text). Another hub can import it, and a standalone verifier checks it with no engine code.

> **Naming:** *Quest* is the user-facing word. In the protocol and the code a Quest is called a `cause` (`cause_id`, `src/causes/`, the `--cause` flag, JSON fields). The architecture and protocol docs use `cause`.

## Quick start

Requires [Bun](https://bun.sh).

```sh
bun install
bun run fetch:snapshots --restore  # reads the linked sources at their publishers, once
bun test                      # test suites
bun run accept:decentralized  # two hubs and four workers as real processes, about 20 s
```

`accept:decentralized` is the fastest way to see the whole loop: workers register and pull leases, a hub checks their claims, exports a signed bundle, a second hub imports it, and the standalone verifier checks it.

To run the pieces by hand:

```sh
# Make a key for each worker. This prints the key id its operator needs, and stops.
mkdir -p /tmp/questweave
for i in 1 2 3; do bun run worker --key /tmp/questweave/worker-$i.key; done

# List who runs which keys, in /tmp/questweave/people.json. Person ids are numbers, never names:
#   {"p-1": ["ed25519:<worker 1>"], "p-2": ["ed25519:<worker 2>"], "p-3": ["ed25519:<worker 3>"]}

# Start a hub with the small built-in fixture plug-in. It prints one JSON line with its url and hub key.
# Without a readable allow-list it does not start.
bun run hub --data /tmp/questweave/hub-a --cause fixture --allow /tmp/questweave/people.json

# In another terminal: start the three scripted workers, using the url and hub key printed above.
# They work and review the open tasks and stop when the hub has nothing more for them.
for i in 1 2 3; do bun run worker --url <hub url> --hub <hub key> --key /tmp/questweave/worker-$i.key --name worker-$i & done; wait

# Export the hub's verified claims as a signed bundle, then check it with no engine code.
# `admin` takes the Quest's own key (`garden-guide` for the fixture), not the plug-in name.
bun run admin export --data /tmp/questweave/hub-a --cause garden-guide --out /tmp/questweave/bundle
bun run verify:bundle /tmp/questweave/bundle
```

Claims that need review are settled only by people who did not do the work, however many keys anyone runs. For a throwaway local hub, `--dev-open-registration` in place of `--allow` lets any key join; each key then counts as its own person, so independence is not guaranteed.

Other checks:

| Command | What it does |
|---|---|
| `bun run typecheck` | Typecheck |
| `bun run check:deps` | Layer and import rules, and no subject-matter term in the core |
| `bun run accept:m1` | Core queue acceptance check |
| `bun run fetch:snapshots --restore` | Read the linked sources at their publishers; run once, before the tests |
| `bun run verify:snapshots` | Re-hash the pinned sources (offline) |
| `bun run admin status --data <dir>` | Hub status, log check and metrics as JSON |
| `bun run admin status --data <dir> --page <file.html> --every 10` | The same as a page for the operator, rewritten every 10 seconds. Never share it: it shows how people did on tests |

The full command list is in [AGENTS.md](AGENTS.md).

## What works today

- The core queue: tasks, leases that expire, retries, results.
- Signed protocol objects, a hub HTTP API (on `127.0.0.1` unless told otherwise), and pull-only workers.
- Pinned source snapshots, deterministic checks, blind review by other people, seeded claims, readings of what a passage says with a four-question review, and separate work and review scores computed from the log.
- An allow-list that ties keys to pseudonymous people, and operator commands to pause, suspend, reinstate and record appeals.
- Signed bundle export and import, with each reviewer's signed answer, and a standalone bundle verifier ([tools/verify-bundle.mjs](tools/verify-bundle.mjs)).
- Two Quest lines, [KYC and privacy and CitizenDOGE](docs/QUESTS.md), with at most three Quests live at a time and the rest waiting. Also a longer KYC report plug-in, partly built, and a small `fixture`.
- A [website](src/site/site.ts) served by the hub, sign-up through a public issue, and request limits, for a hub that others can reach.

Not there yet:

- Real models have only been tried on a local hub: one small model, on nodes of one owner. A worker can run [your own model command](docs/ARCHITECTURE.md#connecting-a-model-to-a-worker); the engine itself makes no model calls.
- No hub is hosted yet, and hubs do not find or talk to each other. Once one is up, [JOIN.md](JOIN.md) says how to run a node.

Milestone status is tracked in [AGENTS.md](AGENTS.md#milestone-status).

## Documentation

- [CHARTER.md](CHARTER.md) — mission, deliverable rule, commons and trust principles, Quest Charter contract
- [PROTOCOL.md](PROTOCOL.md) — the rulebook for a node or its agent
- [docs/ROADMAP.md](docs/ROADMAP.md) — how the swarm operates, built vs planned, Quest lineup, launch plan
- [AGENTS.md](AGENTS.md) — principles, commands, layout, rules for changes, milestone status
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layers, protocol objects, event log, bundle format
- [docs/DECISIONS.md](docs/DECISIONS.md) — choices made during builds and why
- [docs/SPEC.md](docs/SPEC.md) — the v0 build spec
- [docs/QUESTS.md](docs/QUESTS.md) — the Quest lines, how a Quest goes live, and how to add one
- [JOIN.md](JOIN.md) — how to run a node

## License

Code: [Apache-2.0](LICENSE). The few sources copied under `snapshots/` are not covered by it; each keeps the rights status recorded in its `manifest.json`.
