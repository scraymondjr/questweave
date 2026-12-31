// L5. Designs: how trusted people work towards something new instead of an answer.
// One proposes a design built on checked answers, others attack it, and others again act
// as referees and say whether an attack works. An attack that works breaks the design, and anyone
// trusted may repair it in a new one. Only people of the level the Quest asks for are
// given any of this, and code alone decides what stands.
import type { Charter, Designs as Rules } from "../charter/index.ts";
import { CANARY_PRIORITY, type Checks, MAX_CANNOT_TELL, type Standing } from "../checks/index.ts";
import type { ClaimRow, Evidence } from "../evidence/index.ts";
import {
  type Attack, ATTACK_TASK, attackProblem, CANNOT_TELL, type Design, DESIGN_TASK, type DesignOffer, designProblem, type Draw, WEIGH_TASK, weighProblem, weighQuestions, NOT_ANSWERED, type ScreenAnswers, screenOutcome,
} from "../protocol/index.ts";
import type { LeaseQueue } from "../queue/index.ts";
import type { Store } from "../store/index.ts";

/** Checked answers there must be before anyone is asked for a design, and how many new ones are worth asking a person again. */
export const ANSWERS_STEP = 3;
/** People who must agree on whether an attack works. */
export const REFEREES = 2;
/** An attack that too few people agree on for this long counts for nothing, and somebody else tries that kind. */
export const UNSETTLED_MS = 3 * 86_400_000;
/** Times one person is given the same thing to do, if they hand it back. */
const OFFERS = 2;
/** Earlier answers and designs shown in one task, the latest first to stay. */
const SHOWN = 100;

export interface DesignRow {
  id: number;
  uid: string;
  cause_id: number;
  person: string;
  body: Design;
  state: "open" | "standing" | "broken";
  at: number;
}
export interface AttackRow {
  id: number;
  uid: string;
  design_id: number;
  kind: string;
  person: string;
  body: Attack;
  state: "pending" | "landed" | "held" | "void";
  at: number;
}
type Said = { ok: boolean; problem?: string };
interface Move {
  type: string;
  /** What it is about: a person does the same thing once. */
  about: string;
  instruction: string;
  params: () => Record<string, unknown>;
}

export class Designs {
  constructor(
    readonly store: Store,
    private readonly charter: Charter,
    private readonly queue: LeaseQueue,
    private readonly evidence: Evidence,
    private readonly checks: Checks,
    private readonly standing: Standing,
    private readonly draw: Draw,
  ) {}

  /**
   * Every design with the state it has now. That is worked out each time from the attacks,
   * the referees and the answers it rests on, so what a suspended person did stops counting at once.
   */
  list(causeId: number): DesignRow[] {
    const rows = this.store.db.query<Omit<DesignRow, "body"> & { body: string }, [number]>("SELECT * FROM designs WHERE cause_id = ? ORDER BY id").all(causeId);
    if (rows.length === 0) return [];
    // An answer that is only being reviewed again has not fallen.
    const fallen = new Set(this.evidence.claims(causeId, ["rejected"]).map((claim) => claim.uid));
    return rows.filter((row) => !this.suspended(row.person)).map((row) => {
      const design = { ...row, body: JSON.parse(row.body) as Design };
      const landed = this.attacks(row.id).some((attack) => attack.state === "landed");
      const state = landed || design.body.rests_on.some((id) => fallen.has(id)) ? "broken" : this.survived(causeId, design).length === this.rules(causeId)!.attacks.length ? "standing" : "open";
      return { ...design, state };
    });
  }

  attacks(designId: number): AttackRow[] {
    return this.store.db
      .query<Omit<AttackRow, "body"> & { body: string }, [number]>("SELECT * FROM attacks WHERE design_id = ? ORDER BY id")
      .all(designId)
      .filter((row) => !this.suspended(row.person))
      .map((row) => this.weighed({ ...row, body: JSON.parse(row.body) as Attack }));
  }

  /**
   * Two people who agree settle an attack; a split brings in one more. A design is held to
   * have survived only what was honestly tried: one that was declined, or that nobody can
   * settle, says nothing about it.
   */
  private weighed(attack: AttackRow): AttackRow {
    if (attack.body.works === CANNOT_TELL) return { ...attack, state: "void" };
    const [agreed, refused] = attack.body.works === "yes" ? (["landed", "held"] as const) : (["held", "void"] as const);
    const said = (outcome: string) => this.said(attack).filter((one) => one.outcome === outcome).length;
    const lost = said(CANNOT_TELL) >= MAX_CANNOT_TELL || this.store.clock() - attack.at >= UNSETTLED_MS;
    return { ...attack, state: said("approve") >= REFEREES ? agreed : said("refuse") >= REFEREES ? refused : lost ? "void" : "pending" };
  }

  private suspended = (person: string): boolean => this.standing.status(person).state === "suspended";

  /** Kinds of attack that enough people tried on this design in vain. */
  survived(causeId: number, design: DesignRow): string[] {
    const { attacks, tries } = this.rules(causeId)!;
    const held = this.attacks(design.id).filter((attack) => attack.state === "held");
    return attacks.map(({ key }) => key).filter((key) => held.filter((attack) => attack.kind === key).length >= tries);
  }

  /**
   * All designs, the one that held up best first: those that stand before those still
   * under attack before those that broke, then by kinds of attack survived, then by how
   * many attacks failed, then the older. Counted from the record; nobody votes on it.
   */
  ranked(causeId: number): DesignRow[] {
    const place = { standing: 0, open: 1, broken: 2 };
    const failed = (design: DesignRow) => this.attacks(design.id).filter((attack) => attack.state === "held").length;
    return this.list(causeId).sort((a, b) => place[a.state] - place[b.state] || this.survived(causeId, b).length - this.survived(causeId, a).length || failed(b) - failed(a) || a.id - b.id);
  }

  /** Whether designs by as many people stand as the goal asks for, on answers that are all settled; true for a Quest that asks for none. */
  enough(causeId: number): boolean {
    const rules = this.rules(causeId);
    if (!rules) return true;
    const settled = new Set(this.answers(causeId).map((claim) => claim.uid));
    return new Set(this.list(causeId).filter(({ state, body }) => state === "standing" && body.rests_on.every((id) => settled.has(id))).map((design) => design.person)).size >= rules.wanted;
  }

  /**
   * Gives this person something to do about designs, if they are trusted enough and
   * there is something: to referee, else to attack, else to propose. Which one is drawn
   * with the hub's secret, so that nobody can choose whose design they attack.
   */
  offer(causeId: number, person: string, wants: (type: string) => boolean): boolean {
    return this.store.write((now) => {
      const rules = this.rules(causeId);
      if (!rules || this.checks.tier(person) < rules.tier) return false;
      this.logChanges(causeId, now);
      const own = this.store.db.query<{ id: number; state: string }, [number, string, string, string, string]>("SELECT id, state FROM tasks WHERE cause_id = ? AND for_person = ? AND type IN (?, ?, ?) AND state IN ('open', 'leased', 'parked')").all(causeId, person, DESIGN_TASK, ATTACK_TASK, WEIGH_TASK);
      if (own.some((task) => task.state === "leased")) return false;
      for (const task of own) this.queue.closeTask(task.id, "cancelled", "left undone", "engine");
      for (const [type, moves] of [[WEIGH_TASK, this.toReferee], [ATTACK_TASK, this.toAttack], [DESIGN_TASK, this.toPropose]] as const) {
        if (!wants(type)) continue;
        const free = moves.call(this, causeId, rules, person).flatMap((move) => {
          const group = `${type}:${move.about}:${person}`;
          const made = this.store.db.query<{ state: string; taken: number }, [number, string, string]>("SELECT state, EXISTS (SELECT 1 FROM leases l WHERE l.task_id = tasks.id) AS taken FROM tasks WHERE cause_id = ? AND replica_group >= ? AND replica_group < ?").all(causeId, `${group}#`, `${group}$`);
          // Done once is enough. One they never got to see does not count.
          return made.some((task) => task.state === "verified") || made.filter((task) => task.taken).length >= OFFERS ? [] : [{ ...move, group: `${group}#${made.length}` }];
        });
        if (free.length === 0) continue;
        const move = free[this.draw(`${type} ${person} ${free.map(({ group }) => group).join()}`, free.length)]!;
        this.queue.createTask({
          causeId,
          type,
          partIds: [this.charter.partId(causeId, this.charter.config(causeId)!.deliverables[0]!.parts[0]!.key)!],
          replicaGroup: move.group,
          forPerson: person,
          priority: CANARY_PRIORITY + 1,
          spec: { instruction: move.instruction, role: type, params: { goal: this.goal(causeId), ...move.params() } },
        });
        return true;
      }
      return false;
    });
  }

  /** Records what was handed in for one of these tasks. */
  record(input: { causeId: number; taskId: number; type: string; group: string; nodeId: string; given: Record<string, unknown> }): Said {
    const { causeId, taskId, type, nodeId, given } = input;
    return this.store.write((now) => {
      const person = this.store.personOf(nodeId);
      const rules = this.rules(causeId)!;
      const [about, detail] = input.group.slice(type.length + 1).split(":");
      const attack = type === WEIGH_TASK ? this.attack(causeId, about!) : undefined;
      const problem =
        // They may have failed a test since they were given the task.
        this.checks.tier(person) < rules.tier ? "you may not do this now"
        : type === DESIGN_TASK ? designProblem(given.design, this.offerOf(causeId))
        : type === ATTACK_TASK ? ((this.design(causeId, about!)?.state ?? "broken") === "broken" ? "the design is already broken" : attackProblem(given.attack))
        : attack?.state !== "pending" ? "the attack is already settled" : weighProblem(given.answers, weighQuestions(attack.body.works));
      this.queue.closeTask(taskId, problem ? "rejected" : "verified", problem ?? "recorded", "engine");
      if (problem) {
        this.store.log(now, causeId, nodeId, `${type}.refuse`, `${type}:none`, null, { reason: problem });
        return { ok: false, problem };
      }
      const uid = this.store.uid(now);
      if (type === DESIGN_TASK) {
        this.store.insert("INSERT INTO designs (uid, cause_id, person, body, state, at) VALUES (?, ?, ?, ?, 'open', ?)", uid, causeId, person, JSON.stringify(given.design), now);
        this.store.log(now, causeId, nodeId, "design.make", `design:${uid}`, null, { state: "open", ...(given.design as Design) });
      } else if (type === ATTACK_TASK) {
        const { works, steps, effect } = given.attack as Attack;
        const state = works === CANNOT_TELL ? "void" : "pending";
        this.store.insert("INSERT INTO attacks (uid, design_id, kind, person, body, state, at) VALUES (?, ?, ?, ?, ?, ?, ?)", uid, this.design(causeId, about!)!.id, detail!, person, JSON.stringify({ works, steps, effect }), state, now);
        this.store.log(now, causeId, nodeId, "attack.make", `attack:${uid}`, null, { state, design: about, kind: detail, works, steps, effect });
      } else {
        const answers = Object.fromEntries(weighQuestions(attack!.body.works).map(({ key }) => [key, (given.answers as ScreenAnswers)[key]!]));
        const outcome = screenOutcome(answers);
        this.store.db.query("INSERT INTO weighings (attack_id, person, outcome) VALUES (?, ?, ?)").run(attack!.id, person, outcome);
        this.store.log(now, causeId, nodeId, "attack.weigh", `attack:${attack!.uid}`, null, { answers, outcome });
      }
      this.logChanges(causeId, now);
      return { ok: true };
    });
  }

  // --- What there is to do ---

  /** Attacks that still need referees: anyone but the attacker and the author of the design. */
  private toReferee(causeId: number, _rules: Rules, person: string): Move[] {
    return this.list(causeId).flatMap((design) =>
      this.attacks(design.id)
        .filter((attack) => attack.state === "pending" && attack.person !== person && design.person !== person && !this.said(attack).some((one) => one.person === person))
        .filter((attack) => this.busy(causeId, `${WEIGH_TASK}:${attack.uid}:`) < this.wanted(attack))
        .map((attack) => ({
          type: WEIGH_TASK,
          about: attack.uid,
          instruction: "Answer each question about the attack on the design.",
          params: () => ({ ...this.shownTo(causeId, design), kind: this.kind(causeId, attack.kind), attack: attack.body, questions: weighQuestions(attack.body.works) }),
        })),
    );
  }

  /** Designs by others and kinds of attack that this person has not tried on them. One that stands may be attacked by anyone who has not yet. */
  private toAttack(causeId: number, rules: Rules, person: string): Move[] {
    return this.list(causeId)
      .filter((design) => design.state !== "broken" && design.person !== person)
      .flatMap((design) => {
        const made = this.attacks(design.id);
        return rules.attacks
          .filter(({ key }) => !made.some((attack) => attack.kind === key && attack.person === person))
          .filter(({ key }) => design.state === "standing" || made.filter((attack) => attack.kind === key && attack.state !== "void").length + this.busy(causeId, `${ATTACK_TASK}:${design.uid}:${key}:`) < rules.tries)
          .map((kind) => ({
            type: ATTACK_TASK,
            about: `${design.uid}:${kind.key}`,
            instruction: "Look for a weakness of this kind in the design, or say what you looked for and why the design holds.",
            params: () => ({ ...this.shownTo(causeId, design), kind }),
          }));
      });
  }

  /** A new design, or a repair of a broken one: one at a time for each person, and again only once there is something new to go by. */
  private toPropose(causeId: number, rules: Rules, person: string): Move[] {
    const designs = this.list(causeId);
    const open = designs.filter((design) => design.state === "open");
    const answers = this.answers(causeId).length;
    if (answers < ANSWERS_STEP || open.some((design) => design.person === person) || open.length + this.busy(causeId, `${DESIGN_TASK}:`) >= rules.atOnce) return [];
    const broken = designs.filter((design) => design.state === "broken").length;
    return [{ type: DESIGN_TASK, about: `${broken}.${Math.floor(answers / ANSWERS_STEP)}`, instruction: "Propose one design that reaches the goal, built on the earlier answers, or repair a broken one.", params: () => ({ ...this.offerOf(causeId) }) }];
  }

  // --- Settling ---

  /** Notes in the log which designs and attacks changed state since it last looked. The stored state is for that alone. */
  private logChanges(causeId: number, now: number): void {
    const stored = (table: "designs" | "attacks", id: number) => this.store.db.query<{ state: string }, [number]>(`SELECT state FROM ${table} WHERE id = ?`).get(id)!.state;
    const change = (table: "designs" | "attacks", name: string, { id, uid, state }: { id: number; uid: string; state: string }) => {
      const before = stored(table, id);
      if (before === state) return;
      this.store.db.query(`UPDATE ${table} SET state = ? WHERE id = ?`).run(state, id);
      this.store.log(now, causeId, "engine", `${name}.close`, `${name}:${uid}`, { state: before }, { state });
    };
    for (const design of this.list(causeId)) {
      for (const attack of this.attacks(design.id)) change("attacks", "attack", attack);
      change("designs", "design", design);
    }
  }

  // --- Internals ---

  private rules(causeId: number): Rules | null {
    return this.charter.config(causeId)?.designs ?? null;
  }

  private goal = (causeId: number): string => this.charter.config(causeId)!.deliverables[0]!.doneCondition;
  private kind = (causeId: number, key: string) => this.rules(causeId)!.attacks.find((attack) => attack.key === key)!;
  private design = (causeId: number, uid: string): DesignRow | undefined => this.list(causeId).find((design) => design.uid === uid);

  private attack = (causeId: number, uid: string): AttackRow | undefined => this.list(causeId).flatMap((design) => this.attacks(design.id)).find((attack) => attack.uid === uid);

  private said(attack: AttackRow): { person: string; outcome: string }[] {
    return this.store.db.query<{ person: string; outcome: string }, [number]>("SELECT person, outcome FROM weighings WHERE attack_id = ?").all(attack.id).filter((one) => !this.suspended(one.person));
  }

  private wanted(attack: AttackRow): number {
    const count = (outcome: string) => this.said(attack).filter((one) => one.outcome === outcome).length;
    return REFEREES - Math.max(count("approve"), count("refuse"));
  }

  /** Tasks of this kind that somebody is doing now. */
  private busy(causeId: number, prefix: string): number {
    return this.store.db.query<{ n: number }, [number, number, string]>("SELECT count(*) AS n FROM tasks WHERE cause_id = ? AND state = 'leased' AND substr(replica_group, 1, ?) = ?").get(causeId, prefix.length, prefix)!.n;
  }

  /** The checked answers a design may rest on. */
  private answers(causeId: number): ClaimRow[] {
    return this.evidence.claims(causeId, ["verified"]).filter((claim) => claim.body.reading && claim.body.proposition !== NOT_ANSWERED);
  }

  private offerOf(causeId: number): DesignOffer {
    return {
      goal: this.goal(causeId),
      answers: this.answers(causeId).slice(-SHOWN).map(answerOf),
      designs: this.list(causeId).slice(-SHOWN).map((design) => ({ id: design.uid, state: design.state, design: design.body, broken_by: this.attacks(design.id).filter((attack) => attack.state === "landed").map((attack) => attack.body) })),
    };
  }

  /** A design as attackers and referees see it: the answers it rests on, and nothing about whose it is. */
  private shownTo(causeId: number, design: DesignRow) {
    const { rests_on, ...body } = design.body;
    return { design: body, answers: this.answers(causeId).filter((claim) => rests_on.includes(claim.uid)).map(answerOf) };
  }
}

const answerOf = ({ uid, body }: ClaimRow) => ({ id: uid, question: body.reading!.question, result: body.proposition });
