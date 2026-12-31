// L1. Causes, deliverables and parts, and the loader that turns a cause
// plug-in's config into rows. A charter with no deliverable is refused.
import { canonical, CHARTER, objectId, MIN_REVIEWERS, READING_TASK } from "../protocol/index.ts";
import { isText, type Store } from "../store/index.ts";
import type { CauseConfig } from "./config.ts";

/** Thrown when a create or load operation is refused. */
export class QueueError extends Error {
  constructor(
    readonly code: "no_part" | "unknown_part" | "unknown_cause" | "unknown_deliverable" | "no_deliverable" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

export function requireText(fields: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(fields)) {
    if (!isText(value)) throw new QueueError("invalid", `${name} must be non-empty text`);
  }
}

export interface LoadedCause {
  causeId: number;
  causeUid: string;
  charterHash: string;
  /** False when the same charter was already loaded into this database. */
  created: boolean;
  deliverables: Record<string, number>;
  parts: Record<string, number>;
}

export interface CauseRow {
  id: number;
  uid: string;
  key: string | null;
  charter: string;
  set_by: string;
  rules_version: string;
  charter_hash: string | null;
}

export class Charter {
  constructor(
    readonly store: Store,
    /** Recorded in the event log for create operations. */
    private readonly actor = "owner",
  ) {}

  createCause(input: { charter: string; setBy: string; rulesVersion: string }): number {
    const { charter, setBy, rulesVersion } = input;
    requireText({ charter, setBy, rulesVersion });
    return this.store.write((now) => this.insertCause(now, null, charter, setBy, rulesVersion, null, null));
  }

  createDeliverable(input: {
    causeId: number;
    kind: string;
    intendedUsers: string;
    doneCondition: string;
    priority: number;
    dependsOn?: number;
    key?: string;
  }): number {
    const { causeId, kind, intendedUsers, doneCondition, priority, dependsOn, key } = input;
    requireText({ kind, intendedUsers, doneCondition });
    return this.store.write((now) => {
      if (!this.causeExists(causeId)) throw new QueueError("unknown_cause", `no cause ${causeId}`);
      if (dependsOn !== undefined && this.deliverableCause(dependsOn) !== causeId) {
        throw new QueueError("unknown_deliverable", `no deliverable ${dependsOn} in cause ${causeId}`);
      }
      const uid = this.store.uid(now);
      const id = this.store.insert(
        `INSERT INTO deliverables (uid, cause_id, key, kind, intended_users, done_condition, priority, depends_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        uid,
        causeId,
        key ?? null,
        kind,
        intendedUsers,
        doneCondition,
        priority,
        dependsOn ?? null,
      );
      this.store.log(now, causeId, this.actor, "deliverable.create", `deliverable:${uid}`, null, {
        key,
        kind,
        intended_users: intendedUsers,
        done_condition: doneCondition,
        priority,
        depends_on: dependsOn === undefined ? undefined : this.uidOf("deliverables", dependsOn),
      });
      return id;
    });
  }

  createPart(input: { deliverableId: number; name: string; isExploration?: boolean; key?: string }): number {
    const { deliverableId, name, isExploration = false, key } = input;
    requireText({ name });
    return this.store.write((now) => {
      const causeId = this.deliverableCause(deliverableId);
      if (causeId === undefined) {
        throw new QueueError("unknown_deliverable", `no deliverable ${deliverableId}`);
      }
      const uid = this.store.uid(now);
      const id = this.store.insert(
        "INSERT INTO parts (uid, cause_id, deliverable_id, key, name, is_exploration) VALUES (?, ?, ?, ?, ?, ?)",
        uid,
        causeId,
        deliverableId,
        key ?? null,
        name,
        isExploration ? 1 : 0,
      );
      this.store.log(now, causeId, this.actor, "part.create", `part:${uid}`, null, {
        key,
        deliverable: this.uidOf("deliverables", deliverableId),
        name,
        is_exploration: isExploration,
      });
      return id;
    });
  }

  /**
   * Loads a cause from its config. Refused, and the refusal logged, if the
   * charter names no deliverable or is otherwise malformed. Loading the same
   * charter again returns the existing cause. With `amend` a changed goal is taken over and logged.
   */
  load(config: CauseConfig, amend = false): LoadedCause {
    const outcome = this.store.write((now) => {
      const refusal = charterRefusal(config);
      let charterHash: string | null = null;
      try {
        charterHash = objectId(CHARTER, 1, config);
      } catch {
        // A config with no canonical form is refused below as invalid.
      }
      const key = isText(config?.key) ? config.key : "none";
      const refuse = (error: QueueError) => {
        this.store.log(now, null, this.actor, "charter.refuse", `charter:${key}`, null, {
          reason: error.code,
          detail: error.message,
          charter_hash: charterHash,
        });
        return error;
      };
      if (refusal) return refuse(refusal);
      if (!charterHash) return refuse(new QueueError("invalid", "the charter has no canonical JSON form"));
      const existing = this.causeByKey(config.key);
      if (existing) {
        if (existing.charter_hash !== charterHash) {
          if (amend && this.amend(now, existing, config, charterHash)) return this.loaded(existing.id, false);
          return refuse(new QueueError("invalid", `cause ${config.key} is already loaded with a different charter`));
        }
        return this.loaded(existing.id, false);
      }
      const causeId = this.insertCause(now, config.key, config.charter, config.setBy, config.rulesVersion, charterHash, canonical(config));
      const deliverables: Record<string, number> = {};
      for (const d of config.deliverables) {
        const id = this.createDeliverable({
          causeId,
          key: d.key,
          kind: d.kind,
          intendedUsers: d.intendedUsers,
          doneCondition: d.doneCondition,
          priority: d.priority,
          dependsOn: d.dependsOn === undefined ? undefined : deliverables[d.dependsOn],
        });
        deliverables[d.key] = id;
        for (const part of d.parts) {
          this.createPart({ deliverableId: id, key: part.key, name: part.name, isExploration: part.isExploration });
        }
      }
      return this.loaded(causeId, true);
    });
    // Thrown outside the transaction so the logged refusal is kept.
    if (outcome instanceof QueueError) throw outcome;
    return outcome;
  }

  /** Takes a new goal, or new rules for what its people may add, for a cause at work. What it asks and how answers are checked stay as they were, so what was done still counts. */
  private amend(now: number, existing: CauseRow, config: CauseConfig, charterHash: string): boolean {
    const was = this.config(existing.id)!;
    const fixed = ({ charter: _, followUps: _f, designs: _d, deliverables, ...rest }: CauseConfig) => canonical({ ...rest, deliverables: deliverables.map(({ doneCondition: _c, ...deliverable }) => deliverable) });
    if (fixed(was) !== fixed(config)) return false;
    this.store.db.query("UPDATE causes SET charter = ?, charter_hash = ?, config = ? WHERE id = ?").run(config.charter, charterHash, canonical(config), existing.id);
    for (const { key, doneCondition } of config.deliverables) this.store.db.query("UPDATE deliverables SET done_condition = ? WHERE cause_id = ? AND key = ?").run(doneCondition, existing.id, key);
    const goals = (c: CauseConfig) => c.deliverables.map((deliverable) => deliverable.doneCondition);
    this.store.log(now, existing.id, this.actor, "charter.amend", `cause:${existing.uid}`, { charter_hash: existing.charter_hash, done: goals(was) }, { charter_hash: charterHash, charter: config.charter, done: goals(config) });
    return true;
  }

  causeExists(id: number): boolean {
    return this.store.db.query("SELECT 1 FROM causes WHERE id = ?").get(id) !== null;
  }

  cause(id: number): CauseRow | null {
    return this.store.db
      .query<CauseRow, [number]>("SELECT id, uid, key, charter, set_by, rules_version, charter_hash FROM causes WHERE id = ?")
      .get(id);
  }

  causeByKey(key: string): CauseRow | null {
    return this.store.db
      .query<CauseRow, [string]>("SELECT id, uid, key, charter, set_by, rules_version, charter_hash FROM causes WHERE key = ? OR uid = ?1")
      .get(key);
  }

  causes(): CauseRow[] {
    return this.store.db
      .query<CauseRow, []>("SELECT id, uid, key, charter, set_by, rules_version, charter_hash FROM causes ORDER BY id")
      .all();
  }

  /** The config a cause was loaded from, or null for a cause created piecemeal. */
  config(causeId: number): CauseConfig | null {
    const row = this.store.db.query<{ config: string | null }, [number]>("SELECT config FROM causes WHERE id = ?").get(causeId);
    return row?.config ? (JSON.parse(row.config) as CauseConfig) : null;
  }

  deliverableCause(id: number): number | undefined {
    return this.store.db
      .query<{ cause_id: number }, [number]>("SELECT cause_id FROM deliverables WHERE id = ?")
      .get(id)?.cause_id;
  }

  partId(causeId: number, key: string): number | undefined {
    return this.store.db
      .query<{ id: number }, [number, string]>("SELECT id FROM parts WHERE cause_id = ? AND key = ?")
      .get(causeId, key)?.id;
  }

  deliverableId(causeId: number, key: string): number | undefined {
    return this.store.db
      .query<{ id: number }, [number, string]>("SELECT id FROM deliverables WHERE cause_id = ? AND key = ?")
      .get(causeId, key)?.id;
  }

  private loaded(causeId: number, created: boolean): LoadedCause {
    const cause = this.cause(causeId)!;
    const keyed = (table: "deliverables" | "parts") =>
      Object.fromEntries(
        this.store.db
          .query<{ key: string; id: number }, [number]>(`SELECT key, id FROM ${table} WHERE cause_id = ? AND key IS NOT NULL`)
          .all(causeId)
          .map((row) => [row.key, row.id]),
      );
    return {
      causeId,
      causeUid: cause.uid,
      charterHash: cause.charter_hash!,
      created,
      deliverables: keyed("deliverables"),
      parts: keyed("parts"),
    };
  }

  private insertCause(
    now: number,
    key: string | null,
    charter: string,
    setBy: string,
    rulesVersion: string,
    charterHash: string | null,
    config: string | null,
  ): number {
    const uid = this.store.uid(now);
    const id = this.store.insert(
      "INSERT INTO causes (uid, key, charter, set_by, rules_version, charter_hash, config) VALUES (?, ?, ?, ?, ?, ?, ?)",
      uid,
      key,
      charter,
      setBy,
      rulesVersion,
      charterHash,
      config,
    );
    this.store.log(now, id, this.actor, "cause.create", `cause:${uid}`, null, {
      key: key ?? undefined,
      charter,
      set_by: setBy,
      rules_version: rulesVersion,
      charter_hash: charterHash ?? undefined,
    });
    return id;
  }

  private uidOf(table: "deliverables" | "parts", id: number): string {
    return this.store.db.query<{ uid: string }, [number]>(`SELECT uid FROM ${table} WHERE id = ?`).get(id)!.uid;
  }
}

/** Why a config cannot be loaded, or null if it can. */
export function charterRefusal(config: CauseConfig): QueueError | null {
  const invalid = (message: string) => new QueueError("invalid", message);
  if (typeof config !== "object" || config === null) return invalid("the config is not an object");
  for (const field of ["key", "charter", "setBy", "rulesVersion"] as const) {
    if (!isText(config[field])) return invalid(`${field} must be non-empty text`);
  }
  if (!Array.isArray(config.deliverables) || config.deliverables.length === 0) {
    return new QueueError("no_deliverable", "a charter must name at least one deliverable");
  }
  const seen = new Set<string>();
  const parts = new Set<string>();
  for (const d of config.deliverables) {
    if (!isText(d?.key) || !isText(d.kind) || !isText(d.intendedUsers) || !isText(d.doneCondition)) {
      return invalid("a deliverable needs key, kind, intendedUsers and doneCondition");
    }
    if (!Number.isInteger(d.priority)) return invalid(`deliverable ${d.key}: priority must be an integer`);
    if (d.dependsOn !== undefined && !seen.has(d.dependsOn)) {
      return invalid(`deliverable ${d.key}: depends on ${d.dependsOn}, which is not an earlier deliverable`);
    }
    if (seen.has(d.key)) return invalid(`deliverable key ${d.key} is used twice`);
    seen.add(d.key);
    if (!Array.isArray(d.parts) || d.parts.length === 0) return invalid(`deliverable ${d.key} has no parts`);
    for (const part of d.parts) {
      if (!isText(part?.key) || !isText(part.name)) return invalid(`deliverable ${d.key}: a part needs key and name`);
      if (parts.has(part.key)) return invalid(`part key ${part.key} is used twice`);
      parts.add(part.key);
    }
  }
  const texts = (list: unknown) => Array.isArray(list) && list.every(isText);
  if (!texts(config.taskTypes)) return invalid("taskTypes must be a list of text");
  if (typeof config.labels !== "object" || config.labels === null || !Object.values(config.labels).every(texts)) {
    return invalid("labels must map names to lists of text");
  }
  const templates = new Set<string>();
  for (const t of config.templates ?? []) {
    if (!isText(t?.key) || !isText(t.instruction) || !isText(t.source)) return invalid("a template needs key, instruction and source");
    if (templates.has(t.key)) return invalid(`template key ${t.key} is used twice`);
    templates.add(t.key);
    if (!config.taskTypes.includes(t.type)) return invalid(`template ${t.key}: task type ${t.type} is not configured`);
    if (!Array.isArray(t.parts) || t.parts.length === 0) return new QueueError("no_part", `template ${t.key} names no part`);
    const unknown = t.parts.find((key) => !parts.has(key));
    if (unknown) return new QueueError("unknown_part", `template ${t.key}: no part ${unknown}`);
    if (!(config.labels.evidence_type ?? []).includes(t.evidenceType)) {
      return invalid(`template ${t.key}: evidence type ${t.evidenceType} is not configured`);
    }
    if (t.class !== "D" && t.class !== "S") return invalid(`template ${t.key}: class must be D or S`);
    if ((t.type === READING_TASK) !== isText(t.params?.question)) return invalid(`template ${t.key}: a "${READING_TASK}" task, and no other, has params.question`);
    if (t.type === READING_TASK && t.class !== "S") return invalid(`template ${t.key}: a reading must be class S`);
    const premises = t.restsOn ?? [];
    if (premises.length > 0 && t.type !== READING_TASK) return invalid(`template ${t.key}: only a "${READING_TASK}" task can rest on others`);
    const later = premises.find((key) => key === t.key || !templates.has(key));
    if (later) return invalid(`template ${t.key}: rests on ${later}, which is not an earlier template`);
  }
  for (const t of config.templates ?? []) {
    const unknown = (t.links ?? []).find((link) => !templates.has(link.to));
    if (unknown) return invalid(`template ${t.key}: link to unknown template ${unknown.to}`);
  }
  if (config.rubric && !(isText(config.rubric.id) && texts(config.rubric.answers) && config.rubric.answers.includes(config.rubric.accept))) {
    return invalid("the rubric needs an id, answers, and an accept answer among them");
  }
  if ((config.templates ?? []).some((t) => t.class === "S") && !(config.rubric && config.review)) {
    return invalid("class S templates need a rubric and a review policy");
  }
  if (config.review && !(Number.isInteger(config.review.reviewers) && config.review.reviewers >= MIN_REVIEWERS)) {
    return invalid(`a claim needs at least ${MIN_REVIEWERS} reviewers`);
  }
  if (config.followUps) {
    const { deliverable, atOnce } = config.followUps;
    if (!seen.has(deliverable)) return invalid(`followUps: no deliverable ${deliverable}`);
    if (!Number.isInteger(atOnce) || atOnce < 1) return invalid("followUps: atOnce must be a positive whole number");
    if (![...templates].some((key) => config.templates!.find((t) => t.key === key)!.type === READING_TASK)) return invalid(`followUps grow out of "${READING_TASK}" tasks, and there are none`);
  }
  return null;
}
