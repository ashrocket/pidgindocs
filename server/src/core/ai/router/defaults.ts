/**
 * Parity defaults for the model router. "Parity" means the router picks the same tiers, in the
 * same order, as the code did before it: each existing task keeps its tier and its fallback chain.
 * Built from the tier registry in core/ai/tiers.ts, so it cannot drift from that registry.
 */
import { TIERS, fallbackChain } from "../tiers";
import type { AiTier } from "../tiers";
import { DATA_CLASSES, ROUTER_SCHEMA_VERSION } from "./types";
import type { DeploymentConfig, Rung, RouterRule, TaskKind } from "./types";

/** The tier each existing task asks for today, and whether a failed call falls back along the tier's chain. */
export const TASK_TIERS: Readonly<Partial<Record<TaskKind, { tier: AiTier; fallback: boolean }>>> = Object.freeze({
  "enhance.polish": { tier: "workers-fast", fallback: true },
  "enhance.enrich": { tier: "claude-deep", fallback: true },
  "enhance.research": { tier: "claude-deep", fallback: false },
  "import.design_system": { tier: "claude-deep", fallback: false },
  "artifact.complete": { tier: "claude-fast", fallback: true },
  "help.answer": { tier: "workers-fast", fallback: false },
  "summarise.audio": { tier: "claude-deep", fallback: false },
});

/** The tiers that answer with text. Each becomes one platform rung whose id is the tier's name. */
export const COMPLETION_TIERS: readonly AiTier[] = Object.freeze<AiTier[]>(["workers-fast", "claude-fast", "claude-deep"]);

/** One platform rung for a completion tier. Its capability and timing values are set wide on purpose: the router then refuses and cuts short nothing that runs today. An operator replaces them with real figures when the router goes live. */
function parityRung(tier: AiTier): Rung {
  const spec = TIERS[tier];
  return {
    id: tier,
    source: spec.provider === "workers-ai" ? "workers_ai" : "provider",
    tier,
    enabled: spec.enabled,
    capabilities: {
      contextTokens: 1000000,
      maxOutputTokens: 16384,
      tools: false,
      vision: false,
      structuredOutput: false,
      webSearch: spec.provider === "anthropic",
    },
    dataClasses: [...DATA_CLASSES],
    typicalLatencyMs: 1,
    timeoutMs: 120000,
  };
}

/** The rule for one task: its tier, then the tier's fallback chain when the task falls back. */
function parityRule(task: TaskKind, tier: AiTier, fallback: boolean): RouterRule {
  return {
    id: "task." + task,
    when: { tasks: [task] },
    ladder: fallback ? [tier, ...fallbackChain(tier)] : [tier],
  };
}

/** The deployment configuration under which the router chooses the same tiers, in the same order, as the code before it. A new object on every call. */
export function parityDeploymentConfig(): DeploymentConfig {
  const rules: RouterRule[] = [];
  for (const task of Object.keys(TASK_TIERS) as TaskKind[]) {
    const entry = TASK_TIERS[task];
    if (entry) rules.push(parityRule(task, entry.tier, entry.fallback));
  }
  return {
    version: ROUTER_SCHEMA_VERSION,
    rungs: COMPLETION_TIERS.map(parityRung),
    rules,
    // Public and team data reach every rung, as today; governed data is granted by a team admin only, so the deployment grants it nothing.
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: [], tasks: "all" },
    },
    callers: { user: "all", agent: "all", system: "all", anonymous: [] },
    consentTasks: ["artifact.ask"],
    limits: { maxHops: 3, deadlineMs: 300000, maxResponseBytes: 4194304, maxInputChars: 2000000 },
    budgets: [],
    decision: null,
    endpoints: { mode: "known_hosts", hosts: [], blockedHosts: [] },
    breaker: { failureThreshold: 5, cooldownMs: 30000, maxCooldownMs: 600000, credentialCooldownMs: 900000 },
  };
}
