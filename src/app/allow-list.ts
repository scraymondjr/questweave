// The operator's allow-list: a JSON object from person to the keys that person
// runs, e.g. {"p-1": ["ed25519:..."], "p-2": ["ed25519:...", "ed25519:..."]}.
// Anything wrong with the file is an error, so that a hub given a bad list does
// not start. It must never fall back to letting any key in.
import { readFileSync } from "node:fs";
import { isKeyId, isPersonId } from "../protocol/index.ts";

/** Reads the list as key -> person, or throws saying what is wrong with it. */
export function readAllowList(path: string): Map<string, string> {
  const refuse = (why: string): never => {
    throw new Error(`allow-list ${path}: ${why}`);
  };
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    refuse(`cannot be read (${(error as Error).message})`);
  }
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    refuse("is not JSON");
  }
  if (typeof list !== "object" || list === null || Array.isArray(list)) refuse('must be an object from person to keys, e.g. {"p-1": ["ed25519:..."]}');
  const people = new Map<string, string>();
  for (const [person, keys] of Object.entries(list as object)) {
    if (!isPersonId(person)) refuse(`${JSON.stringify(person)} is not a person id; use "p-" and a number, never a name`);
    if (!Array.isArray(keys) || keys.length === 0) refuse(`${person} has no list of keys`);
    for (const key of keys) {
      if (!isKeyId(key)) refuse(`${person} has something that is not a key id: ${JSON.stringify(key)}`);
      if (people.has(key)) refuse(`key ${key} is listed twice`);
      people.set(key, person);
    }
  }
  if (people.size === 0) refuse("names nobody");
  return people;
}
