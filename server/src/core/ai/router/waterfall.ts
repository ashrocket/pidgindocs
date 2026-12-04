/**
 * The waterfall of the model router. It plans one request, optionally narrows the plan with the
 * decision model, then calls each usable rung in order until one answers. Every call is metered,
 * every breaker is consulted, and the trace keeps ids, sizes, verdicts and costs, never prompt or
 * answer text. All I/O goes through RouterDeps.
 */
import { breakerAfter, breakerGate, healthKey } from "./breaker";
import { DECISION_MAX_OUTPUT_TOKENS, buildDecisionCall, narrow, parseDecisionLabels } from "./decision";
import { applyNarrowing, capable, classAllows, eligible, fixedRefusal, furthestRefusal, planRoute } from "./eligibility";
import { anyTaskMatches } from "./patterns";
import type {
  AdapterCall,
  AdapterResult,
  BreakerState,
  DecisionConfig,
  DecisionLabels,
  EffectiveConfig,
  EffectiveRung,
  FailKind,
  IdempotencyBegin,
  ModelAdapter,
  Needs,
  Payer,
  RefusalReason,
  ReserveResult,
  RouteRefusal,
  RouteOutcome,
  RouteRequest,
  RouteTrace,
  RouterDeps,
  RoutePlan,
  SkipReason,
  TraceStep,
  UsageTotals,
} from "./types";

/** The state of one call of `routeModel`, shared by its steps. */
interface Run {
  deps: RouterDeps;
  config: EffectiveConfig;
  request: RouteRequest;
  plan: RoutePlan;
  /** The first rung of the rule's ladder, as planned before any narrowing. */
  firstId: string | null;
  started: number;
  traceId: string;
  idemKey: string;
  deadlineMs: number;
  usage: UsageTotals;
  steps: TraceStep[];
  decision: RouteTrace["decision"];
  hops: number;
  reasons: SkipReason[];
  visited: Set<string>;
  retryAfterMs: number | undefined;
  stopped: "max_hops" | "deadline" | null;
  /** Accepted reservations not yet settled, by reserve key, with the amount each holds. */
  holds: Map<string, number>;
}

/** A rung that passed every guard and holds its reservation, ready to be called. */
interface Target {
  rung: EffectiveRung;
  key: string;
  payer: Payer;
  state: BreakerState | null;
  /** The worst-case cost held by the reservation, used when the call's actual cost cannot be priced. */
  reserved: number;
}

interface Ready extends Target {
  adapter: ModelAdapter;
}

/** A reservation that was held, with its worst-case cost, or the reason it was refused. */
type Held = { ok: true; microUsd: number } | Exclude<ReserveResult, { ok: true }>;

interface Failure {
  ok: false;
  kind: FailKind;
  status?: number;
  retryAfterMs?: number;
  inTok: number;
  outTok: number;
}

/** One adapter call as the waterfall sees it: a text with its clean token counts, or a failure with the tokens to charge. */
type Attempt = { ok: true; text: string; inTok: number; outTok: number } | Failure;

const FAIL_KINDS: ReadonlySet<unknown> = new Set<FailKind>([
  "timeout", "rate_limited", "server_error", "unavailable", "credential", "too_large", "rejected",
]);
const MAX_RETRY_AFTER_MS = 86_400_000;
const MAX_TOKENS = 100_000_000;
/** The most one call may be priced at, in micro-dollars, so that every total stays finite. */
const MAX_MICRO_USD = 1e15;
const RETRYABLE_REFUSALS: ReadonlySet<RefusalReason> = new Set<RefusalReason>(["unavailable", "rate_limited", "over_budget"]);
const DECISION_RESPONSE_BYTES = 1024;

/** The key a request's idempotency claim is stored under. Unambiguous for any team id, and distinct for no team. */
export function idempotencyScope(teamId: string | null, idempotencyKey: string): string {
  return JSON.stringify([teamId, idempotencyKey]);
}

/** Routes one request: plans, optionally narrows with the decision model, then tries each usable rung in order. */
export async function routeModel(deps: RouterDeps, config: EffectiveConfig, request: RouteRequest): Promise<RouteOutcome> {
  const plan = planRoute(config, request);
  const run = startRun(deps, config, request, plan);
  if (plan.refusal === "invalid_request") return refusalOutcome(run, "invalid_request");
  if (plan.refusal !== null) {
    listUnreached(run);
    return finishRun(run, refusalOutcome(run, plan.refusal));
  }
  run.idemKey = idempotencyScope(request.teamId, request.idempotencyKey);
  let begun: IdempotencyBegin;
  try {
    begun = await deps.idempotency.begin(run.idemKey);
  } catch {
    listUnreached(run);
    return finishRun(run, refusalOutcome(run, "unavailable"));
  }
  if (begun !== "started") {
    listUnreached(run);
    return finishRun(run, refusalOutcome(run, "duplicate"));
  }
  const outcome = await executeClaimed(run);
  try {
    await deps.idempotency.finish(run.idemKey, outcome.ok ? "done" : "failed");
  } catch {
    // The store keeps the key claimed; a retry is then refused as a duplicate.
  }
  return finishRun(run, outcome);
}

function startRun(deps: RouterDeps, config: EffectiveConfig, request: RouteRequest, plan: RoutePlan): Run {
  return {
    deps,
    config,
    request,
    plan,
    firstId: plan.rungs[0]?.rung.id ?? null,
    started: deps.now(),
    traceId: deps.newTraceId(),
    idemKey: "",
    deadlineMs: 0,
    usage: { inputTokens: 0, outputTokens: 0, planMicroUsd: 0, customerMicroUsd: 0 },
    steps: [],
    decision: { status: "off", labels: null, effects: [] },
    hops: 0,
    reasons: [],
    visited: new Set<string>(),
    retryAfterMs: undefined,
    stopped: null,
    holds: new Map<string, number>(),
  };
}

/** The outcome of a refusal. A retry hint is attached only to the refusals that can carry one. */
function refusalOutcome(run: Run, refusal: RefusalReason): RouteOutcome {
  const outcome: RouteRefusal = {
    ok: false,
    refusal,
    hops: run.hops,
    usage: { ...run.usage },
    traceId: run.traceId,
    revision: run.config.revision,
  };
  if (run.retryAfterMs !== undefined && RETRYABLE_REFUSALS.has(refusal)) outcome.retryAfterMs = run.retryAfterMs;
  return outcome;
}

/** Writes the trace, ignoring a failed write, and returns the outcome unchanged. */
async function finishRun(run: Run, outcome: RouteOutcome): Promise<RouteOutcome> {
  try {
    await run.deps.trace.write(buildTrace(run, outcome));
  } catch {
    // A failed trace write never changes the answer.
  }
  return outcome;
}

function buildTrace(run: Run, outcome: RouteOutcome): RouteTrace {
  const { request, config, deps } = run;
  return {
    traceId: run.traceId,
    at: run.started,
    revision: config.revision,
    task: request.task,
    caller: request.caller,
    dataClass: request.dataClass,
    effectiveDataClass: run.plan.dataClass,
    teamId: request.teamId,
    viewerId: request.viewerId,
    artifactId: request.artifactId,
    artifactVisibility: request.artifactVisibility,
    sourcePermission: request.sourcePermission,
    inputChars: (request.call.system?.length ?? 0) + request.call.user.length,
    ruleId: run.plan.ruleId,
    decision: run.decision,
    steps: run.steps,
    outcome: outcome.ok ? "answered" : outcome.refusal,
    hops: run.hops,
    usage: { ...run.usage },
    durationMs: deps.now() - run.started,
  };
}

/** Runs the decision step and the waterfall for a claimed key. An unexpected throw becomes `unavailable`. */
async function executeClaimed(run: Run): Promise<RouteOutcome> {
  try {
    run.deadlineMs = Math.min(run.request.deadlineMs ?? run.config.limits.deadlineMs, run.config.limits.deadlineMs);
    const screened = await screen(run);
    if (screened !== null) return screened;
    return await walk(run);
  } catch {
    for (const [key, microUsd] of [...run.holds]) await settleHold(run, key, microUsd);
    listUnreached(run);
    return refusalOutcome(run, "unavailable");
  }
}

function leftMs(run: Run): number {
  return run.deadlineMs - (run.deps.now() - run.started);
}

function keyFor(run: Run, suffix: string): string {
  return run.idemKey + ":" + run.traceId + ":" + suffix;
}

function pushSkip(run: Run, rung: string, reason: SkipReason | null): void {
  const step: TraceStep = { rung, verdict: "skipped" };
  if (reason !== null) step.reason = reason;
  run.steps.push(step);
  run.visited.add(rung);
}

function skipRung(run: Run, rung: string, reason: SkipReason): void {
  pushSkip(run, rung, reason);
  run.reasons.push(reason);
}

/** A skipped step for every planned rung the walk did not reach, so that a trace lists the whole ladder. */
function listUnreached(run: Run): void {
  const listed = new Set(run.steps.map((step) => step.rung));
  for (const planned of run.plan.rungs) {
    const id = planned.rung.id;
    if (listed.has(id)) continue;
    // A rung that was called but has no step yet: the run threw before recording it.
    if (run.visited.has(id)) run.steps.push({ rung: id, verdict: "failed", reason: "server_error" });
    else pushSkip(run, id, planned.skip);
  }
}

function adapterOf(deps: RouterDeps, rung: EffectiveRung): ModelAdapter | null {
  try {
    return deps.adapter(rung);
  } catch {
    return null;
  }
}

function payerOf(rung: EffectiveRung): Payer {
  return rung.source === "customer" ? "customer" : "plan";
}

/** False when the rung belongs to another team, or a platform rung carries an owner. */
function ownerFits(rung: EffectiveRung, teamId: string | null): boolean {
  if (rung.source === "customer") return rung.ownerTeamId !== null && rung.ownerTeamId === teamId;
  return rung.ownerTeamId === null;
}

/** An unhealthy or unreadable breaker store reads as no state, so the rung is tried. */
async function readHealth(deps: RouterDeps, rung: EffectiveRung): Promise<BreakerState | null> {
  try {
    return await deps.health.get(healthKey(rung));
  } catch {
    return null;
  }
}

async function writeHealth(deps: RouterDeps, rung: EffectiveRung, state: BreakerState): Promise<void> {
  try {
    await deps.health.put(healthKey(rung), state);
  } catch {
    // A health write that fails only costs the next request a fresh look at the rung.
  }
}

/** A price from the pricer, rounded up to whole micro-dollars, or null when it throws or is not a finite amount of zero or more. */
function price(deps: RouterDeps, rung: EffectiveRung, inTok: number, outTok: number): number | null {
  try {
    const microUsd = deps.pricer.microUsd(rung, inTok, outTok);
    return Number.isFinite(microUsd) && microUsd >= 0 ? Math.min(Math.ceil(microUsd), MAX_MICRO_USD) : null;
  } catch {
    return null;
  }
}

/** A retry hint the waterfall can use: a finite number above zero, capped at a day. Anything else is absent. */
function cleanRetry(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_RETRY_AFTER_MS) : undefined;
}

/** Narrows an adapter's answer to the contract. Anything outside it is a server error, so the reservation is still settled. */
function asResult(value: unknown): AdapterResult {
  if (typeof value === "object" && value !== null) {
    const r = value as { ok?: unknown; text?: unknown; kind?: unknown };
    if (r.ok === true && typeof r.text === "string") return value as AdapterResult;
    if (r.ok === false && FAIL_KINDS.has(r.kind)) return value as AdapterResult;
  }
  return { ok: false, kind: "server_error" };
}

/** Reserves the worst-case cost. An unpriced call or a meter that throws refuses the call, so no model is called without a reservation. */
async function reserveRung(
  run: Run,
  rung: EffectiveRung,
  key: string,
  needs: Pick<Needs, "inputTokens" | "maxOutputTokens">,
): Promise<Held> {
  const { deps, request, config } = run;
  const microUsd = price(deps, rung, needs.inputTokens, needs.maxOutputTokens);
  if (microUsd === null) return { ok: false, reason: "over_budget", scope: "plan" };
  try {
    const result = await deps.ledger.reserve({
      key,
      payer: payerOf(rung),
      microUsd,
      task: request.task,
      teamId: request.teamId,
      viewerId: request.viewerId,
      artifactId: request.artifactId,
      limits: config.budgets.filter((budget) => anyTaskMatches(budget.tasks, request.task)),
    });
    if (!result.ok) return result;
    run.holds.set(key, microUsd);
    return { ok: true, microUsd };
  } catch {
    return { ok: false, reason: "over_budget", scope: "plan" };
  }
}

function clean(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_TOKENS) : 0;
}

/** Calls an adapter and reads its answer to the contract; a throw is a server error, so one broken rung never stops the waterfall. */
async function invoke(adapter: ModelAdapter, call: AdapterCall): Promise<AdapterResult> {
  try {
    return asResult(await adapter.complete(call));
  } catch {
    return { ok: false, kind: "server_error" };
  }
}

/** Converts an adapter result. An oversized answer is a failure, and only the tokens it reported are charged. */
function toAttempt(result: AdapterResult, maxBytes: number, inputTokens: number): Attempt {
  if (result.ok) {
    const inTok = clean(result.inputTokens);
    const outTok = clean(result.outputTokens);
    if (result.text.length > maxBytes) return { ok: false, kind: "too_large", inTok, outTok };
    return { ok: true, text: result.text, inTok, outTok };
  }
  const charged = result.kind === "timeout" || result.kind === "too_large";
  const failure: Failure = { ok: false, kind: result.kind, inTok: charged ? inputTokens : 0, outTok: 0 };
  if (result.status !== undefined) failure.status = result.status;
  const retryAfterMs = cleanRetry(result.retryAfterMs);
  if (retryAfterMs !== undefined) failure.retryAfterMs = retryAfterMs;
  return failure;
}

/** Settles one held reservation at the given amount and forgets it. A meter that throws is ignored, so the answer is still returned. */
async function settleHold(run: Run, key: string, microUsd: number): Promise<void> {
  try {
    await run.deps.ledger.settle(key, microUsd);
  } catch {
    // The meter keeps its own record of the hold; the answer does not depend on it.
  }
  run.holds.delete(key);
}

/** Settles the reservation at the call's cost, adds the tokens and cost to usage, and stores the new breaker state. */
async function settleAttempt(run: Run, target: Target, attempt: Attempt): Promise<number> {
  const { deps, config } = run;
  const charged = attempt.inTok > 0 || attempt.outTok > 0;
  const priced = attempt.ok || charged ? price(deps, target.rung, attempt.inTok, attempt.outTok) : 0;
  const cost = priced ?? target.reserved;
  await settleHold(run, target.key, cost);
  run.usage.inputTokens += attempt.inTok;
  run.usage.outputTokens += attempt.outTok;
  if (target.payer === "customer") run.usage.customerMicroUsd += cost;
  else run.usage.planMicroUsd += cost;
  const next = breakerAfter(
    target.state,
    attempt.ok ? "success" : attempt.kind,
    deps.now(),
    config.breaker,
    attempt.ok ? undefined : attempt.retryAfterMs,
  );
  await writeHealth(deps, target.rung, next);
  return cost;
}

/** The decision step. Returns a refusal to finish with, or null to carry on with the waterfall. */
async function screen(run: Run): Promise<RouteOutcome | null> {
  const d = run.config.decision;
  if (d === null || !d.enabled || !anyTaskMatches(d.tasks, run.request.task)) return null;
  const labels = await classify(run, d);
  if (labels === "invalid" || labels === "unavailable") {
    run.decision = { status: labels, labels: null, effects: [] };
    if (d.onUnavailable === "refuse") {
      listUnreached(run);
      return refusalOutcome(run, "screening_unavailable");
    }
  } else {
    const narrowing = narrow(eligible(run.plan), labels, d.effects);
    run.plan = applyNarrowing(run.plan, run.config, run.request, narrowing);
    run.decision = { status: "ok", labels, effects: narrowing.applied };
  }
  const refusal = run.plan.refusal;
  if (refusal !== null) {
    listUnreached(run);
    return refusalOutcome(run, refusal);
  }
  return null;
}

/** Asks the decision rung for labels. Every guard runs before the reservation, so the classifier never sees data it may not receive. */
async function classify(run: Run, d: DecisionConfig): Promise<DecisionLabels | "invalid" | "unavailable"> {
  const { deps, config, request } = run;
  if (fixedRefusal(request) !== null) return "unavailable";
  if (!Object.prototype.hasOwnProperty.call(config.rungs, d.rung)) return "unavailable";
  const dRung = config.rungs[d.rung];
  if (!dRung.enabled || !ownerFits(dRung, request.teamId)) return "unavailable";
  const dNeeds: Needs = {
    inputTokens: Math.min(request.needs.inputTokens, Math.ceil(d.maxInputChars / 3)) + 200,
    maxOutputTokens: DECISION_MAX_OUTPUT_TOKENS,
    tools: false,
    vision: false,
    structuredOutput: false,
    webSearch: false,
  };
  if (!classAllows(config, dRung, request.dataClass, request.task) || !capable(dRung.capabilities, dNeeds)) {
    return "unavailable";
  }
  if (leftMs(run) <= 0) return "unavailable";
  const adapter = adapterOf(deps, dRung);
  if (adapter === null) return "unavailable";
  const state = await readHealth(deps, dRung);
  if (breakerGate(state, deps.now()) === "open") return "unavailable";
  const key = keyFor(run, "#decision");
  const built = buildDecisionCall(request.call, d.maxInputChars);
  const held = await reserveRung(run, dRung, key, dNeeds);
  if (!held.ok) return "unavailable";
  const left = leftMs(run);
  if (left <= 0) {
    await settleHold(run, key, 0);
    return "unavailable";
  }
  const maxResponseBytes = Math.min(DECISION_RESPONSE_BYTES, config.limits.maxResponseBytes);
  const call: AdapterCall = {
    rung: dRung,
    teamId: request.teamId,
    system: built.system,
    user: built.user,
    maxOutputTokens: DECISION_MAX_OUTPUT_TOKENS,
    webSearch: false,
    timeoutMs: Math.min(dRung.timeoutMs, left),
    maxResponseBytes,
  };
  const attempt = toAttempt(await invoke(adapter, call), maxResponseBytes, dNeeds.inputTokens);
  await settleAttempt(run, { rung: dRung, key, payer: payerOf(dRung), state, reserved: held.microUsd }, attempt);
  if (!attempt.ok) return "unavailable";
  return parseDecisionLabels(attempt.text) ?? "invalid";
}

/** Walks the plan's rungs in order and returns the first answer, or the refusal once the walk ends. */
async function walk(run: Run): Promise<RouteOutcome> {
  for (const planned of run.plan.rungs) {
    const id = planned.rung.id;
    if (planned.skip !== null) {
      skipRung(run, id, planned.skip);
      continue;
    }
    if (run.hops >= run.plan.maxHops) {
      run.stopped = "max_hops";
      break;
    }
    const remaining = leftMs(run);
    if (remaining <= 0) {
      run.stopped = "deadline";
      break;
    }
    const ready = await preflight(run, planned.rung, remaining);
    if (typeof ready === "string") {
      skipRung(run, id, ready);
      continue;
    }
    const outcome = await callReady(run, ready);
    if (outcome !== null) return outcome;
  }
  return exhausted(run);
}

/** The guards that need I/O, in order. Returns the reason the rung is passed over, or the target once its reservation is held. */
async function preflight(run: Run, rung: EffectiveRung, remaining: number): Promise<SkipReason | Ready> {
  const adapter = adapterOf(run.deps, rung);
  if (adapter === null) return "no_adapter";
  if (rung.typicalLatencyMs > remaining) return "too_slow";
  const state = await readHealth(run.deps, rung);
  if (breakerGate(state, run.deps.now()) === "open") return "unhealthy";
  const key = keyFor(run, rung.id);
  const held = await reserveRung(run, rung, key, run.request.needs);
  if (!held.ok) {
    const retryAfterMs = cleanRetry(held.retryAfterMs);
    if (retryAfterMs !== undefined) run.retryAfterMs = retryAfterMs;
    return held.reason;
  }
  return { rung, adapter, state, key, payer: payerOf(rung), reserved: held.microUsd };
}

/** Calls one rung and records it. Returns the outcome when the request ends here, or null to try the next rung. */
async function callReady(run: Run, ready: Ready): Promise<RouteOutcome | null> {
  const { deps, config, request } = run;
  const rung = ready.rung;
  const left = leftMs(run);
  if (left <= 0) {
    await settleHold(run, ready.key, 0);
    run.stopped = "deadline";
    return exhausted(run);
  }
  run.visited.add(rung.id);
  run.hops += 1;
  const t0 = deps.now();
  const call: AdapterCall = {
    rung,
    teamId: request.teamId,
    user: request.call.user,
    maxOutputTokens: request.needs.maxOutputTokens,
    webSearch: request.needs.webSearch,
    timeoutMs: Math.min(rung.timeoutMs, left),
    maxResponseBytes: config.limits.maxResponseBytes,
  };
  if (request.call.system !== undefined) call.system = request.call.system;
  const attempt = toAttempt(await invoke(ready.adapter, call), config.limits.maxResponseBytes, request.needs.inputTokens);
  const ms = deps.now() - t0;
  const cost = await settleAttempt(run, ready, attempt);
  if (attempt.ok) {
    run.steps.push({ rung: rung.id, verdict: "answered", ms, inputTokens: attempt.inTok, outputTokens: attempt.outTok, microUsd: cost });
    listUnreached(run);
    return successOutcome(run, ready, attempt.text);
  }
  const step: TraceStep = {
    rung: rung.id,
    verdict: "failed",
    reason: attempt.kind,
    ms,
    inputTokens: attempt.inTok,
    outputTokens: attempt.outTok,
    microUsd: cost,
  };
  if (attempt.status !== undefined) step.status = attempt.status;
  run.steps.push(step);
  if (attempt.kind === "rate_limited" && attempt.retryAfterMs !== undefined) run.retryAfterMs = attempt.retryAfterMs;
  if (attempt.kind === "rejected") {
    listUnreached(run);
    return refusalOutcome(run, "provider_rejected");
  }
  return null;
}

function successOutcome(run: Run, ready: Ready, text: string): RouteOutcome {
  return {
    ok: true,
    text,
    rung: ready.rung.id,
    source: ready.rung.source,
    payer: ready.payer,
    fellBack: ready.rung.id !== run.firstId,
    hops: run.hops,
    usage: { ...run.usage },
    traceId: run.traceId,
    revision: run.config.revision,
  };
}

/** The refusal when no rung answered: the stop reason, `unavailable` when a rung was called, or the furthest skip reason. */
function exhausted(run: Run): RouteOutcome {
  listUnreached(run);
  if (run.stopped === "deadline") return refusalOutcome(run, "deadline_exceeded");
  if (run.stopped === "max_hops") return refusalOutcome(run, "max_hops");
  if (run.hops > 0) return refusalOutcome(run, "unavailable");
  return refusalOutcome(run, furthestRefusal(run.reasons));
}
