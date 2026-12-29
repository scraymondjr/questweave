# Design: a self-directing swarm that explores many paths

**Status: second draft, 2026-12-25, kept as a research record. What was built since is in [ARCHITECTURE.md](ARCHITECTURE.md).** Revised after a [simulation](../research/branching-swarm/RESULTS.md) and two literature reviews. The simulation is a toy: it can show that a rule fails, not that a real swarm works.

**Recommendation: keep a coordinator, but make every choice it makes checkable. Build stage 1 and stop there until it proves too weak.**

## What the evidence changed

| First draft said | Evidence | Now |
|---|---|---|
| Assign work by public draw | +69 to +79 points against colluding groups. One chance to redo the draw cut 60% right to 10% | **Keep; it must be impossible to redo** |
| Every path states what would prove it wrong | Large gain, but partly built into the model | **Keep**; measure on real questions |
| Strength comes from surviving attack, not votes | Better for "map what is true"; unclear for "find X" | Keep for maps |
| Reviewers adjust like mining difficulty | No gain over a fixed three | **Dropped** |
| A share of work for unpopular paths | No gain; 40% hurt | **Dropped.** Choosing partly at random stays |
| Limit open paths per person | No effect, because spammers resubmit | **Changed:** rejected proposals count towards the limit |
| Planted checks catch bad reviewers | About 25 checks per person are needed to tell a 90% reviewer from a 70% one with 10% mistakes each way; a default run gives about 1.6 | **Kept as a slow signal**, not as the main defence |
| Self-direction is the goal | Averaged over attacks, an honest coordinator was level or ahead under every assumption tried. Self-direction wins when the coordinator is corrupt | **Stage 1 first** |
| Shared blind spots are one threat among many | Correlation of 0.25 inside a model family cost 22 to 28 points with no attacker at all | **The main threat** |

## The idea

Work arrives from many nodes, and each checked result can be built on, as blocks build on blocks. The difference is what happens to forks. Bitcoin discards them. Research needs them: one result opens several paths, most are closed, and a closed path is a useful result.

The aim: **nodes that do not trust each other follow shared rules, and no node or group can poison the result.**

## What Bitcoin really gives us

Bitcoin does not make nodes agree on what is *true*. Every node checks each block against the rules by itself. Proof of work settles only which valid history counts, because the same coin must not be spent twice.

Research differs in two ways, one helpful and one not:

| | Bitcoin | Research swarm |
|---|---|---|
| Must everyone hold one identical state? | Yes, or coins are spent twice | **No.** Two nodes doing the same task wastes effort but breaks nothing |
| Can every node check every entry cheaply? | Yes | **Only some.** Quotes, sums, proofs and tests, yes. Judgment, no |

Two consequences drive this design:

1. **We probably do not need a blockchain.** We need a shared record of evidence that nobody can quietly change, and public rules anyone can apply to it.
2. **"Cannot be poisoned" is possible only for what code can check.** For judgment, the honest goal is that poison is expensive, visible, limited and reversible.

## Shared evidence, separate conclusions

All nodes share one record. Each reader applies rules to it and gets a conclusion. A Quest publishes default rules, but anyone can apply others, such as ignoring a reviewer they distrust, and see what changes.

So a group that captures the default rules cannot capture the evidence. Its opponents recompute from the same record, or fork the Quest and lose nothing.

Nodes must agree on only three things: who may take part, the public random number, and the cut-off point in the record that a draw is based on.

## Parts

```mermaid
flowchart TD
    R[1. Record<br/>signed entries, many copies] --> V[2. Validity<br/>any node checks with code]
    V --> S[3. State<br/>same record + same rules = same paths and ranks]
    S --> D[4. Draw<br/>public random number assigns work]
    D --> J[5. Judgment<br/>explore, review, try to refute]
    J --> R
    S --> P[6. Reading<br/>default conclusion, or your own rules]
```

### A path

| Field | Why |
|---|---|
| Parents | The results it builds on. A path may have several |
| Statement | What it claims, or what it will try |
| **What would prove it wrong** | Required before any work starts. No test, no path |
| Evidence | Checked claims it uses, shared with other paths |
| State | Active, refuted or paused; computed, never typed in |

- **Refuted** needs evidence that meets the path's own test, and review. A new entry can overturn it.
- **Paused** means its rank fell below what the swarm can afford. It is not a judgment on the path.
- **Won** applies only to "find X" questions with a check by code. "Map what is true" questions end with the set of paths that survived, and a named human signs any judgment.

### Strength comes from surviving attack

A path gains a confirmation when an assigned node seriously tries to refute it and fails. Votes and the volume of supporting work add nothing.

The weak point is "seriously". A lazy attacker reports failure at once. Planted flaws catch this only slowly, so each attempt must also show its work: what was checked, and what would have counted as a refutation.

### Reviewers must differ, not just be separate people

Two people running one model can make one mistake twice, and a repeated mistake is not washed out by more tests. Outside the simulation, [nine model judges gave about two votes' worth of information](https://arxiv.org/abs/2605.29800), and [more accurate models make similar errors even across companies](https://arxiv.org/abs/2506.07962).

- Each review names its model family. Reviewers of one claim come from different families where possible.
- With no attackers, this recovered 12 to 20 points in the simulation once errors were correlated. Under attack, lying about the family roughly halved the gain.
- It needs at least four families for three reviewers and an author, and it does not remove errors that families share. So **code checks and human audits stay the anchor.**

### The draw

Assignment = f(public random number, state of the record, person). Anyone can rerun it, so an operator cannot steer a friendly reviewer to a claim. Nobody chooses their own review. The random number must be fixed *after* the claims it covers, or people could shape claims to suit the draw. So the claim and the list of eligible reviewers are published first, and a *future* round of a public source such as [drand](https://docs.drand.love/docs/security-model/) picks among them. No redraws: if a reviewer does not answer, the next name in the same draw is used.

Paths are also chosen partly at random, weighted by rank. If every node took the top path, all would pile onto one.

### Poison can be withdrawn

Every entry names what it rests on. When a person is found to have cheated or a claim falls, everything built on it returns to unproven automatically, and only that. Some poison will get in, so this matters as much as keeping it out. *The simulation did not test it.* Links must be recorded when the work is done: in medicine, [removing retracted trials changed the significance of 16% of 3,902 published analyses](https://eprints.whiterose.ac.uk/id/eprint/226007/1/bmj-2024-082068.pdf).

## Threats

"Breaks at" is the share of bad nodes at which the self-directing design is right less than half the time (find / map), with independent errors. With shared errors it breaks sooner.

| Attack | Breaks at | Defence | What remains |
|---|---|---|---|
| **Honest nodes sharing a blind spot** | 32% / 26% | Different model families; code checks; human audits | **No voting scheme fixes this** |
| Killing the right path | 23% / 27% | Drawn reviewers; refutation needs evidence; refuted paths can reopen | **The strongest targeted attack** |
| Flooding with paths | 8% / 4% | Rejected proposals count towards the limit; three screeners | **Weakest point.** Best fix still fails at 40% |
| Colluding to push a false path | 47% / over 60% | Drawn reviewers; later challenges | A large enough group still wins judgment claims |
| Many identities | 30% of identities: right 25% of the time with no limit, 84% with a perfect one | Invitations | Needs a trusted gate; [Douceur](https://www.microsoft.com/en-us/research/wp-content/uploads/2002/01/IPTPS2002.pdf) shows why |
| Corrupt coordinator | Not a share: diverting all work from the right path always wins | Anyone can recompute draws **and task choices** | It can still stall, leave things out, or choose the questions |
| Rewriting history | Not simulated | Two or three outside witnesses sign checkpoints | Needs one honest witness |
| Bribery | Not simulated | Reviewers unknown until the result | Not solved |

**Invitation tree:** useful for accountability. Barring one branch from sharing a panel helped when attackers sat in one branch (+4 to +18), and hurt slightly when they spread out. Do not rely on it as a defence.

## How much to centralize

**Centralize what anyone can recheck. Spread out what needs judgment.**

| Stage | Coordinator does | Nobody needs to trust it for | Move on when |
|---|---|---|---|
| 0. Today | Everything except reviewing | Quotes, sums, signed reviews | — |
| **1. Checkable** | Same, but publishes each draw and the rule behind each task choice, so anyone can rerun both | Assignment and ranking | It proves too weak, or an outsider reproduces a run and wants independence |
| 2. Replaceable | One of several hubs over the same record | Availability and history | A Quest continues after its hub is switched off |
| 3. Self-directing | Nothing; nodes compute their own tasks | Everything except who counts as a person | Attack tests show it is no easier to poison than stage 2 |

A public draw for *people* alone is not enough. With a coordinator that diverted half the work, it held at 74% right against 13% without it; when all work was diverted, both fell to 0%. The task choice must be checkable too. *That checking would expose diversion is our inference; the simulation did not test it.*

Most of the self-directing design's deficit came from acting on a stale record: updating six times as often closed it at the default settings. So stage 3 needs a fast shared record more than clever rules.

## What QuestWeave has already

| Part | Today |
|---|---|
| Record | Hash-chained log per hub, signed claims and reviews |
| Validity | Quote and total checks, standalone verifier |
| Judgment | Blind review by separate people, tie-break, planted claims, suspension that reopens claims |
| Links between claims | Recorded, but nothing follows them when a claim falls |
| Paths, computed state, public draw, model family on reviews, witnesses | Not built |

## What we still do not know

| Question | Why it matters |
|---|---|
| How often do our reviewers make the same mistake? | The largest effect in the simulation, and unmeasured here |
| How often is a real path impossible to test, and does it survive anyway? | The falsifier rule's gain rests on invented numbers |
| Can a small group fake "serious" refutation attempts? | Confirmations are worthless if so |
| Does withdrawing everything built on a bad result work, and at what cost? | Not simulated |

## Which questions suit it

- **Good:** proofs, searches with a testable answer, many small independent facts.
- **With care:** mapping law or literature.
- **Poor:** value judgments, long step-by-step arguments, "is this promising?"

## Next steps, smallest first

1. **Measure shared mistakes.** Give reviewers from several model families the same claims with known answers, and count how often they are wrong together. This decides whether "two reviewers agree" means anything.
2. **Make the draw checkable.** Publish the claim and eligible reviewers, then use a future public random number. Test that an outsider can recompute it and that a steered draw is caught.
3. **Follow the links.** When a claim falls, return everything built on it to unproven.
4. **Only then try paths**, on one question with a definite answer, three to five paths, and a deliberate cheater.
