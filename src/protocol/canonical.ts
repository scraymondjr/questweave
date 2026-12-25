// N0. Canonical JSON in the style of RFC 8785 (JCS): object keys sorted by
// UTF-16 code unit, no insignificant whitespace, ECMAScript number and string
// serialization. Every hash and signature in the engine is taken over this form.

/** Thrown for a value that has no canonical JSON form. */
export class CanonicalError extends Error {}

export function canonical(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new CanonicalError("number is not finite");
      return JSON.stringify(value);
    case "string":
      if (!value.isWellFormed()) throw new CanonicalError("string holds a lone surrogate");
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new CanonicalError(`${typeof value} has no JSON form`);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new CanonicalError("only plain objects are allowed");
  const record = value as Record<string, unknown>;
  const members: string[] = [];
  // The default sort compares UTF-16 code units, as RFC 8785 requires.
  for (const key of Object.keys(record).sort()) {
    const member = record[key];
    if (member === undefined) continue; // as JSON.stringify: an absent member
    members.push(`${canonical(key)}:${canonical(member)}`);
  }
  return `{${members.join(",")}}`;
}

/** Parses JSON text and reports whether it was already in canonical form. */
export function isCanonical(text: string): boolean {
  try {
    return canonical(JSON.parse(text)) === text;
  } catch {
    return false;
  }
}
