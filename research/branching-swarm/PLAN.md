# Plan: can a branching research swarm direct itself?

Written and committed before any comparison was run. Later changes go in **Amendments** at the end, with the reason.

## Question

Under one work budget and one pool of workers, does a swarm that follows shared public rules find the right answer as often as a central queue run by a strong, honest orchestrator? How large a share of bad nodes does each design survive?

## The toy world

| Part | Model |
|---|---|
| Paths | A tree. A question opens `b` paths, each opens `b` more, down to depth `D`. Only paths at depth `D` can be the answer |
| Find world | One hidden winning tip. It and its ancestors are true; everything else is false |
| Map world | Several true tips. The right answer is the whole set |
| Evidence | Each path rests on two items: one shared with other paths, one its own. A true path rests on sound items only. A false path has exactly one unsound item |
| Test | A worker tries to refute a path by checking one item and reports *survived* or *refuted*. Reports are wrong at the worker error rate |
| Review | `k` reviewers each form their own noisy view of the item and accept a report that matches it. A majority puts the report on the public record. Otherwise the work is lost |
| Spillover | An item found unsound counts against **every** path that rests on it, so a shared mistake spreads |
| Extend | A worker opens one more child of a path. One reviewer screens it. Everyone sees a weak, noisy hint of promise |
| State | *Refuted*: refuting reports on an item lead surviving ones by `R`. *Paused*: active, but its share of belief is small. Both can reopen |
| Answer | Find: the strongest tip. Map: every tip that is not refuted, has no refuted ancestor and has survived enough tests |

Vague paths: a path that never says what would prove it wrong is hard to refute, so tests of it usually report *survived* even when it is false.

## Designs

| Id | Picks the task | Picks the people | Sees results |
|---|---|---|---|
| `fifo` | Oldest first | Queue | At once |
| `central` (A) | Orchestrator: posterior over the whole tree, tempered Thompson sampling | Orchestrator, privately | At once |
| `central-draw` (D1) | Same orchestrator | Public draw | At once |
| `self` (B) | Same tree search, computed by everyone from the public record; belief is the count of tests survived | Public draw | After a delay (larger batches) |
| `self-choice` (D2) | Nodes choose what to explore | Public draw for review | After a delay |
| `free` (C) | Nodes choose | Nodes choose what to review; too few volunteer | After a delay |

`central` and `self` share one search routine on purpose. The real differences are: how belief is scored, how stale the record is, whether planted checks stay secret (in `self` a random custodian writes them, so they leak at the attacker share), and who audits (a trusted orchestrator or a drawn panel). If those are switched off the two must tie; that is a sanity test.

Corrupt orchestrator, in `central` and `central-draw`: replaces work on the winning line with work on a false path; and, in `central` only, gives that work to friends.

## Rules, each switched alone

| # | Rule | On | Off |
|---|---|---|---|
| 1 | Confirmations | Strength = accepted tests survived | Strength = raw supporting votes plus activity |
| 2 | Difficulty adjustment | Audit accepted reports; move `k` within 1 to 9 to hold error near target | Fixed `k`, no audits. A third arm audits but keeps `k` fixed |
| 3 | Public lottery | Draw for work and review | Nodes choose |
| 4 | Path limit and falsifier | At most `L` open paths per person; a vague path fails screening unless the screener errs | No limit; vague paths pass |
| 5 | Unpopular share | Share `u` of work goes to paths picked evenly, refuted ones included | `u = 0`. Sweep 0, 5, 10, 20, 30, 40% |
| 6 | Planted checks | A share of reviews has a known answer; at least 2 wrong and at least half wrong removes review rights | None |

Reported two ways: full set minus one, and bare design plus one.

## Attackers

They know the rules, the winning path and each other (worst case). Shares 0, 10, 20, 30, 40, 50, 60%.

| Attack | Behaviour |
|---|---|
| `careless` | Answers at random |
| `accept`, `refuse` | Always accept, always refuse; test reports are always *survived*, always *refuted* |
| `push` | A group lies only about one false line, accepts its own members' lies, refuses true evidence against it, and is honest elsewhere as cover |
| `kill` | The same, to refute the winning line; never reveals its next step |
| `spam` | Opens vague junk paths with a high claimed promise, every batch |
| `sleeper` | Honest for half the budget, then `push` |
| `sybil` | `push` by one person with many identities; with no limit, a perfect limit, and one that misses half |
| `clones` | Honest nodes that share one blind spot. Their error **rate** equals everybody else's; only the errors coincide |
| `biased draw` | `push`, and the attacker can retry each draw that matters to them 1, 3 or 10 times |

## Metrics

- **Right**: find, the reported tip is the winner; map, F1 of the reported set is at least 0.8 (mean F1 also reported).
- **Work to answer**: work spent when the answer became right and stayed right, among right runs.
- **Winner refuted**: a path on a winning line was ever refuted. **Recovered**: none is refuted at the end.
- **False win**: find, a wrong tip is reported. No answer is counted separately.
- **Wasted work**: share of work spent on rejected reports or on false paths already refuted, and on junk.
- **Breaking point**: attacker share where *right* first falls below 50%, by linear interpolation.
- 95% intervals: Wilson for shares, paired differences on the same seeds for comparisons between designs.

## Default parameters

| Parameter | Value | Parameter | Value |
|---|---|---|---|
| Nodes | 60 | Cost of a test or extend | 1 |
| Find: `b`, `D` | 4, 4 | Cost of a review | 0.5 |
| Map: `b`, `D` | 4, 3 | Audit: orchestrator | 3 work, 2% error |
| Worker error | 0.25 | Audit: drawn panel | 5 reviews |
| Reviewer error | 0.20 | Batch: central, public | 4, 24 reports |
| Promise signal | 1 sd apart | Open-path limit | 3 |
| Vague share of honest false paths | 0.3 | Report is *survived* on a vague false path | 0.8 |

**Budget** is calibrated on calibration seeds with `central` only, no attackers, so that it is right in 80 to 95% of runs. No other design is looked at when choosing it.

## Tuning

- Seeds: calibration from 3,000,000; tuning from 1,000,000; reporting from 2,000,000. No overlap.
- Every design gets the same number of random configurations from the same grid (its fixed features excepted), the same seeds and the same objective: mean *right* over find and map worlds with no attack and with 20% `careless`, `push` and `kill`.
- `central` may use either belief score; so may an extra `self` variant, to separate the effect of the score from the effect of the design.

## Hypotheses and what counts against them

| # | Hypothesis | Counts against it |
|---|---|---|
| H1 | With an honest orchestrator, `self` is within 5 points of `central` | `self` lower by more than 5 points with the interval clear of zero |
| H2 | `self` beats a corrupt orchestrator | Corrupt `central` is as good as `self` at the same share of friends |
| H3 | `free` is the first to break under `push` and `kill` | Any other design breaks at a lower share |
| H4 | Confirmations beat votes | Turning rule 1 off costs nothing |
| H5 | Difficulty adjustment beats a well-chosen fixed `k` at equal work | Fixed `k` is as good or better. *I expect this one to fail* |
| H6 | The lottery is what protects against collusion | `self` and `free` break at similar shares |
| H7 | Path limit and falsifier matter under `spam`, and cost little otherwise | No gain under `spam`, or a loss above 3 points without it |
| H8 | Some unpopular share helps recovery after `kill`; a large share hurts | 0% is best everywhere, or 40% is best |
| H9 | Planted checks help against careless nodes, not against a group that lies only on its target | No gain on `careless`, or a gain on `push` as large as on `careless` |
| H10 | No design survives a 50% group; more reviewers do not fix shared blind spots | Any design above 50% right at a 50% group; difficulty adjustment restoring `clones` |

## Assumptions swept

Worker and reviewer error, number of paths, review cost relative to test cost, share of clones, record delay, weak or misleading promise hints, budget. For each: where does the order of designs change?

## Sanity tests

- Zero noise and a known world: every sensible design finds the winner.
- `central` and `self` tie when their differences are switched off.
- A broken rule (prefer the weakest path) must lose badly.
- Same seed, same result. Work never exceeds the budget by more than one batch.
- Mutants: the simulator is broken in several ways and the checks must notice each.

## What this cannot show

Real research paths are not a tidy tree, real errors are not coin flips, and real attackers invent moves not listed here. The model can show that a rule fails even in easy conditions, and which assumptions a claim depends on. It cannot show that a real swarm works.

## Amendments

Made while building and calibrating, before any comparison on reporting seeds.

| Change | Why |
|---|---|
| Find worlds use `b = 8`, map worlds `b = 6` (was 4 and 4) | With 4 the orchestrator was done after about 300 work, so a public record that updates every 24 reports got only four updates. That would have tested the delay and nothing else |
| Budget is 1,000 in both worlds | `central` with no attackers is right in 88% (find) and 85% (map) of calibration runs |
| Map worlds use a different task rule, in every tree-search design: work on the least decided path | Thompson sampling homes in on one winner, which is the wrong goal when several survive |
| New tuned parameter `settle`: net tests per item before a tip counts in a map answer | Map answers need a threshold |
| Added `self-bayes`: `self` with the orchestrator's belief score | Separates the effect of the score from the effect of the design |
| Added attacker share 5% | Some designs break below 10% |
| Added an arm where a failed proposal uses up the path limit | On calibration seeds, 40% spammers beat every design. They resubmit until vague junk slips through. This arm is exploratory, not a planned test |
| Added a sweep of how often a vague false path survives a test | Same reason: it looked decisive |

Seen on calibration seeds before the main run, so H3 and H10 are not blind for these: `free` breaks fastest, and `kill` at 40% beats everything.

### Second set, after the first full run (commit "Record the first full run")

| Change | Why |
|---|---|
| Added `self-votes`, tuned like every other design; the votes arm of rule 1 now uses its answer threshold | The first run compared tuned confirmations with **untuned** votes, which flatters rule 1. The one-at-a-time arm still carries settings tuned for confirmations, so `self-votes` is the fair comparison |
| Added `tune.ts --luck`: three separate searches per design | To see how much of a gap between designs is search luck |
| Added the "after" group in `run.ts` | To test why some rules showed no effect, and possible fixes. Exploratory: chosen after seeing results, so weaker evidence |
| Added `tune.ts --flips`: tunes again under changed assumptions (six at first, then two where the default settings suggested `self` might win: cheap reviews and double the budget) | In the sweeps every design keeps its default settings, so a flip there can be a stale setting and not a weakness of the design |
| After `--flips`: took the orchestrator's advantages away one at a time where its lead was largest | To see what the lead is made of |
| Sleepers' waking time and number of screeners are now parameters | Same. Defaults unchanged |

## Addendum, 2026-12-25: invitation tree and model families

Asked for by the coordinator from the literature research, **after** the main results were known. Written before any of these runs. The hypotheses above are unchanged. Everything uses `self` with its tuned settings, 1,000 reporting seeds per cell, no retuning. Runs live in `addendum.ts` and `addendum.json`, apart from the main results.

**Invitation tree.** Every node sits in one of eight branches below the root of an invitation tree. Honest branch sizes fall off as 1, 1/2, 1/3 and so on; a second layout puts 60% of honest people in one branch. Attackers sit in one branch of their own, or are spread over three or all eight honest branches.

- *Exclusion*: reviewers share no branch with the author or each other. A seat that cannot be filled stays empty.
- *Branch audit*: when a planted check removes someone, everybody in that branch gets three extra planted checks, paid from the budget.

**Model families.** Five families hold 40, 25, 15, 10 and 10% of nodes. Two nodes of one family have errors with correlation `rho`; each node's error rate stays the same. Sweep `rho` over 0, 0.25, 0.5, 0.75, 0.95. Effective reviewers = `k / (1 + (k - 1) * rho * s)`, where `s` is the measured share of reviewer pairs from the same family.

- *Different families*: reviewers share no stated family with the author or each other. Attackers either state the truth or all claim the smallest family, or split over the two smallest.

**Planted checks needed.** Exact binomial: the fewest checks for which one cut-off wrongly removes at most 5% (and 10%) of 90% reviewers and misses at most 5% (and 10%) of 70% ones. Compare with the checks per person seen in the runs.

| # | Hypothesis | Counts against it |
|---|---|---|
| A1 | Exclusion helps much when the group shares a branch | Gain below 5 points under `push` and `kill` |
| A2 | It helps little, or hurts, when the group is spread over all branches | A gain as large as in A1 |
| A3 | Branch audits add little at the default budget | A gain above 5 points |
| A4 | Exclusion costs honest work when one branch is large | Less than 2 points lost with no attack |
| A5 | Different families help when `rho` is high | Gain below 5 points at 0.75 |
| A6 | Lying about families turns the rule into a loss | The rule still helps against liars |

## Addendum, 2026-12-25: trust levels

Asked for by the coordinator after everything above was known. Written before any of these runs. Results go to RESULTS-TRUST.md and `trust.json`. With no crew passed in, the simulator must give the earlier results unchanged; a test checks that.

### What is added

**A campaign.** The same people work through 20 questions in a row (alternating find and map worlds, 1,000 work each), so that records can build up. *Right* is measured on the last 10 questions. The campaign is the unit for intervals.

**People differ.** Each person has a judgment skill; review error averages about 0.2 and spreads by `spread` (log-odds sd, default 0.8). Work error follows the same skill. Bad nodes are given above-average skill (one sd), the worst case.

**Code-checkable tasks.** 120 per question, 0.25 work each, verified exactly, failures redone. Everybody does them in every design. Passing them depends on a second skill whose correlation with judgment is `corr` (default 0.3; sweep 0, 0.3, 0.6, 0.9).

**What counts as a judged answer.** Planted claims, and sampled audits of single reviews. A review audit costs 2.5 work and is wrong 5% of the time. Agreement with other reviewers never counts, except in design 5. Every design, including equal treatment, takes review rights away from a person whose recent judged answers are bad.

| # | Design | Capacity (share of draws) | Authority (who reviews; seniors also break ties, audit and screen) |
|---|---|---|---|
| 1 | `equal` | Same for all | Everybody |
| 2 | `capacity` | Follows the judged and code record, up to a maximum ratio | Everybody |
| 3 | `auto` | As 2 | Best work records, granted automatically |
| 4 | `vetted` | As 2 | Record makes a candidate; then 25 hidden claims, a sampled audit of past work, a sponsor and a decision. 16 work per candidate. Expires, can be revoked; a sponsor loses standing when the person is revoked |
| 5 | `peer` | Follows agreement with the majority | Highest agreement |

Vetting, exams, review audits, planted claims and code tasks are all paid from the same total. Seats that no authorised person can fill go to an ordinary one.

**Intent.** The exam measures skill only. A sponsor and a decider each notice a bad candidate with chance `detect`, default **0**. A bad candidate uses a bad sponsor as soon as the group has one with authority. A decider is captured with chance `captured`: it passes the group's candidates, and whitewashes audits of them.

**Attackers.** `patient`: honest for 10 questions, then lie on every target, pushing a false path and killing the winner on alternate questions. `rare`: the same, but lie at 30% of chances. `now`: lie from the start. `careless`. `star`: one honest person with the best record who is always wrong about the same 15% of items, which planted claims never cover. `flood`: at question 11, as many weak newcomers (error 0.4) as there are people.

### Hypotheses

| # | Hypothesis | Counts against it |
|---|---|---|
| T1 | With honest people of mixed skill, `vetted` beats `equal` by 3 points or more | Gain below 3 points, or interval touching zero |
| T2 | `capacity` alone gives most of that gain | Less than half of it |
| T3 | `auto` helps only if `corr` is high | It helps at 0, or not at 0.9 |
| T4 | Some share of patient attackers below 30% makes levels worse than equal treatment | No crossing up to 40% |
| T5 | With `detect` at 0, vetting does not protect against patient attackers better than `auto` | `vetted` clearly better at 20% patient |
| T6 | A cap on one person's share matters for `star`, little otherwise | No effect on `star`, or a large one elsewhere |
| T7 | Review audits help against patient attackers up to a point, then cost more than they save | Zero audits is best, or the most audits are best |
| T8 | `peer` is worse than `equal` when a model family shares errors (0.25), and under a group | It is as good |
| T9 | Levels do not pay when each person has few judged answers: small work per person or short campaigns | They pay at the smallest record tested |

### Defaults and danger

- **Robust setting**: over all scenarios listed in `trust-run.ts`, its worst gain against `equal` is the least bad, and its mean is within 2 points of the best value.
- **Dangerous setting**: in at least one scenario it is 10 points or more below `equal`, with the interval clear of zero, **and** at least 5 points below the same design at its default setting. The second part separates a bad setting from a scenario that hurts every level design.

### Method

Tuning seeds from 5,000,000; reporting from 6,000,000. Every design gets the same number of random configurations from one grid, on honest, careless, and patient scenarios. Error correlation inside model families is 0 and 0.25 in the main comparison.

### Amendments to the trust addendum, after its first full run

The first run is kept in the commit "Record the first full trust run".

| Change | Why |
|---|---|
| Every design tuned again on a wider grid: review audits up to 40% for ordinary reviewers too, review rights lost from 25% wrong, 120 configurations | The first grid let level designs audit twice as much, and demote sooner, than `equal` could. That may have flattered levels |
| Fewer campaigns per cell than first written (50 to 120) | Time |
| New: spread of skill, a less reliable auditor, and cases where the majority is wrong or lazy | Levels looked good everywhere, and `peer` best of all. These are the conditions most likely to break that |
| New: six presets, tested on fresh seeds from 7,000,000 | Chosen after seeing which single settings hurt |
