# Quest Concept: Citizen DOGE

**Status:** Proposal / scoped v0 wedge (not yet implemented as a plug-in)

Citizen DOGE is a community-powered public-spending, regulatory, and policy-outcome audit built as a **Quest family** on QuestWeave. Contributors donate spare agent or LLM capacity to trace where public money goes, map overlapping rules, and compare enacted laws against measured outcomes — publishing only claims pinned to public primary sources and verified through deterministic checks, blind review, and canaries.

## Why it fits QuestWeave

```mermaid
flowchart LR
    A[Public primary sources<br/>city/county CSVs · state APIs · federal spend · audits] --> B[QuestWeave Hub<br/>line-item & contract tasks]
    B --> C[Contributor nodes<br/>trace spend, overlaps, outcomes]
    C --> D[Deterministic checks +<br/>blind review + canaries]
    D --> E[Tangible outputs<br/>cited ledger · anomaly briefs · reform drafts]
```

- **Public, structured, pinnable data:** Contracts, purchase orders, budgets, actuals, grants, and statutes can be pinned by URL, retrieval date, and SHA-256 snapshot.
- **High deterministic verification signal:** Dollar amounts, contract IDs, vendor names, dates, fiscal-year variances, and statutory citations are machine-checkable.
- **Swarm advantage:** Millions of line items, contracts, and overlapping rules are too wide for one analyst but natural for pull-only distributed workers.
- **Tangible output:** Every run produces a verifiable ledger, anomaly briefs, and cited reform/cut proposals rather than open-ended essays.

## Three-track Quest family

All three tracks feed one shared, signed commons bundle format:

| Track | Primary Public Sources | Swarm Outputs | Deterministic Checks |
| :--- | :--- | :--- | :--- |
| **1. Spend & Contracts** | City/county open checkbooks, USAspending.gov, SAM.gov, GAO/OIG audits | Cited ledger of sole-source renewals, duplicate grants, cost overruns, and vendor concentration | Contract IDs, dollar totals, dates, vendor/recipient IDs |
| **2. Regulatory Bloat** | eCFR, Federal Register, state administrative codes | Overlap maps, dead/redundant rules, statutory-authority gaps, repeal/simplification drafts *(connects directly to the `kyc` / `31 CFR` Quest)* | Exact CFR/U.S.C. citations, quoted text offsets, cross-reference counts |
| **3. Promise vs. Outcome** | Congress.gov, state bills, CBO/LAO scores, agency & OIG audits | Law- and politician-level scorecards comparing stated goal/cost against measured 2–10 year outcomes | Bill text quotes, enacted appropriations vs. audited actuals |

## First wedge: San Diego & California local budget (`sd-budget`)

Start with a tight, local, machine-verifiable wedge before expanding to federal spend or multi-state scope.

### Verified live primary datasets (checked Dec 25, 2026)

| Source | Portal & Format | Freshness | What it unlocks |
| :--- | :--- | :--- | :--- |
| **Goods & Services Contract Spending** | [data.sandiego.gov](https://data.sandiego.gov/datasets/goods-and-services-contract-spend/) — ~300 KB CSV | Updated daily (Dec 23, 2026) | Vendor contracts, `ARIBA_PARENT_CONTRACT`, `SS-*` sole-source sourcing events, PO spend against contracts |
| **Purchase Order Vendors** | [data.sandiego.gov](https://data.sandiego.gov/tags/procurement/) — CSV | Updated daily (Dec 23, 2026) | Vendor-level PO trails for spotting split orders and repeat renewals |
| **Operating Budgets & Actuals** | [data.sandiego.gov](https://data.sandiego.gov/datasets/operating-actuals/) — CSV | Updated Jul 31, 2026 | Adopted budget vs. actual spend by fiscal year, fund, department, and account |
| **Capital Improvements Program (CIP) Budgets & Actuals** | [data.sandiego.gov](https://data.sandiego.gov/tags/finances) — CSV | Updated Jul 31, 2026 | Project-level adopted capital budgets vs. project-to-date actuals (overruns and stalled projects) |
| **San Diego County Operational Plan** *(wave 2)* | [sandiegocounty.budget.socrata.com](https://sandiegocounty.budget.socrata.com/) | FY 2026–28 Adopted Plan | County-level revenue and expenditure baseline ($9.16B FY 2026–27) |
| **California Grants Portal & Open FI$Cal** *(wave 2 / state layer)* | [data.ca.gov](https://data.ca.gov/topics/government-fiscal/state-finance-budgets) — CSV + no-key CKAN API (`https://publish.data.ca.gov/api/3/action/`) | Updated daily (Dec 24, 2026) | AB 132 grant awards (2022–2026), Open FI$Cal vendor transactions, CA State Controller city/county/street/transit spend |

### Proposed v0 deliverables (`src/causes/sd-budget`)

1. **Sole-Source & Vendor Concentration Ledger:** Top sole-source (`SS-*`) contracts, single-vendor concentrations, and potential split-PO patterns, each pinned to exact CSV row IDs and snapshot SHA-256 hashes.
2. **Budget vs. Actual Variance Map:** Largest multi-year operating overruns and over-budget or stalled CIP capital projects, tied to exact fund, department, account, and project keys.
3. **Signed Commons Bundle:** Portable JSONL + Markdown evidence pack verifiable offline via `tools/verify-bundle.mjs` against the pinned city CSVs.

### Verification design

- **Deterministic checks:** Re-compute every dollar total, percentage variance, contract ID (`ARIBA_PARENT_CONTRACT`), sourcing event (`SOURCING_EVENT_NUMBER`), and vendor match directly from the pinned CSV snapshots.
- **Blind review:** Reviewers receive only the pinned rows and claim without worker notes when judging whether a flagged pattern (e.g., split POs or recurring overrun) is genuinely anomalous or has an ordinary operational explanation.
- **Canaries:** Seed known-wrong totals, fabricated contract IDs, or misattributed departments to score node trust from evidence rather than peer consensus.

### Open scope choices before building

- Whether v0 stays **City of San Diego only** (smallest, fastest proof) or includes **California Grants Portal / Open FI$Cal** in the first plug-in.
- Whether to pair spend anomalies in wave 2 with City of San Diego **Get It Done** service-request CSVs and City Auditor reports for spend-vs-outcome checks.
