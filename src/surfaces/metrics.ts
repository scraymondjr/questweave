// L8. Metrics computed from the event log alone. Give this function the events
// (from a database or from a published log) and it needs nothing else.
import { type ChainEvent, type ReviewTrust, reviewTrust, type Trust, type TrustInput, TRUST_OP, workTrust } from "../protocol/index.ts";

export interface Metrics {
  events: number;
  ops: Record<string, number>;
  nodes: number;
  leases: { granted: number; expired: number; released: number };
  results: { accepted: number; rejected: Record<string, number> };
  requestsRejected: Record<string, number>;
  claims: { proposed: number; refused: number; byStatus: Record<string, number>; imported: number };
  checks: { pass: number; fail: number };
  reviews: number;
  canaries: { seeded: number; refused: number; fooled: number };
  /** Planted readings, false and good: how reviewers judged them. */
  planted: { given: number; right: number; wrong: number; cannot_tell: number };
  /** Verified claims per accepted result. */
  verifiedPerResult: number | null;
  parts: { deliverable: string; done: number; total: number }[];
  /** Per person. */
  trust: Record<string, { work: Trust; review: ReviewTrust }>;
}

export function metricsFromLog(events: Pick<ChainEvent, "op" | "object" | "actor" | "after">[]): Metrics {
  const ops: Record<string, number> = {};
  const bump = (record: Record<string, number>, key: string) => (record[key] = (record[key] ?? 0) + 1);
  const m: Metrics = {
    events: events.length, ops, nodes: 0,
    leases: { granted: 0, expired: 0, released: 0 },
    results: { accepted: 0, rejected: {} },
    requestsRejected: {},
    claims: { proposed: 0, refused: 0, byStatus: {}, imported: 0 },
    checks: { pass: 0, fail: 0 },
    reviews: 0,
    canaries: { seeded: 0, refused: 0, fooled: 0 },
    planted: { given: 0, right: 0, wrong: 0, cannot_tell: 0 },
    verifiedPerResult: null, parts: [], trust: {},
  };
  const deliverables = new Map<string, string>();
  const partOf = new Map<string, string>();
  const done = new Set<string>();
  const status = new Map<string, string>();
  const inputs = new Map<string, TrustInput[]>();
  for (const event of events) {
    bump(ops, event.op);
    const after = (event.after ? JSON.parse(event.after) : {}) as Record<string, unknown>;
    const id = event.object.slice(event.object.indexOf(":") + 1);
    switch (event.op) {
      case "deliverable.create":
        deliverables.set(id, String(after.key ?? after.kind));
        break;
      case "part.create":
        partOf.set(id, String(after.deliverable));
        break;
      case "node.register":
        m.nodes++;
        break;
      case "lease.grant":
        m.leases.granted++;
        break;
      case "lease.expire":
        m.leases.expired++;
        break;
      case "lease.release":
        m.leases.released++;
        break;
      case "result.accept":
        m.results.accepted++;
        break;
      case "result.reject":
        bump(m.results.rejected, String(after.reason));
        break;
      case "request.reject":
        bump(m.requestsRejected, String(after.reason));
        break;
      case "claim.propose":
        m.claims.proposed++;
        status.set(id, "proposed");
        break;
      case "claim.refuse":
        m.claims.refused++;
        break;
      case "claim.import":
        m.claims.imported++;
        status.set(id, "imported");
        break;
      case "claim.status":
        status.set(id, String(after.status));
        for (const part of (after.parts as string[] | undefined) ?? []) {
          if (after.status === "verified") done.add(part);
          else done.delete(part);
        }
        break;
      case "check.receipt":
        m.checks[after.outcome === "pass" ? "pass" : "fail"]++;
        break;
      case "review.record":
        m.reviews++;
        break;
      case "canary.seed":
        m.canaries.seeded++;
        break;
      case "canary.outcome":
        m.canaries[after.fooled ? "fooled" : "refused"]++;
        break;
      case "planted.give":
        m.planted.given++;
        break;
      case "planted.outcome":
        m.planted[after.right === null ? "cannot_tell" : after.right ? "right" : "wrong"]++;
        break;
      case TRUST_OP:
        inputs.set(id, [...(inputs.get(id) ?? []), after as unknown as TrustInput]);
        break;
    }
  }
  for (const value of status.values()) bump(m.claims.byStatus, value);
  const verified = m.claims.byStatus.verified ?? 0;
  m.verifiedPerResult = m.results.accepted === 0 ? null : verified / m.results.accepted;
  for (const [uid, name] of deliverables) {
    const parts = [...partOf.entries()].filter(([, deliverable]) => deliverable === uid).map(([part]) => part);
    m.parts.push({ deliverable: name, done: parts.filter((part) => done.has(part)).length, total: parts.length });
  }
  for (const [person, list] of inputs) m.trust[person] = { work: workTrust(list), review: reviewTrust(list) };
  return m;
}
