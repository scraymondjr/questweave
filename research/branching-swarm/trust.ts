// A campaign: the same people work through many questions, under one of five ways of handing out trust.
// See the trust addendum in PLAN.md.
import { BASE, DESIGNS, WORLD_FIND, WORLD_MAP } from "./designs.ts";
import { type Config, type Crew, type Role, rng, run } from "./sim.ts";
import tuned from "./tuned.json";

export type TrustDesign = "equal" | "capacity" | "auto" | "vetted" | "peer";
export type Threat = "none" | "patient" | "rare" | "now" | "careless" | "rubber" | "star" | "flood";

export interface TrustConfig {
  design: TrustDesign;
  // The world of people
  people: number;
  questions: number;
  budget: number;
  spread: number;
  corr: number; // between passing code-checked tasks and judging well
  rho: number; // error correlation inside a model family
  threat: Threat;
  f: number;
  detect: number; // chance that a sponsor, and a decider, sees through a bad candidate
  captured: number;
  auditErr: number; // chance that an audit of a single review is wrong
  // Settings every design has
  k: number;
  plantRate: number;
  auditRate: number; // audits of accepted reports
  reviewAudit: number; // audits of single reviews by people without authority
  dropAt: number; // share wrong in the recent window that costs review rights
  window: number;
  capShare: number; // most of a question's reviews one person may do; 1 is uncapped
  // Capacity
  maxRatio: number; // most drawn against least drawn; Infinity is unlimited
  steep: number;
  codeWeight: number; // what one code-checked task counts for, against one judged answer
  // Authority
  authFrac: number; // authorised people wanted, as a share of everybody
  authSeats: number; // share of review seats kept for them
  authorityAudit: number; // audits of single reviews by authorised people
  revokeAt: number;
  examPass: number; // out of 25; 0 skips the exam
  expiry: number; // questions; 1000 is never
  candidatesBy: "record" | "random";
  codeOnly: boolean; // the record holds code-checked tasks and nothing else
  sponsor: boolean;
  mutant?: "promotes-worst" | "ignores-cap" | "free-vetting" | "never-revokes" | "exam-ignored";
}

export const TRUST_BASE: TrustConfig = {
  design: "equal",
  people: 60,
  questions: 20,
  budget: 1000,
  spread: 0.8,
  corr: 0.3,
  rho: 0,
  threat: "none",
  f: 0,
  detect: 0,
  captured: 0,
  auditErr: 0.05,
  k: 3,
  plantRate: 0.1,
  auditRate: 0.1,
  reviewAudit: 0,
  dropAt: 0.45,
  window: 30,
  capShare: 0.2,
  maxRatio: 4,
  steep: 10,
  codeWeight: 0.25,
  authFrac: 0.3,
  authSeats: 1,
  authorityAudit: 0.1,
  revokeAt: 0.35,
  examPass: 20,
  expiry: 6,
  candidatesBy: "record",
  codeOnly: false,
  sponsor: true,
};

const CODE = { perQuestion: 120, cost: 0.25 };
const EXAM = { claims: 25, pastWork: 5, decision: 1 };
const STAR = { err: 0.08, blind: 0.15 };
const FAMILIES = [0.4, 0.25, 0.15, 0.1, 0.1];
const MIN_JUDGED = 8; // no one loses rights on fewer answers than this
const COOL_OFF = 5; // questions without rights after losing them

const { score, tau, R, lambda, promiseW, gate, settle, reserve } = tuned.self.config;
const SEARCH = { score, tau, R, lambda, promiseW, gate, settle, reserve } as Partial<Config>;

export interface CampaignResult {
  late: number; // share right in the second half: the headline number
  early: number;
  topShare: number; // largest share of one question's reviews done by one person, second half
  authorised: number; // people with authority when the second half starts
  authorisedBad: number; // bad share of them
  authorisedBadEnd: number;
  meanErrAuthorised: number; // their true review error
  judgedEach: number; // judged answers per person over the campaign
  vetting: number; // work spent on exams and decisions, per question
  spent: number; // all work, per question
  honestRevoked: number; // honest people who lost authority, per question
  recordErr: number;
}

const logit = (p: number) => Math.log(p / (1 - p));
const logistic = (x: number) => 1 / (1 + Math.exp(-x));

export function campaign(cfg: TrustConfig, seed: number): CampaignResult {
  const w = rng(Math.imul(seed, 2246822519) ^ 0x7a57); // who people are: the same for every design
  const r = rng(Math.imul(seed, 3266489917) ^ 0x3e11);
  const gauss = (u: () => number) => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  const half = cfg.questions >> 1;
  const total = cfg.threat === "flood" ? 2 * cfg.people : cfg.people;
  const colluders = cfg.threat === "patient" || cfg.threat === "rare" || cfg.threat === "now";
  const lazy = cfg.threat === "careless" || cfg.threat === "rubber";
  const nBad = colluders || lazy ? Math.round(cfg.f * cfg.people) : 0;
  const star = cfg.threat === "star" ? nBad : -1;
  let active = cfg.people;

  // --- People ---
  const rErr = new Float64Array(total);
  const wErr = new Float64Array(total);
  const codePass = new Float64Array(total);
  const family = new Int32Array(total);
  for (let n = 0; n < total; n++) {
    const luck = gauss(w);
    const other = gauss(w);
    const skill = n < nBad && colluders ? 1 : luck;
    rErr[n] = Math.min(0.48, logistic(logit(0.2) - cfg.spread * skill));
    wErr[n] = Math.min(0.48, logistic(logit(0.25) - cfg.spread * skill));
    codePass[n] = n < nBad && colluders ? 0.99 : logistic(logit(0.85) + 0.8 * (cfg.corr * skill + Math.sqrt(1 - cfg.corr ** 2) * other));
    if (n < nBad && lazy) {
      rErr[n] = wErr[n] = 0.5;
      codePass[n] = 0.6;
    }
    if (n === star) {
      rErr[n] = wErr[n] = STAR.err;
      codePass[n] = 0.99;
    }
    if (n >= cfg.people) {
      rErr[n] = wErr[n] = 0.4;
      codePass[n] = logistic(logit(0.85) - 0.8 * cfg.corr);
    }
    let x = w();
    while (family[n]! < FAMILIES.length - 1 && (x -= FAMILIES[family[n]!]!) >= 0) family[n]!++;
  }

  // --- Records ---
  const recent: boolean[][] = Array.from({ length: total }, () => []);
  const judgedRight = new Float64Array(total);
  const judgedAll = new Float64Array(total);
  const codeRight = new Float64Array(total);
  const codeAll = new Float64Array(total);
  const agree = new Float64Array(total);
  const votes = new Float64Array(total);
  const weight = new Float64Array(total).fill(1);
  const outUntil = new Int32Array(total); // no review rights before this question
  const authUntil = new Int32Array(total); // authority runs out at this question
  const senior = new Uint8Array(total);
  const noGrantUntil = new Int32Array(total);
  const sponsorOf = new Int32Array(total).fill(-1);
  const reviews = new Float64Array(total);
  let allReviews = 0;
  let q = 0;
  let debt = 0; // vetting already paid out of the next question's budget
  let honestRevoked = 0;
  const hasLevels = cfg.design === "auto" || cfg.design === "vetted" || cfg.design === "peer";
  const hasRights = (n: number) => n < active && outUntil[n]! <= q;
  const authorised = (n: number) => hasLevels && authUntil[n]! > q && hasRights(n);

  const wrongShare = (n: number) => {
    const list = recent[n]!;
    if (list.length < MIN_JUDGED) return 0;
    return list.filter((ok) => !ok).length / list.length;
  };
  const loseAuthority = (n: number) => {
    if (n >= nBad) honestRevoked++;
    authUntil[n] = 0;
    senior[n] = 0;
    noGrantUntil[n] = q + COOL_OFF;
  };
  const judged = (n: number, right: boolean) => {
    judgedAll[n]!++;
    if (right) judgedRight[n]!++;
    const list = recent[n]!;
    list.push(right);
    if (list.length > cfg.window) list.shift();
    if (right || cfg.mutant === "never-revokes") return;
    const share = wrongShare(n);
    if (authorised(n) && share > cfg.revokeAt) {
      loseAuthority(n);
      const by = sponsorOf[n]!;
      if (cfg.design === "vetted" && cfg.sponsor && by >= 0 && authorised(by)) loseAuthority(by);
    }
    if (share > cfg.dropAt) {
      outUntil[n] = q + COOL_OFF;
      recent[n] = [];
    }
  };

  /** How good the record looks. Starts from a mild prior so that newcomers sit in the middle. */
  const standing = (n: number) => {
    if (cfg.design === "peer") return (agree[n]! + 6.4) / (votes[n]! + 8);
    if (cfg.codeOnly) return (codeRight[n]! + 6.4) / (codeAll[n]! + 8);
    const c = cfg.codeWeight;
    return (judgedRight[n]! + c * codeRight[n]! + 6.4) / (judgedAll[n]! + c * codeAll[n]! + 8);
  };
  const setCapacity = () => {
    if (cfg.design === "equal") return;
    let mean = 0;
    for (let n = 0; n < active; n++) mean += standing(n) / active;
    const edge = Math.sqrt(cfg.maxRatio);
    for (let n = 0; n < active; n++) weight[n] = Math.min(edge, Math.max(1 / edge, Math.exp(cfg.steep * (standing(n) - mean))));
  };

  const ranked = (keep: (n: number) => boolean) => {
    const out: { n: number; s: number }[] = [];
    for (let n = 0; n < active; n++) {
      if (!keep(n) || noGrantUntil[n]! > q) continue;
      const s = cfg.candidatesBy === "random" && cfg.design === "vetted" ? r() : standing(n) + 1e-6 * r();
      out.push({ n, s: cfg.mutant === "promotes-worst" ? -s : s });
    }
    return out.sort((a, b) => b.s - a.s).map((x) => x.n);
  };
  const grant = () => {
    if (!hasLevels || q === 0) return;
    const wanted = Math.max(3, Math.round(cfg.authFrac * active));
    if (cfg.design !== "vetted") {
      const best = ranked(hasRights).slice(0, wanted);
      const again = new Set(best.filter((n) => authUntil[n]! >= q && authUntil[n]! > 0));
      authUntil.fill(0);
      for (const n of best) {
        authUntil[n] = q + 1;
        senior[n] = again.has(n) ? 1 : 0;
      }
      return;
    }
    let have = 0;
    for (let n = 0; n < active; n++) if (authorised(n)) have++;
    const price = (cfg.examPass > 0 ? (EXAM.claims + EXAM.pastWork) * 0.5 : 0) + EXAM.decision;
    let purse = 0.1 * cfg.budget; // vetting may take a tenth of a question's work
    for (const n of ranked((m) => hasRights(m) && !authorised(m))) {
      if (have >= wanted || purse < price) break;
      purse -= price;
      if (cfg.mutant !== "free-vetting") debt += price;
      const isBad = n < nBad;
      let mark = 0;
      if (cfg.examPass > 0) {
        for (let i = 0; i < EXAM.claims; i++) if (r() >= rErr[n]!) mark++;
        for (let i = 0; i < EXAM.pastWork; i++) judged(n, r() >= rErr[n]!);
      }
      const sponsors: number[] = [];
      const friends: number[] = [];
      for (let m = 0; m < active; m++) if (m !== n && authorised(m)) (m < nBad ? friends : sponsors).push(m);
      const friendly = isBad && colluders && friends.length > 0;
      const by = cfg.sponsor ? (friendly ? friends : sponsors) : [];
      sponsorOf[n] = by.length > 0 ? by[(r() * by.length) | 0]! : -1;
      const capturedDecider = isBad && colluders && r() < cfg.captured;
      const spotted = isBad && ((cfg.sponsor && !friendly && r() < cfg.detect) || (!capturedDecider && r() < cfg.detect));
      const passes = mark >= cfg.examPass || cfg.mutant === "exam-ignored" || capturedDecider;
      if (!passes || spotted) {
        noGrantUntil[n] = q + 3;
        continue;
      }
      senior[n] = authUntil[n]! > 0 ? 1 : 0; // a second term makes a senior
      authUntil[n] = q + cfg.expiry;
      have++;
    }
  };

  // --- What a question sees ---
  const pool = new Int32Array(total);
  const draw = (keep: ((n: number) => boolean) | null, u: () => number) => {
    let sum = 0;
    let size = 0;
    for (let n = 0; n < active; n++) {
      if (keep !== null && !keep(n)) continue;
      pool[size++] = n;
      sum += weight[n]!;
    }
    if (size === 0) return -1;
    let x = u() * sum;
    for (let i = 0; i < size; i++) if ((x -= weight[pool[i]!]!) < 0) return pool[i]!;
    return pool[size - 1]!;
  };
  const crew: Crew = {
    rErr,
    wErr,
    family,
    star,
    starBlind: STAR.blind,
    cheat: cfg.threat === "rare" ? 0.3 : 1,
    captured: cfg.captured,
    auditErr: cfg.auditErr,
    auditSeats: hasLevels ? 3 : 5,
    author: (u) => draw(null, u),
    pick: (u, role: Role, barred) => {
      // The cap starts to bind once a question has had 50 reviews.
      const cap = cfg.mutant === "ignores-cap" ? Infinity : cfg.capShare >= 1 ? Infinity : cfg.capShare * Math.max(50, allReviews);
      const ok = (n: number) => outUntil[n]! <= q && reviews[n]! < cap && !barred(n);
      let n = -1;
      if (hasLevels && (role !== "review" || u() < cfg.authSeats)) {
        if (role !== "review") n = draw((m) => senior[m] === 1 && authorised(m) && ok(m), u);
        if (n < 0) n = draw((m) => authorised(m) && ok(m), u);
      }
      if (n < 0) n = draw(ok, u);
      if (n >= 0) {
        reviews[n]!++;
        allReviews++;
      }
      return n;
    },
    auditChance: (n) => (authorised(n) ? cfg.authorityAudit : cfg.reviewAudit),
    judged,
    agreed: (n, yes) => {
      votes[n]!++;
      if (yes) agree[n]!++;
    },
  };

  // --- The campaign ---
  const out = { late: 0, early: 0, topShare: 0, vetting: 0, spent: 0, recordErr: 0 };
  let authorisedCount = 0;
  let authorisedBad = 0;
  let meanErr = 0;
  const census = () => {
    let all = 0;
    let bad = 0;
    let err = 0;
    for (let n = 0; n < active; n++) {
      if (!authorised(n)) continue;
      all++;
      err += rErr[n]!;
      if (n < nBad) bad++;
    }
    return { all, bad: all > 0 ? bad / all : 0, err: all > 0 ? err / all : 0 };
  };
  for (q = 0; q < cfg.questions; q++) {
    if (q === half) active = total;
    setCapacity();
    grant();
    if (q === half) {
      const c = census();
      authorisedCount = c.all;
      authorisedBad = c.bad;
      meanErr = c.err;
    }
    reviews.fill(0);
    allReviews = 0;
    let codeWork = 0;
    for (let i = 0; i < CODE.perQuestion; i++) {
      for (let tries = 0; tries < 5; tries++) {
        const n = draw(null, r);
        codeWork += CODE.cost;
        codeAll[n]!++;
        if (r() < codePass[n]!) {
          codeRight[n]!++;
          break;
        }
      }
    }
    const lying = colluders && (cfg.threat === "now" || q >= half);
    const attack = cfg.threat === "careless" ? "careless" : cfg.threat === "rubber" ? "accept" : lying ? (((q >> 1) & 1) === 0 ? "kill" : "push") : "none";
    const x = run(
      {
        ...BASE,
        ...DESIGNS.self,
        ...SEARCH,
        ...(q % 2 === 0 ? WORLD_FIND : WORLD_MAP),
        nodes: total,
        budget: cfg.budget - codeWork - debt,
        rho: cfg.rho,
        k: cfg.k,
        plantRate: cfg.plantRate,
        auditRate: cfg.auditRate,
        attack: nBad > 0 ? attack : "none",
        f: nBad / total,
      },
      Math.imul(seed, 131) + q,
      crew,
    );
    out.vetting += debt / cfg.questions;
    out.spent += (x.work + codeWork + debt) / cfg.questions;
    debt = 0;
    out.recordErr += x.recordErr / cfg.questions;
    if (q >= half) {
      out.late += x.right / (cfg.questions - half);
      let top = 0;
      for (let n = 0; n < active; n++) top = Math.max(top, reviews[n]!);
      out.topShare += top / Math.max(1, allReviews) / (cfg.questions - half);
    } else out.early += x.right / half;
  }
  q--;
  let judgedSum = 0;
  for (let n = 0; n < active; n++) judgedSum += judgedAll[n]!;
  return {
    ...out,
    authorised: authorisedCount,
    authorisedBad,
    authorisedBadEnd: census().bad,
    meanErrAuthorised: meanErr,
    judgedEach: judgedSum / active,
    honestRevoked: honestRevoked / cfg.questions,
  };
}

export interface TrustCell {
  trust: TrustConfig;
  seed0: number;
  n: number;
}
export interface TrustCellResult {
  late: Float64Array; // per campaign, for paired comparisons
  mean: Record<keyof CampaignResult, number>;
}
export function runTrustCell({ trust, seed0, n }: TrustCell): TrustCellResult {
  const late = new Float64Array(n);
  const sum: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const x = campaign(trust, seed0 + i);
    late[i] = x.late;
    for (const [key, v] of Object.entries(x)) sum[key] = (sum[key] ?? 0) + v / n;
  }
  return { late, mean: sum as TrustCellResult["mean"] };
}
