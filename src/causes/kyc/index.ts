// L6 cause plug-in: US federal KYC and privacy. Configuration only. It depends
// on the core's interfaces (types), never on core code, and the core never
// imports it; a composition root wires it in.
//
// This build configures the KYC Rule Map wedge (31 CFR 1020.220 and
// 31 U.S.C. 5318(l)) and the structure of the first report chapter. It declares
// the report and the evidence base only; bill drafts are deferred. Nothing in
// this file states or implies an assessment of the law: the judgment scales are
// label sets no claim uses yet, the leads are unranked, and the chapter's
// questions are open.
import type { CauseConfig } from "../../charter/index.ts";

/** Folder of this cause's pinned source snapshots, relative to the repository root. */
export const snapshots = "snapshots/kyc";

const RULE = "31 CFR 1020.220";
const map = (row: string) => `rule-map/31-cfr-1020.220/${row}`;
const reading = (row: string) => `reading/31-cfr-1020.220/${row}`;
const READING_JOB = "Answer the question from the pinned text alone, and quote every passage the answer depends on. Say what the text states, not whether it is right, lawful or effective.";
const QUOTE_JOB = "Copy the passage exactly as it stands in the pinned snapshot, give its byte offsets, and state only what the passage itself says.";

export const config: CauseConfig = {
  key: "kyc-privacy-us-federal",
  charter:
    "US federal KYC and privacy. Deliverables: a public rights report on how current customer-identification (KYC) rules affect constitutional rights, " +
    "and the evidence base behind it, reusable by later researchers or swarms that never used this engine. " +
    `First slice: the KYC Rule Map for ${RULE} and 31 U.S.C. 5318(l), and the structure of the report chapter on that rule and the Fourth Amendment. ` +
    'Hypothesis to test, not a premise: "KYC laws violate constitutional rights." A finding may conclude there is no violation under current law. ' +
    "Every task feeds a deliverable part; every claim quotes a pinned source; nothing is final without a human.",
  setBy: "owner",
  rulesVersion: "kyc-rules-1",
  deliverables: [
    {
      key: "evidence-base",
      kind: "evidence",
      intendedUsers: "A later researcher or swarm that never used this engine",
      doneCondition: "Export readable without the engine; a fresh agent can trace sample claims to sources and pick up an open question",
      priority: 2,
      parts: [
        { key: map("verbatim-text"), name: `Rule map, ${RULE}: verbatim rule text` },
        { key: map("authorising-statute"), name: `Rule map, ${RULE}: authorising statute, 31 U.S.C. 5318(l)` },
        { key: map("who-must-comply"), name: `Rule map, ${RULE}: who must comply` },
        { key: map("data-collected"), name: `Rule map, ${RULE}: what data is collected` },
        { key: map("retention"), name: `Rule map, ${RULE}: how long it is kept` },
        { key: reading("who"), name: `Reading, ${RULE}: who must have the program` },
        { key: reading("collected"), name: `Reading, ${RULE}: what is collected` },
        { key: reading("retention"), name: `Reading, ${RULE}: how long records are kept` },
        { key: reading("authority"), name: `Reading, ${RULE}: which statute authorises it` },
        { key: reading("in-general"), name: `Reading, ${RULE}: what the rule requires in general` },
        { key: reading("lifecycle"), name: `Reading, ${RULE}: identifying information from account opening to the end of record keeping, combined from earlier readings` },
        { key: "starting-leads", name: "Starting leads: pinned snapshots of the unranked leads" },
        { key: "open-questions", name: "Open questions carried by the evidence base", isExploration: true },
      ],
    },
    {
      key: "rights-report",
      kind: "report",
      intendedUsers: "Advocacy groups, litigators, lawmakers, journalists, the public",
      doneCondition: "Every finding has all required fields, its counterargument and adverse precedent checked, and its outcome confirmed by a human",
      priority: 1,
      parts: [
        { key: "chapter-1/rule-text", name: "Chapter 1, bank ID rule and the Fourth Amendment: the rule and its exact text" },
        { key: "chapter-1/statute", name: "Chapter 1: the statute behind the rule" },
        { key: "chapter-1/question-state-action", name: "Chapter 1, open question: state action", isExploration: true },
        { key: "chapter-1/question-government-access", name: "Chapter 1, open question: government access", isExploration: true },
        { key: "chapter-1/coverage-record", name: "Chapter 1: coverage record" },
      ],
    },
  ],
  // Names from the spec's task table; the core stores them as opaque strings.
  // "Draft clause" is left out with the bill deliverable.
  taskTypes: [
    "map_rule",
    "describe_effect",
    "extract_holding",
    "find_non_case_evidence",
    "build_argument",
    "counterargument",
    "find_impact",
    "propose_verdict",
    "reading",
  ],
  labels: {
    evidence_type: ["rule_text", "holding", "historical_fact", "empirical_finding", "expert_opinion", "normative_argument"],
    non_case_evidence_type: [
      "founding_text_and_history",
      "commentary",
      "government_reviews",
      "empirical_data",
      "other_countries",
      "alternatives",
      "case_for_kyc",
    ],
    // Two separate scales, stored and shown apart. Configured here; assigned nowhere in this build.
    legal_status: ["recognized by courts", "contested", "weak under current precedent", "no violation under current law"],
    merits_strength: ["strong", "arguable", "weak", "unsupported"],
  },
  rubric: {
    id: "terms-in-quote@1",
    question:
      "Read the quoted passage in the snapshot excerpt. Does it contain every term the proposition says it mentions, and is the quote really there? Answer supported or not_supported.",
    answers: ["supported", "not_supported"],
    accept: "supported",
  },
  review: { reviewers: 2, canaryEvery: 3, decoys: ["zebra crossing", "volcano"] },
  // The swarm may add up to this many questions of its own, a third at most from any one person.
  followUps: { deliverable: "evidence-base", max: 9, atOnce: 2 },
  templates: [
    {
      key: "rule-map-verbatim-text",
      type: "map_rule",
      parts: [map("verbatim-text"), "chapter-1/rule-text"],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "rule-map",
      instruction: `Find where ${RULE} sets out the customer identification program requirement. ${QUOTE_JOB}`,
      params: { anchor: "Customer Identification Program" },
      links: [{ kind: "depends_on", to: "rule-map-authorising-statute" }],
    },
    {
      key: "rule-map-authorising-statute",
      type: "map_rule",
      parts: [map("authorising-statute"), "chapter-1/statute"],
      source: "usc-31-5318",
      evidenceType: "rule_text",
      class: "S",
      branch: "rule-map",
      instruction: `Find the subsection of 31 U.S.C. 5318 on identification and verification of accountholders. ${QUOTE_JOB}`,
      params: { anchor: "Identification and Verification of Accountholders" },
    },
    {
      key: "rule-map-who-must-comply",
      type: "describe_effect",
      parts: [map("who-must-comply")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "rule-map",
      instruction: `Find where ${RULE} says who must have the program. ${QUOTE_JOB}`,
      params: { anchor: "A bank required to have" },
    },
    {
      key: "rule-map-data-collected",
      type: "describe_effect",
      parts: [map("data-collected")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "rule-map",
      instruction: `Find where ${RULE} lists identifying information to be obtained from a customer. ${QUOTE_JOB}`,
      params: { anchor: "date of birth" },
    },
    {
      key: "rule-map-retention",
      type: "describe_effect",
      parts: [map("retention")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "rule-map",
      instruction: `Find where ${RULE} says how long records must be retained. ${QUOTE_JOB}`,
      params: { anchor: "five years" },
    },
    // Readings: what the text says in answer to a neutral question. Whether that is lawful or good is never asked.
    {
      key: "reading-who",
      type: "reading",
      parts: [reading("who")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: READING_JOB,
      params: { question: "Who must have a Customer Identification Program?" },
    },
    {
      key: "reading-collected",
      type: "reading",
      parts: [reading("collected")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: READING_JOB,
      params: { question: "What information must be obtained from a customer, and when?" },
    },
    {
      key: "reading-retention",
      type: "reading",
      parts: [reading("retention")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: READING_JOB,
      params: { question: "How long must each kind of record be kept, and from which day is that counted?" },
    },
    {
      key: "reading-authority",
      type: "reading",
      parts: [reading("authority")],
      source: "usc-31-5318",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: READING_JOB,
      params: { question: "Which provision directs that regulations be prescribed on identifying customers who open an account, and whom does it direct to prescribe them?" },
    },
    {
      key: "reading-in-general",
      type: "reading",
      parts: [reading("in-general")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: READING_JOB,
      params: { question: "What does the section require in general of those it applies to?" },
    },
    // Combines earlier readings, so that a line of reasoning is more than one step long.
    {
      key: "reading-lifecycle",
      type: "reading",
      parts: [reading("lifecycle")],
      source: "cfr-31-1020-220",
      evidenceType: "rule_text",
      class: "S",
      branch: "readings",
      instruction: "Answer the question from the earlier readings and the pinned text, and quote every passage the answer depends on. Say what the text states, not whether it is right, lawful or effective.",
      params: { question: "From the opening of an account until records may be discarded, what must a bank obtain, verify and keep to identify a customer, and for how long?" },
      restsOn: ["reading-who", "reading-collected", "reading-retention"],
    },
  ],
  extra: {
    jurisdiction: "US federal",
    deferred: ["bill drafts", "legal status and merits judgments", "non-case evidence sweep", "case-law sweep"],
    leads_note:
      "Unranked starting leads from a brief search, not an assessment of the law. They say nothing about what any outcome will be. Order below is the spec's table order and carries no meaning.",
    leads: [
      { source: "usc-31-5318", name: "31 U.S.C. 5318(l)", url: "https://www.govinfo.gov/content/pkg/USCODE-2024-title31/html/USCODE-2024-title31-subtitleIV-chap53-subchapII-sec5318.htm" },
      { source: "cfr-31-1020-220", name: "31 CFR 1020.220", url: "https://www.ecfr.gov/current/title-31/section-1020.220" },
      { source: "shultz-416-us-21", name: "California Bankers Ass'n v. Shultz, 416 U.S. 21 (1974) (scan; machine-read text not safe to quote)", url: "https://www.govinfo.gov/content/pkg/USREPORTS-416/pdf/USREPORTS-416-21.pdf" },
      { source: "miller-425-us-435", name: "United States v. Miller, 425 U.S. 435 (1976)", url: "https://tile.loc.gov/storage-services/service/ll/usrep/usrep425/usrep425435/usrep425435.pdf" },
      { source: "skinner-489-us-602", name: "Skinner v. Railway Labor Executives' Ass'n, 489 U.S. 602 (1989)", url: "https://tile.loc.gov/storage-services/service/ll/usrep/usrep489/usrep489602/usrep489602.pdf" },
      { source: "carpenter-585-us-296", name: "Carpenter v. United States, 585 U.S. 296 (2018) (slip opinion)", url: "https://www.supremecourt.gov/opinions/17pdf/16-402_h315.pdf" },
      { source: "nsbu-ca11-24-10736", name: "National Small Business United v. U.S. Dep't of the Treasury (11th Cir., Dec 16, 2025)", url: "https://law.justia.com/cases/federal/appellate-courts/ca11/24-10736/24-10736-2025-12-16.html" },
      { source: "rfpa-12-usc-ch35", name: "Right to Financial Privacy Act, 12 U.S.C. ch. 35", url: "https://www.govinfo.gov/content/pkg/USCODE-2023-title12/html/USCODE-2023-title12-chap35.htm" },
    ],
    open_questions: [
      {
        part: "chapter-1/question-state-action",
        question: "State action: are banks collecting ID under government mandate acting for the government?",
        status: "open",
        starting_leads: ["skinner-489-us-602", "shultz-416-us-21"],
      },
      {
        part: "chapter-1/question-government-access",
        question: "Government access: can government get the kept records without a warrant?",
        status: "open",
        starting_leads: ["miller-425-us-435", "shultz-416-us-21", "carpenter-585-us-296", "rfpa-12-usc-ch35"],
      },
    ],
    coverage_goal: [
      "Supreme Court, circuit courts, district courts",
      "Dissents and concurrences",
      "Cases that narrow, distinguish or criticize key cases",
      "Circuit splits",
      "Arguments no court has decided",
    ],
  },
};
