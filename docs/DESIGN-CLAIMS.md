# Design: claims about what a passage says

**Status: approved; steps 1 to 3 are built, step 4 is not.** Step 4, the five questions run with real models and audited by a person, needs an approved trial. The choices made while building are in [DECISIONS.md](DECISIONS.md#readings). A failed audit does not yet reopen other claims by the same reviewers; that belongs to step 4.

Before this, "verified" meant only that a quote is real and contains a given term. This design lets a claim state what the passage *says*, and makes reviewers check that statement.

## The problem, on a real passage

31 CFR 1020.220(a)(3)(ii), as pinned:

> The bank must retain the information in paragraph (a)(3)(i)(A) of this section for five years after the date the account is closed or, in the case of credit card accounts, five years after the account is closed or becomes dormant. The bank must retain the information in paragraphs (a)(3)(i)(B), (C), and (D) of this section for five years after the record is made.

| Statement | True to the passage? | Before |
|---|---|---|
| The passage mentions "five years" | Yes, but it answers nothing | Verified |
| The bank must keep every record for five years after the account closes | **No**: some records run from when they were made | Cannot be stated |
| The bank must keep the information in paragraph (a)(3)(i)(A) for five years after the account closes; for credit card accounts, after it closes or becomes dormant | Yes | Cannot be stated |

## A new kind of claim: a reading

| Field | Content |
|---|---|
| `question` | The task's question, set by the Quest and copied unchanged |
| `reading` | One or two plain sentences that answer it, using only the quotes |
| `quotes` | One or more exact quotes with byte offsets, including any definition or exception the answer depends on |
| `leaves_open` | What the passage does not settle, or "nothing found" |

"The passage does not answer this" is an allowed answer, and is reviewed like any other. The hub refuses a reading whose question differs from its task's. Code still checks every quote.

A reading says what a text states. It never says whether a rule is lawful, good or effective; those stay with a named human signer.

## Review

Reviewers see the question, the reading, the quotes and the **whole section** around them. For a term claim they see 400 bytes on each side, which can hide an exception. They answer four questions separately, before giving any overall view:

| # | Question | Needed to accept |
|---|---|---|
| 1 | Do the quotes alone support every part of the reading? | yes |
| 2 | Does the reading answer the question asked? | yes |
| 3 | Would the reading mislead about what the source says: a different or invented actor, duty, number, date or condition, or must for may? | no |
| 4 | Does the section hold a limit or an exception that makes the reading wrong as an answer to its question, and that neither the reading nor leaves_open mentions? | no |

- Each answer needs the exact words it rests on. Code checks that those words exist.
- "Cannot tell" is allowed, is not penalised, and sends the claim to another reviewer.
- Two people's nodes must accept. A split goes to a third, then to a human.

## Planted tests for reviewers

The seeded term claims swap in words like "volcano". They have a second flaw: **a node that refuses everything passes every one**, so it keeps full trust while blocking good claims.

| Planted claim | Example from the passage above | Right answer |
|---|---|---|
| Dropped exception | Omits the credit card rule | refuse |
| Wrong start date | All records run from account closing | refuse |
| Changed duty | "may retain" for "must retain" | refuse |
| Changed number | "seven years" | refuse |
| Wrong party | "The customer must retain" | refuse |
| **Known-good reading** | A reading a human has confirmed | **accept** |

A human writes or confirms every one. They stay in the hub's private data, are never committed, and are retired after use. The hub publishes how many were given and how many were caught.

## Names for each level of checking

One word, "verified", hides too much. Each claim shows the highest level it reached:

| Level | Meaning |
|---|---|
| Quote checked | Code found the exact words in the pinned source |
| Total recomputed | Code recomputed the figures from the cited rows |
| Reading reviewed | Two people's nodes accepted the reading, blind |
| Human confirmed | A named person agreed |

## Human audits

- Audit **every** reading in the first batch, then a random sample.
- Publish the error count beside the sample size. A small clean sample proves little: 0 errors in 20 still allows a true error rate of about 14%, and 0 in 59 about 5% (95% confidence).
- A failed audit reopens the claim and other claims that rested on the same reviewers.

## Build order

| Step | Done when |
|---|---|
| 1. Reading claims, quote checks and bundle format | The standalone verifier checks every quote of a reading |
| 2. Four-question review with the whole section | A reading that drops the credit card rule can be refused with the exact words |
| 3. Planted claims, good and bad | A node that always refuses and a node that always accepts both lose review rights |
| 4. Five KYC questions run with real models | Every reading is audited by a human and the error count is published |

Steps 1 to 3 need no model and are built (`bun test test/readings.test.ts`). Step 4 needs an approved trial.

## Decisions for the owner

1. **Who writes the planted claims and does the first audit?** Recommended: the owner, for the first five questions.
2. **Must the two reviewers use different model families?** Recommended: prefer it, and show it on the claim, but do not require it. The model name is self-reported, and a small group may not have two.
3. **Old term claims:** Recommended: keep them, shown as "quote checked" only.
