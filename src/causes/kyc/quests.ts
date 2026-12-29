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
      key: "us-kyc-rules",
      title: "What do KYC rules demand of you, and what have courts said about your privacy?",
      place: "United States",
      level: "Federal",
      summary: "Know-your-customer rules make banks identify everyone who opens an account. Sets out what the rules require, who can see the records, and how courts have ruled on challenges.",
      snapshots: "snapshots/kyc",
      questions: [
        ["collected", "What is collected", ID_RULE, "What information must be obtained from a customer, and when?"],
        ["retention", "How long it is kept", ID_RULE, "How long must each kind of record be kept, and from which day is that counted?"],
        ["authority", "Which law directs it", STATUTE, "Which provision directs that regulations be prescribed on identifying customers who open an account, and whom does it direct to prescribe them?"],
        ["access", "When the government may see bank records", "rfpa-12-usc-ch35", "Under which conditions may a Government authority have access to a customer's financial records?"],
        ["miller", "The 1976 ruling on bank records", "miller-425-us-435", "On what grounds did the Court hold that the depositor had no protected Fourth Amendment interest in the bank's records?"],
        ["carpenter", "The 2018 ruling on phone location records", "carpenter-585-us-296", "What reasons does the opinion of the Court give for not extending Smith and Miller to cell-site records, and does it overrule Miller?"],
        ["ownership", "The 2025 ruling on reporting who owns a company", "nsbu-ca11-24-10736", "On what grounds did the court of appeals decide the claim that the Corporate Transparency Act violates the Fourth Amendment?"],
      ],
    },
    { key: "kyc-data-leaks", title: "How many people are harmed when KYC data leaks?", place: "Any country", level: "International", summary: "Would check a published estimate of victims step by step: which leaks it counts, which rates it assumes, and what official reports say." },
    { key: "us-kyc-results", title: "What does mass financial reporting catch, and what does it cost?", place: "United States", level: "Federal", summary: "Would set how often investigators open the reports banks must file beside what they say the reports are worth to them." },
    { key: "privacy-preserving-id", title: "Can identity be checked without handing over your data?", place: "Any country", level: "International", summary: "Would compare what official standards say about proofs that reveal only what is needed, and what they still cannot do." },
    { key: "us-kyc-in-court", title: "Which financial reporting rules are being challenged in court?", place: "United States", level: "Federal", summary: "Would follow recent rulings on reporting orders, what each court decided, and what it left open." },
  ],
};
