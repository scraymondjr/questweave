# QuestWeave v0: build spec (KYC privacy cause)

Export of the approved v0 spec Page, including the coverage correction and the merits-evidence addition of Dec 21, 2026. Diagrams are described in words. Labels: **Verified** = read from a real source; **Proposal** = design choice.

> Mission: just as open models are needed, open swarms are needed that direct open and closed models toward tangible outcomes that serve the public good.

v0 is a small generic engine on one machine: a cause plugs in a charter, one or more deliverables, task types and checkers. The first cause is US federal KYC and privacy. Its deliverables: a public rights report on how current KYC laws affect constitutional rights, any number of bill drafts that build on that report, and the evidence base itself, reusable by later researchers or swarms. The one question v0 answers: at the same budget and model, do shared findings + deliberate spread + boosting promising branches produce more verified claims the report chapter needs, per dollar, than plain parallel batch work?

## Architecture (proposal)

Flow: cause plug-in (charter + deliverables + task types + checkers) -> planner (works backward: deliverables -> parts -> needed claims -> tasks) -> queue + allocator (rejects tasks naming no part; spread + boost) -> time-limited leases (nodes pull) -> local nodes (any open or closed model) -> auto checker (citation, quote, fields; sandboxed) -> reviewer nodes (no worker notes; does the source support the claim?) -> human / lawyer (verdicts, report text, bill text) -> evidence base (a deliverable itself: claims, dead ends, open questions) -> rights report (chapters of findings) and bill drafts (0..n, each addresses named findings); evidence base -> export (JSONL + Markdown, open license). Feedback: report gaps feed the queue; nodes post to and read a shared board (findings + dead ends, status-labelled); the evidence base marks board items verified. Event + decision log is append-only and public-readable. The checker path never reads worker notes.

| Open by design | Public-readable |
|---|---|
| Charter | Goal, deliverables, rules, and who set them |
| Evidence base | Verified claims, dead ends and open questions, with sources |
| Acceptance rules | Checker, review and verdict rules, versioned |
| Decision log | Every accept, reject, verdict, allocation and rule change |
| Code | Open-source engine |

## Hard rule: deliverables (proposal)

| Rule | How the engine enforces it |
|---|---|
| No start without a deliverable | Charter names one or more deliverables; each has parts, a done condition, intended users and a priority |
| Every task feeds a part | Each task names at least one part; the queue rejects tasks with none |
| Plan backward | Deliverable -> parts -> claims each part needs -> research tasks |
| Shared evidence | A claim is verified once and can feed parts of several deliverables |
| Add later | A deliverable can be added without restarting the cause, and can depend on another |
| Capped exploration | Small budget (default 10%) only for named open questions or candidate parts |
| Allocation follows gaps | Parts blocking open deliverables get priority |
| Progress = completeness | Main view: parts done / parts total per deliverable, not claim count |

| KYC deliverable | Intended users | Parts | Done when |
|---|---|---|---|
| Public rights report + evidence file | Advocacy groups, litigators, lawmakers, journalists, the public | One chapter per rule or right; each chapter holds findings | Every finding has all required fields, counterargument and adverse precedent checked, verdict confirmed by a human |
| Bill drafts (any number) | Lawmakers, advocacy groups | Drawn mainly on merits evidence and less invasive alternatives; the report uses both case law and merits evidence. Clauses, each tracing to verified claims; list of report findings addressed | Every clause traces to verified claims and names the findings it addresses; human/lawyer approved |
| Evidence base | A later researcher or swarm that never used this engine | Claims, dead ends, open questions, sources, dependency links | Export readable without the engine; a fresh agent can trace sample claims to sources and pick up an open question |

Different bills may take different approaches to the same finding. Hypothesis to test, not a premise: "KYC laws violate constitutional rights." A finding may conclude there is no violation under current law.

## In v0 / later (proposal)

| In v0 | Later | Seam that keeps it possible |
|---|---|---|
| One machine, SQLite, local nodes the owner controls | Hosted hub, remote nodes | Nodes talk only through the small tool interface |
| Any model through one adapter; model + version on every result | Open vs closed model comparison | model, model_version fields on results |
| Trusted local nodes | Untrusted strangers, Sybil defence, identity | node_id on every lease/result; reputation table stub |
| Checker runs submitted text sandboxed | Stronger isolation | Checker interface takes only data |
| One cause; report chapter first, bills after | Many causes, federation | cause_id on every row |
| Date checked, stale flag, dependency links | Automatic watching for law or ruling changes | Stale flag + links already stored |
| Owner approves rules | Governance | Rules are versioned files; changes logged |

## KYC cause plug-in

Default jurisdiction: US federal.

| Task type | Weak-model job | Output |
|---|---|---|
| Map rule | Find a KYC rule and copy its exact text | Citation + verbatim quote + snapshot hash |
| Describe effect | State what the rule makes people or banks do | Effect statement citing the rule text |
| Extract holding | State what a case held, quoting it | Holding + quote + citation |
| Find non-case evidence | Find substantive evidence beyond case law, for or against the rule (see evidence types) | Claim labelled with its evidence type + quote + source |
| Build argument | Link the verified rule to a constitutional right | Argument with cited claims |
| Counterargument | Find the strongest opposing argument and adverse precedent | Counter-claim with sources |
| Find impact | Find a sourced real-world example of the rule's effect | Impact claim with source, or 'none found' (stating where looked) |
| Propose verdict | Apply the legal-status criteria (from case law) and the merits criteria (from all evidence) separately | Proposed legal status + reasons; proposed merits strength + reasons |
| Draft clause (after report) | Write one bill clause citing verified claims and findings | Clause + claim ids + finding ids |

| Finding field | Content |
|---|---|
| Rule and exact text | Citation + verbatim quote from pinned snapshot |
| What it makes people or banks do | Plain description tied to the text |
| Right affected | e.g. Fourth Amendment |
| Argument that it is violated | With sources |
| Strongest counterargument and adverse precedent | Required, with sources |
| Legal status today (case law) | Recognized by courts / contested / weak under current precedent / no violation under current law |
| Strength on the merits (argument and normative) | Strong / arguable / weak / unsupported: is the rule justified, and were the rulings rightly decided? Weighed on all evidence types, including the best evidence for KYC |
| Less invasive alternatives | Alternatives that meet the rule's stated aim with less intrusion, e.g. privacy-preserving identity checks, with evidence |
| Real-world impact | Documented, where a source exists |

| Evidence type (beyond case law) | Examples |
|---|---|
| Founding text and history | Constitutional text; founding-era history, e.g. general warrants and writs of assistance |
| Commentary | Legal scholarship; legislative history of the BSA and USA PATRIOT Act s.326 |
| Government reviews | Audits and reports (e.g. GAO, Treasury, Inspectors General, Congress) on effectiveness, cost and privacy |
| Empirical data | Whether KYC reduces money laundering and crime; compliance costs; data breaches of collected ID; exclusion from banking; chilling effects |
| Other countries | Approaches elsewhere, and evidence of their results |
| Alternatives | Less invasive options, including privacy-preserving identity checks |
| Case for KYC | The best evidence in favor of KYC, weighed alongside the rest |

Evidence types and how each is checked are KYC cause configuration; the engine core stays generic.

Legal status and merits strength are stored and shown separately. A finding may say "allowed today, but wrongly decided, because…": case law says what was decided, not whether it was right. The merits judgment is always labelled as an argument, never as settled law. Verdicts: reviewers propose, a human confirms, and only after the chapter's coverage bar is met. The report never states an argument as settled law; arguments are labelled as arguments.

## First chapter: bank ID rule and the Fourth Amendment

Experiment slice. Rule and statute text verified.

The chapter also gathers anything of substance beyond case law that adds weight to or against the argument, for the report and especially for bill drafts.

The cases below are **unranked starting leads from a brief search, not an assessment of the law**. They say nothing about what a verdict will be. The chapter's goal is systematic coverage of case law on KYC, bank ID and financial records and the Fourth Amendment.

| Lead (verified) | What it says | Why it is a starting lead |
|---|---|---|
| [31 U.S.C. 5318(l)](https://www.govinfo.gov/content/pkg/USCODE-2024-title31/html/USCODE-2024-title31-subtitleIV-chap53-subchapII-sec5318.htm) | Treasury must set minimum standards for verifying customer identity at account opening, keeping records of identity information, and checking terrorist lists. Amendment notes credit Pub. L. 107-56 §326(a) (USA PATRIOT Act) | Rule to test; confirms the s.326 link |
| [31 CFR 1020.220](https://www.ecfr.gov/current/title-31/section-1020.220) | Banks get name, date of birth, address and ID number before opening an account; verify identity; check government lists; give notice. Keep identifying information 5 years after account closure; document and verification records 5 years after made | Rule to test |
| [California Bankers Ass'n v. Shultz, 416 U.S. 21 (1974)](https://www.govinfo.gov/content/pkg/USREPORTS-416/pdf/USREPORTS-416-21.pdf) | BSA Title I recordkeeping did not violate Fourth Amendment rights of banks or depositors; records kept without required disclosure to government | Supreme Court, BSA recordkeeping |
| [United States v. Miller, 425 U.S. 435 (1976)](https://tile.loc.gov/storage-services/service/ll/usrep/usrep425/usrep425435/usrep425435.pdf) | No Fourth Amendment interest in bank records; information voluntarily conveyed to banks | Supreme Court, government access to bank records |
| [Skinner v. Railway Labor Executives' Ass'n, 489 U.S. 602 (1989)](https://tile.loc.gov/storage-services/service/ll/usrep/usrep489/usrep489602/usrep489602.pdf) | Fourth Amendment applies to testing mandated by federal rules; a railroad complying by compulsion of sovereign authority is an instrument or agent of the Government | Supreme Court, state action by private parties under government mandate (analogue, not banks) |
| [Carpenter v. United States, 585 U.S. 296 (2018)](https://www.supremecourt.gov/opinions/17pdf/16-402_h315.pdf) | Getting cell-site location records was a search; declines to extend Smith and Miller to them; still describes Miller as no privacy expectation in bank records | Supreme Court, limits on the third-party doctrine |
| [National Small Business United v. U.S. Dep't of the Treasury (11th Cir., Dec 16, 2025)](https://law.justia.com/cases/federal/appellate-courts/ca11/24-10736/24-10736-2025-12-16.html) | Corporate Transparency Act beneficial-ownership reporting does not facially violate the Fourth Amendment: uniform, limited, with privacy protections | Circuit court, compelled identity reporting (analogue) |
| [Right to Financial Privacy Act, 12 U.S.C. ch. 35](https://www.govinfo.gov/content/pkg/USCODE-2023-title12/html/USCODE-2023-title12-chap35.htm) | Governs government access to financial records, with exceptions | Context for the access question |

| Question in the chapter | To be answered by the full sweep |
|---|---|
| State action: are banks collecting ID under government mandate acting for the government? | Open; leads include Skinner and Shultz |
| Government access: can government get the kept records without a warrant? | Open; leads include Miller, Shultz, Carpenter; RFPA adds statutory limits |

| Coverage goal | Include |
|---|---|
| Courts | Supreme Court, circuit courts, district courts |
| Separate opinions | Dissents and concurrences |
| Later treatment | Cases that narrow, distinguish or criticize key cases |
| Disagreement | Circuit splits |
| Open ground | Arguments no court has decided |

| Coverage record | Contents |
|---|---|
| Searched | Sources and queries searched, with dates |
| Citation trails | Forward (who cites it) and backward (what it cites) trails followed from each lead |
| Screening | Each case screened in or out, with a reason |
| Gaps | Known gaps and unsearched areas |
| Not found | Always states where it was looked for |

The coverage record also covers the non-case-law evidence types: sources and queries searched per type, items screened in or out with a reason, gaps, and where "not found" was looked for. Proposed coverage bar before any verdict is proposed: every starting lead's forward and backward citation trail followed at least one hop; each of the Supreme Court, the federal circuits and district courts searched with a recorded query set; every screened case has a reason; known gaps listed. A human confirms the bar is met. Later candidate chapters, unresearched: First Amendment association, Fifth Amendment self-incrimination, due process.

## Source to claim to finding (proposal)

Official source (eCFR, U.S. Code, opinion) -> pinned snapshot (hash + date checked) -> task naming at least one part -> candidate claim (quote + citation + stance) -> auto checks (resolves? quote matches? fields?) -> independent review (supports the claim? no notes) -> verified claim in the evidence base -> report finding (rule, right, argument, counter, verdict) -> human confirms (verdict + finding text) -> rights report + evidence export. Bill drafts (later) build on findings; clauses trace to verified claims.

## Checker layers (proposal)

| Layer | Checks | Cannot verify |
|---|---|---|
| 1. Automatic, sandboxed | Citation resolves to pinned snapshot; quote matches source text after normalization; required fields present (all finding fields); evidence-type label present and known to the cause; near-duplicate detection | Whether the source supports the claim; legal meaning; method quality |
| 2. Independent reviewer nodes | Does the source support the claim? Correct stance (supports / adverse)? Checks by evidence type. Propose legal status and merits strength separately, from their criteria. Reviewers never see worker notes | Soundness of a legal conclusion; truth of a normative argument |
| 3. Human / lawyer | Confirms verdicts, report findings, bill text | Nothing is final without this for verdicts and bills |

| Claim label (evidence type) | Reviewer checks |
|---|---|
| Holding | Quote matches; the case holds what the claim says; later treatment noted |
| Historical fact | Source and quote support it; context not dropped |
| Empirical finding | Source and quote support it; method, sample, date and limits stated; conflicts with other data noted |
| Expert opinion | Attributed correctly; author's basis and credentials stated; opposing expert views noted |
| Normative argument | Premises sourced; best objection answered. Never marked "true" or "false" |


## Evidence base deliverable (proposal)

| Item | Spec |
|---|---|
| Each claim carries | Evidence type (holding / historical fact / empirical finding / expert opinion / normative argument), source link, exact quote, date checked, verification status, reviewer outcomes, model/version, links to counterarguments, version |
| Also included | Dead ends and open questions |
| Staleness | When a law or ruling changes, affected claims and dependent outputs are flagged stale (manual in v0) |
| Export | claims.jsonl, sources.jsonl, dead_ends.jsonl, open_questions.jsonl, links.jsonl, plus README.md and report.md; documented schema |
| Import | Another cause can load an export as its starting evidence |
| Content license | CC BY 4.0: share and adapt for any purpose, with attribution, license link, and note of changes; no extra restrictions |
| Third-party text | Quoted source text keeps its own rights status; U.S. federal law and court opinions are generally public domain, other sources are not assumed so |
| Not open-ended | Evidence must feed the report, a bill, or a named open question within the capped exploration budget |

## Data model and node tools (proposal)

| Table | Key fields |
|---|---|
| causes | id, charter, set_by, rules_version |
| deliverables | id, cause_id, kind (report / bill / evidence), intended_users, done_condition, priority, depends_on |
| parts | id, deliverable_id, name, status, is_exploration |
| part_claims | part_id, claim_id (many-to-many) |
| tasks | id, cause_id, type, branch, state, priority |
| task_parts | task_id, part_id (at least one per task) |
| leases | id, task_id, node_id, expires_at, heartbeat_at, state |
| results | id, lease_id, payload, model, model_version, tokens, cost, submitted_at |
| checks | id, result_id, layer, verdict, reason |
| claims | id, result_id, source_id, evidence_type (cause-defined), citation, quote, stance, status, date_checked, stale, version, dedupe_key |
| claim_links | from_claim, to_claim, kind (counterargument / depends_on / supersedes) |
| findings | id, part_id, rule_claim, effect, right, argument, counter, proposed_legal_status, confirmed_legal_status, proposed_merits, confirmed_merits, alternatives, impact |
| board_notes | id, branch, kind (finding / dead end / obstacle), text, status |
| sources | id, url, retrieved_at, hash, text, rights_status |
| events | seq, at, actor, op, object, before, after (append-only) |

| Tool | Node use |
|---|---|
| lease_next | Pull the next task; returns work packet (board excerpt only if sharing is on) |
| heartbeat | Keep lease alive; returns stop/continue |
| submit | Hand in result with model and version |
| post_note | Add finding, dead end or obstacle to the branch board |
| release | Give up a lease with a reason (dead end recorded) |
| review_next / review_submit | Reviewer nodes only; packet has no worker notes |

## Allocation rule (proposal)

Plain words: effort goes first by each deliverable's charter priority, then to parts still missing needed claims, with a bonus for claims that unblock more than one deliverable. Spread keeps every live branch a minimum share. Boost adds weight to branches with verified progress. Only verified results change weights. Ties break at random. In the experiment there is one deliverable chapter, so the deliverable split does not apply.

```text
on lease_request(node, arm):
  expire stale leases                      # nodes may vanish
  open_deliverables = deliverables not done, whose dependencies are done
  gaps = parts of open_deliverables still missing needed verified claims
  cands = open tasks feeding a gap (or a named open question in the capped exploration budget)
  weight(task) = deliverable priority
               + gap_weight(part)
               + bonus if its claim would unblock parts in more than one deliverable
  if arm has SPREAD: keep each branch (chapter section / finding) under a max share; reserve a min share per live branch
  if arm has BOOST:  weight += verified_progress_rate(branch)
  else:              ignore progress; round-robin over branches
  pick at random among top-k by weight     # avoids lockstep herding
  return lease(task, ttl) + work packet
work packet = task + part(s) + (board excerpt if arm has SHARE else none)
reviewer packet never includes board notes
```

| Arm | SHARE | SPREAD | BOOST |
|---|---|---|---|
| A. Batch | off | off (fixed round-robin) | off |
| B. Share | on | off | off |
| C. Share + spread | on | on | off |
| D. Full swarm | on | on | on |
| E. Single agent (optional) | n/a | n/a | n/a |

## Experiment (proposal)

| Item | Design |
|---|---|
| Slice | One report chapter: the bank customer identification rule (31 CFR 1020.220) and the Fourth Amendment |
| Main metric | Verified claims the chapter needs, per dollar (or per token at equal model) |
| Secondary | Chapter completeness (finding fields filled and confirmed); coverage of answer-key claims; false-accept rate; near-duplicate rate |
| Duplicate guard | Normalized citation + quote hash; near-duplicate similarity check; trivial claims (quote only, no proposition) excluded |
| Budget | Same token cap per run, same model and version, same node count |
| Runs | At least 5 seeded repeats per arm; compare medians and ranges |
| Success | Arm D beats arm A on the main metric in most repeats, with no worse false-accept rate |
| Stop / rethink | No arm beats batch beyond run-to-run spread; or gains come from duplicates; or human check disagrees with reviewers often |
| Slice fit | Workable: clear rule text. Weaker than a numeric task because relevance and verdicts need judgment |
| Non-case evidence | Not added to the v0 experiment slice; evidence types beyond case law and the merits judgment come with the full chapter |
| Corpus | The experiment may use a bounded corpus (a fixed set of sources and cases) so runs are comparable; the full chapter needs the full sweep |
| Answer key | Built independently of the swarm: a human or a separate process not run through the engine, using its own searches and citation trails, not just the starting leads |
| Discovery beyond the key | Also count relevant cases an arm finds that are not in the key, checked by a human |
| Noise warning | If reviewer noise hides effects, report it; a tiny numeric task (e.g. online bin-packing heuristics, as in FunSearch's bin_packing) can smoke-test the engine only, not replace the cause |

| Real outcome vs proxy | Measure |
|---|---|
| Real outcome | A public rights report chapter, plus reusable evidence base, judged by a human/lawyer |
| Experiment proxy | Verified claims the chapter needs, per dollar; says nothing by itself about legal quality |

Broad coverage likely needs CourtListener: its API needs an account token; bulk case law and citation-map files are published quarterly as public snapshots. Human checking: build an answer key for the chapter (about 25–50 claims across rule text, holdings, counterarguments and impact; estimate 4–8 hours), confirm verdicts for the chapter's findings (about 1–2 hours), then spot-check accepted claims per arm (about 2–4 hours). Estimates, not measured.

## References (verified from repos and docs)

| Reference | Borrow | Skip | License |
|---|---|---|---|
| [shrincs.review](https://github.com/shrincsnet/shrincs.review) | Leases with heartbeat/expiry, tiers, dead-end records, review leases get no notes, audit log | Review-specific kinds, PR workflow, strata | MIT |
| [BOINC](https://github.com/BOINC/boinc/wiki/JobReplication) | Redundant results accepted on quorum consensus | Volunteer client infrastructure | GPL/LGPL |
| [mkalkere/agent-coordinator](https://github.com/mkalkere/agent-coordinator) | Atomic task claim, expiring leases, SQLite WAL, plain HTTP | Worktrees, memory layers, dashboard | MIT |
| [Microsoft Agensh](https://github.com/microsoft/Agensh) | Workers claim sub-tasks and share findings without a central orchestrator; reports more agents beating one on ProgramBench | Gitea + Mattermost infrastructure | MIT |
| [FunSearch](https://github.com/google-deepmind/funsearch) | Islands as a diversity mechanism; weak islands reset | Evolutionary program search loop | Apache-2.0 |
| [desplega-ai/agent-swarm](https://github.com/desplega-ai/agent-swarm) | Any-harness workers, schema-validated outputs | Lead-agent orchestration, Docker stack | MIT |
| [alexngai/openhive](https://github.com/alexngai/openhive) | Little for v0; sync hub across swarms | Federation, hosting, console | MIT |

## Stack (proposal)

| Option | Why | Cost |
|---|---|---|
| Pick: TypeScript on Bun + SQLite, small HTTP/MCP server, static HTML progress page | One runtime, one file database, light on a laptop | Free |
| Runner-up: Python + SQLite (stdlib) + small HTTP server | Simple, familiar | Free |

Node providers: Anthropic consumer terms bar automated or scripted access except via an API key or where explicitly permitted, so subscription-based Claude nodes are not scripted. OpenCode terms bar bulk or multiple accounts to bypass limits and programmatic extraction of output; no explicit ban on scripted use of one's own key was found, so confirm before automated use.

## Milestones (proposal)

Each ends with a check; deliverable milestones end in a real artifact.

1. **M1 Core queue** — Causes, deliverables, parts, task-part links, leases in SQLite. Check: task naming no part rejected; expired lease returns to queue.
2. **M2 KYC plug-in + snapshots** — Charter with report, bills and evidence base; chapter; pinned rule, statute and case text. Check: charter without a deliverable refused.
3. **M3 Checker layers** — Auto checks sandboxed; reviewer queue without notes. Check: bad quote fails; reviewer packet has no notes.
4. **M4 Batch arm + metrics** — Event log, cost per verified needed claim, completeness view. Check: metrics reproducible from log.
5. **M5 Share, spread, boost** — Arm switches. Check: reviewer still blind; only verified results change weights.
6. **M6 Experiment** — All arms on the report chapter, repeated runs, answer key.
7. **M7 First finished chapter + evidence export** — Bank ID rule / Fourth Amendment chapter after the full sweep, with its coverage record, human-confirmed verdicts. Check: coverage bar met and a fresh agent given only the export traces sample claims to sources and picks up a listed open question.
8. **M8 Short bill from the chapter** — One short bill draft addressing the chapter's findings, clauses tracing to verified claims, lawyer-review ready; proves the full path, no extra arm.

## Decisions (defaults)

| Decision | Default |
|---|---|
| Jurisdiction | US federal |
| Deliverables | Rights report + evidence base first; bill drafts after the report |
| Report audience | Advocacy groups, litigators, lawmakers, journalists, the public |
| First chapter / experiment slice | Bank customer identification rule and the Fourth Amendment |
| Verdict criteria | Legal status: recognized by courts / contested / weak under current precedent / no violation under current law. Merits strength: strong / arguable / weak / unsupported (proposal) |
| Evidence content license | CC BY 4.0 |
| Node model for experiment | One cheap model via API |
| Repeats per arm | 5 |
| Exploration budget | 10% |
| Reviewers per claim | 2 independent, tiebreak third |
| Who confirms verdicts and reviews bills | Owner first; lawyer later |
| Stack | Bun + SQLite |
| Single-agent arm | Include if cheap |
| Code license | Apache-2.0 |
