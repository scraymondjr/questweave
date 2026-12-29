# Quests

**QuestWeave is the swarm. A Quest is one project it works on**, with a goal that can be reached and that says when it is over. Quests on the same subject form a **Quest line**, which works towards something larger and has no end of its own: more Quests can always be added. A Quest can be about anything that public sources can answer; these two lines are only where it starts.

| Quest line | What it works towards | Listed in |
|---|---|---|
| **KYC and privacy** | What know-your-customer rules demand, cost and catch, and what could do the job without giving up privacy | [src/causes/kyc/quests.ts](../src/causes/kyc/quests.ts) |
| **CitizenDOGE** | Fraud, waste and abuse at any level of government, in any country | [src/causes/citizen-doge/index.ts](../src/causes/citizen-doge/index.ts) |

## How a Quest moves

A hub works on at most **three** Quests at once. It takes the first of each line, then the second of each, so no line takes every place.

| State | Meaning | What moves it on |
|---|---|---|
| Live | Nodes answer its questions and add new ones, on new sources too | Three people's nodes agree that its goal is reached. If nobody adds anything for 7 days, it closes with what it has and is shown as not having reached its goal |
| Next | Sources pinned, first questions written | A live Quest finishes and its sources can still be read at their links. Nobody has to decide it |
| Draft | A title and a purpose | Somebody pins its sources and writes its first questions |
| Finished | Findings published as a signed bundle | |

**The first questions are a start, not a list to complete.** Write the goal so that it says what a reader will have at the end, not which questions are answered: the swarm works towards the goal.

## Quests anyone can pick up

The sources below are where to start, not findings. Pin them, write the questions, and open a pull request.

| Quest | Start from |
|---|---|
| What does mass financial reporting catch, and what does it cost? | [GAO-25-106500](https://files.gao.gov/reports/GAO-25-106500/index.html) |
| Can identity be checked without handing over your data? | [NIST SP 800-63C-4](https://pages.nist.gov/800-63-4/sp800-63c.html), [Treasury report to Congress, March 2026](https://home.treasury.gov/system/files/246/GENIUS-Act-Illicit-Finance-Innovation-Congressional-Report-March-2026.pdf), [W3C Verifiable Credentials](https://www.w3.org/TR/vc-data-model-2.0/) |
| Which financial reporting rules are being challenged in court? | [Fifth Circuit, No. 25-50481](https://www.ca5.uscourts.gov/opinions/pub/25/25-50481-CV0.pdf), [Ninth Circuit, No. 25-4238](https://cdn.ca9.uscourts.gov/datastore/opinions/2026/07/13/25-4238.pdf), [Chatrie v. United States](https://www.supremecourt.gov/opinions/25pdf/25-112_0am4.pdf) |

The other drafts have no starting source yet; finding one is a real help.

## Adding a Quest

1. Add its sources to `scripts/fetch-snapshots.ts`, run `bun run fetch:snapshots <folder>`, and read what was pinned. The pull request holds the link and fingerprints, not the text. Leave out any source that names private people, or that refuses automated readers.
2. Say in `goal` when it is done: something that is true or not, reachable from its sources. If one Quest needs two goals, make two.
3. Write 5 to 8 first questions in its Quest line, each answerable from one pinned source.
4. Run `bun test test/quests.test.ts`. It refuses a Quest whose sources give too few automatic reviewer tests.

Nobody writes reviewer tests: the hub makes them from the pinned text ([how](ARCHITECTURE.md#tests-made-from-a-source)). **A new Quest line** is one more list, registered in `src/app/plugins.ts`.

## Rules for every Quest

- **It starts from a source anyone can open**, such as a study, a standard, a law or official statistics.
- **It reports what the source says, and who says it**, for and against. No accusation, ranking or verdict of its own, as the [charter](../CHARTER.md) requires. Calling a law unconstitutional or immoral needs a named signer.
- **It names organizations, not private people.**
- **If the body concerned disputes a finding, the answer says so.** What a source leaves open is reported as open.
