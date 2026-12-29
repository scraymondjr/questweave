// L6 cause plug-ins: CitizenDOGE, a Quest line that works towards finding every
// public dollar wasted, at any level of government, in any country. Data only.
//
// It starts from what official bodies have already published. The swarm says what
// that source states, and quotes it. It accuses nobody, ranks nobody and adds no
// finding of its own.
import type { QuestLine } from "../../charter/index.ts";

const PAYMENTS = "gao-improper-payments-2025";
const FRAUD = "gao-fraud-estimate-2024";
const DUPLICATION = "gao-26-108505";
const COLORADO = "co-auditor-2550s";
const TORONTO = "toronto-follow-up-2026";
const CANADA = "oag-canada-2025";
const UK = "nao-dwp-2026";
const SOUTH_AFRICA = "za-scoag-2026";
const EU = "eca-annual-2024";

export const line: QuestLine = {
  name: "CitizenDOGE",
  goal: "Find every public dollar wasted, in every government on Earth, and a fix for each that has worked somewhere.",
  instruction: "Answer the question from the pinned text alone, and quote every passage the answer depends on. Say what the source states, and who says it. Do not say whether it is right, and do not name a private person.",
  promise:
    "It states what the named official source says, with the exact words, and adds no accusation, ranking or verdict of its own. " +
    "It names agencies, never private persons. If the body concerned disputes a finding in the source, the answer says so. Every task feeds a deliverable part; every claim quotes a pinned source.",
  evidenceType: "official_finding",
  intendedUsers: "Residents, journalists, auditors and elected officials",
  quests: [
    {
      key: "public-waste-worldwide",
      title: "Find every public dollar wasted: which auditors' warnings were never fixed?",
      goal: "for 100 countries, the largest losses that public auditors have reported, from national governments down to cities, are each followed to fixed, not fixed or not known, with what the delay has cost wherever an official source says",
      place: "Every country",
      level: "City to international",
      summary: "Auditors everywhere publish what governments lose and how to stop it, and then the reports are forgotten. This Quest follows each warning through later reports, one government after another, to see what was done.",
      snapshots: "snapshots/citizen-doge/worldwide",
      questions: [
        ["us-payments", "United States: wrong payments", PAYMENTS, "What total of improper payments does GAO report for fiscal year 2025, how much of it was overpaid, and what does GAO say the total leaves out?"],
        ["us-fraud", "United States: fraud", FRAUD, "What range does GAO estimate for yearly federal losses to fraud, on which years is it based, and to what does GAO say it should not be applied?"],
        ["us-open", "United States: advice not followed", DUPLICATION, "Of the matters and recommendations GAO has made since 2011 on duplication and cost savings, how many are still open, what could acting on them save, and how rough are such estimates?"],
        ["us-congress", "United States: what Congress did", DUPLICATION, "For how many of GAO's open matters for Congress had legislation been introduced, and what had become of it by February 2026?"],
        ["colorado", "Colorado: promises kept and not kept", COLORADO, "How many of the recommendations that agencies agreed to were not fully implemented by June 30, 2025, what makes some of them high priority, and how does the State Auditor find out?"],
        ["toronto", "Toronto: reported as done", TORONTO, "Of the recommendations that management had reported as fully implemented, how many did the Auditor General find were not, in City divisions and in each agency?"],
        ["canada", "Canada: warnings since 2005", CANADA, "For what share of the recommendations did Indigenous Services Canada make unsatisfactory progress, and since when has the Auditor General raised concerns about drinking water in First Nations communities?"],
        ["uk", "United Kingdom: 38 years of qualified accounts", UK, "Why did the auditor qualify the Department for Work and Pensions' accounts for 2025-26, for how many years has that happened, and how much was overpaid through fraud, claimant error and official error?"],
        ["south-africa", "South Africa: making officials pay it back", SOUTH_AFRICA, "What can the Auditor-General of South Africa do when recommendations to recover a loss are not implemented, and how often has the last resort been used so far?"],
        ["eu", "European Union: money spent against the rules", EU, "What level of error do the EU's auditors estimate for spending in 2024, how does it compare with the two years before, and which area of spending had the highest?"],
      ],
    },
    { key: "waste-patterns", title: "Which failures keep coming back, everywhere?", place: "Every country", level: "City to international", summary: "Would compare what the first Quest finds across governments: the same mistake, made again in another place or another decade." },
    { key: "waste-fixes", title: "Which fix has worked, and who could copy it tomorrow?", place: "Every country", level: "City to international", summary: "Would match each failure that keeps coming back with a government that ended it, how it did so, and what the evidence is." },
    { key: "waste-reform", title: "What would it take to adopt every fix?", place: "Every country", level: "City to international", summary: "Would draft the rule, contract term or law that each government needs, ready for a resident to hand to an elected official." },
  ],
};
