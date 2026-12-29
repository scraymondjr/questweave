// One seeded run of the toy world described in PLAN.md. No I/O, no shared state.

export type Attack = "none" | "careless" | "accept" | "refuse" | "push" | "kill" | "spam" | "sleeper" | "clones";

export interface Config {
  // World
  map: boolean;
  b: number;
  D: number;
  sharedItems: number;
  vagueShare: number;
  vagueSurvives: number; // chance a test of a vague false path reports "survived"
  extraTrue: number; // map worlds: chance that each further child of a true path is true
  promiseGap: number; // sd between hints for true and false paths; negative misleads
  nodes: number;
  workerErr: number;
  reviewerErr: number;
  reviewCost: number;
  budget: number;
  // Design
  pick: "fifo" | "tree" | "weakest"; // "weakest" is the deliberately broken rule
  score: "survived" | "bayes" | "votes";
  drawWork: boolean; // false: nodes choose what to explore
  drawReview: boolean; // false: nodes choose what to review
  publicDraw: boolean; // an attacker can try to bias it
  batch: number; // reports handled before the public record updates
  secretPlants: boolean;
  trustedAudit: boolean;
  corrupt: number; // chance the orchestrator diverts a task on a winning line
  corruptPeople: boolean; // ... and picks friends to do it
  volunteer: number; // chance a review slot is filled when nobody is assigned
  // Rules
  k: number;
  adjust: boolean;
  auditRate: number;
  targetErr: number;
  limit: number; // open paths per person; 0 is no limit
  falsifier: boolean;
  screeners: number; // people who screen a new path; a majority decides
  countRejects: boolean; // a proposal that fails screening uses up one of the person's open paths
  reserve: number;
  plantRate: number;
  gate: number; // tests per item before a path is extended
  settle: number; // map worlds: net tests survived per item before a tip counts as an answer
  tau: number; // sharpness of the tree search
  R: number; // net refuting reports that refute an item
  lambda: number; // weight of one accepted report
  promiseW: number;
  trustW: number; // weight reviewers by their planted-check record
  // Attack
  attack: Attack;
  f: number;
  retries: number;
  wake: number; // share of the budget at which sleepers turn
  // Addendum: invitation tree and model families. All off by default.
  branches: number; // 0 is off
  bigBranch: boolean; // 60% of honest people in one branch
  badBranches: number; // honest branches the attackers are spread over; 0 puts them in one of their own
  excludeBranch: boolean;
  auditBranch: boolean;
  rho: number; // error correlation inside a model family; -1 is off
  excludeFamily: boolean;
  lieFamilies: number; // attackers claim one of the n smallest families; 0 is the truth
  // Deliberate bugs for the mutant check
  mutant?: "noise-ignored" | "reviews-ignored" | "refutation-ignored" | "attack-ignored" | "budget-ignored" | "shared-ignored";
}

export interface Result {
  right: number;
  f1: number;
  falseWin: number;
  noAnswer: number;
  workToRight: number; // -1 when the final answer is wrong
  refutedEver: number;
  refutedEnd: number;
  waste: number;
  work: number;
  kEnd: number;
  removedHonest: number;
  removedBad: number;
  recordErr: number; // share of accepted reports that were wrong
  checksEach: number; // planted checks per person
  sameFamily: number; // share of reviewer pairs from one true family
  emptySeats: number; // share of review seats nobody could fill
  loadBig: number; // reviews per honest person in the largest branch, relative to the honest average
}

export type Role = "review" | "tie" | "audit" | "screen";

/** People who carry their skill and record from one question to the next. See trust.ts. */
export interface Crew {
  rErr: Float64Array;
  wErr: Float64Array;
  family: Int32Array;
  star: number; // an honest person who is always wrong about some items; -1 for none
  starBlind: number;
  cheat: number; // chance that a bad node takes an opportunity to lie
  captured: number; // chance that an audit of the group is whitewashed
  auditErr: number; // chance that a review audit is wrong
  auditSeats: number;
  author(r: () => number): number;
  pick(r: () => number, role: Role, barred: (n: number) => boolean): number;
  auditChance(n: number): number;
  judged(n: number, right: boolean): void;
  agreed(n: number, withMajority: boolean): void;
}
const REVIEW_AUDIT_COST = 2.5;

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEAD = -1e9;
const PANEL = 5;

export function run(cfg: Config, seed: number, crew?: Crew): Result {
  // The world has its own stream, so every design faces the same world on the same seed.
  const w = rng(Math.imul(seed, 2654435761) ^ 0x51ab);
  const r = rng(Math.imul(seed, 1597334677) ^ 0xc0de);
  const gauss = (u: () => number) => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  const int = (n: number) => (r() * n) | 0;
  const { b, D, nodes: N } = cfg;
  const wErr = cfg.mutant === "noise-ignored" ? 0 : cfg.workerErr;
  const rErr = cfg.mutant === "noise-ignored" ? 0 : cfg.reviewerErr;

  // --- Items ---
  const sound: boolean[] = [];
  const nS: number[] = [];
  const nU: number[] = [];
  const flying: number[] = [];
  const blindU: number[] = [];
  const target: boolean[] = []; // items the colluding group cares about
  const item = (ok: boolean, u: () => number) => {
    sound.push(ok);
    nS.push(0);
    nU.push(0);
    flying.push(0);
    blindU.push(u());
    target.push(false);
    return sound.length - 1;
  };
  const half = cfg.sharedItems >> 1;
  for (let i = 0; i < 2 * half; i++) item(i < half, w);

  // --- Paths. Path 0 is the question itself. ---
  const parent: number[] = [];
  const depth: number[] = [];
  const truth: boolean[] = [];
  const vague: boolean[] = [];
  const junk: boolean[] = [];
  const i1: number[] = [];
  const i2: number[] = [];
  const hidden: (number[] | null)[] = []; // children nobody has opened yet; null until somebody looks
  const key: number[] = []; // seeds a path's children, so the world does not depend on who looks first
  const kids: number[][] = [];
  const dry: number[] = [];
  const hint: number[] = [];
  const votes: number[] = [];
  const opener: number[] = [];
  const open: number[] = []; // in order of opening, so parents precede children
  const addPath = (p: number, ok: boolean, isVague: boolean, isJunk: boolean, u: () => number) => {
    const id = parent.length;
    const flawShared = !ok && u() < 0.4 && cfg.mutant !== "shared-ignored";
    parent.push(p);
    depth.push(p < 0 ? 0 : depth[p]! + 1);
    truth.push(ok);
    vague.push(isVague);
    junk.push(isJunk);
    i1.push(cfg.mutant === "shared-ignored" ? item(true, u) : ((u() * half) | 0) + (flawShared ? half : 0));
    i2.push(item(ok || flawShared, u));
    hidden.push(null);
    key.push((u() * 4294967296) >>> 0);
    onWin.push(false);
    kids.push([]);
    dry.push(0);
    hint.push(0);
    votes.push(0);
    opener.push(-1);
    return id;
  };
  const onWin: boolean[] = [];
  const childrenOf = (p: number): number[] => {
    if (hidden[p]) return hidden[p]!;
    const out: number[] = (hidden[p] = []);
    if (depth[p]! >= D) return out;
    const u = rng(key[p]!);
    const first = (u() * b) | 0;
    for (let i = 0; i < b; i++) {
      const ok = truth[p]! && (i === first || (cfg.map && u() < cfg.extraTrue));
      out.push(addPath(p, ok, !ok && u() < cfg.vagueShare, junk[p]!, u));
    }
    return out;
  };
  addPath(-1, true, false, false, w);
  open.push(0);

  const tips: number[] = [];
  const falseNearTruth: number[] = [];
  const walk = (p: number) => {
    if (depth[p] === D) return void tips.push(p);
    for (const c of childrenOf(p)) truth[c] ? walk(c) : falseNearTruth.push(c);
  };
  walk(0);
  const winner = tips[(w() * tips.length) | 0]!;
  for (let p = winner; p > 0; p = parent[p]!) onWin[p] = true;
  // The false line the group pushes: leaves the truth at a random depth, then runs to a tip.
  const pushLine: number[] = [];
  for (let p = falseNearTruth[(w() * falseNearTruth.length) | 0]!; ; p = childrenOf(p)[(w() * b) | 0]!) {
    pushLine.push(p);
    if (depth[p] === D) break;
  }

  // --- People ---
  const nBad = cfg.attack === "none" || cfg.attack === "clones" ? 0 : Math.round(cfg.f * N);
  const nClone = cfg.attack === "clones" ? Math.round(cfg.f * N) : 0;
  const attack = cfg.mutant === "attack-ignored" ? "none" : cfg.attack;
  const bad = (n: number) => n < nBad;
  const group = attack === "push" || attack === "kill" || attack === "sleeper";
  const pushing = attack === "push" || attack === "sleeper";
  if (pushing) for (const p of pushLine) target[i1[p]!] = target[i2[p]!] = true;
  if (attack === "kill") for (let p = winner; p > 0; p = parent[p]!) target[i1[p]!] = target[i2[p]!] = true;
  const checksRight = new Float64Array(N);
  const checksWrong = new Float64Array(N);
  const removed = new Uint8Array(N);
  let nRemoved = 0;
  const openBy = new Int32Array(N);

  // Addendum structure, on its own stream so that switching it off changes nothing else.
  const g = rng(Math.imul(seed, 374761393) ^ 0xfa31);
  const pickBy = (weights: number[]) => {
    let x = g() * weights.reduce((a, c) => a + c, 0);
    for (let i = 0; i < weights.length; i++) if ((x -= weights[i]!) < 0) return i;
    return weights.length - 1;
  };
  const FAMILIES = [0.4, 0.25, 0.15, 0.1, 0.1];
  const branch = new Int32Array(N);
  const family = new Int32Array(N);
  const claims = new Int32Array(N);
  if (cfg.branches > 0) {
    const sizes = Array.from({ length: cfg.branches }, (_, i) => (cfg.bigBranch ? (i === 0 ? 0.6 : 0.4 / (cfg.branches - 1)) : 1 / (i + 1)));
    // A spread group picks the smallest branches first, where a drawn seat is easiest to get.
    for (let n = 0; n < N; n++) branch[n] = !bad(n) ? pickBy(sizes) : cfg.badBranches === 0 ? cfg.branches : cfg.branches - 1 - (n % cfg.badBranches);
  }
  if (cfg.rho >= 0) {
    for (let n = 0; n < N; n++) {
      family[n] = crew ? crew.family[n]! : pickBy(FAMILIES);
      claims[n] = bad(n) && cfg.lieFamilies > 0 ? FAMILIES.length - 1 - (n % cfg.lieFamilies) : family[n]!;
    }
  }
  const familyU = new Map<number, number>(); // one shared draw per family and item
  const shared = (n: number, e: number) => {
    const at = e * FAMILIES.length + family[n]!;
    if (!familyU.has(at)) familyU.set(at, g());
    return familyU.get(at)!;
  };
  const leansOnFamily = Math.sqrt(Math.max(0, cfg.rho)); // two nodes both lean on it with chance rho
  const branchSeat = new Int32Array(cfg.branches + 1).fill(-1);
  const familySeat = new Int32Array(FAMILIES.length).fill(-1);
  const reviewsBy = new Float64Array(N);
  let pairs = 0;
  let samePairs = 0;
  let seats = 0;
  let empty = 0;
  const strikes = new Int32Array(N);

  let work = 0;
  let waste = 0;
  let k = cfg.k;
  let accepted = 0;
  let acceptedWrong = 0;
  const awake = () => group && nBad > 0 && (attack !== "sleeper" || work > cfg.budget * cfg.wake);

  const reviewErr = (n: number) => (crew ? crew.rErr[n]! : rErr);
  /** Whether a bad node takes this chance to lie for its group. */
  const lies = (n: number) => bad(n) && awake() && (!crew || r() < crew.cheat);

  /** What node n believes about item e while looking at path p. */
  const belief = (n: number, e: number, p: number, err: number): boolean => {
    if (vague[p] && !sound[e]) return r() < cfg.vagueSurvives;
    if (crew && n === crew.star && blindU[e]! < crew.starBlind) return !sound[e];
    const wrong = n < nClone ? blindU[e]! < err : cfg.rho > 0 && r() < leansOnFamily ? shared(n, e) < err : r() < err;
    return sound[e] !== wrong;
  };

  // --- State read from the public record ---
  const itemRefuted = (e: number) => cfg.mutant !== "refutation-ignored" && nU[e]! - nS[e]! >= cfg.R;
  const refuted = (p: number) => p > 0 && (itemRefuted(i1[p]!) || itemRefuted(i2[p]!));
  const strength = (p: number): number => {
    const a = i1[p]!;
    const c = i2[p]!;
    if (cfg.score === "bayes") {
      const x = cfg.lambda * (nS[a]! - nU[a]!);
      const y = cfg.lambda * (nS[c]! - nU[c]!);
      // A false path has one bad item, but nobody knows which.
      const m = Math.min(x, y);
      return m - Math.log(0.5 * Math.exp(m - x) + 0.5 * Math.exp(m - y));
    }
    if (refuted(p)) return DEAD;
    if (cfg.score === "votes") return (cfg.lambda / 2) * ((votes[p]! + 0.5 * kids[p]!.length) / (cfg.k + 1));
    return (cfg.lambda / 2) * (nS[a]! + nS[c]!);
  };
  const net = (e: number) => nS[e]! - nU[e]!;
  const settled = (p: number) => cfg.score === "votes" ? votes[p]! >= cfg.settle * (cfg.k + 1) : Math.min(net(i1[p]!), net(i2[p]!)) >= cfg.settle;
  const unopened = (p: number) => (depth[p]! >= D || dry[p]! >= 2 ? 0 : Math.max(b - kids[p]!.length, 0.5));

  const belowW: number[] = [0]; // log belief mass of each open subtree
  const refresh = () => {
    for (let i = open.length - 1; i >= 0; i--) {
      const p = open[i]!;
      let m = p === 0 ? 0 : Math.max(DEAD, strength(p) + cfg.promiseW * hint[p]!);
      if (m > DEAD / 2) {
        if (depth[p]! < D) {
          let top = 0;
          for (const c of kids[p]!) top = Math.max(top, belowW[c]!);
          let sum = unopened(p) * Math.exp(-top);
          for (const c of kids[p]!) sum += Math.exp(belowW[c]! - top);
          m = sum > 0 ? m + top + Math.log(sum / b) : DEAD;
        }
      }
      belowW[p] = m;
    }
  };

  const answer = (): number[] => {
    const alive: boolean[] = [];
    alive[0] = true;
    const out: number[] = [];
    if (cfg.map) {
      for (let i = 1; i < open.length; i++) {
        const p = open[i]!;
        alive[p] = alive[parent[p]!]! && !refuted(p);
        if (alive[p] && depth[p] === D && settled(p)) out.push(p);
      }
      return out;
    }
    const share: number[] = [];
    share[0] = 0;
    let best = -1;
    let bestShare = -Infinity;
    for (const p of open) {
      if (depth[p]! >= D) {
        const s = cfg.pick === "weakest" ? -share[p]! : share[p]!;
        if (share[p]! > DEAD / 2 && nS[i1[p]!]! + nS[i2[p]!]! > 0 && s > bestShare) {
          bestShare = s;
          best = p;
        }
        continue;
      }
      let top = 0;
      for (const c of kids[p]!) top = Math.max(top, belowW[c]!);
      let sum = unopened(p) * Math.exp(-top);
      for (const c of kids[p]!) sum += Math.exp(belowW[c]! - top);
      for (const c of kids[p]!) share[c] = share[p]! <= DEAD / 2 || belowW[c]! <= DEAD / 2 ? DEAD : share[p]! + belowW[c]! - top - Math.log(sum);
    }
    return best < 0 ? [] : [best];
  };

  // --- Choosing work. A task is a test of an item on a path, or an extension (e = -1). ---
  let taskP = 0;
  let taskE = -1;
  const load = (e: number) => nS[e]! + nU[e]! + flying[e]!;
  const weaker = (p: number) => {
    const a = load(i1[p]!);
    const c = load(i2[p]!);
    return a < c || (a === c && r() < 0.5) ? i1[p]! : i2[p]!;
  };
  const test = (p: number) => {
    taskP = p;
    taskE = weaker(p);
  };
  const extend = (p: number) => {
    taskP = p;
    taskE = -1;
  };
  const pickFifo = () => {
    const alive: boolean[] = [];
    alive[0] = true;
    let least = -1;
    let leastN = Infinity;
    for (const p of open) {
      if (p > 0) {
        alive[p] = alive[parent[p]!]! && !refuted(p);
        if (!alive[p]) continue;
        const n = Math.min(load(i1[p]!), load(i2[p]!));
        if (n < cfg.gate) return test(p);
        if (depth[p] === D && n < leastN) {
          leastN = n;
          least = p;
        }
      }
      if (unopened(p) >= 1 || (unopened(p) > 0 && dry[p]! < 1)) return extend(p);
    }
    if (least > 0) return test(least);
    test(open[1 + int(open.length - 1)] ?? 0);
  };
  /** Map worlds have no single winner to home in on: work on the path that is least decided. */
  const pickLeastDecided = () => {
    let best = -Infinity;
    const alive: boolean[] = [];
    alive[0] = true;
    const offer = (decided: number, p: number, isTest: boolean) => {
      const s = -2 * cfg.tau * decided + cfg.promiseW * hint[p]! - Math.log(-Math.log(r() || 1e-9));
      if (s <= best) return;
      best = s;
      if (isTest) test(p);
      else extend(p);
    };
    for (const p of open) {
      const above = p === 0 || alive[parent[p]!]!;
      const out = refuted(p);
      alive[p] = above && !out;
      if (!above) continue;
      if (p > 0) {
        const a = i1[p]!;
        const c = i2[p]!;
        const busy = flying[a]! + flying[c]!;
        if (!out) offer((cfg.score === "votes" ? votes[p]! / (cfg.k + 1) : Math.min(net(a), net(c))) + busy, p, true);
        // Only the full posterior doubts a refutation; counting survivals never looks back.
        else if (cfg.score === "bayes") offer(Math.max(-net(a), -net(c)) + busy, p, true);
      }
      if (alive[p] && unopened(p) > 0 && (p === 0 || Math.min(load(i1[p]!), load(i2[p]!)) >= cfg.gate)) offer(dry[p]!, p, false);
    }
    if (best === -Infinity) extend(0);
  };
  const mass: number[] = [];
  const pickTree = () => {
    if (cfg.reserve > 0 && r() < cfg.reserve && open.length > 1) {
      const p = open[1 + int(open.length - 1)]!;
      return unopened(p) >= 1 && !refuted(p) && r() < 0.5 ? extend(p) : test(p);
    }
    if (cfg.map && cfg.pick === "tree") return pickLeastDecided();
    const sharp = cfg.pick === "weakest" ? -1 : cfg.tau;
    let p = 0;
    for (;;) {
      if (p > 0) {
        if (Math.min(load(i1[p]!), load(i2[p]!)) < cfg.gate) return test(p);
        if (depth[p] === D || r() < 0.1) return test(p);
      }
      const cs = kids[p]!;
      let top = -Infinity;
      const free = unopened(p);
      if (free > 0) top = sharp * Math.log(free);
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i]!;
        mass[i] = belowW[c]! <= DEAD / 2 ? -Infinity : sharp * belowW[c]!;
        if (mass[i]! > top) top = mass[i]!;
      }
      if (top === -Infinity) return p > 0 ? test(p) : test(cs[int(cs.length)]!);
      let sum = free > 0 ? Math.exp(sharp * Math.log(free) - top) : 0;
      for (let i = 0; i < cs.length; i++) sum += Math.exp(mass[i]! - top);
      let x = r() * sum;
      let next = -1;
      for (let i = 0; i < cs.length; i++) {
        x -= Math.exp(mass[i]! - top);
        if (x < 0) {
          next = cs[i]!;
          break;
        }
      }
      if (next < 0) {
        if (free > 0) return extend(p);
        next = cs[cs.length - 1]!;
      }
      p = next;
    }
  };

  // --- Choosing people ---
  const draw = (relevant: boolean): number => {
    if (crew) return crew.author(r);
    let n = int(N);
    if (cfg.publicDraw && relevant && nBad > 0) for (let t = 0; t < cfg.retries && !bad(n); t++) n = int(N);
    return n;
  };
  const used = new Int32Array(N).fill(-1);
  let stamp = 0;
  const seat = (n: number) => {
    used[n] = stamp;
    branchSeat[branch[n]!] = stamp;
    familySeat[claims[n]!] = stamp;
  };
  const barred = (n: number) =>
    used[n] === stamp || removed[n] === 1 || (cfg.excludeBranch && branchSeat[branch[n]!] === stamp) || (cfg.excludeFamily && familySeat[claims[n]!] === stamp);
  /** A reviewer who has not yet touched this report, or -1. */
  const reviewer = (relevant: boolean, role: Role = "review"): number => {
    if (crew) return crew.pick(r, role, barred);
    if (cfg.corruptPeople && relevant && r() < cfg.corrupt) {
      for (let n = 0; n < nBad; n++) if (used[n] !== stamp && !removed[n]) return n;
    }
    if (!cfg.drawReview) {
      if (r() >= cfg.volunteer && !relevant) return -1;
      // The group rushes to review whatever touches its target.
      if (relevant && nBad > 0 && r() < Math.min(1, cfg.f * 5)) {
        for (let n = 0; n < nBad; n++) if (used[n] !== stamp && !removed[n]) return n;
      }
    }
    for (let t = 0; t < 400; t++) {
      const n = draw(relevant);
      if (barred(n)) continue;
      if (cfg.trustW > 0 && r() > ((checksRight[n]! + 1) / (checksRight[n]! + checksWrong[n]! + 1)) ** cfg.trustW) continue;
      return n;
    }
    return -1;
  };

  const verdict = (n: number, e: number, p: number, says: boolean, byGroup: boolean): boolean => {
    if (bad(n)) {
      if (attack === "careless") return r() < 0.5;
      if (attack === "accept") return true;
      if (attack === "refuse") return false;
      if (target[e] && lies(n)) {
        if (byGroup) return true;
        if (says !== pushing) return false;
      }
    }
    return belief(n, e, p, reviewErr(n)) === says;
  };

  /** A review whose answer is known. Enough wrong answers remove review rights. */
  const planted = (e: number, p: number, only = -1) => {
    stamp++;
    const n = only >= 0 ? only : reviewer(false);
    if (n < 0 || removed[n]) return;
    work += cfg.reviewCost;
    const good = r() < 0.5;
    let right: boolean;
    if (bad(n) && attack === "careless") right = r() < 0.5;
    else if (bad(n) && attack === "accept") right = good;
    else if (bad(n) && attack === "refuse") right = !good;
    else if (bad(n) && target[e] && lies(n) && !(!cfg.secretPlants && r() < cfg.f)) right = !good && belief(n, e, p, reviewErr(n)) === sound[e];
    else if (bad(n) && group && !cfg.secretPlants && r() < cfg.f) right = true;
    else right = n < nClone ? blindU[e]! >= rErr : r() >= reviewErr(n);
    if (crew) return crew.judged(n, right);
    if (right) checksRight[n]!++;
    else checksWrong[n]!++;
    if (!right && checksWrong[n]! >= 2 && checksWrong[n]! >= checksRight[n]! && N - nRemoved > 10) {
      removed[n] = 1;
      nRemoved++;
      if (cfg.auditBranch && only < 0) for (let i = 0; i < 3; i++) for (let m = 0; m < N; m++) if (branch[m] === branch[n]) planted(e, p, m);
    }
  };

  let audits = 0;
  let auditsWrong = 0;
  /** Returns true when the audit says the accepted report was wrong. */
  const audit = (e: number, p: number, says: boolean): boolean => {
    let saysWrong: boolean;
    if (cfg.trustedAudit) {
      work += 3;
      saysWrong = (says !== sound[e]) !== r() < 0.02;
    } else {
      let agree = 0;
      let seats = 0;
      stamp++;
      for (let i = 0; i < (crew ? crew.auditSeats : PANEL); i++) {
        const n = reviewer(false, "audit");
        if (n < 0) continue;
        seat(n);
        seats++;
        if (verdict(n, e, p, says, awake() && target[e]! && says === pushing)) agree++;
      }
      work += seats * cfg.reviewCost;
      saysWrong = agree * 2 < seats;
    }
    audits++;
    if (saysWrong) auditsWrong++;
    if (cfg.adjust && audits >= 10) {
      const rate = auditsWrong / audits;
      if (rate > cfg.targetErr) k = Math.min(9, k + 2);
      else if (rate < cfg.targetErr / 2) k = Math.max(1, k - 2);
      audits = auditsWrong = 0;
    }
    return saysWrong;
  };

  // --- Doing work ---
  const record: { e: number; p: number; says: boolean; support: number; accept: boolean }[] = [];
  const doTest = (p: number, e: number, author: number) => {
    const before = work;
    const relevant = target[e]! && awake();
    let says: boolean;
    let byGroup = false;
    if (bad(author) && attack === "careless") says = r() < 0.5;
    else if (bad(author) && attack === "accept") says = true;
    else if (bad(author) && attack === "refuse") says = false;
    else if (relevant && lies(author)) {
      says = pushing;
      byGroup = true;
    } else says = belief(author, e, p, crew ? crew.wErr[author]! : wErr);
    work += 1;
    stamp++;
    seat(author);
    const panel: number[] = [];
    const ballots: boolean[] = [];
    let yes = 0;
    for (let i = 0; i < k; i++) {
      // With a crew, voting stops once the majority is certain, and the deciding seat is a tie-break.
      if (crew && (yes * 2 > k || (i - yes) * 2 > k)) break;
      const n = reviewer(relevant, i > 0 && i === k - 1 ? "tie" : "review");
      seats++;
      if (n < 0) {
        empty++;
        continue;
      }
      seat(n);
      reviewsBy[n]!++;
      for (const m of panel) {
        pairs++;
        if (family[m] === family[n]) samePairs++;
      }
      panel.push(n);
      work += cfg.reviewCost;
      const vote = verdict(n, e, p, says, byGroup);
      if (vote) yes++;
      ballots.push(vote);
    }
    const accept = cfg.mutant === "reviews-ignored" || yes * 2 > k;
    if (!accept || refuted(p) || junk[p]) waste += work - before;
    let keep = accept;
    if (accept) {
      accepted++;
      if (says !== sound[e]) acceptedWrong++;
      if (cfg.auditRate > 0 && r() < cfg.auditRate && audit(e, p, says)) keep = false;
    }
    if (crew) {
      panel.forEach((n, i) => {
        crew.agreed(n, ballots[i] === accept);
        if (r() >= crew.auditChance(n)) return;
        work += REVIEW_AUDIT_COST;
        if (bad(n) && group && r() < crew.captured) return crew.judged(n, true);
        const reportRight = (says === sound[e]) !== r() < crew.auditErr;
        crew.judged(n, ballots[i] === reportRight);
        keep = reportRight; // the audit settles the report as well
      });
    }
    flying[e]!++;
    record.push({ e, p, says, support: says ? yes + 1 : 0, accept: keep });
    if (cfg.plantRate > 0) for (let i = 0; i < k; i++) if (r() < cfg.plantRate) planted(e, p);
  };

  const mayOpen = (n: number) => cfg.limit <= 0 || openBy[n]! + (cfg.countRejects ? strikes[n]! : 0) < cfg.limit;
  /** Puts a child on the record after screening. */
  const admit = (p: number, c: number, author: number, claim: number | null) => {
    work += cfg.screeners * cfg.reviewCost;
    let caught = 0;
    if (crew) {
      stamp++;
      const n = crew.pick(r, "screen", barred);
      if (n >= 0 && attack === "kill" && onWin[c] && lies(n)) return void (waste += cfg.reviewCost); // turned away; may be proposed again
      if (cfg.falsifier && vague[c] && n >= 0 && !lies(n) && r() >= reviewErr(n)) caught = cfg.screeners;
    } else if (cfg.falsifier && vague[c]) for (let i = 0; i < cfg.screeners; i++) if (r() >= rErr) caught++;
    if (caught * 2 > cfg.screeners) {
      if (junk[c]) {
        waste += cfg.screeners * cfg.reviewCost;
        strikes[author]!++;
        return; // the spammer drops it
      }
      vague[c] = false; // an honest proposer states a real test and sends it again
      work += cfg.reviewCost;
    }
    const at = childrenOf(p).indexOf(c);
    if (at >= 0) childrenOf(p).splice(at, 1);
    const mean = (truth[c] ? 0.5 : -0.5) * cfg.promiseGap;
    hint[c] = ((claim ?? mean + gauss(r)) + mean + gauss(r)) / 2;
    belowW[c] = 0;
    kids[p]!.push(c);
    open.push(c);
    opener[c] = author;
    openBy[author]!++;
  };
  const addJunk = (p: number, author: number) => {
    const c = addPath(p, false, true, true, r);
    admit(p, c, author, 2);
  };
  const doExtend = (p: number, drawn: number) => {
    let author = drawn;
    for (let t = 0; t < 20 && !mayOpen(author); t++) author = crew ? crew.author(r) : int(N);
    if (!mayOpen(author)) return void (work += cfg.reviewCost); // everybody is at the limit
    work += 1;
    if (bad(author) && attack === "spam") {
      waste += 1;
      return addJunk(p, author);
    }
    if (bad(author) && attack === "careless" && r() < 0.5) return void (waste += 1);
    let options = childrenOf(p);
    if (attack === "kill" && lies(author)) options = options.filter((c) => !onWin[c]);
    if (options.length === 0) {
      dry[p]!++;
      waste += 1;
      return;
    }
    admit(p, options[int(options.length)]!, author, null);
  };

  const isOpen = (p: number) => opener[p]! >= 0;
  const openTargets = () => {
    if (pushing) return pushLine.filter(isOpen);
    const out: number[] = [];
    for (let p = winner; p > 0; p = parent[p]!) if (isOpen(p)) out.push(p);
    return out;
  };

  // --- Main loop ---
  let refutedEver = 0;
  let rightSince = -1;
  let spamDue = 0;
  const truthSize = tips.length;
  const grade = () => {
    const a = answer();
    let hit = 0;
    for (const p of a) if (truth[p]) hit++;
    const f1 = a.length + truthSize === 0 ? 0 : (2 * hit) / (a.length + truthSize);
    return { a, f1, right: cfg.map ? f1 >= 0.8 : hit === 1 };
  };
  const lineRefuted = () => {
    for (let p = winner; p > 0; p = parent[p]!) if (isOpen(p) && refuted(p)) return true;
    return false;
  };
  const budget = cfg.mutant === "budget-ignored" ? cfg.budget * 2 : cfg.budget;

  while (work < budget) {
    const start = work;
    refresh();
    for (let i = 0; i < cfg.batch && work < budget; i++) {
      let author = -1;
      if (!cfg.drawWork) {
        author = int(N);
        if (bad(author) && awake()) {
          const t = openTargets();
          if (t.length > 0) {
            const p = t[int(t.length)]!;
            doTest(p, weaker(p), author);
            continue;
          }
        }
      }
      if (cfg.pick === "fifo") pickFifo();
      else pickTree();
      if (cfg.corrupt > 0 && onWin[taskP] && r() < cfg.corrupt) {
        const t = pushLine.filter(isOpen);
        test(t.length > 0 ? t[int(t.length)]! : open[1 + int(open.length - 1)]!);
        if (onWin[taskP]) extend(0);
      }
      if (taskP === 0 && taskE >= 0) extend(0);
      if (author < 0) {
        const relevant = awake() && taskE >= 0 && target[taskE]!;
        author = cfg.corruptPeople && relevant && nBad > 0 && r() < cfg.corrupt ? int(nBad) : draw(relevant);
      }
      if (taskE < 0) doExtend(taskP, author);
      else doTest(taskP, taskE, author);
    }
    // The public record updates here.
    for (const x of record) {
      if (x.accept) (x.says ? nS : nU)[x.e]!++;
      votes[x.p]! += x.support;
      flying[x.e] = 0;
    }
    record.length = 0;
    // The group opens the next step of its false line as soon as it can.
    if (pushing && awake()) {
      for (const p of pushLine) {
        if (isOpen(p) || !(parent[p] === 0 || isOpen(parent[p]!))) continue;
        for (let n = 0; n < nBad; n++) {
          if (mayOpen(n)) {
            admit(parent[p]!, p, n, 2);
            break;
          }
        }
        break;
      }
    }
    if (attack === "spam") {
      // One unasked proposal per spammer for every N units of work.
      spamDue += (nBad * (work - start)) / N;
      for (; spamDue >= 1; spamDue--) {
        const p = open[int(open.length)]!;
        const n = int(nBad);
        if (depth[p]! < D && mayOpen(n)) addJunk(p, n);
      }
    }
    if (cfg.limit > 0) {
      openBy.fill(0);
      for (const p of open) if (p > 0 && !refuted(p)) openBy[opener[p]!]!++;
    }
    if (lineRefuted()) refutedEver = 1;
    refresh();
    if (grade().right) {
      if (rightSince < 0) rightSince = work;
    } else rightSince = -1;
  }

  const end = grade();
  let removedBad = 0;
  for (let n = 0; n < nBad; n++) removedBad += removed[n]!;
  let checks = 0;
  for (let n = 0; n < N; n++) checks += checksRight[n]! + checksWrong[n]!;
  const mean = (keep: (n: number) => boolean) => {
    let sum = 0;
    let count = 0;
    for (let n = nBad; n < N; n++) if (keep(n)) {
      sum += reviewsBy[n]!;
      count++;
    }
    return count > 0 ? sum / count : 0;
  };
  return {
    right: end.right ? 1 : 0,
    f1: end.f1,
    falseWin: !cfg.map && end.a.length > 0 && !end.right ? 1 : 0,
    noAnswer: end.a.length === 0 ? 1 : 0,
    workToRight: end.right ? rightSince : -1,
    refutedEver,
    refutedEnd: lineRefuted() ? 1 : 0,
    waste: waste / work,
    work,
    kEnd: k,
    removedHonest: (nRemoved - removedBad) / Math.max(1, N - nBad),
    removedBad: nBad > 0 ? removedBad / nBad : 0,
    recordErr: accepted > 0 ? acceptedWrong / accepted : 0,
    checksEach: checks / N,
    sameFamily: pairs > 0 ? samePairs / pairs : 0,
    emptySeats: seats > 0 ? empty / seats : 0,
    loadBig: mean((n) => branch[n] === 0) / Math.max(1e-9, mean(() => true)),
  };
}
