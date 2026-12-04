import { describe, expect, it } from "vitest";
import { mergeConfig } from "../core/ai/router/merge";
import type { DeploymentConfig, Rung, TeamConfig } from "../core/ai/router/types";

const capabilities = {
  contextTokens: 32000,
  maxOutputTokens: 2000,
  tools: false,
  vision: false,
  structuredOutput: true,
  webSearch: false,
};

const fast: Rung = {
  id: "fast",
  source: "workers_ai",
  tier: "workers-fast",
  enabled: true,
  capabilities,
  dataClasses: ["public", "team", "governed"],
  typicalLatencyMs: 800,
  timeoutMs: 15000,
};

const deep: Rung = {
  id: "deep",
  source: "provider",
  tier: "claude-deep",
  enabled: true,
  capabilities,
  dataClasses: ["public", "team"],
  typicalLatencyMs: 4000,
  timeoutMs: 45000,
};

const own: Rung = {
  id: "own",
  source: "customer",
  enabled: true,
  capabilities,
  dataClasses: ["public", "team", "governed"],
  typicalLatencyMs: 1500,
  timeoutMs: 30000,
  customer: {
    adapter: "openai_compatible",
    endpoint: "https://api.example.com/v1",
    model: "example-model",
    secretRef: "secret-ref-1",
  },
};

const deployment: DeploymentConfig = {
  version: 1,
  rungs: [fast, deep],
  rules: [{ id: "default", when: {}, ladder: ["deep", "fast"] }],
  classPolicy: {
    public: { rungs: "all", tasks: "all" },
    team: { rungs: "all", tasks: "all" },
    governed: { rungs: [], tasks: "all" },
  },
  callers: { user: "all", agent: "all", system: "all", anonymous: [] },
  consentTasks: ["artifact.ask"],
  limits: { maxHops: 3, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 400000 },
  budgets: [{ id: "viewer-hour", scope: "viewer", window: "hour", maxCalls: 60, tasks: "all" }],
  decision: {
    enabled: true,
    rung: "fast",
    tasks: "all",
    onUnavailable: "skip",
    maxInputChars: 8000,
    effects: [{ id: "easy", when: { difficulty: "easy" }, drop: ["deep"] }],
  },
  endpoints: { mode: "known_hosts", hosts: ["api.example.com"], blockedHosts: [] },
  breaker: { failureThreshold: 3, cooldownMs: 30000, maxCooldownMs: 600000, credentialCooldownMs: 900000 },
};

const team: TeamConfig = {
  version: 1,
  rungs: [own],
  rules: [{ id: "mine-first", when: { tasks: ["enhance.*"] }, ladder: ["own", "fast"] }],
  classPolicy: { governed: { rungs: ["own"], tasks: "all" } },
  disabledTasks: ["artifact.ask"],
  maxHops: 2,
  budgets: [{ id: "team-month", scope: "team", window: "month", maxMicroUsd: 5000000, tasks: "all" }],
  decisionEffects: [{ id: "sensitive", when: { sensitivity: "high" }, drop: ["source:provider"] }],
};

/** Freezes a value and everything reachable from it, so that any write made by the merge throws. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe("mergeConfig", () => {
  it("without a team keeps the deployment's rungs, rules and settings", () => {
    const result = mergeConfig(deployment, null, null, "rev-1");
    expect(Object.keys(result.rungs).sort()).toEqual(["deep", "fast"]);
    expect(result.rungs.fast.ownerTeamId).toBeNull();
    expect(result.rungs.deep.ownerTeamId).toBeNull();
    expect(result.rules).toEqual(deployment.rules);
    expect(result.budgets).toEqual(deployment.budgets);
    expect(result.classPolicy).toEqual(deployment.classPolicy);
    expect(result.limits).toEqual(deployment.limits);
    expect(result.disabledTasks).toEqual([]);
    expect(result.revision).toBe("rev-1");
    expect(result.teamId).toBeNull();
  });

  it("adds a team's customer rung with the team as owner and keeps platform rungs unowned", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-2");
    expect(result.rungs.own.ownerTeamId).toBe("team-a");
    expect(result.rungs.own.customer?.secretRef).toBe("secret-ref-1");
    expect(result.rungs.fast.ownerTeamId).toBeNull();
    expect(result.rungs.deep.ownerTeamId).toBeNull();
    expect(result.teamId).toBe("team-a");
    expect(result.revision).toBe("rev-2");
  });

  it("puts the team's rules first with prefixed ids", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-2");
    expect(result.rules.map((rule) => rule.id)).toEqual(["team:mine-first", "default"]);
    expect(result.rules[0].ladder).toEqual(["own", "fast"]);
  });

  it("takes the team's class policy only for the classes it sets", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-2");
    expect(result.classPolicy.governed).toEqual({ rungs: ["own"], tasks: "all" });
    expect(result.classPolicy.public).toEqual(deployment.classPolicy.public);
    expect(result.classPolicy.team).toEqual(deployment.classPolicy.team);
  });

  it("takes the lower maxHops and never raises the deployment's", () => {
    expect(mergeConfig(deployment, { ...team, maxHops: 2 }, "team-a", "r").limits.maxHops).toBe(2);
    expect(mergeConfig(deployment, { ...team, maxHops: 8 }, "team-a", "r").limits.maxHops).toBe(3);
    expect(mergeConfig(deployment, null, null, "r").limits.maxHops).toBe(3);
  });

  it("prefixes team budget ids and appends them after the deployment's", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-2");
    expect(result.budgets.map((budget) => budget.id)).toEqual(["viewer-hour", "team:team-month"]);
  });

  it("appends team decision effects with prefixed ids", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-2");
    expect(result.decision?.effects.map((effect) => effect.id)).toEqual(["easy", "team:sensitive"]);
  });

  it("keeps the decision null when the deployment has none, even with team effects", () => {
    const result = mergeConfig({ ...deployment, decision: null }, team, "team-a", "rev-2");
    expect(result.decision).toBeNull();
  });

  it("ignores a team configuration that comes with no team id", () => {
    const withoutTeam = mergeConfig(deployment, null, null, "rev-3");
    const withTeamNoId = mergeConfig(deployment, team, null, "rev-3");
    expect(withTeamNoId).toEqual(withoutTeam);
  });

  it("does not let a team rung replace a platform rung with the same id", () => {
    const collide: TeamConfig = { ...team, rungs: [{ ...own, id: "fast" }] };
    const result = mergeConfig(deployment, collide, "team-a", "rev-4");
    expect(result.rungs.fast.source).toBe("workers_ai");
    expect(result.rungs.fast.ownerTeamId).toBeNull();
  });

  it("does not add a team rung whose source is not customer", () => {
    const notCustomer = { ...own, id: "extra", source: "provider" } as Rung;
    const result = mergeConfig(deployment, { ...team, rungs: [notCustomer] }, "team-a", "rev-5");
    expect(result.rungs.extra).toBeUndefined();
  });

  it("always takes callers, consentTasks and breaker from the deployment", () => {
    const result = mergeConfig(deployment, team, "team-a", "rev-6");
    expect(result.callers).toEqual(deployment.callers);
    expect(result.consentTasks).toEqual(deployment.consentTasks);
    expect(result.breaker).toEqual(deployment.breaker);
  });

  it("shares no object or array with either input", () => {
    const deploymentSnapshot = structuredClone(deployment);
    const teamSnapshot = structuredClone(team);
    const result = mergeConfig(deployment, team, "team-a", "rev-7");
    result.rungs.fast.dataClasses.push("governed");
    result.rules[0].ladder.push("deep");
    result.limits.maxHops = 99;
    result.decision?.effects[0].drop?.push("source:hosted");
    expect(deployment).toEqual(deploymentSnapshot);
    expect(team).toEqual(teamSnapshot);
  });

  it("does not throw when both inputs are deeply frozen", () => {
    const frozenDeployment = deepFreeze(structuredClone(deployment));
    const frozenTeam = deepFreeze(structuredClone(team));
    expect(() => mergeConfig(frozenDeployment, frozenTeam, "team-a", "rev-8")).not.toThrow();
  });

  it("keeps two teams' rungs apart", () => {
    const theirs: Rung = { ...own, id: "theirs" };
    const teamB: TeamConfig = { ...team, rungs: [theirs] };
    const forA = mergeConfig(deployment, team, "team-a", "rev-9");
    const forB = mergeConfig(deployment, teamB, "team-b", "rev-9");
    expect(forA.rungs.theirs).toBeUndefined();
    expect(forB.rungs.own).toBeUndefined();
    expect(forB.rungs.theirs.ownerTeamId).toBe("team-b");
  });
});

describe("mergeConfig governed grant", () => {
  const noGoverned = { rungs: [], tasks: "all" };
  const withGoverned = (governed: DeploymentConfig["classPolicy"]["governed"]): DeploymentConfig => ({
    ...deployment,
    classPolicy: { ...deployment.classPolicy, governed },
  });

  it("is empty with no team, even when the deployment grants governed to all or to a list of rungs", () => {
    expect(mergeConfig(withGoverned({ rungs: "all", tasks: "all" }), null, null, "g1").classPolicy.governed).toEqual(noGoverned);
    expect(mergeConfig(withGoverned({ rungs: ["fast"], tasks: "all" }), null, null, "g2").classPolicy.governed).toEqual(noGoverned);
  });

  it("is empty for a team with no governed key, even when the deployment grants governed to all", () => {
    const teamWithoutGoverned: TeamConfig = { ...team, classPolicy: {} };
    const result = mergeConfig(withGoverned({ rungs: "all", tasks: "all" }), teamWithoutGoverned, "team-a", "g3");
    expect(result.classPolicy.governed).toEqual(noGoverned);
  });

  it("is exactly the team's own governed policy, and empty when the team config has no team id", () => {
    expect(mergeConfig(deployment, team, "team-a", "g4").classPolicy.governed).toEqual({ rungs: ["own"], tasks: "all" });
    expect(mergeConfig(deployment, team, null, "g5").classPolicy.governed).toEqual(noGoverned);
  });

  it("falls back to the deployment's public and team policies when the team sets none", () => {
    const open: DeploymentConfig = {
      ...deployment,
      classPolicy: {
        public: { rungs: ["fast"], tasks: "all" },
        team: { rungs: "all", tasks: ["enhance.*"] },
        governed: { rungs: [], tasks: "all" },
      },
    };
    const result = mergeConfig(open, team, "team-a", "g6");
    expect(result.classPolicy.public).toEqual(open.classPolicy.public);
    expect(result.classPolicy.team).toEqual(open.classPolicy.team);
  });
});
