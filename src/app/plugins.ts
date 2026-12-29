// Composition root: the cause plug-ins this build ships, by short name.
import { line as citizenDoge } from "../causes/citizen-doge/index.ts";
import * as fixture from "../causes/fixture/index.ts";
import { line as kycLine } from "../causes/kyc/quests.ts";
import * as kyc from "../causes/kyc/index.ts";
import type { QuestLine } from "../charter/index.ts";
import type { Plugin } from "./engine.ts";
import { questsOf } from "./quests.ts";

/** What the swarm is put to, by short name. */
export const QUEST_LINES: Record<string, QuestLine> = { kyc: kycLine, "citizen-doge": citizenDoge };

const quests = Object.values(QUEST_LINES).flatMap(questsOf).flatMap((quest) => (quest.plugin ? [[quest.key, quest.plugin] as const] : []));
export const PLUGINS: Record<string, Plugin> = { kyc, fixture, ...Object.fromEntries(quests) };

export function plugin(name: string): Plugin {
  const found = PLUGINS[name];
  if (!found) throw new Error(`unknown cause plug-in "${name}"; known: ${Object.keys(PLUGINS).join(", ")}`);
  return found;
}
