/**
 * The rules engine of the model router. Given an effective configuration and a request, it says
 * which rungs may serve the request, in what order, and why each other rung is ruled out. A rung
 * that the request's data class forbids never comes out usable, whatever the rules or the
 * decision labels say. Pure functions: no I/O and no model calls.
 */
import { ARTIFACT_VISIBILITIES, CALLER_KINDS, DATA_CLASSES, DATA_CLASS_RANK, SOURCE_PERMISSIONS, TASK_KINDS } from "./types";
import type {
  Capabilities,
  DataClass,
  EffectiveConfig,
  EffectiveRung,
  Needs,
  PlannedRung,
  RefusalReason,
  RoutePlan,
  RouteRequest,
  RouterLimits,
  RouterRule,
  SkipReason,
  TaskKind,
} from "./types";
import type { Narrowing } from "./decision";
import { anyTaskMatches } from "./patterns";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

/** How far through the guards each skip reason is. A higher rank got further. */
export const SKIP_RANK: Readonly<Record<SkipReason, number>> = Object.freeze({
  disabled: 0,
  foreign_rung: 1,
  data_class: 2,
  capability: 3,
  narrowed: 4,
  no_adapter: 5,
  too_slow: 6,
  unhealthy: 7,
  over_budget: 8,
  rate_limited: 9,
});

const REFUSAL_FOR: Readonly<Record<SkipReason, RefusalReason>> = Object.freeze({
  disabled: "not_enabled",
  foreign_rung: "not_enabled",
  data_class: "data_class_forbidden",
  capability: "no_capable_rung",
  narrowed: "screened",
  no_adapter: "unavailable",
  too_slow: "deadline_exceeded",
  unhealthy: "unavailable",
  over_budget: "over_budget",
  rate_limited: "rate_limited",
});

/** The refusal a caller sees when a rung was skipped for this reason. */
export function refusalFor(reason: SkipReason): RefusalReason {
  return REFUSAL_FOR[reason];
}

/** The refusal for a request no rung could serve: that of the skip reason that got furthest, or `not_enabled` when there is none. */
export function furthestRefusal(reasons: readonly SkipReason[]): RefusalReason {
  let furthest: SkipReason | null = null;
  for (const reason of reasons) {
    if (furthest === null || SKIP_RANK[reason] > SKIP_RANK[furthest]) furthest = reason;
  }
  return furthest === null ? "not_enabled" : refusalFor(furthest);
}

/** An id is 1 to 128 characters with no control character, so that it cannot break a trace line or a storage key. */
function isNullableId(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "string" || value.length < 1 || value.length > 128) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** The first problem with the artifact and permission fields, or null when they are consistent. */
function artifactProblemOf(request: RouteRequest): string | null {
  const visibility = request.artifactVisibility;
  if (request.artifactId === null && visibility !== null) return "bad artifactVisibility";
  if (request.artifactId !== null && !(ARTIFACT_VISIBILITIES as readonly unknown[]).includes(visibility)) {
    return "bad artifactVisibility";
  }
  if (request.task.startsWith("artifact.") && request.artifactId === null) return "an artifact task needs an artifact";
  if (!(SOURCE_PERMISSIONS as readonly unknown[]).includes(request.sourcePermission)) return "bad sourcePermission";
  if (request.caller === "anonymous" && request.sourcePermission === "edit") return "an anonymous caller cannot edit";
  return null;
}

function identityProblem(request: RouteRequest): string | null {
  if (!(TASK_KINDS as readonly unknown[]).includes(request.task)) return "unknown task";
  if (!(DATA_CLASSES as readonly unknown[]).includes(request.dataClass)) return "unknown data class";
  if (!(CALLER_KINDS as readonly unknown[]).includes(request.caller)) return "unknown caller";
  if (!isNullableId(request.teamId)) return "bad teamId";
  if (!isNullableId(request.viewerId)) return "bad viewerId";
  if (!isNullableId(request.artifactId)) return "bad artifactId";
  if (request.caller === "anonymous" && request.viewerId !== null) return "an anonymous caller has no viewer";
  if (request.caller !== "anonymous" && request.viewerId === null) return "a signed-in caller needs a viewer";
  const artifactProblem = artifactProblemOf(request);
  if (artifactProblem !== null) return artifactProblem;
  if (typeof request.consent !== "boolean") return "bad consent";
  if (typeof request.idempotencyKey !== "string" || !IDENTIFIER_PATTERN.test(request.idempotencyKey)) {
    return "bad idempotency key";
  }
  return null;
}

function callProblem(request: RouteRequest, limits: RouterLimits): string | null {
  const call = request.call;
  if (typeof call !== "object" || call === null) return "bad call";
  if (typeof call.user !== "string" || call.user.length === 0) return "bad call";
  if (call.system !== undefined && typeof call.system !== "string") return "bad call";
  if ((call.system?.length ?? 0) + call.user.length > limits.maxInputChars) return "input is too large";
  return null;
}

function needsProblem(needs: Needs): string | null {
  if (typeof needs !== "object" || needs === null) return "bad needs";
  if (!Number.isInteger(needs.inputTokens) || needs.inputTokens < 0) return "bad needs";
  if (!Number.isInteger(needs.maxOutputTokens) || needs.maxOutputTokens < 1) return "bad needs";
  const flags = [needs.tools, needs.vision, needs.structuredOutput, needs.webSearch];
  return flags.every((flag) => typeof flag === "boolean") ? null : "bad needs";
}

/** The first problem with a request, or null when it is well formed. */
export function validateRequest(request: RouteRequest, limits: RouterLimits): string | null {
  if (typeof request !== "object" || request === null) return "bad request";
  const identity = identityProblem(request);
  if (identity !== null) return identity;
  const call = callProblem(request, limits);
  if (call !== null) return call;
  const needs = needsProblem(request.needs);
  if (needs !== null) return needs;
  const deadline = request.deadlineMs;
  if (deadline !== undefined && (!Number.isInteger(deadline) || deadline < 1)) return "bad deadline";
  return null;
}

/**
 * The rules that no configuration can change, checked before any rung and before the decision model.
 * A public artifact can never call a model. Governed content reaches a model only for a caller who
 * may edit it: sending a restricted team's content to a model is an act on that content, so it needs
 * the right to change it, and the right to read it is not enough.
 */
export function fixedRefusal(
  request: Pick<RouteRequest, "artifactId" | "artifactVisibility" | "dataClass" | "sourcePermission" | "caller">,
): RefusalReason | null {
  if (request.artifactId !== null && request.artifactVisibility !== "private") return "public_artifact";
  if (request.dataClass === "governed" && (request.sourcePermission !== "edit" || request.caller === "anonymous")) {
    return "edit_permission_required";
  }
  return null;
}

/** The first rule whose `when` matches the request, or null. */
export function matchRule(
  rules: readonly RouterRule[],
  request: Pick<RouteRequest, "task" | "dataClass" | "caller">,
): RouterRule | null {
  for (const rule of rules) {
    const when = rule.when;
    if (when.tasks !== undefined && !anyTaskMatches(when.tasks, request.task)) continue;
    if (when.dataClasses !== undefined && !when.dataClasses.includes(request.dataClass)) continue;
    if (when.callers !== undefined && !when.callers.includes(request.caller)) continue;
    return rule;
  }
  return null;
}

/** True when a rung may receive data of this class for this task: inside the rung's own ceiling and granted by the class policy. */
export function classAllows(
  config: EffectiveConfig,
  rung: EffectiveRung,
  dataClass: DataClass,
  task: TaskKind,
): boolean {
  if (!rung.dataClasses.includes(dataClass)) return false;
  const policy = config.classPolicy[dataClass];
  const rungGranted = policy.rungs === "all" || policy.rungs.includes(rung.id);
  return rungGranted && anyTaskMatches(policy.tasks, task);
}

/** True when a rung's capabilities cover what the request needs. */
export function capable(caps: Capabilities, needs: Needs): boolean {
  return (
    needs.inputTokens + needs.maxOutputTokens <= caps.contextTokens &&
    needs.maxOutputTokens <= caps.maxOutputTokens &&
    (!needs.tools || caps.tools) &&
    (!needs.vision || caps.vision) &&
    (!needs.structuredOutput || caps.structuredOutput) &&
    (!needs.webSearch || caps.webSearch)
  );
}

/** The first guard a rung fails for this request, or null when it passes them all. */
function guardRung(config: EffectiveConfig, rung: EffectiveRung, request: RouteRequest): SkipReason | null {
  if (!rung.enabled) return "disabled";
  if (rung.source === "customer") {
    if (rung.ownerTeamId === null || rung.ownerTeamId !== request.teamId) return "foreign_rung";
  } else if (rung.ownerTeamId !== null) {
    return "foreign_rung";
  }
  if (!classAllows(config, rung, request.dataClass, request.task)) return "data_class";
  if (!capable(rung.capabilities, request.needs)) return "capability";
  return null;
}

/** The rule's ladder with each known rung judged. A repeated id is listed once; an unknown id is ignored. */
function judgeLadder(config: EffectiveConfig, ladder: readonly string[], request: RouteRequest): PlannedRung[] {
  const seen = new Set<string>();
  const planned: PlannedRung[] = [];
  for (const id of ladder) {
    if (seen.has(id) || !Object.prototype.hasOwnProperty.call(config.rungs, id)) continue;
    seen.add(id);
    const rung = config.rungs[id];
    planned.push({ rung, skip: guardRung(config, rung, request) });
  }
  return planned;
}

function skipReasons(rungs: readonly PlannedRung[]): SkipReason[] {
  const reasons: SkipReason[] = [];
  for (const planned of rungs) {
    if (planned.skip !== null) reasons.push(planned.skip);
  }
  return reasons;
}

/** The ladder for a request, each rung with the first guard it fails. Uses no I/O. */
export function planRoute(config: EffectiveConfig, request: RouteRequest): RoutePlan {
  const refuse = (ruleId: string | null, refusal: RefusalReason): RoutePlan => ({
    ruleId,
    rungs: [],
    maxHops: 0,
    dataClass: request.dataClass,
    refusal,
  });
  if (validateRequest(request, config.limits) !== null) return refuse(null, "invalid_request");
  // Fixed rules: no configuration, rule, class policy or label can lift these, so they run before any rung.
  const fixed = fixedRefusal(request);
  if (fixed !== null) return refuse(null, fixed);
  if (!anyTaskMatches(config.callers[request.caller], request.task)) return refuse(null, "caller_not_allowed");
  if (anyTaskMatches(config.disabledTasks, request.task)) return refuse(null, "not_enabled");
  if (anyTaskMatches(config.consentTasks, request.task) && request.consent !== true) {
    return refuse(null, "consent_required");
  }
  const rule = matchRule(config.rules, request);
  if (rule === null) return refuse(null, "not_enabled");
  if (rule.ladder.length === 0) return refuse(rule.id, "not_enabled");
  const rungs = judgeLadder(config, rule.ladder, request);
  const usable = rungs.some((planned) => planned.skip === null);
  const cap = Number.isInteger(config.limits.maxHops) && config.limits.maxHops >= 1 ? config.limits.maxHops : 1;
  const ruleCap = Number.isInteger(rule.maxHops) && rule.maxHops! >= 1 ? rule.maxHops! : cap;
  return {
    ruleId: rule.id,
    rungs,
    maxHops: Math.min(cap, ruleCap),
    dataClass: request.dataClass,
    refusal: usable ? null : furthestRefusal(skipReasons(rungs)),
  };
}

/** The class a narrowing raises to: its `raiseTo` when that is higher than the current class, else the current class. */
function raisedClass(current: DataClass, raiseTo: DataClass | null): DataClass {
  if (raiseTo !== null && DATA_CLASS_RANK[raiseTo] > DATA_CLASS_RANK[current]) return raiseTo;
  return current;
}

/** One planned rung after a narrowing. A skip already set is kept: a narrowing never clears it. */
function narrowRung(
  planned: PlannedRung,
  config: EffectiveConfig,
  task: TaskKind,
  narrowing: Narrowing,
  dropped: ReadonlySet<string>,
  classes: { raised: DataClass; original: DataClass },
): PlannedRung {
  const id = planned.rung.id;
  if (planned.skip !== null) return { rung: planned.rung, skip: planned.skip };
  if (dropped.has(id) || !narrowing.order.includes(id)) return { rung: planned.rung, skip: "narrowed" };
  if (classes.raised !== classes.original && !classAllows(config, planned.rung, classes.raised, task)) {
    return { rung: planned.rung, skip: "data_class" };
  }
  return { rung: planned.rung, skip: null };
}

/** A plan after the decision model's labels are applied. It can only take usable rungs away or reorder them. */
export function applyNarrowing(
  plan: RoutePlan,
  config: EffectiveConfig,
  request: RouteRequest,
  narrowing: Narrowing,
): RoutePlan {
  if (plan.refusal !== null) return { ...plan, rungs: plan.rungs.map((planned) => ({ ...planned })) };
  const raised = raisedClass(plan.dataClass, narrowing.raiseTo);
  if (raised === "governed" && plan.dataClass !== "governed") {
    const fixed = fixedRefusal({ ...request, dataClass: "governed" });
    if (fixed !== null) {
      return {
        ruleId: plan.ruleId,
        rungs: plan.rungs.map((planned) => ({ rung: planned.rung, skip: planned.skip ?? "data_class" })),
        maxHops: plan.maxHops,
        dataClass: raised,
        refusal: fixed,
      };
    }
  }
  const dropped = new Set(narrowing.dropped);
  const judged = plan.rungs.map((planned) =>
    narrowRung(planned, config, request.task, narrowing, dropped, { raised, original: plan.dataClass }),
  );
  const order = narrowing.order;
  const usable = judged
    .filter((planned) => planned.skip === null)
    .sort((a, b) => order.indexOf(a.rung.id) - order.indexOf(b.rung.id));
  const skipped = judged.filter((planned) => planned.skip !== null);
  let refusal: RefusalReason | null;
  if (narrowing.refuse) refusal = "screened";
  else if (usable.length > 0) refusal = null;
  else refusal = furthestRefusal(skipReasons(judged));
  return {
    ruleId: plan.ruleId,
    rungs: [...usable, ...skipped],
    maxHops: plan.maxHops,
    dataClass: raised,
    refusal,
  };
}

/** The rungs of a plan that passed every guard, in order. */
export function eligible(plan: RoutePlan): EffectiveRung[] {
  if (plan.refusal !== null) return [];
  return plan.rungs.filter((planned) => planned.skip === null).map((planned) => planned.rung);
}
