// N0. table_sum@1: recomputes a claimed total from the rows of a pinned
// comma-separated table. Generic: column names, filter and amounts all come
// from the claim, and amounts are added as whole hundredths, never as floats.
import type { ClaimBody, TableAsk, TableFilter, TableSum } from "./objects.ts";
import type { CheckOutcome } from "./text.ts";

export const CHECK_TABLE_SUM = "table_sum@1";

interface TableRecord {
  /** Byte offsets of the record in the table, line break excluded. */
  start: number;
  end: number;
  fields: string[];
}

const [QUOTE, COMMA, LF, CR] = [0x22, 0x2c, 0x0a, 0x0d];
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Reads RFC 4180 records with their byte offsets. Throws on anything malformed: a guess could change a total. */
export function tableRecords(bytes: Uint8Array): TableRecord[] {
  const out: TableRecord[] = [];
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (at < bytes.length) {
    const start = at;
    const fields: string[] = [];
    for (;;) {
      let field = "";
      if (bytes[at] === QUOTE) {
        for (;;) {
          const close = bytes.indexOf(QUOTE, at + 1);
          if (close < 0) throw new Error(`the quoted field at byte ${at} is never closed`);
          field += utf8.decode(bytes.subarray(at + 1, close));
          at = close + 1;
          if (bytes[at] !== QUOTE) break;
          field += '"'; // a doubled quote is one quote character
        }
      } else {
        const from = at;
        while (at < bytes.length && bytes[at] !== COMMA && bytes[at] !== LF && bytes[at] !== CR) {
          if (bytes[at] === QUOTE) throw new Error(`stray quote at byte ${at}`);
          at++;
        }
        field = utf8.decode(bytes.subarray(from, at));
      }
      fields.push(field);
      if (bytes[at] !== COMMA) break;
      at++;
    }
    const end = at;
    if (bytes[at] === CR && bytes[at + 1] === LF) at += 2;
    else if (bytes[at] === LF) at++;
    else if (at < bytes.length) throw new Error(`unexpected character after a field at byte ${at}`);
    if (out.length > 0 && fields.length !== out[0]!.fields.length) {
      throw new Error(`the record at byte ${start} has ${fields.length} fields, the header has ${out[0]!.fields.length}`);
    }
    out.push({ start, end, fields });
  }
  return out;
}

/** An amount as whole hundredths, or null if the text is not a plain decimal with at most two places. */
export function hundredths(text: string): bigint | null {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  return m && BigInt(`${m[1]}${m[2]}${(m[3] ?? "").padEnd(2, "0")}`);
}

export function formatHundredths(value: bigint): string {
  const digits = (value < 0n ? -value : value).toString().padStart(3, "0");
  return `${value < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export type Recomputed = { ok: true; table: TableSum; first: { start: number; end: number } } | { ok: false; reason: string };

/**
 * Answers an ask from the table itself. No total is given if one would rest on
 * a guess: a missing or unreadable amount, a matching row with no key, or a key
 * that stands on more than one row of the table.
 */
export function sumTable(bytes: Uint8Array, ask: TableAsk): Recomputed {
  const no = (reason: string): Recomputed => ({ ok: false, reason });
  let records: TableRecord[];
  try {
    records = tableRecords(bytes);
  } catch (error) {
    return no(`the snapshot is not a readable table: ${(error as Error).message}`);
  }
  const [header, ...rows] = records;
  const column = (name: string) => header!.fields.indexOf(name);
  for (const name of [ask.key, ...ask.where.map((test) => test.column), ...ask.sum]) {
    if (!header || column(name) < 0) return no(`the table has no column ${name}`);
    if (column(name) !== header.fields.lastIndexOf(name)) return no(`the table has two columns named ${name}`);
  }
  const matches = (row: TableRecord, { column: name, op, value }: TableFilter) => {
    const cell = row.fields[column(name)]!;
    return op === "equals" ? cell === value : cell.startsWith(value);
  };
  const seen = new Map<string, number>();
  for (const row of rows) seen.set(row.fields[column(ask.key)]!, (seen.get(row.fields[column(ask.key)]!) ?? 0) + 1);
  const hits = rows.filter((row) => ask.where.every((test) => matches(row, test)));
  if (hits.length === 0) return no("no row of the table matches the filter");
  const totals = ask.sum.map(() => 0n);
  for (const row of hits) {
    const key = row.fields[column(ask.key)]!;
    if (key.trim() === "") return no(`the matching row at byte ${row.start} has no ${ask.key}`);
    if (seen.get(key)! > 1) return no(`${ask.key} ${key} is on ${seen.get(key)} rows, so a total citing it is ambiguous`);
    for (const [i, name] of ask.sum.entries()) {
      const amount = hundredths(row.fields[column(name)]!);
      if (amount === null) return no(`row ${key}: ${name} is missing or not a plain amount`);
      totals[i]! += amount;
    }
  }
  return {
    ok: true,
    table: {
      key: ask.key,
      where: ask.where,
      rows: hits.map((row) => row.fields[column(ask.key)]!),
      sums: ask.sum.map((name, i) => ({ column: name, total: formatHundredths(totals[i]!) })),
    },
    first: { start: hits[0]!.start, end: hits[0]!.end },
  };
}

/** The question a table claim answers: the claim without its rows and totals. */
export const askOf = (table: TableSum): TableAsk => ({ key: table.key, where: table.where, sum: table.sums.map((sum) => sum.column) });

/** The one wording allowed for a table claim, so that its text cannot say more than the check recomputes. */
export function tableProposition({ key, where, rows, sums }: TableSum): string {
  const filter = where.map(({ column, op, value }) => `${column} ${op === "equals" ? "equals" : "starts with"} ${JSON.stringify(value)}`);
  const totals = sums.map(({ column, total }) => `${column} sums to ${total}`);
  return `Where ${filter.join(" and ")}: ${totals.join(" and ")} over ${rows.length} ${rows.length === 1 ? "row" : "rows"} (${key} ${rows.join(", ")}).`;
}

/** Says why a value is not a well-formed table field, or null if it is. */
export function tableProblem(value: unknown): string | null {
  const table = value as TableSum;
  const text = (item: unknown): item is string => typeof item === "string" && item !== "";
  const only = (item: unknown, names: string[]) =>
    typeof item === "object" && item !== null && Object.keys(item).sort().join() === [...names].sort().join();
  if (!only(table, ["key", "where", "rows", "sums"]) || !text(table.key)) return "table must have exactly key, where, rows and sums";
  if (!Array.isArray(table.rows) || table.rows.length === 0 || !table.rows.every(text)) return "table.rows must be a list of row keys";
  if (!Array.isArray(table.where) || table.where.length === 0) return "table.where must be a list of tests";
  for (const test of table.where) {
    if (!only(test, ["column", "op", "value"]) || !text(test.column) || typeof test.value !== "string" || !["equals", "starts_with"].includes(test.op)) {
      return "a table.where test must be {column, op: equals or starts_with, value}";
    }
  }
  if (!Array.isArray(table.sums) || table.sums.length === 0) return "table.sums must be a list of totals";
  if (!table.sums.every((sum) => only(sum, ["column", "total"]) && text(sum.column) && text(sum.total))) return "a table.sums entry must be {column, total}";
  return null;
}

/**
 * The claim's rows are exactly the rows of the snapshot its filter selects, its
 * totals are their exact sums, its quote is the first of those rows, and its
 * proposition says that and nothing else.
 */
export function checkTableSum(bytes: Uint8Array | null, body: ClaimBody): CheckOutcome {
  const fail = (reason: string): CheckOutcome => ({ outcome: "fail", reason });
  if (!bytes) return fail("snapshot is not pinned here");
  const claimed = body.table;
  if (!claimed || tableProblem(claimed)) return fail("the claim carries no well-formed table");
  const actual = sumTable(bytes, askOf(claimed));
  if (!actual.ok) return fail(actual.reason);
  const { table, first } = actual;
  const extra = claimed.rows.find((row) => !table.rows.includes(row));
  if (extra !== undefined) return fail(`cited row ${extra} is not a row the filter selects`);
  const omitted = table.rows.find((row) => !claimed.rows.includes(row));
  if (omitted !== undefined) return fail(`matching row ${omitted} is not cited`);
  if (claimed.rows.join("\n") !== table.rows.join("\n")) return fail("rows must be cited once each, in table order");
  for (const [i, { column, total }] of table.sums.entries()) {
    if (claimed.sums[i]!.total !== total) return fail(`${column} sums to ${total}, the claim says ${claimed.sums[i]!.total}`);
  }
  if (body.start !== first.start || body.end !== first.end) return fail("the quote must be the first cited row");
  if (body.proposition !== tableProposition(claimed)) return fail("the proposition is not the standard wording for this table");
  return { outcome: "pass" };
}
