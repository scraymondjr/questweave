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
| Identity | Each node and hub has its own Ed25519 key; requests are signed, with timestamp and nonce to block replay |
| Pull only | The hub never calls a worker; workers only make outbound requests |
| Leases | Time-limited; expire back to the queue; retry cap; hard deadline heartbeats cannot extend |
| Sibling rule | A node never gets two tasks from one replica group, never reviews its own claim, never reviews the same claim twice |
| Canaries | A node's first review is seeded; after that every Nth; a failed canary costs trust |
| Trust | Computed from the log: deterministic checks, canaries and human audits only, never peer agreement |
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
| Evidence | Pinned snapshots with SHA-256 manifests | `bun run verify:snapshots` |
| Checks and trust | Snapshot-hash and quote/offset checks, blind review, seeded canaries, trust from the log | `bun test` |
| Commons bundle | Signed export, import by a second hub, standalone verifier | `bun run verify:bundle` |
| Quests | `fixture` (gardening) and `kyc` (Rule Map wedge + chapter structure) | `bun test` |

### Planned

| Next item | What it adds | Depends on |
|---|---|---|
| **Real LLM/agent workers** | Connect a real model or agent to a worker (the included worker is scripted); local spend cap; model and version recorded | v0 hub API |
| **KYC Rule Map run** | First real verified claims and first published bundle | Real workers or batch run |
| **Multi-worker agreement claims (class E)** | Independent workers extract the same item; used as a check input, not as trust | Real workers |
| **Task dependencies** | A task opens only when the claims it depends on are verified | — |
| **Audit sampling** | Random sample of verified claims queued for human audit, giving a measured false-accept rate | Verified claims |
| **`sd-budget` Quest** | Citizen DOGE local budget wedge as `src/causes/sd-budget` | Quest charter contract |
| **Hub federation and mirrors** | Publish bundles to static mirrors; witnessed checkpoints; a hub reachable beyond `127.0.0.1` | First public bundle |
| **Cheap-model harness lab track** | Measure which small or local models pass real tasks and canaries; lower cost per verified claim | Real workers |
| **Invited contributor nodes** | 3–10 invited contributors running their own nodes | Public bundle + queue supply |
| **Community Quest leads** | Someone else runs a Quest hub from a template | Invited phase passes |

## 3. Starter Quest lineup and sequencing

```mermaid
flowchart LR
    K1[KYC Rule Map wedge<br/>31 CFR 1020.220 + 31 U.S.C. 5318 l] --> K2[31 CFR 1020.220 +<br/>Fourth Amendment chapter]
    S1[Citizen DOGE<br/>sd-budget: City of San Diego] --> S2[San Diego County +<br/>California grants and spend]
    S2 --> S3[Federal spend<br/>and contracts]
    S3 --> S4[Regulatory bloat]
    K2 --> S5[Promise vs outcome<br/>law-level ledger]
    S4 --> S5
    K1 -. same checkers, second subject .-> S1
```

| Order | Quest | First deliverable | Status |
|---|---|---|---|
| 1 | **KYC Rule Map wedge** | Dataset of the customer-identification rule: verbatim text, authorising statute, who must comply, data collected, retention | Plug-in configured; no real run yet |
| 2 | **KYC chapter: 31 CFR 1020.220 and the Fourth Amendment** | Chapter with coverage record; evidence and open questions only until a signer confirms | Chapter structure configured; sweeps planned |
| 3 | **Citizen DOGE: `sd-budget`** | Sole-source and vendor-concentration ledger, budget-vs-actual variance map, signed bundle, all pinned to City of San Diego CSVs | Concept scoped ([quests/citizen-doge.md](quests/citizen-doge.md)); not built |
| 4 | **Citizen DOGE: county and California** | County operational plan; CA Grants Portal and Open FI$Cal spend | Listed as wave 2 |
| 5 | **Citizen DOGE: federal spend and contracts** | Cited ledger from USAspending, SAM.gov, GAO/OIG | Planned |
| 6 | **Citizen DOGE: regulatory bloat** | Overlap maps, redundant rules, statutory-authority gaps | Planned; connects to the KYC Quest |
| 7 | **Promise vs outcome** | Law-level ledger: what was promised (quotes) beside what official data later showed (figures); no per-person scores | Planned, last; invite-only |

Run one live Quest at a time until outside contributors exist; the others stay as charters.

## 4. How new community Quests onboard

```mermaid
flowchart TD
    P[Proposal from the community] --> C[Draft public charter<br/>Quest Charter contract]
    C --> L{Meets contract?<br/>neutral goal · deliverables · pinned sources · checkers · no-verdict rules}
    L -- no --> C
    L -- yes --> I[Plug-in in src/causes/name<br/>+ pinned snapshots]
    I --> T[Fixture run with scripted workers<br/>checks, canaries, bundle verify pass]
    T --> R[Real run → signed bundle]
    R --> M[Listed in the commons index]
```

| Requirement | Why |
|---|---|
| Public charter meeting the [contract](../CHARTER.md#5-quest-charter-contract) | Keeps goals, rules and deliverables visible |
| Mostly machine-checkable claims | Keeps verification, the bottleneck, affordable |
| Named signer for judgment claims | No verdict without a signer |
| Rights status per source | Decides what the bundle may ship |
| Its own lead, eventually | A Quest should not depend on one operator's time |

## 5. Launch and contributor onboarding

**Ship verifiable datasets and the standalone verifier first, so the receipts speak for themselves. Then open pull-only contributor nodes.**

```mermaid
flowchart LR
    P0[Phase 0: proof<br/>first verified bundle + verifier<br/>operator-run] --> P1[Phase 1: invited<br/>3–10 contributors<br/>pull-only nodes]
    P1 --> P2[Phase 2: public<br/>second Quest lead<br/>mirrors]
    P2 --> P3[Later: open network<br/>only after v2 gates]
```

| Phase | Ship | Go when | If not |
|---|---|---|---|
| **0. Proof** | First verified bundle (KYC Rule Map) + `verify:bundle`; measured error rates including misses; no verdicts | Sampled claims trace to sources with no failures; seeded bad claims caught | Fix checkers and rerun |
| **1. Invited** | Real model workers; invited contributors; queue with enough small tasks | Outside contributors produce verified work with error rates no worse than Phase 0 | Stay a single-operator publisher of verified datasets |
| **2. Public** | Public launch; a second Quest lead runs their own hub; mirrors | Outside reuse of a bundle; operations stay light | Stay invited |
| **Later** | Open registration, challenges, witnessed checkpoints | Earlier gates passed; a Quest owned by someone else | Do not build |

### Contributor path (planned)

| Step | Contributor does | Needs |
|---|---|---|
| 1 | Verify a published bundle offline | Nothing |
| 2 | Set up a node: keys, own model, spend cap | Nothing |
| 3 | Practice tasks on their own model, no hub | Nothing |
| 4 | Take real leases by invite | Invite |
| 5 | See receipts: verified count and canary accuracy | — |

### Launch anti-patterns

| Avoid | Instead |
|---|---|
| Asking for contributions before a bundle exists | Publish the bundle first |
| An empty queue on launch day | Have enough tasks ready |
| Leaderboards by volume or points | Receipts show verified count and canary accuracy only |
| Verdicts or bill drafts without a signer | Evidence and open questions |
| Calling it community-driven or decentralized while one person runs it | Say "open" until others run Quests |

## 6. Success metrics

| Metric | Why |
|---|---|
| Verified claims per week | Throughput that passed checks |
| Audited false-accept rate | How often an accepted claim is wrong |
| Canary catch rate | Whether reviewers catch known-bad claims |
| Cost per verified claim | Whether cheap models can do the work |
| Outside bundle verifications and reuses | Whether the commons is used |
| Queue-empty rate | Whether contributors run out of work |
