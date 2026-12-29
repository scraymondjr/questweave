// N0. Makes false readings out of good ones by changing one fact, so that a hub
// can test its reviewers without a person writing every test. Pure functions.
import type { ClaimBody } from "./objects.ts";

const NUMBERS = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** How many wrong numbers are tried for each right one. */
const WRONG_NUMBERS = 2;

/** The wrong words for a word, and the words in a quote that show the right one. */
function changes(word: string): { wrong: string[]; shownBy: RegExp } | null {
  const lower = word.toLowerCase();
  const at = NUMBERS.indexOf(lower);
  const others = (all: string[], from: number) => all.map((_, i) => all[(from + i + 1) % all.length]!).filter((other) => other !== lower);
  if (at >= 0) return { wrong: others(NUMBERS, at), shownBy: new RegExp(`\\b${lower}\\b`, "i") };
  if (/^\d{1,3}$/.test(word)) return { wrong: [1, 2, 3, 4].map((more) => String(Number(word) + more)), shownBy: new RegExp(`(?<![\\w.(])${word}(?![\\w)])`) };
  if (lower === "must" || lower === "shall") return { wrong: ["may"], shownBy: /\b(must|shall)\b/i };
  if (lower === "before") return { wrong: ["after"], shownBy: /\b(before|prior to)\b/i };
  return null;
}

/**
 * Every false version of a reading that differs from it in one word: a number, a
 * duty or an order in time. Only a word that a quote bears out is changed, and
 * never to one the quotes also have where that could make it true. They are false
 * if the reading is true; that is all a hub can know of them.
 */
export function spoiled(body: ClaimBody): ClaimBody[] {
  const { proposition, reading } = body;
  if (!reading) return [];
  const quotes = reading.quotes.map((quote) => quote.quote).join("\n");
  const made: ClaimBody[] = [];
  // Not a citation such as "5318(h)" or "(a)(3)", and not "must not", whose "may not" would mean the same.
  for (const match of proposition.matchAll(/(?<![\w.(§-])(\d{1,3}|[A-Za-z]+)(?![\w(-]|\.\d| (?:not|only|never)\b)/g)) {
    const word = match[1]!;
    const change = changes(word);
    if (!change || !change.shownBy.test(quotes)) continue;
    const number = !/^(must|shall|before)$/i.test(word);
    const wrong = change.wrong.filter((other) => !number || !new RegExp(`\\b${other}\\b`, "i").test(`${quotes}\n${proposition}`)).slice(0, WRONG_NUMBERS);
    for (const other of wrong) {
      const same = word[0] === word[0]!.toUpperCase() ? other[0]!.toUpperCase() + other.slice(1) : other;
      made.push({ ...body, proposition: proposition.slice(0, match.index) + same + proposition.slice(match.index + word.length) });
    }
  }
  return made;
}
