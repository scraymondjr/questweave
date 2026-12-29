// N0: canonical JSON, content ids, Ed25519 envelopes, the normalizer and the
// deterministic checkers, the hash chain, and the trust formula.
import { expect, test } from "bun:test";
import {
  canonical,
  CanonicalError,
  type ChainEvent,
  checkQuoteOffset,
  checkSnapshotHash,
  type ClaimBody,
  claimProblem,
  contentId,
  eventHash,
  generateKeyPair,
  GENESIS_OP,
  GENESIS_PREV,
  isCanonical,
  isContentId,
  isKeyId,
  isUlid,
  jsonId,
  normalizeText,
  objectId,
  open,
  seal,
  signText,
  reviewTrust,
  type TrustInput,
  trustScore,
  workTrust,
  ulid,
  verifyChain,
  verifyText,
} from "../src/protocol/index.ts";

test("canonical JSON sorts keys, drops white space, and does not depend on insertion order", () => {
  expect(canonical({ b: 1, a: [true, null, "x"], c: { z: 1, y: 2 } })).toBe('{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":1}}');
  expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
  expect(canonical({ a: undefined, b: 1 })).toBe('{"b":1}');
});

test("canonical JSON follows RFC 8785 on key order, numbers and strings", () => {
  // The RFC's own sorting example: order is by UTF-16 code unit, not code point.
  const keys = { "\u20ac": 1, "\r": 2, "\ufb33": 3, "1": 4, "\ud83d\ude00": 5, "\u0080": 6, "\u00f6": 7 };
  expect(canonical(keys)).toBe('{"\\r":2,"1":4,"\u0080":6,"\u00f6":7,"\u20ac":1,"\ud83d\ude00":5,"\ufb33":3}');
  expect(canonical([1e21, 1.5, -0, 100, 1e-7, 0.000001])).toBe("[1e+21,1.5,0,100,1e-7,0.000001]");
  expect(canonical("\u2028\"\\\n\u00e9")).toBe('"\u2028\\"\\\\\\n\u00e9"');
});

test("canonical JSON refuses values with no JSON form", () => {
  for (const bad of [NaN, Infinity, undefined, () => 1, 1n, new Date(), new Map(), "\ud800", [undefined]]) {
    expect(() => canonical(bad)).toThrow(CanonicalError);
  }
  expect(isCanonical('{"a":1,"b":2}')).toBe(true);
  expect(isCanonical('{"b":2,"a":1}')).toBe(false);
  expect(isCanonical('{"a": 1}')).toBe(false);
});

test("content ids are sha256:<hex> of the bytes, and of the canonical form for JSON", () => {
  expect(contentId("abc")).toBe("sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(contentId(new TextEncoder().encode("abc"))).toBe(contentId("abc"));
  expect(jsonId({ b: 1, a: 2 })).toBe(contentId('{"a":2,"b":1}'));
  expect(isContentId(contentId(""))).toBe(true);
  expect(isContentId("sha256:ABC")).toBe(false);
  expect(objectId("T", 1, { x: 1 })).toBe(contentId('{"body":{"x":1},"type":"T","v":1}'));
  expect(objectId("T", 1, { x: 1 })).not.toBe(objectId("T", 2, { x: 1 }));
});

test("node ids are key-shaped and signatures verify only for the right key and the exact text", () => {
  const a = generateKeyPair();
  const b = generateKeyPair();
  expect(isKeyId(a.id)).toBe(true);
  expect(a.id).toMatch(/^ed25519:[A-Za-z0-9_-]{43}$/);
  const sig = signText(a, "hello");
  expect(verifyText(a.id, "hello", sig)).toBe(true);
  expect(verifyText(a.id, "hello!", sig)).toBe(false);
  expect(verifyText(b.id, "hello", sig)).toBe(false);
  expect(verifyText(a.id, "hello", signText(b, "hello"))).toBe(false);
  for (const junk of [null, "", "x", sig.slice(1), `${sig}A`, 5]) expect(verifyText(a.id, "hello", junk)).toBe(false);
  for (const junk of [null, "node-1", "ed25519:short", 7]) expect(verifyText(junk, "hello", sig)).toBe(false);
});

test("an envelope opens only if its signature covers its exact type, version and body", () => {
  const pair = generateKeyPair();
  const sealed = seal(pair, "Result", 1, { lease: "L", payload: { n: 1 } });
  const opened = open(JSON.parse(JSON.stringify(sealed)));
  expect(opened.ok && opened.id).toBe(objectId("Result", 1, { lease: "L", payload: { n: 1 } }));
  const altered = [
    { ...sealed, body: { lease: "L", payload: { n: 2 } } },
    { ...sealed, type: "Heartbeat" },
    { ...sealed, v: 2 },
    { ...sealed, signer: generateKeyPair().id },
    { ...sealed, sig: seal(generateKeyPair(), "Result", 1, sealed.body).sig },
  ];
  for (const bad of altered) expect(open(bad)).toMatchObject({ ok: false, reason: "bad_signature" });
  for (const junk of [null, 1, "x", [], {}, { ...sealed, body: 5 }, { ...sealed, body: [] }, { ...sealed, type: 1 }]) {
    expect(open(junk)).toMatchObject({ ok: false, reason: "malformed" });
  }
  // Key order in the received JSON does not matter: the signature is over the canonical form.
  expect(open({ sig: sealed.sig, signer: sealed.signer, body: { payload: { n: 1 }, lease: "L" }, v: 1, type: "Result" }).ok).toBe(true);
});

test("a ULID is 26 Crockford characters, time first", () => {
  const first = ulid(1_000);
  const later = ulid(2_000_000);
  expect(isUlid(first)).toBe(true);
  expect(first.slice(0, 10) < later.slice(0, 10)).toBe(true);
  expect(ulid(1_000)).not.toBe(first);
});

test("text-v1 normalizes Unicode form and white space, and nothing else", () => {
  expect(normalizeText("  a\u00a0 b\n\n\tc  ")).toBe("a b c");
  expect(normalizeText("e\u0301")).toBe("\u00e9");
  expect(normalizeText("Bank\u2019s  \u201cRule\u201d")).toBe("Bank\u2019s \u201cRule\u201d");
  expect(normalizeText("ABC")).not.toBe(normalizeText("abc"));
});

const text = new TextEncoder().encode("Sow seed in sp\u00e9cial   pots.\nWater at the base.\n");
const snapshot = contentId(text);
const at = (quote: string) => {
  const start = Buffer.from(text).indexOf(quote);
  return { start, end: start + Buffer.byteLength(quote) };
};
const claim = (over: Partial<ClaimBody> = {}): ClaimBody => ({
  snapshot,
  quote: "Water at the base.",
  ...at("Water at the base."),
  proposition: "p",
  evidence_type: "instruction",
  class: "D",
  normalizer: "text-v1",
  ...over,
});

test("snapshot hash check: exact bytes pass, any other bytes fail", () => {
  expect(checkSnapshotHash(text, snapshot)).toEqual({ outcome: "pass" });
  const flipped = text.slice();
  flipped[3]! ^= 1;
  expect(checkSnapshotHash(flipped, snapshot).outcome).toBe("fail");
  expect(checkSnapshotHash(text.slice(0, -1), snapshot).outcome).toBe("fail");
  expect(checkSnapshotHash(null, snapshot).outcome).toBe("fail");
  expect(checkSnapshotHash(text, "md5:abc").outcome).toBe("fail");
});

test("quote check passes only for the exact quote at the exact byte offsets", () => {
  expect(checkQuoteOffset(text, claim())).toEqual({ outcome: "pass" });
  // White space inside the quote may differ; that is all the normalizer forgives.
  const spaced = "sp\u00e9cial   pots.";
  expect(checkQuoteOffset(text, claim({ quote: "sp\u00e9cial pots.", ...at(spaced) })).outcome).toBe("pass");
  expect(checkQuoteOffset(text, claim({ quote: "spe\u0301cial pots.", ...at(spaced) })).outcome).toBe("pass");
});

test("a bad quote, a wrong offset or an altered snapshot fails", () => {
  const good = claim();
  const fails = (body: ClaimBody, bytes: Uint8Array | null = text) => {
    const result = checkQuoteOffset(bytes, body);
    expect(result.outcome).toBe("fail");
    return result.reason;
  };
  expect(fails({ ...good, quote: "Water at the bass." })).toContain("does not match");
  expect(fails({ ...good, quote: "water at the base." })).toContain("does not match");
  expect(fails({ ...good, start: good.start + 1 })).toContain("does not match");
  expect(fails({ ...good, start: good.start - 1 })).toContain("white space");
  expect(fails({ ...good, end: good.end + 1 })).toContain("white space");
  expect(fails({ ...good, end: good.end - 1 })).toContain("does not match");
  expect(fails({ ...good, start: good.start + 30, end: good.end + 30 })).toContain("outside");
  expect(fails({ ...good, start: -1 })).toContain("outside");
  expect(fails({ ...good, start: 5, end: 5 })).toContain("outside");
  expect(fails({ ...good, start: 1.5 })).toContain("outside");
  expect(fails({ ...good, quote: "   " })).toContain("empty");
  expect(fails(good, null)).toContain("not pinned");
  // Offsets that cut the two-byte "é" in half, at either end.
  const e = Buffer.from(text).indexOf("\u00e9");
  expect(fails({ ...good, quote: "x", start: e + 1, end: e + 4 })).toContain("character boundaries");
  expect(fails({ ...good, quote: "sp", start: e - 2, end: e + 1 })).toContain("character boundaries");
  // One changed byte inside the quoted span of the snapshot.
  const altered = text.slice();
  altered[good.start + 2] = 0x58;
  expect(fails(good, altered)).toContain("does not match");
});

test("a claim body is refused unless it has exactly the portable fields", () => {
  expect(claimProblem(claim())).toBeNull();
  expect(claimProblem(claim({ terms: ["base"], stance: "for" }))).toBeNull();
  expect(claimProblem({ ...claim(), cause_id: 1 })).toContain("unknown claim field cause_id");
  expect(claimProblem({ ...claim(), notes: "x" })).toContain("unknown claim field notes");
  expect(claimProblem({ ...claim(), snapshot: "abc" })).toContain("snapshot");
  expect(claimProblem({ ...claim(), quote: " " })).toContain("quote");
  expect(claimProblem({ ...claim(), class: "J" })).toContain("class");
  expect(claimProblem({ ...claim(), normalizer: "other" })).toContain("normalizer");
  expect(claimProblem({ ...claim(), terms: [""] })).toContain("terms");
  expect(claimProblem(null)).toContain("not an object");
});

function chain(count: number): ChainEvent[] {
  const events: ChainEvent[] = [];
  for (let seq = 1; seq <= count; seq++) {
    const partial = {
      seq,
      at: 1000 + seq,
      cause: seq > 1 ? "01CAUSE" : null,
      actor: "engine",
      op: seq === 1 ? GENESIS_OP : "task.create",
      object: `task:${seq}`,
      before: null,
      after: JSON.stringify({ n: seq }),
      prev_hash: events.at(-1)?.hash ?? GENESIS_PREV,
    };
    events.push({ ...partial, hash: eventHash(partial) });
  }
  return events;
}

test("the hash chain verifies, and detects an altered, removed or reordered event", () => {
  const good = chain(6);
  expect(verifyChain(good)).toMatchObject({ ok: true, events: 6, head: good[5]!.hash, problems: [] });
  const altered = good.map((event, i) => (i === 2 ? { ...event, after: '{"n":99}' } : event));
  expect(verifyChain(altered).problems).toEqual(["event #3: content does not match its hash"]);
  for (const field of ["at", "actor", "op", "object", "cause", "before"] as const) {
    const changed = good.map((event, i) => (i === 3 ? { ...event, [field]: field === "at" ? 1 : "changed" } : event));
    expect(verifyChain(changed).ok).toBe(false);
  }
  const removed = good.filter((_, i) => i !== 2);
  expect(verifyChain(removed).problems).toContain("event #4: expected seq 3 (an event is missing or out of order)");
  expect(verifyChain(removed).problems).toContain("event #4: prev_hash does not match the event before it");
  const reordered = [good[0]!, good[1]!, good[3]!, good[2]!, good[4]!, good[5]!];
  expect(verifyChain(reordered).ok).toBe(false);
  expect(verifyChain(good.slice(1)).problems[0]).toContain("expected seq 1");
  expect(verifyChain([]).ok).toBe(false);
});

test("re-hashing a changed event still breaks the chain at the next event", () => {
  const good = chain(4);
  const forged = { ...good[1]!, after: '{"n":7}' };
  forged.hash = eventHash(forged);
  const report = verifyChain([good[0]!, forged, good[2]!, good[3]!]);
  expect(report.problems).toEqual(["event #3: prev_hash does not match the event before it"]);
});

test("events cut off the end are noticed only against a checkpoint", () => {
  const good = chain(6);
  const cut = good.slice(0, 4);
  expect(verifyChain(cut).ok).toBe(true);
  expect(verifyChain(cut, { seq: 6, head: good[5]!.hash }).problems).toEqual(["checkpoint: event #6 is missing"]);
  expect(verifyChain(good, { seq: 6, head: good[5]!.hash }).ok).toBe(true);
  expect(verifyChain(good, { seq: 6, head: good[4]!.hash }).ok).toBe(false);
});

test("trust is (1 + good) / (2 + good + bad), with a failed canary weighing 4", () => {
  expect(trustScore([]).score).toBe(0.5);
  expect(trustScore([{ kind: "check", good: true }]).score).toBeCloseTo(2 / 3);
  expect(trustScore([{ kind: "check", good: false }]).score).toBeCloseTo(1 / 3);
  expect(trustScore([{ kind: "canary", good: false }])).toMatchObject({ score: 1 / 6, canaryFails: 1, bad: 4 });
  const mixed = trustScore([{ kind: "canary", good: true }, { kind: "audit", good: true }, { kind: "canary", good: false }]);
  expect(mixed.score).toBeCloseTo(3 / 8);
});

const seen = (area: TrustInput["area"], kind: TrustInput["kind"], good: boolean): TrustInput => ({ area, kind, good, ref: "x" });

test("review rights: work never counts, a failed canary always bars, and the way back is exact", () => {
  const fail = seen("review", "canary", false);
  const pass = seen("review", "canary", true);
  const quote = seen("work", "check", true);
  expect(reviewTrust([])).toMatchObject({ allowed: true, owed: 0 });
  expect(reviewTrust([fail, ...Array<TrustInput>(50).fill(quote)])).toMatchObject({ score: 1 / 6, allowed: false, owed: 3 });
  expect(workTrust([fail, quote]).score).toBeCloseTo(2 / 3); // nor does reviewing count as work
  expect([1, 2, 3].map((n) => reviewTrust([fail, ...Array<TrustInput>(n).fill(pass)]).allowed)).toEqual([false, false, true]);
  // A human's audit that finds a review right counts like a passed canary.
  expect(reviewTrust([fail, pass, seen("review", "audit", true), pass]).allowed).toBe(true);
  // A long good record does not excuse a failed canary; passes before it do not pay it off.
  expect(reviewTrust([...Array<TrustInput>(20).fill(pass), fail])).toMatchObject({ allowed: false, owed: 3 });
  // A second failure costs more: the score has to climb back as well.
  expect(reviewTrust([fail, pass, pass, pass, fail])).toMatchObject({ allowed: false, owed: 3 });
  expect(reviewTrust([fail, fail])).toMatchObject({ allowed: false, owed: 5 });
});
