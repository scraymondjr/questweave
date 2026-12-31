// L6 cause plug-ins: KYC and privacy, a Quest line that works towards making
// know-your-customer rules unnecessary. Data only. The large plug-in beside this
// file (index.ts) is the longer report on one rule; this is for many people.
//
// The aim is stated openly and the evidence is not bent to it: what KYC catches is
// asked for as plainly as what it costs. "KYC rules violate rights" is something to
// test, never a premise.
import type { QuestLine } from "../../charter/index.ts";

const COSTS = "gao-20-574";
const DERISKING = "gao-18-263";
const CASH_REPORTS = "gao-25-106500";
const LAUNDERED = "unodc-laundered-2011";
const EU_AUDIT = "eca-sr-2021-13";
const ASYLUM = "eba-op-2016-07";
const BREACHES = "gao-07-737";
const CANADA = "opc-idscan-2026";

export const line: QuestLine = {
  name: "KYC and privacy",
  goal: "Make KYC obsolete: a public, attack-tested design that stops at least as much crime without collecting anyone's identity papers, and a draft law to adopt it.",
  instruction: "Answer the question from the pinned text alone, and quote every passage the answer depends on. Say what the text states, and who says it. Do not say whether it is right, lawful or effective.",
  promise:
    "It states what the named source says, with the exact words, and collects evidence for and against, including evidence that these rules work. " +
    "It does not declare a law unconstitutional or immoral; that needs a named signer. What a source leaves undecided is reported as undecided. Every task feeds a deliverable part; every claim quotes a pinned source.",
  evidenceType: "official_text",
  intendedUsers: "The public, lawmakers, journalists, litigators and people who build identity systems",
  quests: [
    {
      key: "kyc-worldwide",
      title: "Make KYC obsolete: what does it cost, what does it stop, and what could replace it?",
      goal: "at least three complete designs that could replace KYC are written out, have held against every kind of attack, and are ranked by how they held up; and they rest on official figures from 100 countries for what identity rules cost, how much crime they stop, whom they shut out and whose data has leaked, with every figure that no official body has named as missing",
      place: "Every country",
      level: "International",
      summary: "To replace KYC, a design has to beat it. This Quest builds the full account of what KYC costs and catches, country by country. On that evidence trusted nodes design replacements, and others try to break them, until the best ones are left, in order.",
      snapshots: "snapshots/kyc/worldwide",
      designs: {
        wanted: 3,
        tier: 4,
        atOnce: 5,
        tries: 2,
        attacks: [
          { key: "launder", name: "Criminal money gets through", aim: "Is there a way for the proceeds of a crime to pass without anybody who should notice being able to?" },
          { key: "unmask", name: "Users are exposed", aim: "Can some party learn who an honest user is or what they pay for, or does identity data pile up where it could leak or be sold?" },
          { key: "lock-out", name: "People are locked out", aim: "Are honest people left without service, above all those without papers, a phone, money or a fixed address, or can one party shut somebody out unfairly?" },
          { key: "undermine", name: "Its case does not hold", aim: "Does it claim something its earlier answers do not support, need a party nobody could trust, or could it not be built or run as described?" },
        ],
      },
      questions: [
        ["cost", "What it costs banks", COSTS, "What did complying with the Bank Secrecy Act cost the banks that GAO looked at, which duties cost the most, and for which banks was the burden greatest?"],
        ["use", "What investigators get from it", COSTS, "What evidence does GAO give that investigators use the reports banks file, and which agencies does it say may be missing out on them?"],
        ["unread", "Reports nobody opens", CASH_REPORTS, "What share of the cash transaction reports filed did law enforcement agencies access, and how important do agencies say these reports are to their cases?"],
        ["outcomes", "Cases it leads to", CASH_REPORTS, "What does GAO say is known, and what is not tracked, about whether cash transaction reports lead to cases, convictions or money recovered?"],
        ["seized", "Criminal money that is caught", LAUNDERED, "How much money does UNODC estimate was laundered in 2009, what share of illicit flows does it say is seized and frozen, and how certain does it say such figures are?"],
        ["europe", "How well it works in Europe", EU_AUDIT, "Which weaknesses do the EU's auditors find in the EU's action against money laundering in banks, and what do they say follows from them?"],
        ["no-figures", "Figures Europe does not have", EU_AUDIT, "Which statistics on money laundering do the EU's auditors say are missing or not comparable, and what does that make difficult?"],
        ["closed", "Customers turned away", DERISKING, "What does GAO's survey show about banks on the US southwest border ending or refusing accounts, and what does GAO say regulators have not assessed about the reasons?"],
        ["no-papers", "People without papers", ASYLUM, "Why does the European Banking Authority say asylum seekers are hard to identify, what does it say happens if they get no account, and what may banks do instead of refusing them?"],
        ["leaks", "Harm when the data leaks", BREACHES, "Of the 24 largest breaches that GAO reviewed, how many had led to fraud, and why does GAO say the full extent of the harm is not known?"],
        ["scans", "Leaked identity documents", CANADA, "What was reportedly taken in the breach at IDScan.net, and what do businesses use its technology for?"],
      ],
    },
    { key: "kyc-law", title: "What law would let it replace KYC?", place: "Every country", level: "International", summary: "Would draft the change each country needs, from the treaties and rules that demand KYC now." },
  ],
};
