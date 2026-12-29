// L3. Sources, pinned snapshot text, claims and links. A claim's hashed body
// names no cause; the row records which cause holds it, and parts point at it.
import type { Charter } from "../charter/index.ts";
import {
  askOf,
  canonical,
  CLAIM,
  type ClaimBody,
  claimProblem,
  contentId,
  objectId,
  RESTS_ON,
  SNAPSHOT,
  type SnapshotBody,
} from "../protocol/index.ts";
import type { Store } from "../store/index.ts";

export type ClaimStatus = "proposed" | "checked" | "verified" | "rejected" | "disputed" | "imported";

export interface ClaimRow {
  id: number;
  uid: string;
  cause_id: number;
  body: ClaimBody;
  snapshot: string;
  class: string;
  status: ClaimStatus;
  origin_hub: string | null;
  node_id: string | null;
  result_uid: string | null;
  created_at: number;
}

export interface SourceRow {
  uid: string;
  key: string;
  snapshot: string;
  body: SnapshotBody;
  rights_status: string;
  origin_hub: string | null;
}

/** What the task a claim comes from asked for: a table total, or a reading of one source. */
export interface Asked {
  table?: unknown;
  question?: unknown;
  snapshot?: string;
  /** Ids of the verified claims it offered to build on. */
  premises?: string[];
}

export type Proposed =
  | { ok: true; uid: string; id: number; duplicate: boolean; class: string }
  | { ok: false; reason: string };

type RawClaim = Omit<ClaimRow, "body"> & { body: string };
const parseClaim = (row: RawClaim): ClaimRow => ({ ...row, body: JSON.parse(row.body) as ClaimBody });

export class Evidence {
  constructor(
    readonly store: Store,
    private readonly charter: Charter,
  ) {}

  /**
   * Pins a snapshot's text for a cause. Refused, and the refusal logged, if the
   * bytes do not hash to the recorded text_sha256.
   */
  pinSnapshot(causeId: number, body: SnapshotBody, text: Uint8Array, originHub: string | null = null): string {
    const refused = this.store.write((now) => {
      const actual = contentId(text);
      if (actual !== body.text_sha256) {
        this.store.log(now, causeId, "engine", "snapshot.refuse", `snapshot:${body.text_sha256}`, null, {
          key: body.key,
          reason: "hash_mismatch",
          actual,
        });
        return `snapshot ${body.key}: text hashes to ${actual}, record says ${body.text_sha256}`;
      }
      const known = this.source(causeId, body.text_sha256);
      if (known) {
        // What this hub's own manifest says now, such as "not safe to quote", replaces what it or another hub said before.
        if (originHub === null && canonical(known.body) !== canonical(body)) {
          this.store.db
            .query("UPDATE sources SET uid = ?, record = ?, rights_status = ? WHERE cause_id = ? AND snapshot = ?")
            .run(objectId(SNAPSHOT, 1, body), canonical(body), body.rights_status, causeId, body.text_sha256);
          this.store.log(now, causeId, "engine", "source.update", `snapshot:${body.text_sha256}`, { source: known.uid }, { source: objectId(SNAPSHOT, 1, body) });
        }
        // Recorded before without its text, by an import.
        this.store.db.query("INSERT OR IGNORE INTO snapshot_texts (hash, bytes) VALUES (?, ?)").run(body.text_sha256, text);
        return null;
      }
      let key = body.key;
      if (this.sourceByKey(causeId, key)) key = `${key}#${body.text_sha256.slice(7, 15)}`;
      const uid = objectId(SNAPSHOT, 1, body);
      this.store.insert(
        "INSERT INTO sources (uid, cause_id, key, snapshot, record, rights_status, origin_hub) VALUES (?, ?, ?, ?, ?, ?, ?)",
        uid,
        causeId,
        key,
        body.text_sha256,
        canonical(body),
        body.rights_status,
        originHub,
      );
      this.store.db.query("INSERT OR IGNORE INTO snapshot_texts (hash, bytes) VALUES (?, ?)").run(body.text_sha256, text);
      this.store.log(now, causeId, "engine", "snapshot.pin", `snapshot:${body.text_sha256}`, null, {
        key,
        source: uid,
        url: body.url,
        retrieved_at: body.retrieved_at,
        raw_sha256: body.raw_sha256,
        rights_status: body.rights_status,
        origin_hub: originHub ?? undefined,
      });
      return null;
    });
    if (refused) throw new Error(refused);
    return body.text_sha256;
  }

  /** Records a source whose text this hub may not hold; claims on it cannot be re-checked here. */
  recordSource(causeId: number, body: SnapshotBody, originHub: string | null): void {
    this.store.write((now) => {
      if (this.source(causeId, body.text_sha256)) return;
      let key = body.key;
      if (this.sourceByKey(causeId, key)) key = `${key}#${body.text_sha256.slice(7, 15)}`;
      const uid = objectId(SNAPSHOT, 1, body);
      this.store.insert(
        "INSERT INTO sources (uid, cause_id, key, snapshot, record, rights_status, origin_hub) VALUES (?, ?, ?, ?, ?, ?, ?)",
        uid, causeId, key, body.text_sha256, canonical(body), body.rights_status, originHub,
      );
      this.store.log(now, causeId, "engine", "source.record", `snapshot:${body.text_sha256}`, null, {
        key, source: uid, url: body.url, origin_hub: originHub ?? undefined, text_held: false,
      });
    });
  }

  /** The pinned text of a snapshot, by content id, or null if this hub does not hold it. */
  snapshotText(snapshot: string): Uint8Array | null {
    const row = this.store.db.query<{ bytes: Uint8Array }, [string]>("SELECT bytes FROM snapshot_texts WHERE hash = ?").get(snapshot);
    return row ? new Uint8Array(row.bytes) : null;
  }

  /** Whether any source with this text is marked not safe to quote: a misread text is misread whichever cause holds it. */
  notSafeToQuote(snapshot: string): boolean {
    return this.store.db.query("SELECT 1 FROM sources WHERE snapshot = ? AND json_extract(record, '$.not_safe_to_quote') = 1").get(snapshot) !== null;
  }

  source(causeId: number, snapshot: string): SourceRow | null {
    return this.sourceWhere("snapshot", causeId, snapshot);
  }

  sourceByKey(causeId: number, key: string): SourceRow | null {
    return this.sourceWhere("key", causeId, key);
  }

  sources(causeId: number): SourceRow[] {
    return this.store.db
      .query<{ uid: string; key: string; snapshot: string; record: string; rights_status: string; origin_hub: string | null }, [number]>(
        "SELECT uid, key, snapshot, record, rights_status, origin_hub FROM sources WHERE cause_id = ? ORDER BY id",
      )
      .all(causeId)
      .map(({ record, ...row }) => ({ ...row, body: JSON.parse(record) as SnapshotBody }));
  }

  /**
   * Records a claim a node proposed and points the given parts at it. Refused
   * (and logged) if the body is malformed, its label is not one the cause
   * configured, its snapshot is not a source of the cause or is not safe to
   * quote, or it does not answer what the task `asked`: a true total of other
   * rows, or a true answer to another question, fills no part.
   */
  proposeClaim(input: { causeId: number; body: unknown; nodeId: string; resultUid: string; partIds: number[]; asked?: Asked }): Proposed {
    const { causeId, nodeId, resultUid, partIds } = input;
    return this.store.write((now) => {
      const refuse = (reason: string): Proposed => {
        this.store.log(now, causeId, nodeId, "claim.refuse", "claim:none", null, { reason, result: resultUid });
        return { ok: false, reason };
      };
      const problem = claimProblem(input.body);
      if (problem) return refuse(problem);
      const body = input.body as ClaimBody;
      const labels = this.charter.config(causeId)?.labels.evidence_type;
      if (labels && !labels.includes(body.evidence_type)) return refuse(`evidence_type ${body.evidence_type} is not configured for this cause`);
      if (!this.source(causeId, body.snapshot)) return refuse("the snapshot is not a pinned source of this cause");
      if (this.notSafeToQuote(body.snapshot)) return refuse("the source is marked not safe to quote");
      if (canonical(body.table ? askOf(body.table) : null) !== canonical(input.asked?.table ?? null)) return refuse("the claim does not answer the table question its task asked");
      if (body.reading?.question !== input.asked?.question) return refuse("the claim does not answer the question its task asked");
      if (body.reading && body.snapshot !== input.asked?.snapshot) return refuse("the reading quotes another source than its task names");
      const restsOn = body.reading?.rests_on ?? [];
      const offered = input.asked?.premises ?? [];
      if (offered.length > 0 && restsOn.length === 0) return refuse("the claim does not say which earlier results it rests on");
      if (restsOn.some((premise) => !offered.includes(premise))) return refuse("the claim rests on a result its task did not offer");
      if (restsOn.some((premise) => this.claim(causeId, premise)?.status !== "verified")) return refuse("a result the claim rests on is no longer verified");
      const uid = objectId(CLAIM, 1, body);
      const existing = this.claim(causeId, uid);
      const id =
        existing?.id ??
        this.store.insert(
          `INSERT INTO claims (uid, cause_id, body, snapshot, class, status, node_id, result_uid, created_at)
           VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`,
          uid,
          causeId,
          canonical(body),
          body.snapshot,
          body.class,
          nodeId,
          resultUid,
          now,
        );
      const parts = this.linkParts(causeId, id, partIds);
      if (!existing) {
        this.store.log(now, causeId, nodeId, "claim.propose", `claim:${uid}`, null, {
          status: "proposed",
          snapshot: body.snapshot,
          class: body.class,
          evidence_type: body.evidence_type,
          result: resultUid,
          parts,
        });
        for (const premise of restsOn) this.link(causeId, uid, premise, RESTS_ON, nodeId);
      }
      return { ok: true, uid, id, duplicate: existing !== null, class: body.class };
    });
  }

  setStatus(causeId: number, uid: string, status: ClaimStatus, actor: string, detail: Record<string, unknown> = {}): void {
    this.store.write((now) => {
      const claim = this.claim(causeId, uid);
      if (!claim) throw new Error(`no claim ${uid}`);
      if (claim.status === status) return;
      this.store.db.query("UPDATE claims SET status = ? WHERE id = ?").run(status, claim.id);
      this.store.log(now, causeId, actor, "claim.status", `claim:${uid}`, { status: claim.status }, {
        status,
        parts: this.partsOf(claim.id).map((part) => part.uid),
        ...detail,
      });
    });
  }

  claim(causeId: number, uid: string): ClaimRow | null {
    const row = this.store.db.query<RawClaim, [number, string]>("SELECT * FROM claims WHERE cause_id = ? AND uid = ?").get(causeId, uid);
    return row && parseClaim(row);
  }

  claims(causeId: number, statuses?: ClaimStatus[]): ClaimRow[] {
    const rows = this.store.db.query<RawClaim, [number]>("SELECT * FROM claims WHERE cause_id = ? ORDER BY id").all(causeId);
    return rows.filter((row) => !statuses || statuses.includes(row.status)).map(parseClaim);
  }

  partsOf(claimId: number): { id: number; uid: string; key: string | null; name: string; deliverable: string }[] {
    return this.store.db
      .query<{ id: number; uid: string; key: string | null; name: string; deliverable: string }, [number]>(
        `SELECT p.id, p.uid, p.key, p.name, coalesce(d.key, d.kind) AS deliverable
         FROM part_claims pc JOIN parts p ON p.id = pc.part_id JOIN deliverables d ON d.id = p.deliverable_id
         WHERE pc.claim_id = ? ORDER BY p.id`,
      )
      .all(claimId);
  }

  /** Verified claims a part points at. */
  verifiedForPart(partId: number): ClaimRow[] {
    return this.store.db
      .query<RawClaim, [number]>(
        `SELECT c.* FROM part_claims pc JOIN claims c ON c.id = pc.claim_id
         WHERE pc.part_id = ? AND c.status = 'verified' ORDER BY c.id`,
      )
      .all(partId)
      .map(parseClaim);
  }

  /** The first verified claim of each part, or null while one of them has none. */
  premises(partIds: number[]): ClaimRow[] | null {
    const claims = partIds.flatMap((id) => this.verifiedForPart(id).slice(0, 1));
    return claims.length === partIds.length ? claims : null;
  }

  /** The bodies of the claims a claim rests on. */
  restsOn(causeId: number, body: ClaimBody): ClaimBody[] {
    return (body.reading?.rests_on ?? []).map((uid) => {
      const claim = this.claim(causeId, uid);
      if (!claim) throw new Error(`no claim ${uid}`);
      return claim.body;
    });
  }

  /** Adds a typed link between two claims of a cause. Returns false if it already existed. */
  link(causeId: number, from: string, to: string, kind: string, actor = "engine"): boolean {
    return this.store.write((now) => {
      if (!this.claim(causeId, from) || !this.claim(causeId, to)) throw new Error("both claims must exist in the cause");
      const added = this.store.db
        .query("INSERT OR IGNORE INTO claim_links (cause_id, from_uid, to_uid, kind) VALUES (?, ?, ?, ?)")
        .run(causeId, from, to, kind).changes;
      if (added) this.store.log(now, causeId, actor, "claim.link", `claim:${from}`, null, { to, kind });
      return added > 0;
    });
  }

  links(causeId: number): { from: string; to: string; kind: string }[] {
    return this.store.db
      .query<{ from: string; to: string; kind: string }, [number]>(
        'SELECT from_uid AS "from", to_uid AS "to", kind FROM claim_links WHERE cause_id = ? ORDER BY id',
      )
      .all(causeId);
  }

  /** Records a claim taken from another hub's bundle, after the importer re-ran its checks. */
  insertImported(causeId: number, body: ClaimBody, originHub: string, detail: Record<string, unknown>): { uid: string; added: boolean } {
    return this.store.write((now) => {
      const uid = objectId(CLAIM, 1, body);
      if (this.claim(causeId, uid)) return { uid, added: false };
      this.store.insert(
        `INSERT INTO claims (uid, cause_id, body, snapshot, class, status, origin_hub, created_at)
         VALUES (?, ?, ?, ?, ?, 'imported', ?, ?)`,
        uid, causeId, canonical(body), body.snapshot, body.class, originHub, now,
      );
      this.store.log(now, causeId, "engine", "claim.import", `claim:${uid}`, null, { status: "imported", origin_hub: originHub, ...detail });
      return { uid, added: true };
    });
  }

  private linkParts(causeId: number, claimId: number, partIds: number[]): string[] {
    for (const partId of partIds) {
      this.store.db.query("INSERT OR IGNORE INTO part_claims (part_id, claim_id, cause_id) VALUES (?, ?, ?)").run(partId, claimId, causeId);
    }
    return this.partsOf(claimId).map((part) => part.uid);
  }

  private sourceWhere(column: "snapshot" | "key", causeId: number, value: string): SourceRow | null {
    const row = this.store.db
      .query<{ uid: string; key: string; snapshot: string; record: string; rights_status: string; origin_hub: string | null }, [number, string]>(
        `SELECT uid, key, snapshot, record, rights_status, origin_hub FROM sources WHERE cause_id = ? AND ${column} = ?`,
      )
      .get(causeId, value);
    if (!row) return null;
    const { record, ...rest } = row;
    return { ...rest, body: JSON.parse(record) as SnapshotBody };
  }
}
