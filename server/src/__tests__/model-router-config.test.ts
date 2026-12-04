import { describe, expect, it } from "vitest";
import { validateDeploymentConfig, validateTeamConfig } from "../core/ai/router/config";
import type { DeploymentConfig, TeamConfig, Validated } from "../core/ai/router/types";

type Raw = Record<string, unknown>;

const capabilities = { contextTokens: 100000, maxOutputTokens: 4096, tools: true, vision: false, structuredOutput: true, webSearch: false };

function deployment(): DeploymentConfig {
  return {
    version: 1,
    rungs: [
      { id: "fast", source: "workers_ai", tier: "workers-fast", enabled: true, capabilities, dataClasses: ["public", "team", "governed"], typicalLatencyMs: 1500, timeoutMs: 20000 },
      { id: "quick", source: "provider", tier: "claude-fast", enabled: true, capabilities, dataClasses: ["public", "team"], typicalLatencyMs: 2000, timeoutMs: 30000 },
      { id: "deep", source: "provider", tier: "claude-deep", enabled: true, capabilities, dataClasses: ["public", "team"], typicalLatencyMs: 8000, timeoutMs: 120000 },
    ],
    rules: [
      { id: "polish", when: { tasks: ["enhance.*"] }, ladder: ["fast", "quick"] },
      { id: "default", when: {}, ladder: ["quick", "deep"], maxHops: 3 },
    ],
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: [], tasks: "all" },
    },
    callers: { user: "all", agent: "all", system: "all", anonymous: [] },
    consentTasks: ["artifact.ask"],
    limits: { maxHops: 4, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 100000 },
    budgets: [{ id: "team-day", scope: "team", window: "day", maxMicroUsd: 5000000, tasks: "all" }],
    decision: {
      enabled: true,
      rung: "fast",
      tasks: "all",
      onUnavailable: "skip",
      maxInputChars: 2000,
      effects: [
        { id: "hard-to-quick", when: { difficulty: "hard" }, demote: ["fast"] },
        { id: "injection-refuse", when: { injection: true }, refuse: true },
      ],
    },
    endpoints: { mode: "known_hosts", hosts: ["api.example.com"], blockedHosts: [] },
    breaker: { failureThreshold: 5, cooldownMs: 30000, maxCooldownMs: 600000, credentialCooldownMs: 3600000 },
  };
}

function team(): TeamConfig {
  return {
    version: 1,
    rungs: [
      {
        id: "own",
        source: "customer",
        customer: {
          adapter: "openai_compatible",
          endpoint: "https://api.example.com/v1",
          model: "example-model",
          secretRef: "secret-ref-1",
        },
        enabled: true,
        capabilities,
        dataClasses: ["public", "team", "governed"],
        typicalLatencyMs: 2000,
        timeoutMs: 30000,
      },
    ],
    rules: [{ id: "team-first", when: {}, ladder: ["own", "fast"] }],
    classPolicy: { governed: { rungs: ["own"], tasks: "all" } },
    disabledTasks: [],
    maxHops: 2,
    budgets: [],
    decisionEffects: [{ id: "no-provider", when: {}, drop: ["source:provider"] }],
  };
}

function raw(value: unknown): Raw {
  return value as Raw;
}

/** Deep-clones a fixture, applies `fn` to the clone, and returns it. */
function mutate<T>(fixture: T, fn: (draft: T) => void): unknown {
  const clone = structuredClone(fixture);
  fn(clone);
  return clone;
}

function deploymentErrors(input: unknown): string[] {
  const result = validateDeploymentConfig(input);
  return result.ok ? [] : result.errors;
}

function teamErrors(input: unknown, base: DeploymentConfig = deployment()): string[] {
  const result = validateTeamConfig(input, base);
  return result.ok ? [] : result.errors;
}

function expectFails(result: Validated<unknown>, ...expected: string[]): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  for (const message of expected) expect(result.errors).toContain(message);
}

describe("validateDeploymentConfig", () => {
  it("accepts a valid fixture and returns a copy that shares no object with it", () => {
    const input = deployment();
    const result = validateDeploymentConfig(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(input);
    expect(result.value).not.toBe(input);
    expect(result.value.rungs[0]).not.toBe(input.rungs[0]);
    expect(result.value.rungs[0].capabilities).not.toBe(input.rungs[0].capabilities);
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "text"],
    ["a number", 3],
  ])("rejects a root that is %s", (_name, value) => {
    expectFails(validateDeploymentConfig(value), "(root): must be an object");
  });

  it("rejects unknown keys at the root, in a rung, in capabilities and in a rule's when", () => {
    expectFails(validateDeploymentConfig(mutate(deployment(), (d) => { raw(d).extra = 1; })), "extra: unknown key");
    expectFails(validateDeploymentConfig(mutate(deployment(), (d) => { raw(d.rungs[0]).extra = 1; })), "rungs[0].extra: unknown key");
    expectFails(validateDeploymentConfig(mutate(deployment(), (d) => { raw(d.rungs[0].capabilities).extra = 1; })), "rungs[0].capabilities.extra: unknown key");
    expectFails(validateDeploymentConfig(mutate(deployment(), (d) => { raw(d.rules[0].when).extra = 1; })), "rules[0].when.extra: unknown key");
  });

  it("reports __proto__ supplied through JSON.parse as an unknown key", () => {
    const input = JSON.parse('{"__proto__":{"x":1},"version":1}');
    expect(deploymentErrors(input)).toContain("__proto__: unknown key");
  });

  it("rejects version 2 and reports missing required keys", () => {
    expectFails(validateDeploymentConfig(mutate(deployment(), (d) => { raw(d).version = 2; })), "version: must be 1");
    expectFails(
      validateDeploymentConfig(mutate(deployment(), (d) => { Reflect.deleteProperty(d, "breaker"); })),
      "breaker: is required",
    );
    expectFails(
      validateDeploymentConfig(mutate(deployment(), (d) => { Reflect.deleteProperty(d.rungs[0], "enabled"); })),
      "rungs[0].enabled: is required",
    );
  });

  describe("rungs", () => {
    it.each([
      ["a capitalised id", (d: DeploymentConfig) => { d.rungs[0].id = "Fast"; }, "rungs[0].id: must be an id"],
      ["an empty id", (d: DeploymentConfig) => { d.rungs[0].id = ""; }, "rungs[0].id: must be an id"],
      ["an id with a colon", (d: DeploymentConfig) => { d.rungs[0].id = "source:x"; }, "rungs[0].id: must be an id"],
      ["a 49 character id", (d: DeploymentConfig) => { d.rungs[0].id = "a".repeat(49); }, "rungs[0].id: must be an id"],
      ["an unknown source", (d: DeploymentConfig) => { raw(d.rungs[0]).source = "magic"; }, "rungs[0].source: must be one of customer, workers_ai, hosted, provider"],
      ["a platform rung without a tier", (d: DeploymentConfig) => { Reflect.deleteProperty(d.rungs[0], "tier"); }, "rungs[0].tier: is required"],
      ["a platform rung with an unknown tier", (d: DeploymentConfig) => { raw(d.rungs[0]).tier = "nope"; }, "rungs[0].tier: must be a known tier"],
      ["a platform rung with a customer", (d: DeploymentConfig) => { raw(d.rungs[0]).customer = {}; }, "rungs[0].customer: must not be set on a platform rung"],
      ["maxOutputTokens above contextTokens", (d: DeploymentConfig) => { d.rungs[0].capabilities.maxOutputTokens = 200000; }, "rungs[0].capabilities.maxOutputTokens: must not exceed contextTokens"],
      ["a non-integer context", (d: DeploymentConfig) => { d.rungs[0].capabilities.contextTokens = 1.5; }, "rungs[0].capabilities.contextTokens: must be an integer from 1 to 10000000"],
      ["a negative latency", (d: DeploymentConfig) => { d.rungs[0].typicalLatencyMs = -1; }, "rungs[0].typicalLatencyMs: must be an integer from 1 to 600000"],
      ["a duplicate data class", (d: DeploymentConfig) => { d.rungs[0].dataClasses = ["public", "public"]; }, "rungs[0].dataClasses[1]: duplicate value"],
      ["an unknown data class", (d: DeploymentConfig) => { raw(d.rungs[0]).dataClasses = ["secret"]; }, "rungs[0].dataClasses[0]: must be one of public, team, governed"],
      ["a timeout of 50", (d: DeploymentConfig) => { d.rungs[0].timeoutMs = 50; }, "rungs[0].timeoutMs: must be an integer from 100 to 600000"],
      ["a customer source", (d: DeploymentConfig) => { raw(d.rungs[0]).source = "customer"; }, "rungs[0].source: a deployment rung cannot be a customer rung"],
    ])("rejects %s", (_name, change, message) => {
      expectFails(validateDeploymentConfig(mutate(deployment(), change)), message);
    });

    it("rejects duplicate rung ids", () => {
      expectFails(
        validateDeploymentConfig(mutate(deployment(), (d) => { d.rungs[1].id = "fast"; })),
        "rungs[1].id: duplicate id",
      );
    });

    it("caps the errors at 50", () => {
      const input = mutate(deployment(), (d) => {
        raw(d).rungs = Array.from({ length: 32 }, () => ({}));
      });
      expect(deploymentErrors(input)).toHaveLength(50);
    });

    it("refuses a list over its bound without walking it", () => {
      const input = mutate(deployment(), (d) => {
        raw(d).rungs = Array.from({ length: 60 }, () => ({}));
        raw(d).consentTasks = Array.from({ length: 100000 }, () => "*");
      });
      const errors = deploymentErrors(input);
      expect(errors).toContain("rungs: must have at most 32 item(s)");
      expect(errors).toContain("consentTasks: must have at most 64 item(s)");
      expect(errors.filter((e) => e.startsWith("rungs[") || e.startsWith("consentTasks["))).toEqual([]);
    });

    it("reports three independent mistakes as three errors", () => {
      const input = mutate(deployment(), (d) => {
        d.limits.maxHops = 0;
        d.breaker.failureThreshold = 0;
        raw(d.endpoints).mode = "open";
      });
      const errors = deploymentErrors(input);
      expect(errors).toHaveLength(3);
      expect(errors).toContain("limits.maxHops: must be an integer from 1 to 8");
      expect(errors).toContain("breaker.failureThreshold: must be an integer from 1 to 20");
      expect(errors).toContain("endpoints.mode: must be one of known_hosts, any_public_https");
    });
  });

  describe("rules", () => {
    it.each([
      ["a duplicate rule id", (d: DeploymentConfig) => { d.rules[1].id = "polish"; }, "rules[1].id: duplicate id"],
      ["an unknown rung in the ladder", (d: DeploymentConfig) => { d.rules[0].ladder = ["nope"]; }, "rules[0].ladder[0]: unknown rung"],
      ["a repeated rung", (d: DeploymentConfig) => { d.rules[0].ladder = ["fast", "fast"]; }, "rules[0].ladder[1]: duplicate value"],
      ["a ladder of 17", (d: DeploymentConfig) => { d.rules[0].ladder = Array.from({ length: 17 }, () => "fast"); }, "rules[0].ladder: must have at most 16 item(s)"],
      ["an empty when.tasks", (d: DeploymentConfig) => { d.rules[0].when.tasks = []; }, "rules[0].when.tasks: must have at least 1 item(s)"],
      ["a non-pattern task", (d: DeploymentConfig) => { d.rules[0].when.tasks = ["nonsense"]; }, "rules[0].when.tasks[0]: must be a task pattern"],
      ["maxHops of 0", (d: DeploymentConfig) => { d.rules[1].maxHops = 0; }, "rules[1].maxHops: must be an integer from 1 to 8"],
      ["maxHops of 9", (d: DeploymentConfig) => { d.rules[1].maxHops = 9; }, "rules[1].maxHops: must be an integer from 1 to 8"],
      ["a team rung in a deployment rule", (d: DeploymentConfig) => { d.rules[0].ladder = ["own"]; }, "rules[0].ladder[0]: unknown rung"],
    ])("rejects %s", (_name, change, message) => {
      expectFails(validateDeploymentConfig(mutate(deployment(), change)), message);
    });

    it.each([
      ["an empty ladder", (d: DeploymentConfig) => { d.rules[0].ladder = []; }],
      ["a wildcard pattern", (d: DeploymentConfig) => { d.rules[0].when.tasks = ["*"]; }],
      ["a prefix pattern", (d: DeploymentConfig) => { d.rules[0].when.tasks = ["enhance.*"]; }],
    ])("accepts %s", (_name, change) => {
      expect(deploymentErrors(mutate(deployment(), change))).toEqual([]);
    });
  });

  describe("classPolicy, callers and budgets", () => {
    it.each([
      ["a missing class", (d: DeploymentConfig) => { Reflect.deleteProperty(d.classPolicy, "governed"); }, "classPolicy.governed: is required"],
      ["an unknown rung", (d: DeploymentConfig) => { d.classPolicy.governed.rungs = ["ghost"]; }, "classPolicy.governed.rungs[0]: unknown rung"],
      ["governed rungs of all", (d: DeploymentConfig) => { d.classPolicy.governed.rungs = "all"; }, "classPolicy.governed.rungs: governed data is granted by a team admin only"],
      ["one governed rung", (d: DeploymentConfig) => { d.classPolicy.governed.rungs = ["fast"]; }, "classPolicy.governed.rungs: governed data is granted by a team admin only"],
      ["two governed rungs", (d: DeploymentConfig) => { d.classPolicy.governed.rungs = ["fast", "quick"]; }, "classPolicy.governed.rungs: governed data is granted by a team admin only"],
      ["a missing caller kind", (d: DeploymentConfig) => { Reflect.deleteProperty(d.callers, "system"); }, "callers.system: is required"],
      ["an extra caller kind", (d: DeploymentConfig) => { raw(d.callers).guest = "all"; }, "callers.guest: unknown key"],
      ["a budget with no cap", (d: DeploymentConfig) => { Reflect.deleteProperty(d.budgets[0], "maxMicroUsd"); }, "budgets[0]: needs maxCalls or maxMicroUsd"],
      ["a bad scope", (d: DeploymentConfig) => { raw(d.budgets[0]).scope = "org"; }, "budgets[0].scope: must be one of team, viewer, artifact, viewer_artifact"],
      ["a bad window", (d: DeploymentConfig) => { raw(d.budgets[0]).window = "week"; }, "budgets[0].window: must be one of hour, day, month"],
    ])("rejects %s", (_name, change, message) => {
      expectFails(validateDeploymentConfig(mutate(deployment(), change)), message);
    });

    it("accepts empty governed rungs with an all or a task-list grant", () => {
      expect(deploymentErrors(mutate(deployment(), (d) => { d.classPolicy.governed = { rungs: [], tasks: "all" }; }))).toEqual([]);
      expect(deploymentErrors(mutate(deployment(), (d) => { d.classPolicy.governed = { rungs: [], tasks: ["enhance.*"] }; }))).toEqual([]);
    });

    it("accepts a zero call cap", () => {
      const input = mutate(deployment(), (d) => {
        d.budgets[0] = { id: "calls", scope: "viewer", window: "hour", maxCalls: 0, tasks: "all" };
      });
      expect(deploymentErrors(input)).toEqual([]);
    });
  });

  describe("decision", () => {
    it("accepts a null decision", () => {
      expect(deploymentErrors(mutate(deployment(), (d) => { d.decision = null; }))).toEqual([]);
    });

    it.each([
      ["an unknown rung", (d: DeploymentConfig) => { d.decision!.rung = "ghost"; }, "decision.rung: unknown rung"],
      ["onUnavailable ignore", (d: DeploymentConfig) => { raw(d.decision).onUnavailable = "ignore"; }, "decision.onUnavailable: must be one of skip, refuse"],
      ["an effect with no effect", (d: DeploymentConfig) => { d.decision!.effects[0] = { id: "noop", when: {} }; }, "decision.effects[0]: has no effect"],
      ["a selector to nowhere", (d: DeploymentConfig) => { d.decision!.effects[0].drop = ["source:nowhere"]; }, "decision.effects[0].drop[0]: unknown selector"],
      ["a selector to a ghost rung", (d: DeploymentConfig) => { d.decision!.effects[0].drop = ["ghost"]; }, "decision.effects[0].drop[0]: unknown selector"],
      ["a secret raiseTo", (d: DeploymentConfig) => { raw(d.decision!.effects[0]).raiseTo = "secret"; }, "decision.effects[0].raiseTo: must be one of public, team, governed"],
      ["33 effects", (d: DeploymentConfig) => {
        d.decision!.effects = Array.from({ length: 33 }, (_, i) => ({ id: `e${i}`, when: {}, refuse: true }));
      }, "decision.effects: must have at most 32 item(s)"],
    ])("rejects %s", (_name, change, message) => {
      expectFails(validateDeploymentConfig(mutate(deployment(), change)), message);
    });

    it("accepts a source selector", () => {
      const input = mutate(deployment(), (d) => { d.decision!.effects[0].drop = ["source:provider"]; });
      expect(deploymentErrors(input)).toEqual([]);
    });
  });

  describe("limits, breaker and endpoints", () => {
    it.each([
      ["limits.maxHops of 0", (d: DeploymentConfig) => { d.limits.maxHops = 0; }, "limits.maxHops: must be an integer from 1 to 8"],
      ["limits.deadlineMs of 99", (d: DeploymentConfig) => { d.limits.deadlineMs = 99; }, "limits.deadlineMs: must be an integer from 100 to 600000"],
      ["limits.maxResponseBytes of 100", (d: DeploymentConfig) => { d.limits.maxResponseBytes = 100; }, "limits.maxResponseBytes: must be an integer from 1024 to 16777216"],
      ["a maxCooldownMs below cooldownMs", (d: DeploymentConfig) => { d.breaker.maxCooldownMs = 1000; d.breaker.cooldownMs = 30000; }, "breaker.maxCooldownMs: must be at least cooldownMs"],
      ["an open mode", (d: DeploymentConfig) => { raw(d.endpoints).mode = "open"; }, "endpoints.mode: must be one of known_hosts, any_public_https"],
      ["an uppercase host", (d: DeploymentConfig) => { d.endpoints.hosts = ["API.example.com"]; }, "endpoints.hosts[0]: must be a host name"],
      ["a host with no dot", (d: DeploymentConfig) => { d.endpoints.hosts = ["localhost"]; }, "endpoints.hosts[0]: must be a host name"],
    ])("rejects %s", (_name, change, message) => {
      expectFails(validateDeploymentConfig(mutate(deployment(), change)), message);
    });

    it("accepts a wildcard host", () => {
      const input = mutate(deployment(), (d) => { d.endpoints.hosts = ["*.example.com"]; });
      expect(deploymentErrors(input)).toEqual([]);
    });
  });
});

describe("validateTeamConfig", () => {
  it("accepts a valid fixture and returns a copy", () => {
    const input = team();
    const result = validateTeamConfig(input, deployment());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(input);
    expect(result.value).not.toBe(input);
    expect(result.value.rungs[0]).not.toBe(input.rungs[0]);
  });

  it("rejects a non-object root", () => {
    expectFails(validateTeamConfig(null, deployment()), "(root): must be an object");
  });

  it("rejects a team rung that is not a customer rung", () => {
    const input = mutate(team(), (t) => { raw(t.rungs[0]).source = "workers_ai"; raw(t.rungs[0]).tier = "workers-fast"; });
    expectFails(validateTeamConfig(input, deployment()), "rungs[0].source: a team rung must be a customer rung");
  });

  it("rejects a team rung whose id collides with a deployment rung", () => {
    const input = mutate(team(), (t) => { t.rungs[0].id = "fast"; });
    expectFails(validateTeamConfig(input, deployment()), "rungs[0].id: collides with a deployment rung");
  });

  it("reports the endpoint message when the endpoint is not https", () => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.endpoint = "http://api.example.com/v1"; });
    expectFails(validateTeamConfig(input, deployment()), "rungs[0].customer.endpoint: endpoint must use https");
  });

  it("rejects an endpoint on a host outside the deployment's list", () => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.endpoint = "https://other.example.org/v1"; });
    expectFails(validateTeamConfig(input, deployment()), "rungs[0].customer.endpoint: endpoint host is not on the allowed list");
  });

  it("rejects an endpoint on a loopback address", () => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.endpoint = "https://127.0.0.1/"; });
    expectFails(validateTeamConfig(input, deployment()), "rungs[0].customer.endpoint: endpoint host must be a public host name");
  });

  it("stores the normalised endpoint of a customer rung", () => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.endpoint = "https://API.example.com./v1"; });
    const result = validateTeamConfig(input, deployment());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.rungs[0].customer?.endpoint).toBe("https://api.example.com/v1");
  });

  it.each([
    ["an empty model", (t: TeamConfig) => { t.rungs[0].customer!.model = ""; }, "rungs[0].customer.model: must be a model name"],
    ["a model with a space", (t: TeamConfig) => { t.rungs[0].customer!.model = "bad model"; }, "rungs[0].customer.model: must be a model name"],
    ["a secret reference with a slash", (t: TeamConfig) => { t.rungs[0].customer!.secretRef = "a/b"; }, "rungs[0].customer.secretRef: must be a secret reference"],
    ["a 65 character secret reference", (t: TeamConfig) => { t.rungs[0].customer!.secretRef = "s".repeat(65); }, "rungs[0].customer.secretRef: must be a secret reference"],
    ["a tier on a customer rung", (t: TeamConfig) => { raw(t.rungs[0]).tier = "claude-fast"; }, "rungs[0].tier: must not be set on a customer rung"],
    ["an unknown key in customer", (t: TeamConfig) => { raw(t.rungs[0].customer).extra = 1; }, "rungs[0].customer.extra: unknown key"],
  ])("rejects a customer rung with %s", (_name, change, message) => {
    expectFails(validateTeamConfig(mutate(team(), change), deployment()), message);
  });

  it("lets a team rule name a deployment rung and a team rung", () => {
    expect(teamErrors(team())).toEqual([]);
  });

  it("rejects a deployment rule that names a team rung", () => {
    const input = mutate(deployment(), (d) => { d.rules[0].ladder = ["own"]; });
    expect(deploymentErrors(input)).toContain("rules[0].ladder[0]: unknown rung");
  });

  it("accepts a team that grants governed to its own rung and to a platform rung that takes governed data", () => {
    expect(teamErrors(mutate(team(), (t) => { t.classPolicy = { governed: { rungs: ["own", "fast"], tasks: "all" } }; }))).toEqual([]);
  });

  it("accepts an empty classPolicy and an all grant", () => {
    expect(teamErrors(mutate(team(), (t) => { t.classPolicy = {}; }))).toEqual([]);
    expect(teamErrors(mutate(team(), (t) => { t.classPolicy = { governed: { rungs: "all", tasks: "all" } }; }))).toEqual([]);
  });

  it("rejects a class grant that names an unknown rung or one that may not take the class", () => {
    expectFails(
      validateTeamConfig(mutate(team(), (t) => { t.classPolicy = { governed: { rungs: ["ghost"], tasks: "all" } }; }), deployment()),
      "classPolicy.governed.rungs[0]: unknown rung",
    );
    expectFails(
      validateTeamConfig(mutate(team(), (t) => { t.classPolicy = { governed: { rungs: ["deep"], tasks: "all" } }; }), deployment()),
      "classPolicy.governed.rungs[0]: rung may not receive governed data",
    );
  });

  it.each([
    ["maxHops of 0", (t: TeamConfig) => { t.maxHops = 0; }, "maxHops: must be an integer from 1 to 8"],
    ["an unknown effect selector", (t: TeamConfig) => { t.decisionEffects[0].drop = ["source:nowhere"]; }, "decisionEffects[0].drop[0]: unknown selector"],
    ["a team rule of 33 items", (t: TeamConfig) => { t.rules = Array.from({ length: 33 }, (_, i) => ({ id: `r${i}`, when: {}, ladder: [] })); }, "rules: must have at most 32 item(s)"],
  ])("rejects a team config with %s", (_name, change, message) => {
    expectFails(validateTeamConfig(mutate(team(), change), deployment()), message);
  });

  it("accepts null maxHops and a budget", () => {
    const input = mutate(team(), (t) => {
      t.maxHops = null;
      t.budgets = [{ id: "mine", scope: "artifact", window: "month", maxMicroUsd: 100, tasks: ["artifact.*"] }];
    });
    expect(teamErrors(input)).toEqual([]);
  });
});

describe("customer model names, found in review", () => {
  it.each(["a/../../v1/x", "a..b", "a//b", "/a", "a/", "a.", "-a", "a/./b", "x".repeat(129)])("refuses %s", (model) => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.model = model; });
    expect(teamErrors(input)).toEqual(["rungs[0].customer.model: must be a model name"]);
  });

  it.each(["example-model", "org/example-model:v1.2", "accounts/example/models/name_1", "a", "x".repeat(128)])("accepts %s", (model) => {
    const input = mutate(team(), (t) => { t.rungs[0].customer!.model = model; });
    expect(teamErrors(input)).toEqual([]);
  });
});
