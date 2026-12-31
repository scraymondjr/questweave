// Composition root: turns what a Quest line lists into Quests, and puts the
// Quests of several lines in one order.
import type { CauseConfig, Quest, QuestLine } from "../charter/index.ts";

/** One reading for each question, and room for the swarm to add follow-ups of its own. */
export function questsOf({ name, instruction, promise, evidenceType, intendedUsers, quests }: QuestLine): Quest[] {
  return quests.map(({ questions, snapshots, designs, ...quest }) => {
    if (!questions || !snapshots) return { ...quest, line: name };
    if (!quest.goal) throw new Error(`Quest ${quest.key} does not say when it is done`);
    const config: CauseConfig = {
      key: quest.key,
      charter: `${name}, ${quest.place}: ${quest.title} ${quest.summary} ${promise}`,
      setBy: "owner",
      rulesVersion: "quests-1",
      deliverables: [
        {
          key: "findings",
          kind: "cited findings",
          intendedUsers,
          doneCondition: `Done when ${quest.goal}. A stranger can check each answer against the quoted words`,
          priority: 1,
          parts: questions.map(([key, part]) => ({ key, name: part })),
        },
      ],
      taskTypes: ["reading"],
      labels: { evidence_type: [evidenceType] },
      rubric: { id: "terms-in-quote@1", question: "Does the quoted line contain every term the proposition says it mentions? Answer supported or not_supported.", answers: ["supported", "not_supported"], accept: "supported" },
      review: { reviewers: 2, canaryEvery: 3, decoys: ["lighthouse", "accordion"] },
      followUps: { deliverable: "findings", atOnce: 20 },
      ...(designs ? { designs } : {}),
      templates: questions.map(([key, , source, question]) => ({ key, type: "reading", parts: [key], source, evidenceType, class: "S", branch: quest.key, instruction, params: { question } })),
      extra: { line: name, place: quest.place, level: quest.level, signer: "None named. This Quest makes no judgment of its own; one may not be published without a named signer." },
    };
    return { ...quest, line: name, plugin: { config, snapshots, sources: [...new Set(questions.map(([, , source]) => source))] } };
  });
}

/** One order for all: the first Quest of each line, then the second of each, and so on, so that no line takes every place. */
export function lineUp(lines: QuestLine[]): Quest[] {
  const lists = lines.map(questsOf);
  const longest = Math.max(...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? [])).flat();
}
