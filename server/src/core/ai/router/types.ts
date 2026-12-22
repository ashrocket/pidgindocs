/**
 * The model router's contract: every shape that the rules engine, the waterfall, the
 * validators and the ports share. Nothing in this directory calls a model, reads a
 * secret or touches storage; those arrive through the ports at the end of this file.
 * See docs/model-router.md.
 *
 * Platform rungs name a tier from core/ai/tiers.ts, which stays the only map from a
 * tier to a model. A customer rung carries the model name its team typed, as data.
 */
import type { AiTier } from "../tiers";

export const ROUTER_SCHEMA_VERSION = 1 as const;

/** How sensitive the content of a request is. The server derives it from the stored row, never from a frame or a request body. */
export const DATA_CLASSES = ["public", "team", "governed"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
/** A higher rank is more restricted. */
export const DATA_CLASS_RANK: Readonly<Record<DataClass, number>> = Object.freeze({ public: 0, team: 1, governed: 2 });

/** Who is asking. It is a separate input from the data class: public content can be read by a signed-in person. */
export const CALLER_KINDS = ["user", "agent", "system", "anonymous"] as const;
export type CallerKind = (typeof CALLER_KINDS)[number];

/** The stored visibility of an artifact. A public artifact can never call a model: no configuration changes that. */
export const ARTIFACT_VISIBILITIES = ["private", "public"] as const;
export type ArtifactVisibility = (typeof ARTIFACT_VISIBILITIES)[number];

/**
 * What the caller may do with the content a request sends, as the server worked it out: `edit`
 * when they may change it or supplied it themselves, `read` when they may only read it.
 * Governed content reaches a model only for a caller who may edit it: no configuration changes that.
 */
export const SOURCE_PERMISSIONS = ["read", "edit"] as const;
export type SourcePermission = (typeof SOURCE_PERMISSIONS)[number];

export const TASK_KINDS = [
  "enhance.polish", "enhance.enrich", "enhance.research", "import.design_system",
  "artifact.complete", "artifact.ask", "help.answer", "summarise.audio", "classify",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * Where a rung's model runs. `customer`: the team's own key or endpoint. `workers_ai`: the
 * Workers AI binding. `hosted`: a model this deployment's operator runs. `provider`: another
 * company's API on the deployment's own key.
 */
export const RUNG_SOURCES = ["customer", "workers_ai", "hosted", "provider"] as const;
export type RungSource = (typeof RUNG_SOURCES)[number];

/** Who is charged for a rung. A customer rung bills its team's own provider account; every other rung is metered against the plan. */
export type Payer = "customer" | "plan";

export const CUSTOMER_ADAPTERS = ["anthropic", "openai_compatible"] as const;
export type CustomerAdapterKind = (typeof CUSTOMER_ADAPTERS)[number];

export interface Capabilities {
  /** Input and output tokens together. */
  contextTokens: number;
  maxOutputTokens: number;
  tools: boolean;
  vision: boolean;
  structuredOutput: boolean;
  webSearch: boolean;
}

export interface CustomerEndpoint {
  adapter: CustomerAdapterKind;
  /** An https URL that passed checkCustomerEndpoint. */
  endpoint: string;
  model: string;
  /** The id of a stored secret of the same team. Never the secret. */
  secretRef: string;
}

export interface Rung {
  id: string;
  source: RungSource;
  /** Set on every rung whose source is not `customer`, and never on a customer rung. */
  tier?: AiTier;
  /** Set on a customer rung, and never on another. */
  customer?: CustomerEndpoint;
  enabled: boolean;
  capabilities: Capabilities;
  /** The classes of data this rung may ever receive. A ceiling: no rule, class policy or label raises it. */
  dataClasses: DataClass[];
  /** The latency the operator expects, used to skip a rung that cannot answer in the time left. */
  typicalLatencyMs: number;
  timeoutMs: number;
}

/** A rung inside an effective configuration. `ownerTeamId` is the team that stored a customer rung, and null on a platform rung. */
export interface EffectiveRung extends Rung {
  ownerTeamId: string | null;
}

/** A task pattern is `*`, an exact task kind, or a prefix that ends in `.*`, such as `enhance.*`. */
export type TaskPattern = string;

export interface RuleMatch {
  tasks?: TaskPattern[];
  dataClasses?: DataClass[];
  callers?: CallerKind[];
}

/** The first rule whose `when` matches chooses the ladder. A rule orders rungs; it cannot lift a guard. An empty ladder refuses. */
export interface RouterRule {
  id: string;
  when: RuleMatch;
  /** Rung ids, tried in this order. */
  ladder: string[];
  maxHops?: number;
}

/**
 * What a data class may reach: which rungs and for which tasks. It grants inside each rung's
 * `dataClasses` ceiling. The deployment's policy is the default for a team that sets none.
 */
export interface ClassPolicy {
  rungs: string[] | "all";
  tasks: TaskPattern[] | "all";
}

export type BudgetScope = "team" | "viewer" | "artifact" | "viewer_artifact";
export type BudgetWindow = "hour" | "day" | "month";

/** A cap that an admin sets. It counts every rung, whoever pays, because it exists to stop one person or artifact draining a budget. */
export interface BudgetLimit {
  id: string;
  scope: BudgetScope;
  window: BudgetWindow;
  maxCalls?: number;
  maxMicroUsd?: number;
  tasks: TaskPattern[] | "all";
}

export type Sensitivity = "low" | "high";
export type Difficulty = "easy" | "hard";

/** What the decision model says about a request. It is a model's output, so it is untrusted. */
export interface DecisionLabels {
  sensitivity: Sensitivity;
  difficulty: Difficulty;
  injection: boolean;
}

/** A selector is a rung id, or `source:` followed by a rung source, such as `source:provider`. */
export type RungSelector = string;

/**
 * What a label does. Every effect narrows: it removes rungs, moves rungs to the end, raises the
 * data class or refuses. No effect adds a rung or lowers a class.
 */
export interface DecisionEffect {
  id: string;
  /** Every field given must equal the label. An empty `when` always applies. */
  when: { sensitivity?: Sensitivity; difficulty?: Difficulty; injection?: boolean };
  drop?: RungSelector[];
  demote?: RungSelector[];
  raiseTo?: DataClass;
  refuse?: boolean;
}

export interface DecisionConfig {
  enabled: boolean;
  /** The rung that classifies. It must itself be allowed to receive the request's data class. */
  rung: string;
  tasks: TaskPattern[] | "all";
  /** What to do when the classifier cannot run or answers with anything but valid labels. */
  onUnavailable: "skip" | "refuse";
  maxInputChars: number;
  effects: DecisionEffect[];
}

export interface BreakerPolicy {
  /** Consecutive failures that open the breaker. */
  failureThreshold: number;
  cooldownMs: number;
  maxCooldownMs: number;
  /** How long a rung stays out after its credential is rejected. */
  credentialCooldownMs: number;
}

/** `openUntil` is 0 while the breaker is closed. `cooldownMs` is the length of the last cooldown, 0 before the first. */
export interface BreakerState {
  failures: number;
  openUntil: number;
  cooldownMs: number;
}

export interface RouterLimits {
  /** The most rungs that may be called for one request. A skipped rung is not a hop. */
  maxHops: number;
  /** The time one request may take across every hop. */
  deadlineMs: number;
  maxResponseBytes: number;
  /** System and user text together. */
  maxInputChars: number;
}

export interface EndpointPolicy {
  /** `known_hosts` accepts only `hosts`; `any_public_https` accepts any public https host. */
  mode: "known_hosts" | "any_public_https";
  /** Exact host names, or `*.example.com` for any subdomain. */
  hosts: string[];
  /** Hosts refused in either mode, for example this deployment's own host. Same forms as `hosts`. */
  blockedHosts: string[];
}

/** Set by the deployment's operator. */
export interface DeploymentConfig {
  version: typeof ROUTER_SCHEMA_VERSION;
  /** Platform rungs only. */
  rungs: Rung[];
  rules: RouterRule[];
  classPolicy: Record<DataClass, ClassPolicy>;
  /** The tasks each kind of caller may run. */
  callers: Record<CallerKind, TaskPattern[] | "all">;
  /** Tasks that need the viewer's consent on the request. */
  consentTasks: TaskPattern[];
  limits: RouterLimits;
  budgets: BudgetLimit[];
  decision: DecisionConfig | null;
  endpoints: EndpointPolicy;
  breaker: BreakerPolicy;
}

/**
 * Set by a team admin. It adds the team's own rungs and rules, turns tasks off and lowers limits.
 * Its class policy is the team's own grant: it replaces the deployment's default for that class,
 * inside the `dataClasses` ceiling of each rung, which only the operator sets on a platform rung.
 */
export interface TeamConfig {
  version: typeof ROUTER_SCHEMA_VERSION;
  /** Customer rungs only. */
  rungs: Rung[];
  /** Evaluated before the deployment's rules. */
  rules: RouterRule[];
  /** Replaces the deployment's grant for a class. Each rung's `dataClasses` ceiling still applies. */
  classPolicy: Partial<Record<DataClass, ClassPolicy>>;
  disabledTasks: TaskPattern[];
  /** Null keeps the deployment's value; a number can only lower it. */
  maxHops: number | null;
  budgets: BudgetLimit[];
  /** Applied after the deployment's effects. */
  decisionEffects: DecisionEffect[];
}

/**
 * What the engine runs on: the deployment's configuration with one team's configuration merged in.
 * Its governed class policy is the team's own or grants nothing: the deployment never grants governed data.
 */
export interface EffectiveConfig {
  /** Names the two stored revisions, for traces and audit. */
  revision: string;
  teamId: string | null;
  rungs: Record<string, EffectiveRung>;
  rules: RouterRule[];
  classPolicy: Record<DataClass, ClassPolicy>;
  callers: Record<CallerKind, TaskPattern[] | "all">;
  consentTasks: TaskPattern[];
  disabledTasks: TaskPattern[];
  limits: RouterLimits;
  budgets: BudgetLimit[];
  decision: DecisionConfig | null;
  breaker: BreakerPolicy;
}

export interface Needs {
  /** An upper estimate of the prompt's tokens. */
  inputTokens: number;
  maxOutputTokens: number;
  tools: boolean;
  vision: boolean;
  structuredOutput: boolean;
  webSearch: boolean;
}

export interface ModelCall {
  system?: string;
  user: string;
}

export interface RouteRequest {
  task: TaskKind;
  dataClass: DataClass;
  caller: CallerKind;
  /** The team that owns the content, or null for content that belongs to no team. */
  teamId: string | null;
  /** The signed-in person or agent on whose behalf the call runs. Null only for an anonymous caller. */
  viewerId: string | null;
  /** The artifact a request comes from. Every `artifact.` task has one. */
  artifactId: string | null;
  /** That artifact's stored visibility. Set exactly when `artifactId` is set. */
  artifactVisibility: ArtifactVisibility | null;
  /** The caller's permission on the content the request sends. */
  sourcePermission: SourcePermission;
  /** True when the viewer agreed to this call. Only tasks in `consentTasks` look at it. */
  consent: boolean;
  needs: Needs;
  /** Lowers the configuration's deadline; it cannot raise it. */
  deadlineMs?: number;
  /** 8 to 128 characters of letters, digits, `.`, `_`, `:` and `-`. A second request with the same key is refused as a duplicate while the first runs and after it answers. */
  idempotencyKey: string;
  call: ModelCall;
}

/** Why a rung was passed over without being called. Listed in the order the guards run. */
export type SkipReason =
  | "disabled" | "foreign_rung" | "data_class" | "capability" | "narrowed"
  | "no_adapter" | "too_slow" | "unhealthy" | "over_budget" | "rate_limited";

/** How a called rung failed. Every kind but `rejected` moves on to the next rung. */
export type FailKind = "timeout" | "rate_limited" | "server_error" | "unavailable" | "credential" | "too_large" | "rejected";

export type RefusalReason =
  | "invalid_request" | "public_artifact" | "edit_permission_required"
  | "duplicate" | "not_enabled" | "caller_not_allowed" | "consent_required"
  | "screened" | "screening_unavailable" | "data_class_forbidden" | "no_capable_rung"
  | "deadline_exceeded" | "over_budget" | "rate_limited" | "unavailable" | "max_hops" | "provider_rejected";

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  /** Micro-dollars metered against the plan, across every hop and the decision step. */
  planMicroUsd: number;
  /** An estimate of what the team's own provider account was charged. */
  customerMicroUsd: number;
}

export interface RouteSuccess {
  ok: true;
  text: string;
  /** The rung that answered. */
  rung: string;
  source: RungSource;
  payer: Payer;
  /** True when the rung that answered is not the first rung of the rule's ladder. */
  fellBack: boolean;
  hops: number;
  usage: UsageTotals;
  traceId: string;
  revision: string;
}

export interface RouteRefusal {
  ok: false;
  refusal: RefusalReason;
  hops: number;
  usage: UsageTotals;
  traceId: string;
  revision: string;
  retryAfterMs?: number;
}

export type RouteOutcome = RouteSuccess | RouteRefusal;

/** One rung of the ladder after the guards that need no I/O. */
export interface PlannedRung {
  rung: EffectiveRung;
  skip: SkipReason | null;
}

export interface RoutePlan {
  /** The rule that matched, or null when none did. */
  ruleId: string | null;
  /** The rule's ladder in order, each rung with its verdict. */
  rungs: PlannedRung[];
  maxHops: number;
  /** The class the guards ran with. It differs from the request's only after a label raised it. */
  dataClass: DataClass;
  /** Set when the request is refused before any rung is considered. */
  refusal: RefusalReason | null;
}

export interface TraceStep {
  rung: string;
  verdict: "skipped" | "failed" | "answered";
  reason?: SkipReason | FailKind;
  status?: number;
  ms?: number;
  inputTokens?: number;
  outputTokens?: number;
  microUsd?: number;
}

export type DecisionStatus = "off" | "ok" | "invalid" | "unavailable";

/**
 * The record of one request. It holds ids, sizes, verdicts and costs. It has no field for
 * prompt text, answer text or a provider's error message, for any data class.
 */
export interface RouteTrace {
  traceId: string;
  at: number;
  revision: string;
  task: TaskKind;
  caller: CallerKind;
  dataClass: DataClass;
  effectiveDataClass: DataClass;
  teamId: string | null;
  viewerId: string | null;
  artifactId: string | null;
  artifactVisibility: ArtifactVisibility | null;
  sourcePermission: SourcePermission;
  inputChars: number;
  ruleId: string | null;
  decision: { status: DecisionStatus; labels: DecisionLabels | null; effects: string[] };
  steps: TraceStep[];
  outcome: "answered" | RefusalReason;
  hops: number;
  usage: UsageTotals;
  durationMs: number;
}

// Ports. A later phase implements them over the Workers AI binding, provider APIs, D1 and KV.

export interface AdapterCall {
  rung: EffectiveRung;
  teamId: string | null;
  system?: string;
  user: string;
  maxOutputTokens: number;
  webSearch: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
}

export type AdapterResult =
  | { ok: true; text: string; inputTokens: number; outputTokens: number }
  | { ok: false; kind: FailKind; status?: number; retryAfterMs?: number };

/** Calls one model source. It resolves its own secret, and it reports a failure as a value. */
export interface ModelAdapter {
  complete(call: AdapterCall): Promise<AdapterResult>;
}

export interface Pricer {
  /** Micro-dollars for a call on this rung. */
  microUsd(rung: EffectiveRung, inputTokens: number, outputTokens: number): number;
}

export interface ReserveInput {
  /** Unique to one attempt on one rung. Reserving the same key twice counts once. */
  key: string;
  payer: Payer;
  /** The most the call can cost. */
  microUsd: number;
  task: TaskKind;
  teamId: string | null;
  viewerId: string | null;
  artifactId: string | null;
  /** The configured limits whose `tasks` match the request. */
  limits: BudgetLimit[];
}

export type ReserveResult =
  | { ok: true }
  | { ok: false; reason: "over_budget" | "rate_limited"; scope: "plan" | BudgetScope; retryAfterMs?: number };

export interface BudgetLedger {
  /** Holds the worst-case cost. The plan allowance is checked only when the payer is the plan. */
  reserve(input: ReserveInput): Promise<ReserveResult>;
  /** Replaces a reservation with what the call cost. Zero releases it, and the call is not counted. */
  settle(key: string, microUsd: number): Promise<void>;
}

export interface HealthStore {
  get(key: string): Promise<BreakerState | null>;
  put(key: string, state: BreakerState): Promise<void>;
}

export type IdempotencyBegin = "started" | "in_flight" | "done";

export interface IdempotencyStore {
  /** `started` claims the key. `in_flight` and `done` mean another call holds or finished it. */
  begin(key: string): Promise<IdempotencyBegin>;
  /** `failed` frees the key so that a retry can run. */
  finish(key: string, result: "done" | "failed"): Promise<void>;
}

export interface TraceSink {
  write(trace: RouteTrace): Promise<void>;
}

export interface RouterDeps {
  /** The adapter for a rung, or null when this deployment has none for it. */
  adapter(rung: EffectiveRung): ModelAdapter | null;
  pricer: Pricer;
  ledger: BudgetLedger;
  health: HealthStore;
  idempotency: IdempotencyStore;
  trace: TraceSink;
  now(): number;
  newTraceId(): string;
}

/** The result shape of every validator in this directory. */
export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };
