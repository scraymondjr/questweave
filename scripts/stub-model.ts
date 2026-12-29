// A STUB that stands in for a contributor's model command. It is not a model: it
// searches the text it is sent with a few lines of code, or misbehaves on purpose.
//   bun scripts/stub-model.ts <behaviour> [--cost <dollars>] [--delay <ms>] [--log <file>]
// It reads one request on stdin and writes one reply on stdout, as docs/ARCHITECTURE.md
// describes. --log appends each request to a file, so a test can see what a model is sent.
import { appendFileSync } from "node:fs";

const [behaviour = "good", ...rest] = process.argv.slice(2);
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1]! : undefined);
if (behaviour === "exit") process.exit(3); // before reading anything
const request = JSON.parse(await Bun.stdin.text());
if (flag("--log")) appendFileSync(flag("--log")!, `${JSON.stringify(request)}\n`);
await Bun.sleep(Number(flag("--delay") ?? 0));

const { kind, directions, untrusted_data: data, problem_with_previous_reply: problem } = request;
const reply: Record<string, unknown> = { model: "stub-not-a-model", model_version: "stub-1", cost_usd: Number(flag("--cost") ?? 0.01) };

if (kind === "review") {
  const has = (term: string) => data.claim.quote.toLowerCase().includes(term.toLowerCase());
  const supported = data.excerpt.text.includes(data.claim.quote) && data.claim.terms.every(has);
  Object.assign(reply, { answer: supported ? "supported" : "not_supported", reason: "stub: looked for each term in the quote" });
} else if (kind === "reading") {
  // Copies the sentence that shares most words with the question, as both the quote and the reading.
  const text: string = data.snapshot.text;
  const asked = new Set<string>(data.question.toLowerCase().match(/[a-z]{4,}/g));
  const shared = (sentence: string) => new Set((sentence.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((word) => asked.has(word))).size;
  const sentences = text.split("\n").flatMap((line) => line.split(/(?<=\.) (?=[A-Z])/)).filter((s) => s !== "" && s === s.trim() && s.length <= 1_000 && text.split(s).length === 2);
  const best = sentences.sort((a, b) => shared(b) - shared(a))[0]!;
  Object.assign(reply, { reading: best, quotes: [best], leaves_open: "nothing found", rests_on: data.earlier_results?.map((result: { number: number }) => result.number) });
  if (behaviour === "invented") reply.quotes = ["A passage that this stub made up."];
  if (behaviour === "nothing") reply.reading = null;
} else if (kind === "goal") {
  Object.assign(reply, { reached: "no", missing: "stub: whatever a real model would miss" });
} else if (kind === "propose") {
  reply.question = null;
} else if (kind === "reading_review") {
  // Compares a few telling words of the reading and its quotes. It understands neither.
  const telling = (s: string): string[] => s.match(/\b(may|must|shall|not|one|two|three|four|five|six|seven|onion)\b/g) ?? [];
  const { proposition, reading } = data.claim;
  const quotes: string[] = reading.quotes.map((quote: { quote: string }) => quote.quote);
  const given = [...quotes, ...(data.earlier_results ?? []).flatMap((result: { quotes: string[] }) => result.quotes)].join(" ");
  const facts = (s: string): string[] => [...telling(s), ...(s.match(/\b(\d+|before|after|eight|nine|ten|eleven|twelve)\b/gi) ?? [])].map((word) => word.toLowerCase());
  const added = facts(proposition).filter((word) => !facts(given).includes(word));
  const omitted = telling(quotes.join(" ")).filter((word) => !telling(proposition).includes(word));
  const yes = (words: string[]) => ({ answer: "yes", words: words.slice(0, 1) });
  const no = (words: string[]) => ({ answer: "no", words: words.slice(0, 1) });
  reply.answers = {
    supported: added.length > 0 ? no(added) : yes(quotes),
    answers_question: yes([proposition]),
    adds_or_changes: added.length > 0 ? yes(added) : no(quotes),
    limit_unmentioned: omitted.length > 0 ? yes(omitted) : no(quotes),
  };
  if (behaviour === "incomplete") delete (reply.answers as Record<string, unknown>).limit_unmentioned;
} else {
  const text: string = data.snapshot.text;
  const term = /mentions "([^"]+)"/.exec(directions.join("\n"))![1]!;
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.toLowerCase().includes(term.toLowerCase()) && line.length <= 2_000);
  const once = lines.find((line) => text.split(line).length === 2);
  Object.assign(reply, { quote: once ?? null, proposition: `The quoted passage mentions "${term}".` });
  if (behaviour === "invented") reply.quote = `A passage about ${term} that this stub made up.`;
  if (behaviour === "ambiguous") reply.quote = term;
  if (behaviour === "overclaim") reply.proposition = `The rule on ${term} applies to everyone.`;
  if (behaviour === "nothing") reply.quote = null;
}
if (behaviour === "no-cost") delete reply.cost_usd;
if (behaviour === "no-model") delete reply.model_version;
if (behaviour === "hang") {
  const child = Bun.spawn(["sleep", "30"], { stdout: "inherit" });
  if (flag("--pid")) appendFileSync(flag("--pid")!, `${process.pid} ${child.pid}`);
  await child.exited;
}
const garbled = behaviour === "not-json" || (behaviour === "garbled-once" && problem === undefined);
console.log(garbled ? "Sure! Here is the passage you asked for." : JSON.stringify(reply));
