# QuestWeave decisions and spec interpretations

Naming: a **Quest** in user-facing text is a `cause` in the protocol and code; this record uses `cause`.

## M1 Core queue

### Data
- **cause_id is on every table**, including those whose field list in the spec omits it (parts, task_parts, leases, results, events), because the spec also says "cause_id on every row". Composite foreign keys make SQLite itself refuse cross-cause links. On `events` it is null when the refused request named no known cause.
- **Ids are integers** counted by SQLite, and times are integer milliseconds.
- **Deliverable kind, task type and branch are opaque strings.** The core never interprets them.
- **`results` has no tokens or cost yet.** Submitting does not need them; M4 (metrics) adds them.
- **Tasks have no instruction or input field**, because the spec's task table has none. A work packet is the task row plus its parts. M2 will probably need one.
- **A cause may exist without a deliverable.** Refusing such a charter is the M2 check.

### Leases
- **A lease is expired once now >= expires_at.** At exactly the deadline it is already lost.
- **Expiry is applied by the next operation, not by a timer.** Every node operation first expires all overdue leases, in the same transaction. `expireStale()` does the same on demand. Until something runs, an overdue row still reads `active`.
- **"Expired leases are reclaimed first"** means they are expired before a task is picked, as in the spec's allocation rule. Returned tasks get no special priority: the order is priority, then oldest task.
- **The clock is read after the write lock is won.** A submit that waited for the lock past its deadline is late.
- **The clock is wall time** (`Date.now`), shared by processes on one machine. If the system clock is set back, live leases last longer; an expired lease never revives.
- **A heartbeat sets the deadline to now + TTL.** There is one TTL per opened queue and no maximum total lease time.
- **A node may hold several leases**, and nothing limits how often a task is retried or stops a node re-leasing a task it released. Limits can come with allocation (M5).

### Results and refusals
- **An accepted result puts the task in state `submitted`, not done.** Only checked outcomes count, and checking is M3.
- **Node operations return refusals; create operations throw `QueueError`.** A refusal is an expected answer to a node, while a bad create is a caller mistake.
- **A submit without model, version or payload is refused, but the lease is kept** so the node can correct it. A release without a reason is treated the same way.
- **Every refused submit, heartbeat, release and task creation is logged.** Other invalid create calls only throw.
- **A refused result's payload is not kept**, only its reason, node, model and version.

### Event log
- **Every state change is logged, including heartbeats**, so lease history can be replayed from the log alone. The scripts do this as an independent check.
- **Append-only is enforced by triggers** against UPDATE, DELETE and INSERT OR REPLACE from any connection. They cannot stop someone with the file from dropping the table or triggers.

### Storage and tooling
- **WAL mode, BEGIN IMMEDIATE for every write, 5 s busy timeout.** After 5 s of waiting for the lock an operation throws `SQLITE_BUSY` and changes nothing. A partial unique index also forbids two active leases on one task.
- **No HTTP layer.** It was optional, and nothing in M1 needs it.
- **Dev dependencies are `typescript` and `@types/bun` only**, both needed by `bun run typecheck`. There are no runtime dependencies.
- **`package.json` has no name**, so the project name stays only in `src/name.ts`.

## Decentralized build

Built from [BRIEF-DECENTRALIZED.md](BRIEF-DECENTRALIZED.md). The result is described in [ARCHITECTURE.md](ARCHITECTURE.md). Where this section and the M1 section disagree, this one is newer.

### What changed in M1's own files
- **`src/queue.ts` is now a thin entry point** over `store/`, `charter/` and `queue/`. `new Queue(path, {ttlMs})` and every M1 method behave as before. `src/schema.ts` moved to `src/store/schema.ts`.
- **Events name objects by public uid**, e.g. `lease:<ULID>`, not by local integer (seam 3). Three M1 files were edited for that alone: `test/queue.test.ts` (three expectations gained the new fields: uids, spec, payload hash, attempt, hard deadline), `scripts/cluster.ts` (its independent log replay keys on task uid) and `scripts/accept-m1.ts` (one comparison). No M1 assertion was weakened or removed.
- **`scripts/mutants-m1.ts` points at the new files** and copies `snapshots/` and `tools/` into its throwaway tree, because the full test suite now needs them. Same 13 mutants.
- **Every hardening rule is off unless a policy is passed**, so M1's "a node may hold several leases" and "nothing limits retries" stay true for `new Queue(...)`. The hub passes a policy.
- **A database file written by M1 is refused** (it has tables but not `PRAGMA user_version` 2). There is no migration; nothing was ever deployed.

### Layers
- **`node/` and `app/` sit outside the L0–L8 table.** A worker imports the protocol only, as a stranger's client would. `app/` is the one place that may name a cause.
- **`api/` imports the store and evidence, and `checks/` imports the charter,** which the design table did not list. Both point downward. The hub needs the store for the nonce table and the log; checks read the cause's review policy.
- **The pure parts of checking live in the protocol layer** (normalizer, the two checkers, chain verifier, trust function, bundle verifier), so a worker and an outside verifier use the same code as the hub without importing hub layers.
- **"L4 must not read worker notes" is enforced by vocabulary**: the words `results`, `payload`, `note(s)`, `board` may not appear in `checks/` or `allocation/` code. Crude, but it cannot be got round by accident, and the tests separately prove no note reaches a packet.
- **"L8 does not write" means no database write.** Writing bundle files to a folder is its job.
- **The domain term list is deliberately broad** (it bans `law`, `court`, `bank`, `privacy`, `bill`, `warrant`, …) and so also bans some innocent words in core code and comments. That cost was accepted.

### Protocol
- **Canonical JSON follows RFC 8785 in what the engine uses**: sorted keys, no white space, ECMAScript number and string output. Numbers in engine objects are integers, so the RFC's float rules are met by `JSON.stringify`. Non-finite numbers and `undefined` are refused.
- **An object id hashes `{type, v, body}`**, and the signature covers the same bytes, so one object has one id whoever signs it.
- **ULIDs for things a hub creates; content ids for things anyone could re-derive.**
- **A claim's `snapshot` is the hash of the extracted text, not of the raw bytes**, because the quote offsets point into the text. The raw hash is kept on the source record.
- **Offsets are UTF-8 byte offsets**, half-open. Bytes are the same in every language; string indices are not.
- **The normalizer `text-v1`**: Unicode NFC, every run of white space becomes one space, trim. Both the quote and the snapshot slice are normalized before comparison. Nothing else is folded — not case, not quote marks, not dashes.
- **Replay protection is a nonce per signer plus a 60 s clock window.** Nonces are kept 2 minutes.
- **The exact signed text of each result is stored** (`results.signed`), since the signature covers the whole request, not only the payload.
- **Key files are plain JSON with mode 0600**, created outside the repo. No encryption at rest.

### Queue hardening
- **The retry cap counts lapses and releases alike.** At the cap the task becomes `parked` and is logged; nothing un-parks it yet.
- **"No immediate re-lease" is built as "never again"**: a node is not re-offered a task whose lease it lost or released. Simpler than a cool-off timer, and a task only one node can do will park rather than loop.
- **The hard deadline is grant time + `maxLeaseMs`**; a heartbeat sets the deadline to the earlier of now + TTL and that.
- **Hub defaults**: 3 attempts, one active lease per node, no re-lease.
- **Siblings share a `replica_group` string.** A node that ever held a lease in a group gets no other task of that group.

### Causes and evidence
- **Hub B runs the fixture cause** (a tomato-growing guide), not a second legal cause. It shows the core carries no domain knowledge and that claims import across unrelated causes.
- **A charter is also refused if a deliverable has no part or a template names no part.**
- **The KYC cause has two deliverables**: the evidence base (Rule Map rows, starting leads, open questions) and the rights report (chapter 1's parts). The bill is absent, not merely empty.
- **Only the five Rule Map rows have task templates.** The chapter's two questions are parts with no template: nothing in this build can produce an answer to them, by design.
- **The Rule Map tasks are class S with a mechanical rubric** (`terms-in-quote@1`: does the quoted passage contain the named terms). The proposition a worker submits is "the passage mentions X", never a reading of what the rule means. Scripted workers can do that honestly; anything more would need judgment this build must not fake.
- **Evidence labels are opaque strings to the core.** The cause lists the allowed ones; `rule_text` was added for quoting a rule or statute itself. The `legal_status` and `merits_strength` label sets are declared by the cause and used by nothing.
- **Rights status per source**: `public_domain` for U.S. government text (eCFR, U.S. Code, federal court opinions from official sites). Only `public_domain` and `open_license` text is shipped in a bundle. The four Supreme Court opinions were `quote_only` copies from Cornell LII at first; see "Official opinion copies".
- **HTML is reduced to text by `html-text-v1`** (drop script/style, line breaks in markup become spaces, block tags become line breaks, entities decoded) and the verifier re-runs it. **PDFs use `pdftotext -layout`**; the tool version is recorded and the verifier checks hashes only.
- **eCFR is fetched from its public renderer endpoint**, because the ordinary page returned an access-request page to a script. The attempt is in `gaps.json`. Justia and CourtListener returned 403 and were not pressed.
- **A source is pinned only if its text contains an identity marker** chosen per source (a citation or caption), so a block page cannot be pinned by mistake.
- **Re-proposing an identical claim is a duplicate, not a second claim.**

### Checking and trust
- **Review answers are `supported` / `not_supported`.** (`unsupported` is a KYC merits label, so it was avoided.)
- **All reviewers accept → verified; none → rejected; split → `disputed`** until a human audit.
- **A seeded claim is a real checked claim with one term swapped for a decoy** that its quote does not contain. It lives in its own table, never among claims.
- **A node's first review is always seeded; after that every Nth, and only while real reviews are waiting.** The hub expires stale leases before deciding, so a node cannot dodge by letting a lease lapse (a test found that hole).
- **Trust = (1 + good) / (2 + good + bad)**, a failed seeded claim counting 4. Below 0.4, no reviews. Work tasks are still offered: deterministic checks guard those.
- **Reviewers gain trust only from seeded claims and human audits**, never from matching each other.
- **Not built**: class E (agreement of independent workers), task dependencies, random top-k selection, and the "sample verified claims for audit" step. `admin audit` records a human decision when one is made.

### Hub and bundle
- **Enrolment is an optional allow-list file of key ids.** Without it any key may register. Sign-up flows are out of scope.
- **A validly signed result for a dead lease gets HTTP 200 with `accepted: false`**, as the queue has always answered; only envelope-level faults get 4xx.
- **Read endpoints are unsigned requests**; their replies are signed, except snapshot text and bundle files, which are raw bytes checked by hash.
- **The hub serves any pinned snapshot's text locally, whatever its rights status**, because a worker cannot check a quote without it. *Replaced 2026-12-28: see "Links instead of copies".*
- **The bundle carries a log checkpoint, not the log.** The log holds node activity that is not part of the commons.
- **Only `verified` claims are exported.** On import they become `imported`, keep their id, and record the origin hub; they do not count toward the importing hub's parts.
- **The importer must be told which hub key to expect.** A bundle that is perfectly self-consistent but signed by someone else is refused.
- **`tools/verify-bundle.mjs` duplicates about 150 lines of protocol code on purpose**, so it runs with the engine deleted.
- **A refused import is logged** (`bundle.refuse`) and stores nothing.

## First `sd-budget` slice

- **Totals are an optional `table` field on a claim plus one checker, `table_sum@1`**, not a new object type or bundle version. Claims without the field keep their ids. An older verifier meets an unknown field or checker and refuses.
- **The checker fixes the proposition's wording.** Otherwise a claim could carry a right total and say something else in the text people read.
- **Both bundle verifiers now require a receipt from every checker that applies to a claim.** Before, one passing receipt was enough, so an exporter could have left out the failing one.
- **A repeated key is refused, not summed or merged.** A total cited by key cannot show whether a repeated row was meant to count once or twice. The pinned table has none.
- **A claim must answer the table question its task asked.** A narrower filter gives a true total that would wrongly fill the part.
- **One part and one task per vendor.** A missing vendor shows as an open part, and the ledger refuses to print unless vendor rows plus rows left out equal every row with the prefix.
- **The prefix used is `SS`, not `SS-`.** The table writes it as `SS 4584`, `SS4584` and `SS-4192`; only 6 of 213 rows have the hyphen. The City's dictionary does not define it, so the Quest does not either.
- **Vendors that may be individuals are found by absence**: a name with no word marking an organization is left out and only counted. Such names are in no config, claim or ledger. They are still in the City's table, which the repository and the bundle carry whole.
- **The CSV files are `open_license`**: the dataset page links ODC PDDL as the license. The portal's Terms of Use also apply to users (no warranty; indemnity to the City).

## Official opinion copies

- **The four Supreme Court opinions now come from official sites.** The Cornell LII pages are gone from the tree but stay in git history, which was not rewritten.
- **The source with the best text was chosen for each case**, by comparing two official scans word by word, with the old LII text as referee. Counts are certain to possible misreads; punctuation was not counted.

| Case | Pinned from | Misreads | Quote from the text file? |
|---|---|---|---|
| Shultz | govinfo scan, 5.9 MB | 41 to 84 in about 24,900 words (Library of Congress: 159 or more) | No, only from the page images |
| Miller | Library of Congress scan, 0.7 MB | 4 to 15 in about 6,700 (govinfo: 12 to 23) | Yes, checked against the page image |
| Skinner | Library of Congress scan, 1.7 MB | 14 to 35 in about 18,700 (govinfo: 22 to 43) | Yes, checked against the page image |
| Carpenter | supremecourt.gov slip opinion, 0.5 MB | digital text, not a scan | Yes, but check wording against the final print |

- **Shultz is pinned but marked not safe to quote** in its title, so the warning travels into bundles. Its misreads include figures and ordinary words. Nothing in the engine blocks such a quote; a test only checks that no task template uses that source.
- **Carpenter is the slip opinion, not the final print.** The final print's text layer drops letters all through ("identifed"). The slip has its own page numbers, and a few words differ from 585 U.S. 296.
- **No text was corrected.** Misreads, hyphens at line ends, running headers and, in Carpenter, odd dash characters are kept as extracted.
- **Rights: `public_domain`, from 17 U.S.C. 105** as [govinfo states it](https://www.govinfo.gov/about/policies). The Library of Congress item records add "no known restrictions on use or reproduction". Its collection rights page answered with a bot check and was not read. No rights statement was found on the Supreme Court page that lists the U.S. Reports.
- **The files hold more than the opinions**: the syllabus, written by the Reporter of Decisions and "no part of the opinion of the Court", and lists of counsel. No private publisher's headnotes were found. A claim must not quote the syllabus as the Court's words.

## Swarm safety

Where this section and an earlier one disagree, this one is newer. Database schema 3 and `commons-bundle-v2`; older files are refused, as before.

### People and keys
- **Independence is decided by person.** The allow-list maps person to keys. The sibling rule, seeded claims, scores, pause and suspension all go by person; only the one-lease-at-a-time cap stays per key, so someone may run several machines.
- **A person id is `p-` and a number.** Ids are published, and a format that cannot hold a name is safer than a rule against names. The same form is required of whoever takes a decision about a person.
- **A key belongs to one person for good.** A list that moves a key is an error at start; otherwise a person's history could be shed by relisting.
- **No readable allow-list, no hub.** Open registration needs `--dev-open-registration`, counts each key as its own person and warns in the start-up output, the hub's description and any bundle check. Naming both options is refused.
- **Enrolment is asked on every request**, not only at registration, so taking a key off the list works after a restart.

### Review rights and the way back
- **Work and review are scored apart.** Before, three correct quotes lifted a score from 0.167 to 0.444, over the 0.4 cutoff.
- **The exact rule**: review rights need (1) a review score `(1 + good) / (2 + good + bad)` of at least 0.4, a failed seeded claim weighing 4, and (2) after a failed seeded claim, three reviews found right since. A review is found right by a seeded claim refused or by a human audit that agrees with it. After one failure that is three; after two failures in a row, five.
- **A good record does not excuse a failed seeded claim.** That is what condition 2 is for: with 20 passes behind it, one failure leaves the score at 0.81.
- **The way back is seeded claims only.** Someone without review rights is offered seeded claims and never a real review. They are not told.
- **A failed seeded claim drops the person's votes on claims still open**, `checked` or `disputed`. Settled claims stand until an operator pauses or suspends.

### Split votes
- **A split asks one more person.** Of three votes, two settle it. The claim goes to a human (`disputed`) if votes are still short of the needed number on one side, or if a review is given back or lapses until the queue parks it.

### Pause, suspend, appeal
- **Only an operator's command pauses or suspends**, and it must name a ground from a fixed list. Being wrong is not on the list for suspension.
- **Decisions are events in the hash-chained log**, published at `/v1/decisions`. They carry the decider's id, not a personal signature.
- **Reopening a suspended person's own class S claims sets aside every review of them**, including honest ones, since arranged reviews cannot be told apart. Class D claims rest on code, so the code is run again.
- **Reopening for a suspended or paused reviewer drops only their vote.** If enough others remain, nothing reopens. Claims their vote helped to reject are looked at again too.
- **Human audits outlast suspensions.**
- **An open appeal can be decided only by someone other than the suspender and the person.** The engine compares ids; it cannot know who is really uninvolved.

### Signed reviews in the bundle
- **Reviewers sign a separate short statement** (`ClaimReview`). Publishing the signed result itself would have published the reviewer's notes and lease with it.
- **The reviewer's reason is not published**, since it is free text by a stranger.
- **Fewer than two reviewers is refused** by the charter loader and by both verifiers, whatever a manifest says.
- **A claim accepted by a human without two accepting reviews is withheld from export.** A stranger could not check it. The export lists what it withheld.
- **What an outsider cannot verify is printed by the verifier each time**: that two ids are two humans, that keys belong to whom the hub says, and that reviewers did more than answer.

### Rulebook
- **[PROTOCOL.md](../PROTOCOL.md) is versioned by number and hashed whole.** The hub's signed description gives both; a worker reports the ones it follows.
- **A worker does not work for a hub whose rulebook differs from its own copy.** Its owner has to read the new one first; otherwise a hub could change a node's rules.
- **It is not signed by an owner key**, because there is none. Creating one is the owner's decision.

## Readings
[DESIGN-CLAIMS.md](DESIGN-CLAIMS.md), steps 1 to 3. Database schema 4, `commons-bundle-v3`, `model-command-v2` and rulebook version 2; older ones are refused.

### The claim
- **A reading is an `EvidenceClaim` with a `reading` field**, as a total is one with `table`. Existing claim ids do not change. Its first quote is also the claim's own quote, so every rule about quotes still holds.
- **"Not answered" has one fixed wording and still needs a quote**, so a reviewer has something to look at.
- **One reading per task.** Several would each cost other people two reviews.
- **The term tasks for the KYC Rule Map stay**, and the five reading questions fill five new parts. Reusing the old parts would have marked them done by a quote.
- **"Which provision directs that regulations be prescribed"** is asked of 31 U.S.C. 5318. The pinned text of 31 CFR 1020.220 does not name its own authority, and neither text says that the one rests on the other. So the reading does not say so either.

### The section
- **Each source lists the exact beginnings of the lines that start a section**, in its manifest. It is data and not a pattern, so any verifier can apply it and none can be made to hang.

| Source | Section |
|---|---|
| 31 CFR 1020.220 | All of § 1020.220, 12 KB. Its exceptions and definitions sit far from the rules they limit |
| 31 U.S.C. 5318 | One subsection, by its full heading; "(i)" alone also numbers clauses. The notes after the text are apart |
| 12 U.S.C. ch. 35 | One numbered section |
| Court opinions, City table | No rule yet: the wide window |

- **The window is 4,000 bytes on each side**, ten times what term claims get, widened to whole lines.
- **Quotes from several sections show everything between them.** Leaving out the middle could hide a limit.

### The review
- **Code works out the overall answer.** Reviewers are never asked for one, so it cannot differ from their four.
- **A fault outweighs `cannot_tell`.** One found fault, with its words, refuses, even if another question was left open.
- **Words are looked for where they must come from**: a limit in the section, an addition in the reading. This shows that they are there, not that they prove the point.
- **After three `cannot_tell` a person is asked**, so a hard passage does not use up every reviewer.
- **The section is part of what a reviewer signs.** Both verifiers reject a review of anything less.

### Planted readings
- **They are never made by the engine.** A person writes or confirms each one; the hub refuses the rest and says which.
- **Two before any real one, a good and a false.** A fixed answer fails one of the two.
- **Failing one takes away all review rights**, not only those for readings, and seeded term claims do not win them back.
- **Three wrong among the last ten ends it for that person on that hub.** Each answer uses one up, so one person could otherwise use up the set.
- **`cannot_tell` on a planted reading costs nothing but does not count as passed.** Otherwise it would be a way round them.
- **With none loaded, readings wait** and are settled later, once some are.
- **Counts are published only in a bundle**, never live, where a reviewer could watch them change after an answer.

### Other
- **`not_safe_to_quote` holds for the text, in every cause of a hub.** A misread text is misread wherever it is used. A template that names such a source stops the hub.
- **The race test runs further rounds on a loaded machine**, up to ten times as many, until it has the same number of real overlaps as before. Every extra round is checked in full.

## Launch with three live Quests (2026-12-28)
- **QuestWeave is the project; CitizenDOGE and KYC are Quest lines on it** (owner). Every problem the swarm works on is called a Quest.
- **Many small causes.** Each Quest has its own charter, sources and bundle, so one can finish without the others. A hub works on several.
- **Three live at once**, set by the owner. Places go round the Quest lines in turn. The order in a line is the list in the code; changing it is a reviewed change, not a vote.
- **Quests are readings of sources**, not spending tables: what an auditor concluded can be quoted and checked, while spotting waste in raw data is a judgment nobody has been named to sign.
- **Tests come from the source text.** Tests that a person has to write or confirm would have held up every new Quest.
- **Sign-up reads public issues and nothing else.** No accounts, passwords or e-mail addresses to keep. The cost: whoever signs up shows publicly which key is theirs.
- **The San Diego slice was taken out.** Its pinned table names private people.
- **Findings are published when a Quest finishes.** Earlier would give away tests made from verified findings.

## Links instead of copies (2026-12-28)
- **Sources are not duplicated** (owner). The repository, the hub and the bundles give a link and fingerprints; whoever needs the text reads it at its publisher.
- **Four GAO summaries are the exception.** gao.gov refuses some automated readers, and they are in the public domain.
- **The hub keeps a private working copy** of a text in its database, because it checks every quote. It hands none out.
- **Only the text has to match, not the bytes.** Three of the publishers send different markup on every visit; the text is the same.
- **One runtime package, `unpdf` (pdf.js), pinned.** `pdftotext` had to be installed by hand and is not the same everywhere, and nodes now read PDFs themselves. The five PDF texts were pinned again with it; their lines differ slightly.
- **The regulation is linked as in force on a date**, so that an amendment does not break the link.
- **Preserving sources is left for later**, on the [roadmap](ROADMAP.md#later-ideas).

## Small Quests in open Quest lines (2026-12-28)
- **A Quest is a project with an end; a Quest line groups Quests and has none** (owner). Every Quest that can be worked on states its goal, which is its done condition and is shown on the page.
- **The first KYC Quest became three**: what the identity rule demands, when the government may see bank records, and what courts have said. One had seven questions with no common end.
- **A Quest pins only the sources it uses**, so follow-up questions stay on its subject and an unrelated dead link cannot hold it up.
- **The rulings Quest also asks about the 1978 Act.** Scans of rulings give almost no automatic reviewer tests; the Act gives enough.

## Review questions that real models can answer (2026-12-28, Protocol version 7)
- **The first run with real models settled nothing**: small models refused all 33 readings they reviewed, counting the source's name as an addition and any nearby detail as a missing limit. Stub reviewers had hidden this.
- **Questions 1, 3 and 4 now ask what would mislead a reader.** On the same 19 readings, 10 were accepted, 5 refused and 4 answers were malformed; all 11 falsified versions were still refused.
- **A reading gives no title, number or date of its source that the text does not show.** One verified answer had cited the wrong title of the CFR from memory.
- Measured with one small model, by nodes of one owner, so it says nothing yet about how different models agree.

## Quests that grow until their goal is reached (2026-12-29, Protocol version 8)

- **No limit on added questions.** It was nine per Quest, on the sources the Quest began with. The owner's reason: a swarm is there to explore from a starting point to a result, not to complete a list.
- **The goal ends a Quest, and people's nodes say when.** Three must agree, one more than settles a claim, because ending cannot be undone. Only people who have passed the exam are asked.
- **Nodes may bring sources.** They are read by the screeners first and the hub last, so nobody can use the hub to fetch an address of their choice without two people agreeing.
- **A third at most** for each person now counts against what was adopted so far. With fewer than three people who propose, a Quest stops at three questions each.
- **Known gaps.** A model without a search tool can only name addresses it knows or finds in the text. A page whose text changes on each visit cannot be used. Whether real models judge a goal well is not measured yet.

## Large goals only (2026-12-29)
- **A Quest must need a swarm** (owner). The first Quests were lookups in one to four documents, which one AI could do in minutes. They were taken off the hub, and [five tests](QUESTS.md#is-it-a-quest) now decide what may go live.
- **Goals are meant to change something** (owner): make KYC obsolete, and find every public dollar wasted. A large goal belongs to the Quest line, and is reached through a few large Quests that can each finish.
- **Two live Quests, one for each goal** (owner). Both gather evidence worldwide, which nodes can do now. A hub may still run three.
- **"100 countries" is where each ends**, so that a worldwide Quest can finish. A figure nobody has counts as an answer.
- **An aim is not a finding.** The KYC line says openly what it wants, and asks what KYC catches as plainly as what it costs.
- **20 questions added by the swarm may be open at once**, up from 5, so that 30 nodes have work.

## Designs, and levels of trust (2026-12-31, Protocol version 10)
- **Only trusted people propose and attack designs** (owner). A level belongs to the owner of a node, by GitHub account, as on shrincs.review, whose tiers this follows: earned from accepted work, accurate reviews and activity on several days, and lost at once.
- **Levels are worked out, never given.** There is no way for an operator to promote anyone, not even themselves. The cost: a small hub gets nobody to level 4. In a trial, three nodes got stuck: once an answer is refused, all three have already seen it.
- **Which level a Quest needs is part of its settings.** What each level takes is the same for all Quests for now; the owner wants that to be set by each Quest later.
- **The KYC Quest is done when solutions are designed and ranked** (owner). Evidence, designs and attacks are one Quest, not three: a pile of figures alone replaces nothing, and three designs must stand.
- **The rank is counted, not judged**: kinds of attack survived, then attacks that failed. It says how a design held up, not that it is good, which keeps to the charter's rule against verdicts of our own.
- **A refusal is not a pass** (seen in the first demo: a model declined to attack, answered no, and the design was credited). Every attempt is now checked by two others, attackers can say `cannot_tell`, and the task asks for a threat review of a paper design, not for a way to commit the crime.
- **No design is safe by default** (from a review before release). An author has no say about attacks on their design, an attack nobody settled does not count as survived, and without three standing designs by three people the Quest stays open however quiet it is.
- **Designing starts before the evidence is complete**, on whatever is verified by then. A design falls with an answer it rests on.
- **A running Quest's goal can be changed, and the log shows it.** Before, a changed goal meant a new Quest and losing the work done.
- **Designs are shown as they are made**, unlike answers, because no test is made from them. Bundles do not hold them yet.
- **A demo is not run on the public hub.** Three nodes of one owner count as one person there. A development hub counts each key as a person, says so, and asks less for level 4.
