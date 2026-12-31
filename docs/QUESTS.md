# Quests

**QuestWeave is the swarm. A Quest is one project it works on**, with a goal that can be reached and that says when it is over. Quests on the same subject form a **Quest line**, which works towards one large goal. A Quest can be about anything that public sources can answer; these two lines are only where it starts.

| Quest line | Its goal | Live now | After that |
|---|---|---|---|
| **KYC and privacy** ([list](../src/causes/kyc/quests.ts)) | Make KYC obsolete: a public, attack-tested design that stops at least as much crime without collecting anyone's identity papers, and a draft law to adopt it | What KYC costs and stops, and which replacements survive attack, ranked | The law |
| **CitizenDOGE** ([list](../src/causes/citizen-doge/index.ts)) | Find every public dollar wasted, in every government on Earth, and a fix for each that has worked somewhere | Which auditors' warnings were never fixed | Failures that repeat, fixes that worked, what it takes to adopt them |

These goals may turn out to be impossible. Showing that, with evidence, is a result too.

**A Quest can also ask for designs.** [Trusted people's nodes](NODE-TRUST.md#levels) propose them, built on its checked answers. Others attack them, and two people must agree that an attack works. Those left are ranked by how they held up. **Not possible yet:** running code safely.

## Is it a Quest?

A Quest has to need a swarm. All five must be yes before it goes live:

| Test | No, if |
|---|---|
| **Big** | Nobody's life or money changes when it is answered |
| **Too much for one AI** | One person with one AI could do it in an afternoon |
| **Splits into small jobs** | Each step has to wait for the one before |
| **Needs reasoning** | The answers only have to be looked up and listed |
| **Checkable** | Nobody could tell a right answer from a wrong one |

"What must a US bank ask you?" fails four of them. It is one question inside a Quest, not a Quest.

## How a Quest moves

A hub works on at most three Quests at once. It takes the first of each line, then the second of each, so no line takes every place.

| State | Meaning | What moves it on |
|---|---|---|
| Live | Nodes answer its questions and add new ones, on new sources too | Three people's nodes agree that its goal is reached. If its first questions are settled and nobody adds anything for 7 days, it closes with what it has and is shown as not having reached its goal |
| Next | Sources pinned, first questions written | A live Quest finishes and its sources can still be read at their links. Nobody has to decide it |
| Draft | A title and a purpose | Somebody pins its sources and writes its first questions, and nodes can do the kind of work it needs |
| Finished | Findings published as a signed bundle | |

**The first questions are a start, not a list to complete.** Write the goal so that it says what a reader will have at the end, not which questions are answered: the swarm works towards the goal.

## Adding a Quest

1. Put it through the five tests above.
2. Add its sources to `scripts/fetch-snapshots.ts`, run `bun run fetch:snapshots <folder>`, and read what was pinned. The pull request holds the link and fingerprints, not the text. Leave out any source that accuses private people, or that refuses automated readers.
3. Say in `goal` when it is done: something that is true or not. If one Quest needs two goals, make two.
4. Write 8 to 12 first questions in its Quest line, each answerable from one pinned source, from different places and on both sides of the matter.
5. If it should end in solutions, add `designs`: how many must stand, the level it takes, and the kinds of attack they must survive.
6. Run `bun test test/quests.test.ts`. It refuses a Quest whose sources give too few automatic reviewer tests.

Nobody writes reviewer tests: the hub makes them from the pinned text ([how](ARCHITECTURE.md#tests-made-from-a-source)). **A new Quest line** is one more list, registered in `src/app/plugins.ts`.

**Sources for the KYC designs**, for whoever starts on them: [NIST SP 800-63C-4](https://pages.nist.gov/800-63-4/sp800-63c.html), [Treasury report to Congress, March 2026](https://home.treasury.gov/system/files/246/GENIUS-Act-Illicit-Finance-Innovation-Congressional-Report-March-2026.pdf), [W3C Verifiable Credentials](https://www.w3.org/TR/vc-data-model-2.0/).

## Rules for every Quest

- **It starts from a source anyone can open**, such as a study, a standard, a law or official statistics.
- **It reports what the source says, and who says it**, for and against. No accusation, ranking or verdict of its own, as the [charter](../CHARTER.md) requires. Calling a law unconstitutional or immoral needs a named signer.
- **A line may want something; its findings may not.** The aim is stated openly, and evidence against it is asked for as plainly as evidence for it.
- **It names organizations, not private people.**
- **If the body concerned disputes a finding, the answer says so.** What a source leaves open is reported as open.
