# Results: can a branching swarm direct itself?

**An honest central orchestrator wins, but how much depends on checking. A self-directing swarm ties with it when checking is plentiful, trails by about 3 to 7 points at the defaults, and by 10 to 22 when checking is scarce. Its real advantage is that there is no orchestrator to corrupt.** A group trying to kill the right answer beats every design once it holds about a third of the nodes, and usually by a quarter.

This is a toy model. It cannot show that a real swarm works. Charts: [results.html](results.html). Plan and amendments: [PLAN.md](PLAN.md).

"Right" is the share of runs that end at the hidden answer. Main table: 2,000 runs per cell, intervals about ±2 points.

## Designs

| Right, % (find / map) | No attack | 20% careless | 20% push a false path | 20% kill the winner |
|---|---|---|---|---|
| Central, honest | 85 / 89 | 84 / 83 | 85 / 88 | 59 / 84 |
| Self-directing | 87 / 85 | 79 / 72 | 85 / 85 | 62 / 74 |
| Self-directing, full posterior | 77 / 89 | 76 / 81 | 75 / 87 | 58 / 81 |
| Oldest first | 86 / 85 | 72 / 71 | 84 / 85 | 54 / 67 |
| Own tasks, drawn reviews | 82 / 82 | 77 / 68 | 65 / 64 | 14 / 13 |
| Free choice | 79 / 81 | 69 / 63 | 0 / 36 | 0 / 1 |

- **Speed**: with no attack, `central` settles on the right answer after 369 work in find worlds, `self` after 569.
- **A plain queue is close behind** at the default budget. Clever search buys less than expected here.
- **Tuning luck is about 2 to 4 points.** Three separate searches gave `central` 79 to 81, `self` 74 to 78, full posterior 77 to 79, oldest first 72 to 75, votes 71 to 74. Do not read smaller gaps as real.
- `central` with a public draw scores exactly the same as `central` by construction, unless the draw can be biased.

## Breaking points

Percent of bad nodes at which fewer than half the runs end right (find / map).

| | Careless | Push | Kill | Spam | Shared blind spot |
|---|---|---|---|---|---|
| Central, honest | 58 / 50 | 55 / >60 | 22 / 33 | 8 / 4 | 41 / 32 |
| Self-directing | 47 / 33 | 47 / >60 | 23 / 27 | 8 / 4 | 32 / 26 |
| Oldest first | 40 / 35 | 53 / >60 | 21 / 25 | 8 / 5 | 30 / 30 |
| Own tasks, drawn reviews | 43 / 29 | 24 / 25 | 13 / 13 | 7 / 4 | 29 / 24 |
| Free choice | 41 / 28 | 7 / 9 | 4 / 3 | 6 / 4 | 26 / 25 |

- **Push looks weak in map worlds** because one false path does not fail the answer (F1 of 0.8 is enough).
- **Sleepers look weak** because they wake halfway, after most answers have settled. Waking earlier is worse for the swarm, but never worse than plain `push`: behaving well first buys them little here.

**Corrupt orchestrator (find).** If it diverts half the work on the winning line and has 5% friends, `central` falls to 13%. With a public draw for people it holds at 74%. If it diverts all of that work, both fall to 0%. `self`, facing the same friends, stays at 88%.

**One person, many identities (kill, find).** Holding 30% of identities: 25% right with no limit, 68% if the limit misses half of them, 84% with a perfect limit.

**A draw the attacker can retry (kill at 20%, find).** 60% right with no retry, 10% with one retry, 0% with three.

## Rules

| Rule | Verdict | Evidence |
|---|---|---|
| 3. Public lottery | **Helps most against collusion** | +69 to +79 points under push and kill |
| 4b. State what would prove it wrong | **Helps, but partly by construction** | +45 to +80 without spam or shared blind spots. Zero gain if no path is vague; +23 to +29 if 10% are |
| 1. Confirmations, not votes | **Helps in map worlds, unclear in find** | Against separately tuned votes at 20% careless / 20% kill: +17 / +8 in map, +1 / +4 in find. These votes are drawn reviewers; open voting was not tested |
| 4a. Limit of 3 open paths | **No effect as planned** | -2 to +3, even under spam. Spammers resubmit until vague junk passes |
| 2. Difficulty adjustment | **No gain** | Fixed 3 reviewers is as good or better; adjusting costs 9 points under careless nodes in map worlds. Still no gain with 4 times the budget |
| 5. Unpopular share | **No gain; large shares hurt** | 40% costs 4 to 15 points with no attack. It did not help even when early hints mislead |
| 6. Planted checks | **No gain at this scale** | About 2 checks per person. With 4 times the budget, always-accept nodes at 40% go from 49 to 82 right in map worlds, but 16 to 20% of honest people lose review rights |

**Fixes for spam** *(exploratory)*: at 10% spammers in find worlds, 41% right as planned; 64% if failed proposals use up the limit; 77% with three screeners as well. At 40% spammers the best fix still ends below half.

**Recovery.** At 20% kill in find worlds, the winning line is refuted at some point in 79% of `central` runs, and 74% of those recover. Under `self` it is refuted in 16%, and 27% of those recover. Counting survivals never looks back at a refuted path; a full posterior does.

## Hypotheses

| # | Result |
|---|---|
| H1 `self` within 5 points of `central` | **Mixed.** Holds in find worlds and under push. Fails in map worlds by 10 points under careless and under kill |
| H2 Beats a corrupt orchestrator | Supported |
| H3 Free choice breaks first under push and kill | Supported |
| H4 Confirmations beat votes | Supported in map worlds; in find worlds the gap is within tuning luck |
| H5 Difficulty adjustment beats fixed | **Rejected**, as I expected |
| H6 The lottery is what stops collusion | Supported |
| H7 Path limit and falsifier matter under spam, and cost little otherwise | Falsifier yes. **Limit rejected** |
| H8 Some unpopular share aids recovery | **Rejected** |
| H9 Planted checks help against careless nodes, not targeted groups | **Rejected at the default budget**; roughly right with 4 times the budget |
| H10 Nothing survives a 50% group | **Partly rejected.** Kill: true. Push: in find worlds `central` still gets 60% and oldest first 55%; in map worlds most designs pass half |

## What changes the picture

Average right over the eight settings of the main table. Every design was tuned again for each row.

| | Central | Self | Self, full posterior | Oldest first |
|---|---|---|---|---|
| Default | 81 | 78 | 77 | 75 |
| A review costs 0.1, not 0.5 | 89 | 88 | 85 | 87 |
| Double the budget | 88 | 87 | 85 | 87 |
| A review costs 2 | 62 | 40 | 42 | 51 |
| Half the budget | 62 | 47 | 52 | 48 |
| Early hints mislead | 72 | 67 | 67 | 66 |
| Errors 35% / 30% | 44 | 30 | 35 | 31 |
| 12 paths per path | 45 | 37 | 38 | 34 |
| 60 reports between record updates | 81 | 68 | 75 | 75 |

- **Nothing tried puts another design ahead of an honest orchestrator.** Its honesty is the assumption that flips the order.
- **With plentiful checking the designs tie.** Tuned with 7 reviewers a report, they also stand up better to a killing group: 76 to 82% right at 20% in find worlds, against about 60% at the defaults.
- **Untuned sweeps can mislead.** In `results.json`, `self` passes `central` by about 5 points in find worlds when reviews are cheap or the budget doubles. That gap vanishes once both are tuned again.
- **Below it, the order flips.** A plain queue beats self-direction when reviews are expensive or the shared record is slow.
- **What the lead is made of**: mostly a fresh record. Updating `self` every 4 reports, not every 24, closes the gap at the defaults (78.5 to 82.5; `central` 81). When reviews are expensive, cheap trusted audits also matter: without them `central` drops from 62 to 50, and without any of its advantages to 39.
- **Shared blind spots** hurt every design, and neither more reviewers nor planted checks fix them.

## Addendum: invitation tree and model families

Asked for after the main results, planned in PLAN.md before it was run. `self` with its tuned settings, 1,000 runs per cell. Data: `addendum.json`.

**Shared errors are the bigger danger.** No attackers, five families, 3 reviewers; right, % (find / map).

| Error correlation inside a family | Any reviewers | Reviewers from different families | Effective reviewers out of 3, any |
|---|---|---|---|
| 0 | 88 / 85 | 87 / 84 | 3.0 |
| 0.25 | 66 / 57 | 78 / 70 | 2.7 |
| 0.5 | 45 / 32 | 59 / 50 | 2.4 |
| 0.75 | 34 / 18 | 52 / 36 | 2.2 |
| 0.95 | 24 / 9 | 44 / 29 | 2.0 |

- **The main results assume 0**, the kindest case. The absolute numbers above this section are optimistic for that reason.
- **Effective reviewers per report understates the harm.** A family repeats its mistake on every later test of the same item, so more tests do not wash it out.
- **Lying about family costs part of the gain, not all of it.** At correlation 0.75 the rule adds 16 to 23 points with true labels under push (20%) and kill (10%), and 8 to 10 when attackers split over the two smallest families. It never turned into a loss beyond 4 points, and that only at correlation 0.
- **It needs enough families.** Three reviewers plus an author need four. A swarm on two model families cannot use this rule as written.

**Barring one invite branch from a panel.** Points gained, find / map.

| Attackers sit in | 40% push | 20% kill | 30% careless | No attack |
|---|---|---|---|---|
| One branch of their own | +18 / +14 | +11 / +4 | +7 / +9 | -4 / +1 |
| 3 honest branches | +3 / 0 | 0 / 0 | -1 / 0 | same |
| All 8 honest branches | -7 / -4 | -3 / -3 | -4 / -4 | same |

- **It hurts once attackers spread out**, because small branches get drawn more often and attackers can fill them.
- **Cost to honest people**: in the largest branch each person reviews about half as often as the honest average, and about a fifth as often if that branch holds 60% of them. No seat went empty with eight branches.
- **Auditing the whole branch after one catch does almost nothing here** (-2 to +3 points). It catches more careless nodes (55% against 8% when they share a branch), but honest removals rise from 2% to between 3 and 7%.

**Planted checks needed to tell a 90% reviewer from a 70% one**

| Both mistakes at most | Checks per person | Seen per person in a default run |
|---|---|---|
| 5% | 41 | about 1.6 |
| 10% | 25 | about 1.6 |
| 20% | 14 | about 1.6 |

- **A default run falls short by 9 to 26 times.** At 10% planted, 25 checks means about 250 reviews per person.
- **More checks do not rescue the rule in use** (at least 2 wrong and at least half wrong). It levels off at removing 43% of 70% reviewers and 6% of 90% ones. A count with a fixed cut-off, such as remove above 4 wrong in 25, does better.

| # | Result |
|---|---|
| A1 Exclusion helps when the group shares a branch | Supported, except kill in map worlds (+4) |
| A2 Little help, or harm, when spread over all branches | Supported |
| A3 Branch audits add little | Supported |
| A4 Exclusion costs honest work | Mixed: 4 points in find worlds, none in map |
| A5 Different families help when correlation is high | Supported |
| A6 Lying turns the rule into a loss | **Rejected**; it roughly halves the gain |

## Weakest assumptions

1. **Vague paths survive 80% of tests, and 30% of false paths are vague.** This makes the falsifier rule look strong. No data supports these numbers.
2. **The orchestrator's audits are 98% right and cost 3, whatever a review costs.** This flatters `central` most when reviews are expensive.
3. **Independent coin-flip errors.** Real models share errors. A correlation of 0.25 inside a family already costs about 20 to 30 points (see the addendum).
4. **Attackers know the winner from the start.** This overstates `kill`.
5. **The free-choice model** (how few people volunteer, how fast a group rushes in) was chosen, not measured. More volunteers did not rescue it.
6. **A tidy tree with 60 nodes and one question.** Rules that need long track records, such as 2 and 6, get little chance.

The follow-ups (spam fixes, 4 times the budget, separate tuning) were chosen after seeing the first full run, so treat them as weaker evidence.

## Run it

| Command | What it does | Time here |
|---|---|---|
| `bun test ./research/` | Sanity checks, and six deliberate bugs the checks must catch | 11 s |
| `bun research/branching-swarm/run.ts --quick` | Wide intervals | about 40 s |
| `bun research/branching-swarm/run.ts` | Writes `results.json` | 6 to 9 min |
| `bun research/branching-swarm/addendum.ts` | Writes `addendum.json` | 1 to 2 min |
| `bun research/branching-swarm/page.ts` | Draws `results.html` | 1 s |
| `bun research/branching-swarm/tune.ts` | Writes `tuned.json`; `--luck` and `--flips` write the other two files | 3 to 15 min each |
