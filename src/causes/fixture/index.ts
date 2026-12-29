// L6 cause plug-in: a tiny gardening guide. It exists to show that the same
// loader, queue, checks and export work for a cause from an unrelated domain,
// with its own deliverables, parts, task types and labels.
import type { CauseConfig } from "../../charter/index.ts";

/** Folder of this cause's pinned source snapshots, relative to the repository root. */
export const snapshots = "snapshots/fixture";

export const config: CauseConfig = {
  key: "garden-guide",
  charter: "A short, sourced growing guide for a small vegetable garden, and the notes it was built from.",
  setBy: "owner",
  rulesVersion: "garden-rules-1",
  deliverables: [
    {
      key: "guide",
      kind: "guide",
      intendedUsers: "First-time gardeners",
      doneCondition: "Every step in the guide quotes a pinned note",
      priority: 2,
      parts: [
        { key: "tomato/sowing", name: "Tomatoes: when to sow" },
        { key: "tomato/watering", name: "Tomatoes: how to water" },
      ],
    },
    {
      key: "notes-base",
      kind: "notes",
      intendedUsers: "Anyone writing another guide",
      doneCondition: "Notes exported with their sources",
      priority: 1,
      dependsOn: "guide",
      parts: [
        { key: "notes/tomato", name: "Collected tomato notes" },
        { key: "notes/elsewhere", name: "Reference material imported from other causes", isExploration: true },
      ],
    },
    {
      key: "seed-sheet",
      kind: "guide",
      intendedUsers: "Growers who save their own seed",
      doneCondition: "Every answer reads a pinned rule and was reviewed by two people",
      priority: 1,
      parts: [{ key: "seeds/keeping", name: "Seeds: how long to keep a seed lot" }],
    },
  ],
  taskTypes: ["note_fact", "reading"],
  labels: {
    evidence_type: ["instruction", "observation"],
    season: ["spring", "summer", "autumn", "winter"],
  },
  rubric: {
    id: "terms-in-quote@1",
    question: "Does the quoted line contain every term the proposition says it mentions? Answer supported or not_supported.",
    answers: ["supported", "not_supported"],
    accept: "supported",
  },
  review: { reviewers: 2, canaryEvery: 3, decoys: ["submarine", "glacier"] },
  templates: [
    {
      key: "tomato-sowing",
      type: "note_fact",
      parts: ["tomato/sowing", "notes/tomato"],
      source: "tomato-notes",
      evidenceType: "instruction",
      class: "S",
      branch: "tomato",
      instruction: "Find the line that says when to sow. Copy it exactly and give its byte offsets.",
      params: { anchor: "six weeks" },
    },
    {
      key: "tomato-watering",
      type: "note_fact",
      parts: ["tomato/watering"],
      source: "tomato-notes",
      evidenceType: "instruction",
      class: "D",
      branch: "tomato",
      instruction: "Find the line that says how to water. Copy it exactly and give its byte offsets.",
      params: { anchor: "Water at the base" },
      links: [{ kind: "depends_on", to: "tomato-sowing" }],
    },
    {
      key: "seed-keeping",
      type: "reading",
      parts: ["seeds/keeping"],
      source: "seed-rules",
      evidenceType: "instruction",
      class: "S",
      branch: "seeds",
      instruction: "Answer the question from the pinned rules alone, and quote every passage the answer depends on.",
      params: { question: "How long must a grower keep each seed lot, and from which day is that counted?" },
    },
  ],
};
