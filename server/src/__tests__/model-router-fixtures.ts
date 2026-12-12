/**
 * Shared fixtures for the model router's waterfall tests: a configuration with four rungs, a
 * request that passes every guard, and adapter results. Not a test file.
 */
import { DATA_CLASSES } from "../core/ai/router/types";
import type {
  AdapterResult,
  EffectiveConfig,
  EffectiveRung,
  FailKind,
  RouteRequest,
  RungSource,
} from "../core/ai/router/types";

/** A full rung. A customer rung is owned by team-a and carries a customer endpoint handle. */
export function rung(id: string, source: RungSource, overrides: Partial<EffectiveRung> = {}): EffectiveRung {
  const customer = source === "customer";
  const base: EffectiveRung = {
    id,
    source,
    enabled: true,
    ownerTeamId: customer ? "team-a" : null,
    dataClasses: [...DATA_CLASSES],
    capabilities: {
      contextTokens: 200000,
      maxOutputTokens: 16000,
      tools: false,
      vision: false,
      structuredOutput: false,
      webSearch: false,
    },
    typicalLatencyMs: 1000,
    timeoutMs: 30000,
  };
  if (customer) {
    base.customer = {
      adapter: "openai_compatible",
      endpoint: "https://api.example.com/v1",
      model: "example-model",
      secretRef: "secret-ref-1",
    };
  }
  return { ...base, ...overrides };
}

/** An effective configuration: own (customer), deep (provider), fast (workers_ai) and house (hosted). */
export function routerConfig(overrides: Partial<EffectiveConfig> = {}): EffectiveConfig {
  const base: EffectiveConfig = {
    revision: "d1.t1",
    teamId: "team-a",
    rungs: {
      own: rung("own", "customer"),
      deep: rung("deep", "provider", { dataClasses: ["public", "team"] }),
      fast: rung("fast", "workers_ai"),
      house: rung("house", "hosted"),
    },
    rules: [
      { id: "ask", when: { tasks: ["artifact.ask"] }, ladder: ["own", "fast"], maxHops: 1 },
      { id: "default", when: {}, ladder: ["own", "deep", "fast", "house"] },
    ],
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: ["own", "house"], tasks: ["enhance.*", "summarise.audio"] },
    },
    callers: { user: "all", agent: "all", system: "all", anonymous: [] },
    consentTasks: ["artifact.ask"],
    disabledTasks: [],
    limits: { maxHops: 3, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 100000 },
    budgets: [],
    decision: null,
    breaker: { failureThreshold: 3, cooldownMs: 30000, maxCooldownMs: 600000, credentialCooldownMs: 900000 },
  };
  return { ...base, ...overrides };
}

/** A request for team-a's content that passes every guard by default. */
export function routeRequest(overrides: Partial<RouteRequest> = {}): RouteRequest {
  const base: RouteRequest = {
    task: "enhance.enrich",
    dataClass: "team",
    caller: "user",
    teamId: "team-a",
    viewerId: "user-1",
    artifactId: null,
    artifactVisibility: null,
    sourcePermission: "edit",
    consent: false,
    needs: {
      inputTokens: 1000,
      maxOutputTokens: 1000,
      tools: false,
      vision: false,
      structuredOutput: false,
      webSearch: false,
    },
    idempotencyKey: "req-00000001",
    call: { user: "PROMPT-TEXT-zebra" },
  };
  return { ...base, ...overrides };
}

/** A successful adapter result. */
export function answer(text = "ANSWER-TEXT-quokka", inputTokens = 10, outputTokens = 20): AdapterResult {
  return { ok: true, text, inputTokens, outputTokens };
}

/** A failed adapter result of the given kind, with optional status and retry hint. */
export function fail(kind: FailKind, extra: { status?: number; retryAfterMs?: number } = {}): AdapterResult {
  return { ok: false, kind, ...extra };
}
