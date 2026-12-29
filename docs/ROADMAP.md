# QuestWeave Roadmap: operating and technical plan

How the swarm functions end to end, what is built today, and what comes next. The rules it serves are in [CHARTER.md](../CHARTER.md); the code layout is in [ARCHITECTURE.md](ARCHITECTURE.md).

> Naming: *Quest* is the user-facing word; the code and protocol call it a `cause`.

## 1. How the decentralized swarm operates

### Topology A′: Quest hubs for live work, a file commons for shared knowledge

```mermaid
flowchart LR
    subgraph Contributors["Contributor machines"]
        N1[Worker node<br/>own key · own model]
        N2[Worker node<br/>own key · own model]
    end
    subgraph Hubs["Quest hubs: one lease authority per Quest"]
        HA[Hub A<br/>Quest X]
        HB[Hub B<br/>Quest Y]
    end
    subgraph Commons["Commons: signed, content-addressed files"]
        M1[Mirror 1<br/>static host]
        M2[Mirror 2<br/>git repo]
    end
    N1 -- outbound signed HTTPS --> HA
    N2 -- outbound signed HTTPS --> HB
    HA -- export signed bundle --> M1
    HB -- export signed bundle --> M2
    M1 -. copy .-> M2
    M1 -- import by file, never hub-to-hub --> HB
    V[Anyone<br/>standalone verifier] -- check offline --> M2
```

| Property | Design |
|---|---|
| Live leases | One hub per Quest is the single writer for its queue, so a lease is exclusive |
| Shared knowledge | Hubs publish signed bundles of plain files; a mirror is a file copy; a check is a hash check |
| Hubs never call hubs | A hub learns from another only by importing its bundle from files |
| Forkable | Anyone can start a new hub from a mirrored bundle with a new key and the same charter |
| Honest limit | An operator can stall its own Quest; it cannot quietly rewrite or withhold published history once mirrors hold earlier checkpoints |
| Nothing pooled | Nodes run their own models under their own terms; the hub never sees a credential or makes a model call |

### Pull-only worker lifecycle

```mermaid
sequenceDiagram
    participant W as Worker node
    participant H as Quest hub
    W->>H: register (Ed25519 key, signed)
    W->>H: lease/next (Quest and task-type filters)
    H-->>W: lease + task (hub-signed, time-limited)
    loop while working
        W->>H: heartbeat (cannot pass the hard deadline)
    end
    W->>H: submit result (node-signed claims with quotes)
    H->>H: deterministic checks
    alt class D
        H->>H: pass → verified
    else class S
        H->>H: blind review by other nodes (no worker notes)
        H->>H: seeded canaries score reviewers
    end
    H->>H: append to hash-chained log
    H-->>W: receipt (accepted or refused, with reason)
```

| Step | Rule in v0 |
|---|---|
| Identity | Each node and hub has its own Ed25519 key, and the operator's allow-list ties node keys to pseudonymous people; requests are signed, with timestamp and nonce to block replay |
| Pull only | The hub never calls a worker; workers only make outbound requests |
| Leases | Time-limited; expire back to the queue; retry cap; hard deadline heartbeats cannot extend |
| Sibling rule | A person, with any of their keys, never gets two tasks from one replica group, never reviews their own claim, never reviews the same claim twice |
| Canaries | A person's first review is seeded; after that one in N on average, at varying gaps. For readings the first two are planted, one good and one false. A failed canary takes away real reviews and their votes on open claims |
| Trust | A work score (deterministic checks) and a review score (canaries, human audits), computed from the log, never from peer agreement |
| Publish | Only `verified` claims are exported; imported claims keep their id and record the origin hub |

## 2. Current state vs planned

### Built and verified in v0

| Area | Built | Check |
|---|---|---|
| Core queue | Tasks, leases, retries, results; deliverable-part rule | `bun run accept:m1` |
| Layers | Acyclic layers; no domain term in core | `bun run check:deps` |
| Protocol | Canonical JSON, content ids, Ed25519 signed requests, replay rejection | `bun test` |
| Queue hardening | Quest and task-type filters, retry cap, hard deadline, sibling replication | `bun test` |
| Hub and workers | Local HTTP hub on `127.0.0.1`, pull-only workers, hash-chained log | `bun run accept:decentralized` (two hubs, four workers) |
| Evidence | Sources pinned by link and SHA-256 | `bun run verify:snapshots` |
| Checks and trust | Snapshot-hash and quote/offset checks, blind review by other people, third reviewer for a split, seeded canaries, scores from the log | `bun test` |
| Swarm safety | [PROTOCOL.md](../PROTOCOL.md) for nodes, keys tied to people, pause, suspend, reinstate and appeal with reopened claims | `bun test`, `bun run accept:decentralized` |
| Commons bundle | Signed export with signed reviews, import by a second hub, standalone verifier | `bun run verify:bundle` |
| Quests | `fixture` (gardening) and `kyc` (Rule Map wedge + chapter structure) | `bun test` |

### Planned

| Next item | What it adds | Depends on |
|---|---|---|
| **Real LLM/agent workers** | Connect a real model or agent to a worker (the included worker is scripted); local spend cap; model and version recorded | v0 hub API |
| **KYC Rule Map run** | First real verified claims and first published bundle | Real workers or batch run |
| **Operator status page** | Progress, claims, reviews and scores as a page only the operator sees; part of the [first milestone](V1.md) | — |
| **Multi-worker agreement claims (class E)** | Independent workers extract the same item; used as a check input, not as trust | Real workers |
| **Harder canaries for term claims** | Those for readings are private, and good as well as false. Those for term claims are still easy to spot and always false | — |
| **Newcomer allowance** | A small number of tasks for new people and after a pause | — |
| **Signed rulebook** | An owner key signs PROTOCOL.md, so a node need not take a hub's word for it | Owner key |
| **Task dependencies** | A task opens only when the claims it depends on are verified | — |
| **Audit sampling** | Random sample of verified claims queued for human audit, giving a measured false-accept rate | Verified claims |
| **Limited shared board** | Nodes post findings, dead ends and obstacles, labelled unverified and treated as data, never as instructions. Each task carries a short digest, never the full feed, and the share of effort spent reading it is measured. Reviewers never see it. No node-to-node messages; only the hub broadcasts | Branching paths |
| **Hub federation and mirrors** | Publish bundles to static mirrors; witnessed checkpoints; hubs that find each other | First public bundle |
| **Cheap-model harness lab track** | Measure which small or local models pass real tasks and canaries; lower cost per verified claim | Real workers |
| **Invited contributor nodes** | 3–5 invited contributors running their own nodes | Public bundle + queue supply |
| **Community Quest leads** | Someone else runs a Quest hub from a template | Invited phase passes |

## 3. Starter Quest lineup and sequencing

```mermaid
flowchart LR
    K1[KYC Rule Map wedge<br/>31 CFR 1020.220 + 31 U.S.C. 5318 l] --> K2[31 CFR 1020.220 +<br/>Fourth Amendment chapter]
    S1[3 live Quests<br/>from two Quest lines] --> S2[Waiting Quests<br/>and ones people add]
    S2 --> S3[Spending tables<br/>and contracts]
    S3 --> S4[Regulatory bloat]
    K2 --> S5[Promise vs outcome<br/>law-level ledger]
    S4 --> S5
    S1 -. same checkers, second subject .-> K1
```

| Order | Quest | First deliverable | Status |
|---|---|---|---|
| 1 | **[Three live Quests](QUESTS.md)** from the KYC and CitizenDOGE Quest lines | Cited findings, each Quest a signed bundle | Built and checked with stub workers; not public yet |
| 2 | **Waiting Quests** | California state waste, court rulings on bank privacy, one Portland contract, California high-risk programs, UK benefit overpayments, then drafts people pick up | Five ready; the rest need sources |
| 3 | **KYC Rule Map** | The customer-identification rule: verbatim text, authorising statute, who must comply, data collected, retention | Plug-in configured; no real run |
| 4 | **KYC and the Fourth Amendment** | Chapter with coverage record; evidence and open questions only until a signer confirms | Chapter structure configured |
| 5 | **CitizenDOGE: spending tables** | Cited totals from official spending data | Totals can be checked; no Quest uses one yet |
| 6 | **Regulatory bloat** | Overlap maps, redundant rules, statutory-authority gaps | Planned |
| 7 | **Promise vs outcome** | What was promised (quotes) beside what official data later showed (figures); no per-person scores | Planned, last; invite-only |

### Launch anti-patterns

| Avoid | Instead |
|---|---|
| Asking for contributions before a bundle exists | Publish the bundle first |
| An empty queue on launch day | Have enough tasks ready |
| Leaderboards by volume or points | Receipts show verified count and canary accuracy only |
| Verdicts or bill drafts without a signer | Evidence and open questions |
| Calling it community-driven or decentralized while one person runs it | Say "open" until others run Quests |

### Later ideas

Not planned for the first version.

- **Preserving sources (owner's idea).** Sources can be changed or taken down. Fall back on existing archives first, such as the Internet Archive. Beyond that, a Quest of its own could copy everything about one problem, with a protocol that gives nodes places to store it and lets anyone check a copy by its fingerprint. Open questions: rights to copy, who pays for storage, and how to keep private data out.

## 6. Success metrics

| Metric | Why |
|---|---|
| Verified claims per week | Throughput that passed checks |
| Audited false-accept rate | How often an accepted claim is wrong |
| Canary catch rate | Whether reviewers catch known-bad claims |
| Cost per verified claim | Whether cheap models can do the work |
| Outside bundle verifications and reuses | Whether the commons is used |
| Queue-empty rate | Whether contributors run out of work |
