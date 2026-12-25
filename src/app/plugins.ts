// Composition root: the cause plug-ins this build ships, by short name.
import * as fixture from "../causes/fixture/index.ts";
import * as kyc from "../causes/kyc/index.ts";
import type { Plugin } from "./engine.ts";

export const PLUGINS: Record<string, Plugin> = { kyc, fixture };

export function plugin(name: string): Plugin {
  const found = PLUGINS[name];
  if (!found) throw new Error(`unknown cause plug-in "${name}"; known: ${Object.keys(PLUGINS).join(", ")}`);
  return found;
}
