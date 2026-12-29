// L6 cause plug-ins: CitizenDOGE, a Quest line: fraud, waste and
// abuse at any level of government, in any country. Data only.
//
// Every Quest starts from what an official body has already published. The swarm
// says what that source states, and quotes it. It accuses nobody, ranks nobody
// and adds no finding of its own.
import type { QuestLine } from "../../charter/index.ts";

const PAYMENTS = "gao-improper-payments-2025";
const FRAUD = "gao-fraud-estimate-2024";
const STATE = "ca-auditor-i2025-1";
const CITY = "portland-hotline-2026-08";
const RISK = "ca-auditor-2025-601";
const DWP = "dwp-fraud-error-2026";

export const line: QuestLine = {
  name: "CitizenDOGE",
  goal: "Trace fraud, waste and abuse at every level of government, from the official record. It starts in the United States and works anywhere.",
  instruction: "Answer the question from the pinned text alone, and quote every passage the answer depends on. Say what the source states, and who says it. Do not say whether it is right, and do not name a private person.",
  promise:
    "It states what the named official source says, with the exact words, and adds no accusation, ranking or verdict of its own. " +
    "It names agencies, never private persons. If the body concerned disputes a finding in the source, the answer says so. Every task feeds a deliverable part; every claim quotes a pinned source.",
  evidenceType: "official_finding",
  intendedUsers: "Residents, journalists, auditors and elected officials",
  quests: [
    {
      key: "us-federal-payments",
      snapshots: "snapshots/citizen-doge/us-federal-payments",
      title: "What does the US government lose to wrong payments and fraud?",
      goal: "both GAO totals, what makes them up and what each leaves out are stated in GAO's own words",
      place: "United States",
      level: "Federal",
      summary: "Brings together what the Government Accountability Office reports about improper payments and its estimate of fraud, including what each figure leaves out.",
      questions: [
        ["total", "The total for fiscal year 2025", PAYMENTS, "What total of estimated improper payments does GAO report for fiscal year 2025, and how many agencies and programs does it cover?"],
        ["overpayments", "How much was overpaid", PAYMENTS, "How much of the fiscal year 2025 total did agencies report as overpayments?"],
        ["left-out", "What the total leaves out", PAYMENTS, "What does GAO say the fiscal year 2025 total does not include?"],
        ["high-rates", "Programs with high error rates", PAYMENTS, "How many programs reported improper payment rates of at least 10 percent, and how many of those exceeded 25 percent?"],
        ["compliance", "Whether agencies met the rules", PAYMENTS, "How many of the 24 agencies did inspectors general find fully complied with the payment integrity criteria in fiscal year 2024, and what shortcomings did their recommendations address?"],
        ["open-advice", "Advice to Congress still open", PAYMENTS, "How many of the matters GAO put to Congress in March 2022 remained open, and as of when?"],
        ["fraud-range", "The fraud estimate", FRAUD, "What range does GAO estimate for annual federal losses to fraud, and on which years of data is it based?"],
        ["fraud-limits", "What the fraud estimate cannot show", FRAUD, "To what does GAO say the percentages in its fraud estimate should not be applied?"],
      ],
    },
    {
      key: "us-ca-state-waste",
      snapshots: "snapshots/citizen-doge/us-ca-state-waste",
      title: "What waste did California's auditor confirm in state agencies?",
      goal: "the cost, the cause and the response are stated for the cases the report describes, in the auditor's own words",
      place: "California, United States",
      level: "State",
      summary: "Sets out the cases the California State Auditor substantiated in its December 2025 investigative report, what caused them, and what each agency did next.",
      questions: [
        ["devices-cost", "Unused mobile devices: the cost", STATE, "How much did the auditor find the Employment Development Department wasted on unused mobile devices, on how many devices, and over what period?"],
        ["devices-cause", "Unused mobile devices: the warnings", STATE, "What information does the auditor say the Employment Development Department had that showed devices were not being used?"],
        ["devices-fix", "Unused mobile devices: the response", STATE, "What policy did the Employment Development Department adopt in response, and when did it take effect?"],
        ["leave-cost", "Leave tracking: the overpayment", STATE, "How much did the auditor find the California Air Resources Board overpaid through inaccurate leave records, and over what period?"],
        ["leave-cause", "Leave tracking: the failed controls", STATE, "Which control deficiencies does the auditor say contributed to the overpayment at the California Air Resources Board?"],
        ["housing", "Housing benefits not reported", STATE, "What amount of taxable housing benefits does the auditor say the Yountville Veterans Home did not report, and for which years?"],
        ["caseload", "How many cases were looked at", STATE, "On how many cases did the State Auditor do investigative work from January 2024 through October 2025, and how many of them lacked sufficient information or were pending review?"],
      ],
    },
    {
      key: "us-or-portland-contracting",
      snapshots: "snapshots/citizen-doge/us-or-portland-contracting",
      title: "How did Portland pay $650,000 for contractors without the expertise it needed?",
      goal: "the contract is told from plan to result, with the auditor's finding and the City's answer side by side",
      place: "Portland, Oregon, United States",
      level: "City",
      summary: "Follows one city contract from plan to result, as the City Auditor's Fraud Hotline reported it in August 2026, with the City's own view beside it.",
      questions: [
        ["paid", "What was paid, and for what", CITY, "How much did the auditor find the City paid the contractors, from which fund, and over what period?"],
        ["why", "Why the work was not done", CITY, "Why were the contractors not able to do the work they were hired for, according to City Operations?"],
        ["missing", "What the contract lacked", CITY, "What does the auditor say the contract amendment did not include, and what did that make impossible?"],
        ["delay", "The delay", CITY, "What was the original completion target of the project, and when was the work completed?"],
        ["dispute", "What the City said about waste", CITY, "Did City Operations agree that waste occurred, and what reason did it give?"],
        ["test", "What counts as waste", CITY, "How does the report define waste, and what effect must there be for the hotline's rules to call something waste?"],
        ["advice", "What was recommended", CITY, "What does the auditor recommend that City Operations do, and how did the City respond to the recommendations?"],
      ],
    },
    {
      key: "us-ca-high-risk",
      snapshots: "snapshots/citizen-doge/us-ca-high-risk",
      title: "Which California programs does the auditor call high risk, and why?",
      goal: "the reasons for each program looked at, and the agencies' replies, are stated in the auditor's own words",
      place: "California, United States",
      level: "State",
      summary: "Reads the State Auditor's December 2025 high-risk list: the food aid error rate, unemployment insurance and other programs, with the agencies' replies.",
      questions: [
        ["added", "What was added to the list", RISK, "Which department did the State Auditor add to the high-risk list in this report, and what cost does it link to the payment error rate?"],
        ["tiers", "How error rates set the State's share", RISK, "Which share of its SNAP benefit allotment must a state contribute at each level of payment error rate?"],
        ["unemployment", "Unemployment insurance payments", RISK, "What does the auditor report about the rate and amount of improper payments by the Employment Development Department in calendar years 2023 and 2024?"],
        ["reply", "The department's reply on food aid", RISK, "Does the California Department of Social Services agree that the CalFresh program is high risk, and on what ground?"],
        ["retained", "What stayed on the list", RISK, "Which existing high-risk agencies and statewide issues does the report update?"],
      ],
    },
    {
      key: "gb-benefit-fraud-error",
      snapshots: "snapshots/citizen-doge/gb-benefit-fraud-error",
      title: "How much does the UK overpay in benefits, and is it fraud or error?",
      goal: "the headline rates, what drives them and how sure they are is stated in the Department's own words",
      place: "Great Britain, United Kingdom",
      level: "National",
      summary: "Reads the Department for Work and Pensions' own estimates for the financial year ending 2026, and how it tells fraud from honest mistakes and its own.",
      questions: [
        ["overpaid", "The total overpaid", DWP, "What rate and amount of benefit expenditure was overpaid in the financial year ending 2026, and how does that compare with the year before?"],
        ["underpaid", "The total underpaid", DWP, "What rate and amount of benefit expenditure was underpaid in the financial year ending 2026?"],
        ["split", "Fraud, claimant error and official error", DWP, "What overpayment rates does the department give for fraud, claimant error and official error in the financial year ending 2026?"],
        ["definition", "What counts as fraud", DWP, "What does the release say must be the case for an overpayment to be classified as fraud rather than claimant error?"],
        ["pip", "Personal Independence Payment", DWP, "How did the overpayment rate for Personal Independence Payment change between the financial years ending 2025 and 2026, and what does the release say the rise was due to?"],
      ],
    },
    { key: "us-medicaid-payments", title: "Where do Medicaid payment errors come from?", place: "United States", level: "Federal and state", summary: "Would compare the causes of payment errors that federal and state auditors report for the same program." },
    { key: "us-duplicate-programs", title: "Which federal programs overlap?", place: "United States", level: "Federal", summary: "Would follow GAO's yearly report on duplicated and fragmented programs, and which of its suggestions were acted on." },
    { key: "us-school-districts", title: "What do state auditors find in school districts?", place: "United States", level: "School district", summary: "Would gather published audits of school district spending, one state at a time." },
    { key: "us-county-jails", title: "What do counties pay for jail contracts, and what do auditors find?", place: "United States", level: "County", summary: "Would read county audits of jail services such as health care and phone calls." },
    { key: "ca-auditor-general", title: "What does Canada's Auditor General find on federal contracting?", place: "Canada", level: "National", summary: "Would read the Auditor General's reports on how contracts were awarded and checked." },
    { key: "eu-budget-errors", title: "How much of the EU budget is spent against the rules?", place: "European Union", level: "International", summary: "Would read the European Court of Auditors' yearly error estimate and what drives it." },
  ],
};
