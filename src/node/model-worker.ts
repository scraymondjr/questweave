// Node side. A worker that does its work and reviews with the contributor's own
// model, through a local command. It enforces the contributor's limits, keeps the
// lease alive while a call runs, and gives a task back with a reason rather than
// submit an answer that did not check out.
import { ATTACK_TASK, CANNOT_TELL, DESIGN_TASK, GOAL_TASK, isDesignWork, WEIGH_TASK, type Proposal, PROPOSE_TASK, READING_TASK, SCREEN_TASK, type ReadingAnswers, screenQuestions } from "../protocol/index.ts";
import type { HubClient } from "./client.ts";
import { runCommand } from "./command.ts";
import {
  attackFrom,
  attackRequest,
  type Checked,
  claimFrom,
  designFrom,
  designRequest,
  goalFrom,
  goalRequest,
  isReadingPacket,
  weighingFrom,
  weighRequest,
  packetProblem,
  proposalFrom,
  proposeRequest,
  readingFrom,
  type ReadingPacket,
  readingRequest,
  readingReviewFrom,
  readingReviewRequest,
  reportedCost,
  reportedModel,
  reviewFrom,
  type ReviewPacket,
  reviewRequest,
  screeningFrom,
  screenRequest,
  workRequest,
} from "./model-task.ts";
import { type TaskSpec, workClaim } from "./work.ts";

/** Calls one lease may use: the first and two retries. */
const CALLS_PER_LEASE = 3;
/** Time kept back before the hard deadline to send the result or the release. */
const DEADLINE_MARGIN_MS = 1_000;

export interface ModelWorkerOptions {
  /** The command as an argument array. */
  command: string[];
  maxCalls: number;
  callTimeoutMs: number;
  /** Counts only cost the command reports. Checked between calls, so one call can go past it. */
  maxUsd?: number;
  types?: string[];
  /** Stop after this many empty polls in a row. */
  idle: number;
  pollMs: number;
  say: (did: string, detail: Record<string, unknown>) => void;
  signal: AbortSignal;
}

export interface Summary {
  stopped: string;
  /** Stopped by something the contributor should look at, not by a limit reached or an empty queue. */
  fault: boolean;
  calls: number;
  cost_usd: number;
  calls_without_cost: number;
}

/** With nothing to do it asks less and less often, down to one twelfth as often: from every 5 s to once a minute. */
const SLOWEST = 12;

/** The worker stops for its owner to look after this many sources it could not read. */
const MAX_UNREAD = 3;

/** Where the answer goes in what is handed in; any other task hands in claims. */
const PAYLOAD: Record<string, string> = { [PROPOSE_TASK]: "proposal", [SCREEN_TASK]: "answers", [GOAL_TASK]: "goal", [DESIGN_TASK]: "design", [ATTACK_TASK]: "attack", [WEIGH_TASK]: "answers" };

interface Leased {
  lease: { uid: string; ttl_ms: number; expires_at: number; hard_deadline: number | null };
  task: { type: string; spec: TaskSpec };
  review?: ReviewPacket | ReadingPacket;
}
type Stop = { why: string; fault: boolean };
type Ending = { release: string; stop?: Stop } | { lost: true; stop?: Stop } | { payload: unknown; model: string; version: string; stop?: Stop };

export async function runModelWorker(client: HubClient, options: ModelWorkerOptions): Promise<Summary> {
  const { maxCalls, maxUsd, say, signal } = options;
  const used = { calls: 0, cost_usd: 0, calls_without_cost: 0 };
  const texts = new Map<string, Uint8Array>();
  let unread = 0;

  /** The limit that forbids another call, if any. */
  const limit = (): Stop | undefined => {
    if (signal.aborted) return { why: "stopped by its owner", fault: false };
    if (used.calls >= maxCalls) return { why: `call limit reached (${maxCalls})`, fault: false };
    if (maxUsd !== undefined && used.cost_usd >= maxUsd) return { why: `cost cap reached ($${used.cost_usd} of $${maxUsd})`, fault: false };
  };

  /** What the model is asked for this lease, and how its reply is checked. */
  function exchange({ review, task }: Leased, snapshot: string, text: Uint8Array): { request: (problem?: string) => object; check: (reply: Record<string, unknown>) => Checked<unknown> | Promise<Checked<unknown>> } {
    if (task.type === GOAL_TASK) return { request: (problem) => goalRequest(task.spec, problem), check: goalFrom };
    if (task.type === DESIGN_TASK) return { request: (problem) => designRequest(task.spec, problem), check: (reply) => designFrom(reply, task.spec) };
    if (task.type === ATTACK_TASK) return { request: (problem) => attackRequest(task.spec, problem), check: attackFrom };
    if (task.type === WEIGH_TASK) return { request: (problem) => weighRequest(task.spec, problem), check: (reply) => weighingFrom(reply, task.spec) };
    if (review && isReadingPacket(review)) return { request: (problem) => readingReviewRequest(review, problem), check: (reply) => readingReviewFrom(reply, review) };
    if (review) return { request: (problem) => reviewRequest(review, problem), check: (reply) => reviewFrom(reply, review) };
    if (task.type === PROPOSE_TASK) return { request: (problem) => proposeRequest(task.spec, snapshot, text, problem), check: (reply) => proposalFrom(reply, task.spec, client.newSource) };
    if (task.type === SCREEN_TASK) return { request: (problem) => screenRequest(task.spec, snapshot, text, problem), check: (reply) => screeningFrom(reply, task.spec) };
    const [ask, from] = task.type === READING_TASK ? [readingRequest, readingFrom] : [workRequest, claimFrom];
    return { request: (problem) => ask(task.spec, snapshot, text, problem), check: (reply) => from(reply, task.spec, snapshot, text) };
  }

  /** Asks the model until an answer checks out, a limit is hit, or the lease's calls are used up. */
  async function answer(got: Leased, hardStop: number, lease: AbortSignal): Promise<Ending> {
    const sourceless = got.task.type === GOAL_TASK || isDesignWork(got.task.type);
    const snapshot = sourceless ? "" : (got.review?.claim.snapshot ?? got.task.spec.inputs?.[0]?.snapshot);
    if (snapshot === undefined) return { release: "the task names no snapshot" };
    try {
      if (!sourceless && !texts.has(snapshot)) texts.set(snapshot, await client.snapshot(snapshot));
    } catch (error) {
      // A source somebody only proposed: that it cannot be read here is what the screening is for.
      const proposal = got.task.type === SCREEN_TASK ? (got.task.spec.params!.proposal as Proposal) : undefined;
      if (proposal?.new_source) return { payload: { answers: Object.fromEntries(screenQuestions(proposal).map(({ key }) => [key, CANNOT_TELL])) }, model: "scripted", version: "1" };
      const why = `the source could not be read: ${(error as Error).message}`;
      // Handing back task after task would use up the attempts other nodes could make.
      return { release: why, stop: ++unread < MAX_UNREAD ? undefined : { why, fault: true } };
    }
    const text = texts.get(snapshot) ?? new Uint8Array();
    const mismatch = got.review && packetProblem(got.review, text);
    if (mismatch) return { release: `the review packet is not usable: ${mismatch}` };

    // A total over a table is arithmetic: code computes it, and no model call is spent on it.
    if (!got.review && got.task.spec.params?.table) {
      const claim = workClaim(got.task.spec, snapshot, text);
      return claim ? { payload: { claims: [claim] }, model: "scripted", version: "1" } : { release: "the table total could not be computed" };
    }

    const { request, check } = exchange(got, snapshot, text);
    let problem: string | undefined;
    let replied = false;
    for (let call = 1; call <= CALLS_PER_LEASE; call++) {
      const stop = limit();
      if (stop) return { release: problem ? `${stop.why}; last problem: ${problem}` : stop.why, stop };
      if (lease.aborted) return { lost: true };
      const left = hardStop - Date.now();
      if (left <= 0) return { release: "no time left before the hard lease deadline" };

      used.calls++;
      const began = Date.now();
      const result = await runCommand(options.command, request(problem), { timeoutMs: Math.min(options.callTimeoutMs, left), signal: AbortSignal.any([signal, lease]) });
      const cost = result.ok ? reportedCost(result.reply) : null;
      if (cost === null) used.calls_without_cost++;
      else used.cost_usd += cost;
      say("call", { lease: got.lease.uid, call: used.calls, ms: Date.now() - began, cost_usd: cost, problem: result.ok ? undefined : result.reason });

      const noCost: Stop | undefined = maxUsd !== undefined && cost === null ? { why: "a cost cap is set but the command reported no cost for a call", fault: true } : undefined;
      if (!result.ok) {
        if (signal.aborted) return { release: "stopped by its owner", stop: limit() };
        if (lease.aborted) return { lost: true, stop: noCost };
        if (result.fault === "start") return { release: "the worker's command could not be started", stop: { why: result.reason, fault: true } };
        if (result.fault === "timeout") {
          if (left < options.callTimeoutMs) return { release: "the call did not finish before the hard lease deadline", stop: noCost };
          return { release: result.reason, stop: { why: result.reason, fault: true } };
        }
      }
      if (noCost) return { release: noCost.why, stop: noCost };
      if (!result.ok) {
        problem = result.reason;
        continue;
      }
      const model = reportedModel(result.reply);
      if (model.ok) replied = true;
      if (!got.review && result.reply.quote === null) return { release: "the model found no passage that fits" };
      if (!got.review && result.reply.reading === null) return { release: "the model could not tell what the passage says" };
      if (got.task.type === PROPOSE_TASK && result.reply.question === null) return { release: "nothing worth asking next" };
      if (got.task.type === DESIGN_TASK && result.reply.title === null) return { release: "no design worth attacking" };
      const checked = await check(result.reply);
      if (model.ok && checked.ok) {
        return { payload: got.review ? checked.value : { [PAYLOAD[got.task.type] ?? "claims"]: got.task.type in PAYLOAD ? checked.value : [checked.value] }, model: model.value.model, version: model.value.version };
      }
      problem = !model.ok ? model.problem : (checked as { problem: string }).problem;
      say("refused", { lease: got.lease.uid, problem });
    }
    const why = `no usable answer in ${CALLS_PER_LEASE} calls; last problem: ${problem}`;
    // A command that never once replied properly would only use up every task's attempts.
    return { release: why, stop: replied ? undefined : { why, fault: true } };
  }

  async function work(got: Leased, asked: number): Promise<Stop | undefined> {
    const { uid, ttl_ms, expires_at, hard_deadline } = got.lease;
    // Hub times are turned into durations, so the two clocks need not agree.
    const hardStop = hard_deadline === null ? Infinity : asked + hard_deadline - (expires_at - ttl_ms) - DEADLINE_MARGIN_MS;
    const lost = new AbortController();
    let aliveUntil = asked + ttl_ms;
    const beat = async () => {
      const sent = Date.now();
      try {
        const { body } = await client.heartbeat(uid);
        if (body.action === "continue") aliveUntil = sent + Number(body.ttl_ms);
        else lost.abort();
      } catch {
        // The hub may be back before the lease runs out.
        if (Date.now() >= aliveUntil) lost.abort();
      }
    };
    const beating = setInterval(beat, Math.max(50, ttl_ms / 3));
    let ending: Ending;
    try {
      ending = await answer(got, hardStop, lost.signal);
    } catch (error) {
      await client.release(uid, "the worker failed").catch(() => {});
      throw error;
    } finally {
      clearInterval(beating);
    }
    const about = { lease: uid, task: got.task.type };
    if ("lost" in ending) say("lease-lost", about);
    else if ("release" in ending) {
      const { body } = await client.release(uid, ending.release);
      say("release", { ...about, reason: ending.release, released: body.released });
    } else {
      const { payload, model: by, version } = ending;
      const { body } = !got.review
        ? await client.result(uid, payload, by, version)
        : isReadingPacket(got.review)
          ? await client.readingReview(uid, got.review, payload as ReadingAnswers, by, version)
          : await client.review(uid, got.review, payload as { answer: string; reason: string }, by, version);
      const { model, version: model_version } = ending;
      say(got.review ? "review" : "work", { ...about, model, model_version, accepted: body.accepted, reason: body.reason, claims: body.claims, review: body.review, proposal: body.proposal, screening: body.screening, goal: body.goal, design: body.design, attack: body.attack, weigh: body.weigh });
    }
    return ending.stop;
  }

  let stop = limit();
  for (let idle = 0; !stop && idle < options.idle; ) {
    const asked = Date.now();
    const { status, body } = await client.leaseNext({ types: options.types });
    if (status !== 200) {
      stop = { why: `the hub refused this key: ${body.error}`, fault: true };
    } else if (body.lease) {
      idle = 0;
      stop = (await work(body as unknown as Leased, asked)) ?? limit();
    } else {
      idle++;
      await Bun.sleep(options.pollMs * Math.min(2 ** (idle - 1), SLOWEST));
      stop = limit();
    }
  }
  return { stopped: stop?.why ?? "nothing left to lease", fault: stop?.fault ?? false, ...used };
}
