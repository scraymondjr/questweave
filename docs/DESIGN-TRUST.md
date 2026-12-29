# Design: capacity, authority and the rules for both

**Status: first draft, 2026-12-25, kept as a research record. What was built since is in [ARCHITECTURE.md](ARCHITECTURE.md). The trust simulation has run (`trust.json`) but is not written up yet.** Numbers marked *guess* are starting points for the simulation in `research/branching-swarm/`, and are expected to change.

## The idea

A node that works well should be allowed to do more. But good work alone does not prove a node can be relied on: a patient attacker works hard too. So there are two dials.

| | **Capacity**: how much a node may do | **Authority**: what its word counts for |
|---|---|---|
| Examples | Tasks at once, open paths, waiting time | Reviewing, screening paths, breaking ties, auditing |
| Rises | Automatically, slowly, from checked results | Only after vetting, by a named person's decision |
| Falls | Automatically, at once | Pause or suspension on evidence, with an appeal; also expires |
| If we are wrong | Wasted work, mostly caught by checks | A bad result is accepted |

**The guiding idea still holds: nobody is trusted, work is checked.** Authority is permission to do a job. It never exempts a node from checks.

A good record makes a node a *candidate*. That is its main use: it shows cheaply who is worth the cost of vetting. At 25 test claims each, vetting 60 nodes takes 1,500; vetting the best six takes 150.

## Levels

| Level | Work | Checked by |
|---|---|---|
| **New** | Tasks code can settle: exact quotes, totals, links | Code, every time |
| **Reviewer** | Readings, reviews, attempts to refute | Other reviewers, planted claims, random audits |
| **Steward** | Screening new paths, tie-breaks, audits, witnessing the log | Random audits that never stop; every decision public |

Levels are held per skill. Being good at finding quotes does not show good judgment.

## How a node gains authority

```mermaid
flowchart LR
    W[Steady checked work] --> C[Candidate]
    C --> E[Exam<br/>hidden known answers +<br/>audit of past work]
    E --> S[Sponsor<br/>answers for them]
    S --> O[Objection window<br/>evidence, not votes]
    O --> D[Named person decides<br/>reason published]
    D --> G[Limited grant<br/>one skill, expires]
    G -. expires or evidence .-> C
```

- **The exam measures skill, not intent.** Nothing here proves good intent. The rest of the process makes cheating costly and limits the damage.
- **Who decides:** a named person at first. Later, perhaps a randomly drawn panel, with a limit on members from one sponsor. Not an open vote, which would let a group keep admitting its friends.

## One ruleset for now

**Decided 2026-12-25 by the owner: every Quest uses the same locked platform rules for now.** Letting Quests set their own is a later idea, kept below so that nothing built now rules it out. For that, the first version needs only two things: the rules live in one versioned place, and every result names the version it was checked under.

## Later: rules each Quest could set

Quests differ. A ledger that code can recheck needs little vetting; a contested legal reading needs a lot. So each Quest could carry a ruleset, with defaults from the platform. Until then, the Default column applies to all.

| Setting | Default | Allowed range, later |
|---|---|---|
| Tasks at once: new / reviewer / steward | 1 / 3 / 6 *guess* | 1 or more |
| Most of a Quest's reviews one person may do | 20% *guess* | Set by the simulation |
| Record needed to become a candidate | 30 checked tasks on 5 days *guess* | Any |
| Exam length and pass mark | 25 claims, at most 4 wrong | No shorter than the platform minimum |
| Sponsor | Required | Required or not |
| Objection window | 7 days *guess* | Any |
| Who decides | Quest owner | Named person or panel |
| A grant lasts | 90 days *guess* | Must expire |
| Reviews owed per finding | 2 after the first 3 *(as in shrincs.review)* | Any |
| Random audits: reviewer / steward | 10% / 10% *guess* | Above zero |
| Capacity cut after a failed check | Back to 1 | Any |

**Presets**, so an owner need not tune each one: *Code-checked* (light vetting), *Standard* and *High stakes* (longer exam, more audits, human sign-off).

### What stays fixed even then

Every Quest's results carry the QuestWeave name, so one careless Quest would hurt the credibility of all. These rules stay fixed unless the owner decides otherwise:

1. Work and review of one claim are done by different people.
2. Agreement with other nodes never raises capacity or authority.
3. Audits never reach zero, at any level.
4. Authority always expires, and suspension always has a public reason and an appeal.
5. Promotion, demotion and their reasons go on the public record.

An owner who needs to break one can still fork the software. The result should not carry the QuestWeave name. *There is no policy on using the name yet.*

### Changing the rules

- **Versioned and published:** the ruleset is part of the Quest's config, which is already hashed. Every result names the version it was checked under.
- **Not retroactive:** a change applies to new work. Otherwise an owner could rescue a rejected claim by loosening a rule.
- **Announced first**, with a delay, so nobody can slip in a looser rule just before a decision.
- **Shown to readers:** a bundle states its preset and every setting that is looser than the default.
- **Authority stays in its Quest.** Another Quest may count it as part of a record, never as a grant. Otherwise the loosest Quest would set the standard for all.

## What this does not fix

| Problem | Why |
|---|---|
| Shared mistakes | Two stewards on one model can be wrong together. Reviewers still need different model families |
| A corrupt coordinator | Its choices must still be recomputable by anyone |
| Capture of the stewards | A small group is worth infiltrating or bribing. **The main thing to test** |
| A corrupt or careless Quest owner | They choose the rules and the deciders. Published rules let readers judge, and forks let others leave |

## What would change this design

| If the simulation shows | Then |
|---|---|
| Levels do no better than treating everyone the same | Keep capacity limits, drop authority levels |
| Patient attackers gain more from levels than honest nodes do | Drop stewards; keep drawing everyone equally |
| Work records do not predict judgment | Remove the record step and sample candidates at random |
| A setting is dangerous over much of its range | Move it to the fixed rules |

## In the code today

Everyone may hold one task at a time (`maxActiveLeases: 1` in `src/app/engine.ts`), and the review score needed is one constant for all Quests (`MIN_REVIEW_TRUST` in `src/protocol/trust.ts`). A Quest's config already carries its reviewer count and how often planted claims appear, so a per-Quest ruleset could extend that later. **Build levels only after the simulation reports, and presets later still.**
