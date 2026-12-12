import { describe, expect, it } from "vitest";
import { COMPLETION_TIERS, TASK_TIERS, parityDeploymentConfig } from "../core/ai/router/defaults";
import { validateDeploymentConfig } from "../core/ai/router/config";
import { mergeConfig } from "../core/ai/router/merge";
import { eligible, planRoute } from "../core/ai/router/eligibility";
import type { DataClass, RouteRequest, TaskKind } from "../core/ai/router/types";
import { TIERS, fallbackChain } from "../core/ai/tiers";
import type { AiTier } from "../core/ai/tiers";

const TASK_ENTRIES = Object.entries(TASK_TIERS) as [TaskKind, { tier: AiTier; fallback: boolean }][];

function request(task: TaskKind, dataClass: DataClass, overrides: Partial<RouteRequest> = {}): RouteRequest {
  const artifact = task.startsWith("artifact.");
  return {
    task,
    dataClass,
    caller: "user",
    teamId: null,
    viewerId: "user-1",
    artifactId: artifact ? "artifact-1" : null,
    artifactVisibility: artifact ? "private" : null,
    sourcePermission: "edit",
    consent: false,
    needs: { inputTokens: 1000, maxOutputTokens: 16384, tools: false, vision: false, structuredOutput: false, webSearch: false },
    idempotencyKey: "req-00000001",
    call: { user: "hello" },
    ...overrides,
  };
}

function expectedLadder(tier: AiTier, fallback: boolean): AiTier[] {
  return fallback ? [tier, ...fallbackChain(tier)] : [tier];
}

describe("parityDeploymentConfig", () => {
  it("validates and round-trips through validateDeploymentConfig", () => {
    const input = parityDeploymentConfig();
    const result = validateDeploymentConfig(input);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(input);
  });

  it("returns equal but distinct objects that share no arrays", () => {
    const a = parityDeploymentConfig();
    const b = parityDeploymentConfig();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    a.rungs[0].dataClasses.push("governed");
    a.rules[0].ladder.push("claude-deep");
    expect(b.rungs[0].dataClasses).toEqual(["public", "team", "governed"]);
    const [, first] = TASK_ENTRIES[0];
    expect(b.rules[0].ladder).toEqual(expectedLadder(first.tier, first.fallback));
  });

  it("has one rung per completion tier, id equal to the tier name", () => {
    const rungs = parityDeploymentConfig().rungs;
    expect(rungs.map((rung) => rung.id)).toEqual([...COMPLETION_TIERS]);
    for (const rung of rungs) {
      const tier = rung.tier as AiTier;
      expect(Object.prototype.hasOwnProperty.call(TIERS, tier)).toBe(true);
      expect(rung.enabled).toBe(TIERS[tier].enabled);
    }
  });

  it("gives each task the ladder of its tier and fallback flag", () => {
    const rules = parityDeploymentConfig().rules;
    for (const [task, { tier, fallback }] of TASK_ENTRIES) {
      const rule = rules.find((r) => r.id === "task." + task);
      expect(rule?.when).toEqual({ tasks: [task] });
      expect(rule?.ladder).toEqual(expectedLadder(tier, fallback));
    }
  });

  it("names only existing rungs and never leaves a ladder empty", () => {
    const config = parityDeploymentConfig();
    const rungIds = new Set(config.rungs.map((rung) => rung.id));
    for (const rule of config.rules) {
      expect(rule.ladder.length).toBeGreaterThan(0);
      for (const id of rule.ladder) expect(rungIds.has(id)).toBe(true);
    }
  });

  it("lets public and team requests reach the whole ladder of each task", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    for (const [task, { tier, fallback }] of TASK_ENTRIES) {
      for (const dataClass of ["public", "team"] as const) {
        const ids = eligible(planRoute(cfg, request(task, dataClass))).map((rung) => rung.id);
        expect(ids).toEqual(expectedLadder(tier, fallback));
      }
    }
  });

  it("refuses governed requests with data_class_forbidden and no usable rung for every task", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    for (const [task] of TASK_ENTRIES) {
      const plan = planRoute(cfg, request(task, "governed"));
      expect(plan.refusal).toBe("data_class_forbidden");
      expect(eligible(plan)).toEqual([]);
    }
  });

  it("grants governed data to no rung", () => {
    expect(parityDeploymentConfig().classPolicy.governed).toEqual({ rungs: [], tasks: "all" });
    expect(validateDeploymentConfig(parityDeploymentConfig()).ok).toBe(true);
  });

  it("keeps enhance.research usable on its one rung when web search is needed", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    const req = request("enhance.research", "public", {
      needs: { inputTokens: 1000, maxOutputTokens: 16384, tools: false, vision: false, structuredOutput: false, webSearch: true },
    });
    expect(eligible(planRoute(cfg, req)).map((rung) => rung.id)).toEqual(["claude-deep"]);
  });

  it("refuses artifact.ask and classify as not enabled", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    expect(planRoute(cfg, request("artifact.ask", "public", { consent: true })).refusal).toBe("not_enabled");
    expect(planRoute(cfg, request("classify", "public")).refusal).toBe("not_enabled");
  });

  it("refuses an anonymous caller with caller_not_allowed for every task", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    for (const [task] of TASK_ENTRIES) {
      const plan = planRoute(cfg, request(task, "public", { caller: "anonymous", viewerId: null, sourcePermission: "read" }));
      expect(plan.refusal).toBe("caller_not_allowed");
    }
  });

  it("merges the limits and leaves decision and budgets empty", () => {
    const cfg = mergeConfig(parityDeploymentConfig(), null, null, "d0");
    expect(cfg.limits.maxHops).toBe(3);
    expect(cfg.decision).toBeNull();
    expect(cfg.budgets).toEqual([]);
  });
});
