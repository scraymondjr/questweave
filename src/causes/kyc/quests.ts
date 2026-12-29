// L6 cause plug-ins: KYC and privacy, a Quest line: what
// know-your-customer rules demand, what they cost people, what they catch, and
// what could replace them. Data only. The large plug-in beside this file
// (index.ts) is the longer report on one rule; these are questions that many
// people can work on.
//
// "KYC rules violate rights" is something to test, never a premise.
import type { QuestLine } from "../../charter/index.ts";

const ID_RULE = "cfr-31-1020-220";
const STATUTE = "usc-31-5318";
const PRIVACY_ACT = "rfpa-12-usc-ch35";
const BREACHES = "gao-07-737";
const NOTICES = "bjs-breach-notices-2021";
const AUSTRALIA = "oaic-breaches-2024-h2";
const CANADA = "opc-idscan-2026";

export const line: QuestLine = {
  name: "KYC and privacy",
  goal: "Find out what know-your-customer rules demand of people, what they cost, what they catch, and what could do the job without giving up privacy.",
  instruction: "Answer the question from the pinned text alone, and quote every passage the answer depends on. Say what the text states, and who says it: the law, the court, or a separate opinion. Do not say whether it is right, lawful or effective.",
  promise:
    "It states what the named source says, with the exact words, and collects evidence for and against. " +
    "It does not declare a law unconstitutional or immoral; that needs a named signer. What a court left undecided is reported as undecided. Every task feeds a deliverable part; every claim quotes a pinned source.",
  evidenceType: "official_text",
  intendedUsers: "The public, lawmakers, journalists, litigators and people who build identity systems",
  quests: [
    {
      key: "kyc-data-leaks",
      title: "How many people are harmed when KYC data leaks?",
      goal: "official records show how many people had identity data taken from places that collected it to check who they are, how often that led to a crime against them, and which of these nobody can know",
      place: "Any country",
      level: "International",
      summary: "Published estimates run to millions of expected victims. Starts from what auditors, statisticians and privacy regulators have on record, and follows it to each leak and each rate that such an estimate needs.",
      snapshots: "snapshots/kyc/data-leaks",
      questions: [
        ["linked", "Leaks that led to a crime", BREACHES, "Of the 24 largest breaches that GAO reviewed, how many had led to fraud on existing accounts or to new accounts, and in how many was no such link found?"],
        ["unknown", "Why nobody knows the full number", BREACHES, "Why does GAO say that the extent to which data breaches result in identity theft is not well known?"],
        ["kind", "Which data does the most harm", BREACHES, "What kind of information must a breach include before new accounts can be opened with it, according to GAO?"],
        ["notified", "Victims who were told of a leak", NOTICES, "In 2021, what share of identity theft victims and of nonvictims learned that an entity with their personal information had a data breach, and what is not known about the order of the two events?"],
        ["counted", "How people affected are counted", AUSTRALIA, "Where do the regulator's figures for the number of individuals affected by a breach come from?"],
        ["scans", "Scans of identity documents", CANADA, "What was reportedly taken in the breach at IDScan.net, and what do businesses use its technology for?"],
      ],
    },
    {
      key: "us-kyc-identity-rule",
      title: "What must a US bank find out about you, and how long does it keep it?",
      goal: "each duty the rule puts on a bank, from what it asks to when it may delete it, is stated in the rule's own words",
      place: "United States",
      level: "Federal",
      summary: "One federal rule makes banks identify everyone who opens an account. Sets out what it requires, step by step, and which law directs it.",
      snapshots: "snapshots/kyc",
      questions: [
        ["collected", "What is collected", ID_RULE, "What information must be obtained from a customer, and when?"],
        ["verified", "How it is verified", ID_RULE, "By which methods may a bank verify who a customer is, and by when?"],
        ["unverified", "What happens if it fails", ID_RULE, "Which circumstances must a bank's procedures cover for when it cannot form a reasonable belief that it knows who a customer is?"],
        ["lists", "Comparison with government lists", ID_RULE, "With which lists must a bank compare its customers, and what must it do about them?"],
        ["notice", "What customers are told", ID_RULE, "What must a bank tell its customers about these requests, and when is that notice adequate?"],
        ["retention", "How long it is kept", ID_RULE, "How long must each kind of record be kept, and from which day is that counted?"],
        ["authority", "Which law directs it", STATUTE, "Which provision directs that regulations be prescribed on identifying customers who open an account, and whom does it direct to prescribe them?"],
      ],
    },
    {
      key: "us-bank-record-access",
      title: "When may the US government see your bank records?",
      goal: "each way to the records, each exception looked at, and what a customer can do about it, is stated in the law's own words",
      place: "United States",
      level: "Federal",
      summary: "A 1978 law, the Right to Financial Privacy Act, limits when federal agencies may get a customer's bank records. Sets out the ways in, the notice due, and the remedies.",
      snapshots: "snapshots/kyc",
      questions: [
        ["access", "The ways to the records", PRIVACY_ACT, "Under which conditions may a Government authority have access to a customer's financial records?"],
        ["subpoena", "Notice of a subpoena", PRIVACY_ACT, "What must a customer be sent, and how many days must pass, before records are obtained by an administrative subpena or summons?"],
        ["delay", "Delayed notice", PRIVACY_ACT, "On which findings may a court delay notice to the customer, and for how long?"],
        ["challenge", "Challenging a request", PRIVACY_ACT, "How and within what time may a customer challenge a request for their records in court?"],
        ["reports", "Reports required by other laws", PRIVACY_ACT, "What does the chapter say about financial records or information that another Federal statute or rule requires to be reported?"],
        ["sharing", "Passing records on", PRIVACY_ACT, "What must an agency certify before it transfers a customer's financial records to another agency?"],
        ["remedies", "If the law is broken", PRIVACY_ACT, "What is an agency or financial institution liable for if it obtains or discloses records in violation of the chapter?"],
      ],
    },
    {
      key: "us-bank-privacy-rulings",
      title: "What have US courts said about privacy in records others hold about you?",
      goal: "the grounds of each of the three rulings are stated in the court's own words, with what it left undecided",
      place: "United States",
      level: "Federal",
      summary: "Three rulings, from 1976 to 2025, on bank records, phone location records and reports of who owns a company, beside the law Congress passed after the first.",
      snapshots: "snapshots/kyc",
      questions: [
        ["miller", "The 1976 ruling on bank records", "miller-425-us-435", "On what grounds did the Court hold that the depositor had no protected Fourth Amendment interest in the bank's records?"],
        ["congress", "What Congress then prohibited", PRIVACY_ACT, "What does the 1978 Act prohibit unless one of its conditions is met?"],
        ["carpenter", "The 2018 ruling on phone location records", "carpenter-585-us-296", "What reasons does the opinion of the Court give for not extending Smith and Miller to cell-site records, and does it overrule Miller?"],
        ["carpenter-limits", "What the 2018 ruling left open", "carpenter-585-us-296", "On which matters does the opinion of the Court say that it expresses no view?"],
        ["ownership", "The 2025 ruling on reporting who owns a company", "nsbu-ca11-24-10736", "On what grounds did the court of appeals decide the claim that the Corporate Transparency Act violates the Fourth Amendment?"],
      ],
    },
    { key: "us-kyc-results", title: "What does mass financial reporting catch, and what does it cost?", place: "United States", level: "Federal", summary: "Would set how often investigators open the reports banks must file beside what they say the reports are worth to them." },
    { key: "privacy-preserving-id", title: "Can identity be checked without handing over your data?", place: "Any country", level: "International", summary: "Would compare what official standards say about proofs that reveal only what is needed, and what they still cannot do." },
    { key: "us-kyc-in-court", title: "Which financial reporting rules are being challenged in court?", place: "United States", level: "Federal", summary: "Would follow recent rulings on reporting orders, what each court decided, and what it left open." },
  ],
};
