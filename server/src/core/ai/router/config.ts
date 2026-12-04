/**
 * Validators for the model router's two configuration documents. Both arrive as untrusted
 * JSON, so every check rejects unknown keys, collects errors with their paths, and returns a
 * freshly built object that shares no reference with the input.
 */
import { TIERS, type AiTier } from "../tiers";
import { checkCustomerEndpoint } from "./endpoint";
import { isTaskPattern } from "./patterns";
import {
  CALLER_KINDS, CUSTOMER_ADAPTERS, DATA_CLASSES, RUNG_SOURCES, ROUTER_SCHEMA_VERSION,
  type BreakerPolicy, type BudgetLimit, type BudgetScope, type BudgetWindow, type CallerKind,
  type Capabilities, type ClassPolicy, type CustomerEndpoint, type DataClass, type DecisionConfig,
  type DecisionEffect, type DeploymentConfig, type EndpointPolicy, type Rung, type RungSource,
  type RouterLimits, type RouterRule, type RuleMatch, type TaskPattern, type TeamConfig, type Validated,
} from "./types";

type Obj = Record<string, unknown>;
type KnownRungs = Map<string, DataClass[] | null>;

interface Ctx {
  errors: string[];
}

type Check<T> = (ctx: Ctx, value: unknown, path: string) => T | undefined;

interface ListRule {
  min?: number;
  max?: number;
  /** `id` also reports a repeated `id` of an object item; `value` reports a repeated item. */
  by?: "value" | "id";
}

interface Origin {
  tier?: AiTier;
  customer?: CustomerEndpoint;
}

const MAX_ERRORS = 50;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
/** Words of letters, digits, `_` and `-`, joined by single `.`, `:`, `/` or `@`: no `..`, no `//`, no separator at either end. */
const MODEL_RE = /^(?=.{1,128}$)[A-Za-z0-9][A-Za-z0-9_-]*(?:[.:\/@][A-Za-z0-9_-]+)*$/;
const DEFAULT_MAX_ITEMS = 64;
const SECRET_REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const TIER_NAMES: readonly string[] = Object.keys(TIERS);

const DEPLOYMENT_KEYS = [
  "version", "rungs", "rules", "classPolicy", "callers", "consentTasks", "limits", "budgets",
  "decision", "endpoints", "breaker",
];
const TEAM_KEYS = ["version", "rungs", "rules", "classPolicy", "disabledTasks", "maxHops", "budgets", "decisionEffects"];
const RUNG_KEYS = [
  "id", "source", "tier", "customer", "enabled", "capabilities", "dataClasses", "typicalLatencyMs", "timeoutMs",
];
const CUSTOMER_KEYS = ["adapter", "endpoint", "model", "secretRef"];
const CAPABILITY_KEYS = ["contextTokens", "maxOutputTokens", "tools", "vision", "structuredOutput", "webSearch"];
const RULE_KEYS = ["id", "when", "ladder", "maxHops"];
const MATCH_KEYS = ["tasks", "dataClasses", "callers"];
const CLASS_POLICY_KEYS = ["rungs", "tasks"];
const BUDGET_KEYS = ["id", "scope", "window", "maxCalls", "maxMicroUsd", "tasks"];
const EFFECT_KEYS = ["id", "when", "drop", "demote", "raiseTo", "refuse"];
const EFFECT_WHEN_KEYS = ["sensitivity", "difficulty", "injection"];
const DECISION_KEYS = ["enabled", "rung", "tasks", "onUnavailable", "maxInputChars", "effects"];
const LIMIT_KEYS = ["maxHops", "deadlineMs", "maxResponseBytes", "maxInputChars"];
const ENDPOINT_KEYS = ["mode", "hosts", "blockedHosts"];
const BREAKER_KEYS = ["failureThreshold", "cooldownMs", "maxCooldownMs", "credentialCooldownMs"];

/** Checks an operator's configuration and returns a clean copy. */
export function validateDeploymentConfig(input: unknown): Validated<DeploymentConfig> {
  const ctx: Ctx = { errors: [] };
  return finish(ctx, deploymentCheck(ctx, input, ""));
}

/** Checks a team admin's configuration against the deployment it runs in, and returns a clean copy. */
export function validateTeamConfig(input: unknown, deployment: DeploymentConfig): Validated<TeamConfig> {
  const ctx: Ctx = { errors: [] };
  return finish(ctx, teamCheck(deployment)(ctx, input, ""));
}

function finish<T>(ctx: Ctx, value: T | undefined): Validated<T> {
  if (value !== undefined && ctx.errors.length === 0) return { ok: true, value };
  return { ok: false, errors: ctx.errors };
}

function fail(ctx: Ctx, path: string, message: string): void {
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push(`${path === "" ? "(root)" : path}: ${message}`);
}

function reject(ctx: Ctx, path: string, message: string): undefined {
  fail(ctx, path, message);
  return undefined;
}

function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function isRecord(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDataClass(value: unknown): value is DataClass {
  return typeof value === "string" && (DATA_CLASSES as readonly string[]).includes(value);
}

function rawId(value: unknown): string | undefined {
  return isRecord(value) && typeof value.id === "string" ? value.id : undefined;
}

function plainObject(ctx: Ctx, value: unknown, path: string, keys: readonly string[]): Obj | undefined {
  if (!isRecord(value)) return reject(ctx, path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail(ctx, join(path, key), "unknown key");
  }
  return value;
}

function req<T>(ctx: Ctx, o: Obj, path: string, key: string, check: Check<T>): T | undefined {
  const value = o[key];
  if (value === undefined) return reject(ctx, join(path, key), "is required");
  return check(ctx, value, join(path, key));
}

function opt<T>(ctx: Ctx, o: Obj, path: string, key: string, check: Check<T>): T | undefined {
  const value = o[key];
  return value === undefined ? undefined : check(ctx, value, join(path, key));
}

function perKey<K extends string, T>(
  ctx: Ctx, o: Obj, path: string, keys: readonly K[], check: (key: K) => Check<T>, required: boolean,
): Partial<Record<K, T>> {
  const out: Partial<Record<K, T>> = {};
  for (const key of keys) {
    const value = required ? req(ctx, o, path, key, check(key)) : opt(ctx, o, path, key, check(key));
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function intIn(min: number, max: number): Check<number> {
  return (ctx, v, p) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
      ? v
      : reject(ctx, p, `must be an integer from ${min} to ${max}`);
}

function matching(re: RegExp, label: string): Check<string> {
  return (ctx, v, p) => (typeof v === "string" && re.test(v) ? v : reject(ctx, p, `must be ${label}`));
}

function oneOf<T extends string>(values: readonly T[]): Check<T> {
  return (ctx, v, p) => {
    if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T;
    return reject(ctx, p, `must be one of ${values.join(", ")}`);
  };
}

function nullable<T>(check: Check<T>): Check<T | null> {
  return (ctx, v, p) => (v === null ? null : check(ctx, v, p));
}

/** Checks each item, and reports a repeat only for the keys `by` names. A list over its bound is refused without being walked. */
function listOf<T>(item: Check<T>, rule: ListRule = {}): Check<T[]> {
  const min = rule.min ?? 0;
  const max = rule.max ?? DEFAULT_MAX_ITEMS;
  const by = rule.by;
  return (ctx, v, p) => {
    if (!Array.isArray(v)) return reject(ctx, p, "must be an array");
    if (v.length < min) fail(ctx, p, `must have at least ${min} item(s)`);
    if (v.length > max) return reject(ctx, p, `must have at most ${max} item(s)`);
    const out: T[] = [];
    const seen = new Set<unknown>();
    (v as unknown[]).forEach((raw, i) => {
      const at = `${p}[${i}]`;
      const r = item(ctx, raw, at);
      const key = by === undefined ? undefined : by === "id" ? rawId(raw) : r;
      if (key !== undefined && seen.has(key)) {
        if (by === "id") fail(ctx, `${at}.id`, "duplicate id");
        else fail(ctx, at, "duplicate value");
      }
      if (key !== undefined) seen.add(key);
      if (r !== undefined) out.push(r);
    });
    return out;
  };
}

const idCheck = matching(ID_RE, "an id");
const boolCheck: Check<boolean> = (ctx, v, p) => (typeof v === "boolean" ? v : reject(ctx, p, "must be a boolean"));
const taskPatternCheck: Check<TaskPattern> = (ctx, v, p) =>
  isTaskPattern(v) ? v : reject(ctx, p, "must be a task pattern");
const tierCheck: Check<AiTier> = (ctx, v, p) =>
  typeof v === "string" && TIER_NAMES.includes(v) ? (v as AiTier) : reject(ctx, p, "must be a known tier");
const versionCheck: Check<typeof ROUTER_SCHEMA_VERSION> = (ctx, v, p) =>
  v === ROUTER_SCHEMA_VERSION ? ROUTER_SCHEMA_VERSION : reject(ctx, p, `must be ${ROUTER_SCHEMA_VERSION}`);

function tasksOrAll(min: number): Check<TaskPattern[] | "all"> {
  const list = listOf(taskPatternCheck, { min });
  return (ctx, v, p) => (v === "all" ? "all" : list(ctx, v, p));
}

function rungRef(known: KnownRungs): Check<string> {
  return (ctx, v, p) => (typeof v === "string" && known.has(v) ? v : reject(ctx, p, "unknown rung"));
}

function selectorCheck(known: KnownRungs): Check<string> {
  return (ctx, v, p) => {
    if (typeof v === "string") {
      if (known.has(v)) return v;
      if (v.startsWith("source:") && (RUNG_SOURCES as readonly string[]).includes(v.slice("source:".length))) return v;
    }
    return reject(ctx, p, "unknown selector");
  };
}

/** Registers each valid rung id once, so that a rule can name it even when the rung has other errors. */
function registerRungs(ctx: Ctx, rungs: unknown, known: KnownRungs, inherited: KnownRungs): void {
  if (!Array.isArray(rungs)) return;
  (rungs as unknown[]).forEach((item, i) => {
    const id = rawId(item);
    if (id === undefined || !ID_RE.test(id)) return;
    if (inherited.has(id)) fail(ctx, `rungs[${i}].id`, "collides with a deployment rung");
    else if (!known.has(id)) known.set(id, quietDataClasses(item));
  });
}

function quietDataClasses(item: unknown): DataClass[] | null {
  const classes = isRecord(item) ? item.dataClasses : undefined;
  if (!Array.isArray(classes)) return null;
  const values = classes as unknown[];
  return values.every(isDataClass) && new Set(values).size === values.length ? values : null;
}

const capabilitiesCheck: Check<Capabilities> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, CAPABILITY_KEYS);
  if (!o) return undefined;
  const contextTokens = req(ctx, o, p, "contextTokens", intIn(1, 10000000));
  const maxOutputTokens = req(ctx, o, p, "maxOutputTokens", intIn(1, 1000000));
  if (contextTokens !== undefined && maxOutputTokens !== undefined && maxOutputTokens > contextTokens) {
    fail(ctx, join(p, "maxOutputTokens"), "must not exceed contextTokens");
  }
  const tools = req(ctx, o, p, "tools", boolCheck);
  const vision = req(ctx, o, p, "vision", boolCheck);
  const structuredOutput = req(ctx, o, p, "structuredOutput", boolCheck);
  const webSearch = req(ctx, o, p, "webSearch", boolCheck);
  if (contextTokens === undefined || maxOutputTokens === undefined || tools === undefined || vision === undefined
    || structuredOutput === undefined || webSearch === undefined) return undefined;
  return { contextTokens, maxOutputTokens, tools, vision, structuredOutput, webSearch };
};

function endpointUrlCheck(endpoints: EndpointPolicy): Check<string> {
  return (ctx, v, p) => {
    const checked = checkCustomerEndpoint(v, endpoints);
    if (checked.ok) return checked.value.url;
    return reject(ctx, p, checked.errors.join(" "));
  };
}

function customerCheck(endpoints: EndpointPolicy): Check<CustomerEndpoint> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, CUSTOMER_KEYS);
    if (!o) return undefined;
    const adapter = req(ctx, o, p, "adapter", oneOf(CUSTOMER_ADAPTERS));
    const endpoint = req(ctx, o, p, "endpoint", endpointUrlCheck(endpoints));
    const model = req(ctx, o, p, "model", matching(MODEL_RE, "a model name"));
    const secretRef = req(ctx, o, p, "secretRef", matching(SECRET_REF_RE, "a secret reference"));
    if (adapter === undefined || endpoint === undefined || model === undefined || secretRef === undefined) return undefined;
    return { adapter, endpoint, model, secretRef };
  };
}

/** The tier or customer endpoint a rung carries. `endpoints` is null for a deployment rung, which can never be a customer rung. */
function originOf(ctx: Ctx, o: Obj, p: string, source: RungSource | undefined, endpoints: EndpointPolicy | null): Origin | undefined {
  if (source === undefined) return {};
  if (source === "customer") {
    if (endpoints === null) return reject(ctx, join(p, "source"), "a deployment rung cannot be a customer rung");
    if (o.tier !== undefined) fail(ctx, join(p, "tier"), "must not be set on a customer rung");
    const customer = req(ctx, o, p, "customer", customerCheck(endpoints));
    return customer === undefined ? undefined : { customer };
  }
  if (endpoints !== null) return reject(ctx, join(p, "source"), "a team rung must be a customer rung");
  if (o.customer !== undefined) fail(ctx, join(p, "customer"), "must not be set on a platform rung");
  const tier = req(ctx, o, p, "tier", tierCheck);
  return tier === undefined ? undefined : { tier };
}

function rungCheck(endpoints: EndpointPolicy | null): Check<Rung> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, RUNG_KEYS);
    if (!o) return undefined;
    const id = req(ctx, o, p, "id", idCheck);
    const source = req(ctx, o, p, "source", oneOf(RUNG_SOURCES));
    const enabled = req(ctx, o, p, "enabled", boolCheck);
    const capabilities = req(ctx, o, p, "capabilities", capabilitiesCheck);
    const dataClasses = req(ctx, o, p, "dataClasses", listOf(oneOf(DATA_CLASSES), { by: "value" }));
    const typicalLatencyMs = req(ctx, o, p, "typicalLatencyMs", intIn(1, 600000));
    const timeoutMs = req(ctx, o, p, "timeoutMs", intIn(100, 600000));
    const origin = originOf(ctx, o, p, source, endpoints);
    if (id === undefined || source === undefined || enabled === undefined || capabilities === undefined
      || dataClasses === undefined || typicalLatencyMs === undefined || timeoutMs === undefined
      || origin === undefined) return undefined;
    return { id, source, ...origin, enabled, capabilities, dataClasses, typicalLatencyMs, timeoutMs };
  };
}

const ruleMatchCheck: Check<RuleMatch> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, MATCH_KEYS);
  if (!o) return undefined;
  const match: RuleMatch = {};
  const tasks = opt(ctx, o, p, "tasks", listOf(taskPatternCheck, { min: 1 }));
  const dataClasses = opt(ctx, o, p, "dataClasses", listOf(oneOf(DATA_CLASSES), { min: 1, by: "value" }));
  const callers = opt(ctx, o, p, "callers", listOf(oneOf(CALLER_KINDS), { min: 1, by: "value" }));
  if (tasks !== undefined) match.tasks = tasks;
  if (dataClasses !== undefined) match.dataClasses = dataClasses;
  if (callers !== undefined) match.callers = callers;
  return match;
};

function ruleCheck(known: KnownRungs): Check<RouterRule> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, RULE_KEYS);
    if (!o) return undefined;
    const id = req(ctx, o, p, "id", idCheck);
    const when = req(ctx, o, p, "when", ruleMatchCheck);
    const ladder = req(ctx, o, p, "ladder", listOf(rungRef(known), { max: 16, by: "value" }));
    const maxHops = opt(ctx, o, p, "maxHops", intIn(1, 8));
    if (id === undefined || when === undefined || ladder === undefined) return undefined;
    const rule: RouterRule = { id, when, ladder };
    if (maxHops !== undefined) rule.maxHops = maxHops;
    return rule;
  };
}

function grantedRungCheck(cls: DataClass, known: KnownRungs): Check<string> {
  return (ctx, v, p) => {
    const classes = typeof v === "string" ? known.get(v) : undefined;
    if (typeof v !== "string" || classes === undefined) return reject(ctx, p, "unknown rung");
    if (classes !== null && !classes.includes(cls)) return reject(ctx, p, `rung may not receive ${cls} data`);
    return v;
  };
}

function classPolicyCheck(cls: DataClass, known: KnownRungs): Check<ClassPolicy> {
  const grantedRungs: Check<string[] | "all"> = (ctx, v, p) =>
    v === "all" ? "all" : listOf(grantedRungCheck(cls, known), { by: "value" })(ctx, v, p);
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, CLASS_POLICY_KEYS);
    if (!o) return undefined;
    const rungs = req(ctx, o, p, "rungs", grantedRungs);
    const tasks = req(ctx, o, p, "tasks", tasksOrAll(0));
    if (rungs === undefined || tasks === undefined) return undefined;
    return { rungs, tasks };
  };
}

function classPolicyMapCheck(known: KnownRungs, required: boolean): Check<Partial<Record<DataClass, ClassPolicy>>> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, DATA_CLASSES);
    if (!o) return undefined;
    return perKey(ctx, o, p, DATA_CLASSES, (cls) => classPolicyCheck(cls, known), required);
  };
}

const callersCheck: Check<Record<CallerKind, TaskPattern[] | "all">> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, CALLER_KINDS);
  if (!o) return undefined;
  const c = perKey(ctx, o, p, CALLER_KINDS, () => tasksOrAll(0), true);
  if (c.user === undefined || c.agent === undefined || c.system === undefined || c.anonymous === undefined) return undefined;
  return { user: c.user, agent: c.agent, system: c.system, anonymous: c.anonymous };
};

const budgetCheck: Check<BudgetLimit> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, BUDGET_KEYS);
  if (!o) return undefined;
  const id = req(ctx, o, p, "id", idCheck);
  const scope = req(ctx, o, p, "scope", oneOf<BudgetScope>(["team", "viewer", "artifact", "viewer_artifact"]));
  const span = req(ctx, o, p, "window", oneOf<BudgetWindow>(["hour", "day", "month"]));
  const maxCalls = opt(ctx, o, p, "maxCalls", intIn(0, 1000000000));
  const maxMicroUsd = opt(ctx, o, p, "maxMicroUsd", intIn(0, 1000000000000));
  const tasks = req(ctx, o, p, "tasks", tasksOrAll(0));
  if (o.maxCalls === undefined && o.maxMicroUsd === undefined) fail(ctx, p, "needs maxCalls or maxMicroUsd");
  if (id === undefined || scope === undefined || span === undefined || tasks === undefined) return undefined;
  const budget: BudgetLimit = { id, scope, window: span, tasks };
  if (maxCalls !== undefined) budget.maxCalls = maxCalls;
  if (maxMicroUsd !== undefined) budget.maxMicroUsd = maxMicroUsd;
  return budget;
};

function effectWhenCheck(ctx: Ctx, v: unknown, p: string): DecisionEffect["when"] | undefined {
  const o = plainObject(ctx, v, p, EFFECT_WHEN_KEYS);
  if (!o) return undefined;
  const when: DecisionEffect["when"] = {};
  const sensitivity = opt(ctx, o, p, "sensitivity", oneOf(["low", "high"] as const));
  const difficulty = opt(ctx, o, p, "difficulty", oneOf(["easy", "hard"] as const));
  const injection = opt(ctx, o, p, "injection", boolCheck);
  if (sensitivity !== undefined) when.sensitivity = sensitivity;
  if (difficulty !== undefined) when.difficulty = difficulty;
  if (injection !== undefined) when.injection = injection;
  return when;
}

function effectCheck(known: KnownRungs): Check<DecisionEffect> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, EFFECT_KEYS);
    if (!o) return undefined;
    const id = req(ctx, o, p, "id", idCheck);
    const when = req(ctx, o, p, "when", effectWhenCheck);
    const drop = opt(ctx, o, p, "drop", listOf(selectorCheck(known), { by: "value" }));
    const demote = opt(ctx, o, p, "demote", listOf(selectorCheck(known), { by: "value" }));
    const raiseTo = opt(ctx, o, p, "raiseTo", oneOf(DATA_CLASSES));
    const refuse = opt(ctx, o, p, "refuse", boolCheck);
    if (o.drop === undefined && o.demote === undefined && o.raiseTo === undefined && o.refuse === undefined) {
      fail(ctx, p, "has no effect");
    }
    if (id === undefined || when === undefined) return undefined;
    const effect: DecisionEffect = { id, when };
    if (drop !== undefined) effect.drop = drop;
    if (demote !== undefined) effect.demote = demote;
    if (raiseTo !== undefined) effect.raiseTo = raiseTo;
    if (refuse !== undefined) effect.refuse = refuse;
    return effect;
  };
}

function decisionCheck(known: KnownRungs): Check<DecisionConfig> {
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, DECISION_KEYS);
    if (!o) return undefined;
    const enabled = req(ctx, o, p, "enabled", boolCheck);
    const rung = req(ctx, o, p, "rung", rungRef(known));
    const tasks = req(ctx, o, p, "tasks", tasksOrAll(0));
    const onUnavailable = req(ctx, o, p, "onUnavailable", oneOf<DecisionConfig["onUnavailable"]>(["skip", "refuse"]));
    const maxInputChars = req(ctx, o, p, "maxInputChars", intIn(1, 100000));
    const effects = req(ctx, o, p, "effects", listOf(effectCheck(known), { max: 32, by: "id" }));
    if (enabled === undefined || rung === undefined || tasks === undefined || onUnavailable === undefined
      || maxInputChars === undefined || effects === undefined) return undefined;
    return { enabled, rung, tasks, onUnavailable, maxInputChars, effects };
  };
}

const limitsCheck: Check<RouterLimits> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, LIMIT_KEYS);
  if (!o) return undefined;
  const maxHops = req(ctx, o, p, "maxHops", intIn(1, 8));
  const deadlineMs = req(ctx, o, p, "deadlineMs", intIn(100, 600000));
  const maxResponseBytes = req(ctx, o, p, "maxResponseBytes", intIn(1024, 16777216));
  const maxInputChars = req(ctx, o, p, "maxInputChars", intIn(1, 2000000));
  if (maxHops === undefined || deadlineMs === undefined || maxResponseBytes === undefined || maxInputChars === undefined) {
    return undefined;
  }
  return { maxHops, deadlineMs, maxResponseBytes, maxInputChars };
};

const endpointPolicyCheck: Check<EndpointPolicy> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, ENDPOINT_KEYS);
  if (!o) return undefined;
  const mode = req(ctx, o, p, "mode", oneOf<EndpointPolicy["mode"]>(["known_hosts", "any_public_https"]));
  const hosts = req(ctx, o, p, "hosts", listOf(matching(HOST_RE, "a host name"), { max: 64 }));
  const blockedHosts = req(ctx, o, p, "blockedHosts", listOf(matching(HOST_RE, "a host name"), { max: 64 }));
  if (mode === undefined || hosts === undefined || blockedHosts === undefined) return undefined;
  return { mode, hosts, blockedHosts };
};

const breakerCheck: Check<BreakerPolicy> = (ctx, v, p) => {
  const o = plainObject(ctx, v, p, BREAKER_KEYS);
  if (!o) return undefined;
  const failureThreshold = req(ctx, o, p, "failureThreshold", intIn(1, 20));
  const cooldownMs = req(ctx, o, p, "cooldownMs", intIn(1000, 3600000));
  const maxCooldownMs = req(ctx, o, p, "maxCooldownMs", intIn(1000, 86400000));
  const credentialCooldownMs = req(ctx, o, p, "credentialCooldownMs", intIn(1000, 86400000));
  if (cooldownMs !== undefined && maxCooldownMs !== undefined && maxCooldownMs < cooldownMs) {
    fail(ctx, join(p, "maxCooldownMs"), "must be at least cooldownMs");
  }
  if (failureThreshold === undefined || cooldownMs === undefined || maxCooldownMs === undefined
    || credentialCooldownMs === undefined) return undefined;
  return { failureThreshold, cooldownMs, maxCooldownMs, credentialCooldownMs };
};

/** The deployment grants governed data to no rung: only a team admin's configuration can. */
function governedGrantCheck(ctx: Ctx, path: string, policy: ClassPolicy): void {
  if (policy.rungs === "all" || policy.rungs.length > 0) {
    fail(ctx, path, "governed data is granted by a team admin only");
  }
}

function deploymentCheck(ctx: Ctx, v: unknown, p: string): DeploymentConfig | undefined {
  const o = plainObject(ctx, v, p, DEPLOYMENT_KEYS);
  if (!o) return undefined;
  const endpoints = req(ctx, o, p, "endpoints", endpointPolicyCheck);
  const known: KnownRungs = new Map();
  registerRungs(ctx, o.rungs, known, new Map());
  const version = req(ctx, o, p, "version", versionCheck);
  const rungs = req(ctx, o, p, "rungs", listOf(rungCheck(null), { max: 32, by: "id" }));
  const rules = req(ctx, o, p, "rules", listOf(ruleCheck(known), { max: 64, by: "id" }));
  const cp = req(ctx, o, p, "classPolicy", classPolicyMapCheck(known, true));
  const classPolicy = cp && cp.public && cp.team && cp.governed
    ? { public: cp.public, team: cp.team, governed: cp.governed }
    : undefined;
  if (classPolicy) governedGrantCheck(ctx, join(p, "classPolicy.governed.rungs"), classPolicy.governed);
  const callers = req(ctx, o, p, "callers", callersCheck);
  const consentTasks = req(ctx, o, p, "consentTasks", listOf(taskPatternCheck));
  const limits = req(ctx, o, p, "limits", limitsCheck);
  const budgets = req(ctx, o, p, "budgets", listOf(budgetCheck, { max: 32, by: "id" }));
  const decision = req(ctx, o, p, "decision", nullable(decisionCheck(known)));
  const breaker = req(ctx, o, p, "breaker", breakerCheck);
  if (version === undefined || endpoints === undefined || rungs === undefined || rules === undefined
    || classPolicy === undefined || callers === undefined || consentTasks === undefined || limits === undefined
    || budgets === undefined || decision === undefined || breaker === undefined) return undefined;
  return { version, rungs, rules, classPolicy, callers, consentTasks, limits, budgets, decision, endpoints, breaker };
}

function teamCheck(deployment: DeploymentConfig): Check<TeamConfig> {
  const inherited: KnownRungs = new Map(
    deployment.rungs.map((r): [string, DataClass[] | null] => [r.id, r.dataClasses]),
  );
  return (ctx, v, p) => {
    const o = plainObject(ctx, v, p, TEAM_KEYS);
    if (!o) return undefined;
    const version = req(ctx, o, p, "version", versionCheck);
    const known: KnownRungs = new Map(inherited);
    registerRungs(ctx, o.rungs, known, inherited);
    const rungs = req(ctx, o, p, "rungs", listOf(rungCheck(deployment.endpoints), { max: 8, by: "id" }));
    const rules = req(ctx, o, p, "rules", listOf(ruleCheck(known), { max: 32, by: "id" }));
    const classPolicy = req(ctx, o, p, "classPolicy", classPolicyMapCheck(known, false));
    const disabledTasks = req(ctx, o, p, "disabledTasks", listOf(taskPatternCheck));
    const maxHops = req(ctx, o, p, "maxHops", nullable(intIn(1, 8)));
    const budgets = req(ctx, o, p, "budgets", listOf(budgetCheck, { max: 32, by: "id" }));
    const decisionEffects = req(ctx, o, p, "decisionEffects", listOf(effectCheck(known), { max: 32, by: "id" }));
    if (version === undefined || rungs === undefined || rules === undefined || classPolicy === undefined
      || disabledTasks === undefined || maxHops === undefined || budgets === undefined
      || decisionEffects === undefined) return undefined;
    return { version, rungs, rules, classPolicy, disabledTasks, maxHops, budgets, decisionEffects };
  };
}
