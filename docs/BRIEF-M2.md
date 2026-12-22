# Build brief: M2 KYC plug-in + snapshots

You do all M2 implementation: code, config, fetching and pinning source snapshots, tests, fixes, and repo docs. Work only inside /workspace/swarm-engine. Read AGENTS.md, docs/SPEC.md (the corrected spec, including the coverage and merits-evidence additions), docs/DECISIONS.md and the M1 code first.

## Goal
Complete M2 as docs/SPEC.md defines it: "Charter with report, bills and evidence base; chapter; pinned rule, statute and case text. Check: charter without a deliverable refused." Follow the spec wherever it differs from the list below.

## Requirements
1. **Load a cause from a plug-in/config file.** The KYC cause config defines:
   - its charter;
   - multiple deliverables: the public rights report, bills (any number; a bill deliverable may be declared, and later ones added), and the evidence base itself;
   - the first chapter's parts: the bank customer identification rule (31 CFR 1020.220) and the Fourth Amendment;
   - its task types, which the core stores as opaque strings.
   Loading must write through the existing queue/data model (reuse M1; extend the schema only as M2 needs).
2. **Refuse a charter with no deliverable** (the M2 check in the spec). Refusal is recorded in the event log.
3. **Pinned local snapshots** of the rule (31 CFR 1020.220), the statute (31 U.S.C. 5318(l)) and the starting-lead case texts listed in the spec's chapter table (Shultz, Miller, Skinner, Carpenter, NSBU 11th Cir., and RFPA 12 U.S.C. ch. 35 as context). Each snapshot records source URL, retrieval date and SHA-256, and a verification command/check detects altered content.
   - Fetch only from official or public sources that need no account, token or sign-up. Save the retrieved bytes as-is (or a clearly documented extraction of the document text from those bytes; record which).
   - If a text cannot be obtained that way, record it as a gap in a gaps list, with the URLs tried and what happened. Never reconstruct or type legal text from memory or from the spec's summaries.
   - Leads are unranked starting leads and imply no verdict; leave the chapter questions open. Do not add any verdict, ranking or assessment.
   - Record each source's rights status as the spec's sources table asks, where known.
4. **Task instructions/input field**, so a node knows what to do: stored on the task and returned in the work packet. M1 behaviour must be unchanged for tasks without it.
5. **Evidence type, and separate legal-status and merits-strength fields, are cause configuration only.** The KYC config names its evidence types (holding, historical fact, empirical finding, expert opinion, normative argument) and its two judgment scales (legal status categories; merits strength categories). The core only validates that a value is one the cause configured, or stores opaque strings. Do not build M3 checking.
6. **No KYC or legal terms in the engine core.** Prove it two ways:
   - a second tiny fixture cause from a non-legal domain (e.g. a recipe or gardening guide), loaded by the same loader, with its own deliverables, parts, task types and configured labels;
   - an automated check over the core source files that fails if domain terms (KYC, Fourth Amendment, case law, verdict categories, etc.) appear there. Keep the term list in the check, not in the core.
7. **Acceptance command** `bun run accept:m2` that runs end to end with scripted/fake nodes and prints real output: KYC cause loaded with its deliverables and chapter parts; a charter with no deliverable refused; each pinned snapshot verified and an intentionally altered copy detected; a leased work packet carries the task instructions; the fixture cause loads with its own labels; the core-source check passes; leads unranked and chapter questions open. Exit non-zero if any check fails.
8. Keep all M1 tests passing. No model calls from the engine, paid or free. No network calls in tests or acceptance (snapshots are local files; fetching is a separate command you run once).

## Rules
- Simplest reading of anything ambiguous; record each choice in docs/DECISIONS.md.
- Small, focused changes. No runtime dependencies if avoidable; dev types only if needed.
- No secrets, no employer or job-search mention, no license file, nothing pushed or published, no sign-ups, no contact with anyone.
- Do not start M3.
- Update AGENTS.md: commands, and the M2 row in the milestone table.
- Run `bun test`, `bun run typecheck`, `bun run accept:m1` and `bun run accept:m2` before finishing. Report their real output, which sources were pinned (URL, date, hash) and which are gaps, and anything unfinished.
- Commit your work locally with clear messages. Do not push.

## Proof, not claims
Spare no token. Test this end to end, then again. Give irrefutable proof it works: a test matrix (each M2 requirement x KYC cause / fixture cause / refusal cases), with real output as evidence in each cell. Try to break snapshot verification (change one byte, truncate, swap files) and the refusal paths. Report what failed as clearly as what passed.
