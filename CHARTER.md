# QuestWeave Charter

> Open swarms directing open and closed models toward tangible outcomes that serve the public good.

| Document | Answers |
|---|---|
| **CHARTER.md** (this file) | Why QuestWeave exists and the rules every Quest follows |
| [docs/ROADMAP.md](docs/ROADMAP.md) | How the swarm operates and what gets built, in what order |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the engine is built |
| [AGENTS.md](AGENTS.md) | Commands, layout and rules for changes |

## 1. Mission

**Open swarms directing open and closed models toward tangible outcomes that serve the public good.**

```mermaid
flowchart LR
    C[Community rallies<br/>around a Quest] --> H[Quest hub<br/>small tasks, each tied to a deliverable part]
    W[Contributors' spare<br/>agent or LLM capacity] -- pull tasks --> H
    H --> V[Verification<br/>checks · blind review · canaries · human audit]
    V --> B[Signed commons bundle<br/>anyone can mirror and verify]
    B --> O[Tangible public outcome<br/>cited dataset · report · brief]
```

## 2. Hard rule: deliverables

**No research for research's sake.** Every task feeds a concrete part of a named deliverable.

| Rule | Enforced by |
|---|---|
| A Quest starts only with a deliverable | The charter loader refuses a charter with no deliverable |
| Every task names at least one deliverable part | The queue rejects a task that names no part |
| Plan backward | Deliverable → parts → claims each part needs → tasks |
| Progress is completeness | Parts done / parts total per deliverable, not claim count |
| Exploration is capped and named | Only for named open questions or candidate parts |
| A deliverable names its readers | Each deliverable records its intended users and a done condition |

## 3. Open commons and governance

| Principle | What it means | Where it shows in v0 |
|---|---|---|
| **Generic, domain-free core** | The core knows nothing about any subject; a Quest is configuration | `bun run check:deps` fails on a domain term in a core layer or a core import of a Quest |
| **Community-proposed Quests, public charters** | Anyone may propose a Quest; it is listed only with a public charter that meets the [Quest Charter contract](#5-quest-charter-contract) | Charter, deliverables and rules are stored per Quest and versioned (`rulesVersion`) |
| **Open, verifiable commons** | Verified claims ship as signed, content-addressed bundles anyone can mirror, fork and check without trusting one operator or having the engine installed | `bun run verify:bundle <folder>` ([tools/verify-bundle.mjs](tools/verify-bundle.mjs)) |
| **Model-agnostic** | Any open or closed model may do the work; the model and version are recorded on every result | The engine itself makes no model calls; contributors run their own models under their own terms |
| **Open by design** | Charter, evidence, rules and decision log are public-readable | [docs/DECISIONS.md](docs/DECISIONS.md) |
| **Separate identities** | The engine's name stays apart from any Quest's name, so no Quest colours the commons | Engine = QuestWeave; Quests = `kyc`, `sd-budget`, … |

**Honest status:** v0 is run by one operator on one machine. It is *open* (code, formats, verifier); it is not yet *community-governed* or *decentralized* in operation. Say so until someone else runs a Quest.

## 4. Verification and trust

**Verification, not compute, is the bottleneck.** A swarm is only as large as its cheapest trustworthy check.

```mermaid
flowchart TD
    S[Pinned primary snapshot<br/>URL · retrieval date · SHA-256] --> K[Claim<br/>exact quote + byte offsets]
    K --> D{Deterministic checks<br/>snapshot hash · quote at offsets}
    D -- fail --> X[Rejected]
    D -- pass, class D --> OK[Verified]
    D -- pass, class S --> R[Blind review<br/>claim + excerpt + rubric only]
    R -- all accept --> OK
    R -- split --> HU[Human audit]
    R -- none accept --> X
    CAN[Seeded canaries<br/>known-bad claims] -. score reviewers .-> R
    HU --> OK
    OK --> B[Signed commons bundle]
```

| Rule | Detail |
|---|---|
| Every claim quotes a pinned primary snapshot | Snapshot id, exact quote and byte offsets; source text is never typed from memory |
| Trust comes from evidence | Deterministic checks, blind review, seeded canaries (known-bad claims) and human audits |
| **Never from peer agreement** | Agreement between nodes is not a trust signal; it rewards herding and lets a group vouch for itself |
| Reviewers never see worker notes | Review packets hold only the claim, a snapshot excerpt and the rubric |
| Judgment stays proposed until a human signs | Verdicts, legal status and assessments are not published as confirmed without a named signer |
| Corrections are new records | A correction supersedes the old claim; history is not rewritten |

## 5. Quest Charter contract

Every Quest plug-in (`src/causes/<name>`) must define:

| # | Must define | Requirement |
|---|---|---|
| 1 | **Goal** | A neutral question. A hypothesis is stated as something to test, never as a premise |
| 2 | **Deliverables and parts** | At least one deliverable, each with parts, intended users, a done condition and a priority |
| 3 | **Pinned sources and snapshot rules** | Each source pinned by URL, retrieval date and SHA-256, with a rights status (`public_domain`, `open_license`, `quote_only`) that decides what a bundle may ship |
| 4 | **Task types** | Each task type maps to the parts it feeds; each task template names at least one part |
| 5 | **Deterministic checkers** | Which code checks decide each task type, and which claims also need blind review (class D vs S) |
| 6 | **Non-bias and no-verdict rules** | No verdict, ranking or assessment anywhere; counter-evidence is sought; no per-person scores; judgment claims need a named signer |
| 7 | **Signer and corrections** | Who signs judgment claims, and how errors are reported and corrected |

## 6. Boundaries

| Boundary | Rule |
|---|---|
| No undisclosed agendas | Every Quest's goal, funding and rules are public in its charter; the engine takes no hidden side |
| No verdicts without a signer | Publish evidence and open questions until a named signer confirms |
| No per-person scores | Audit laws, programs and spending, not individuals |
| Contributors own their models | No pooled credentials; the hub never holds or relays a model key |
| Rights respected | Bundles ship source text only where rights allow it |
| Nothing public without approval | Publishing, posting and contacting people are owner decisions |

## 7. Open decisions

| Decision | Status |
|---|---|
| Code license: MIT vs Apache-2.0 | Open; no license file yet |
| Evidence content license | CC BY 4.0 proposed in [docs/SPEC.md](docs/SPEC.md) |
| Named outside reader and signer per Quest | Open |
| Whether raw `quote_only` source pages stay in the repo before it goes public | Open |
| Who may list a new Quest, and how | Open; see [onboarding in the roadmap](docs/ROADMAP.md#4-how-new-community-quests-onboard) |
