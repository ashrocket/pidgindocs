import { describe, expect, it } from "vitest";
import {
  applyNarrowing,
  capable,
  classAllows,
  eligible,
  fixedRefusal,
  furthestRefusal,
  matchRule,
  planRoute,
  validateRequest,
} from "../core/ai/router/eligibility";
import type { Narrowing } from "../core/ai/router/decision";
import {
  DATA_CLASSES,
  TASK_KINDS,
  type Capabilities,
  type DataClass,
  type EffectiveConfig,
  type EffectiveRung,
  type Needs,
  type RoutePlan,
  type RouteRequest,
  type RouterRule,
  type SkipReason,
  type TaskKind,
} from "../core/ai/router/types";

/** Casts a value the type system would refuse, to test that the engine handles it at run time. */
function untyped<T>(value: unknown): T {
  return value as T;
}

function rungOf(id: string, overrides: Partial<EffectiveRung>, caps: Partial<Capabilities> = {}): EffectiveRung {
  return {
    id,
    source: "workers_ai",
    ownerTeamId: null,
    enabled: true,
    dataClasses: [...DATA_CLASSES],
    typicalLatencyMs: 1000,
    timeoutMs: 20000,
    capabilities: {
      contextTokens: 24000,
      maxOutputTokens: 4000,
      tools: false,
      vision: false,
      structuredOutput: false,
      webSearch: false,
      ...caps,
    },
    ...overrides,
  };
}

const DEEP_CAPS: Capabilities = {
  contextTokens: 200000,
  maxOutputTokens: 16000,
  tools: true,
  vision: true,
  structuredOutput: true,
  webSearch: true,
};

function config(overrides: Partial<EffectiveConfig> = {}): EffectiveConfig {
  const own = rungOf(
    "own",
    {
      source: "customer",
      ownerTeamId: "team-a",
      customer: {
        adapter: "openai_compatible",
        endpoint: "https://api.example.com/v1",
        model: "example-model",
        secretRef: "secret-ref-1",
      },
    },
    { contextTokens: 200000, maxOutputTokens: 16000, tools: true, vision: true, structuredOutput: true },
  );
  const deep = rungOf("deep", { source: "provider", dataClasses: ["public", "team"] }, DEEP_CAPS);
  const fast = rungOf("fast", { source: "workers_ai" });
  const house = rungOf("house", { source: "hosted" });
  const rules: RouterRule[] = [
    { id: "ask", when: { tasks: ["artifact.ask"] }, ladder: ["own", "fast"], maxHops: 1 },
    { id: "default", when: {}, ladder: ["own", "deep", "fast", "house"] },
  ];
  return {
    revision: "d1.t1",
    teamId: "team-a",
    rungs: { own, deep, fast, house },
    rules,
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: ["own", "house"], tasks: ["enhance.*", "summarise.audio"] },
    },
    callers: { user: "all", agent: "all", system: "all", anonymous: [] },
    consentTasks: ["artifact.ask"],
    disabledTasks: [],
    limits: { maxHops: 3, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 1000 },
    budgets: [],
    decision: null,
    breaker: { failureThreshold: 3, cooldownMs: 30000, maxCooldownMs: 300000, credentialCooldownMs: 600000 },
    ...overrides,
  };
}

function request(overrides: Partial<RouteRequest> = {}): RouteRequest {
  return {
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
    call: { user: "hello" },
    ...overrides,
  };
}

function ids(plan: RoutePlan): string[] {
  return plan.rungs.map((planned) => planned.rung.id);
}

function skips(plan: RoutePlan): Record<string, SkipReason | null> {
  const out: Record<string, SkipReason | null> = {};
  for (const planned of plan.rungs) out[planned.rung.id] = planned.skip;
  return out;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function narrowing(overrides: Partial<Narrowing> = {}): Narrowing {
  return { refuse: false, raiseTo: null, dropped: [], order: [], applied: [], ...overrides };
}

describe("planRoute for team data", () => {
  it("lists all four rungs in ladder order and leaves them usable", () => {
    const plan = planRoute(config(), request());
    expect(ids(plan)).toEqual(["own", "deep", "fast", "house"]);
    expect(eligible(plan).map((rung) => rung.id)).toEqual(["own", "deep", "fast", "house"]);
    expect(plan.ruleId).toBe("default");
    expect(plan.maxHops).toBe(3);
    expect(plan.refusal).toBeNull();
  });
});

describe("eligibility by data class", () => {
  it("skips the deep rung for its ceiling and the fast rung for the class policy when governed", () => {
    const plan = planRoute(config(), request({ dataClass: "governed" }));
    expect(skips(plan)).toEqual({ own: null, deep: "data_class", fast: "data_class", house: null });
    expect(plan.refusal).toBeNull();
  });

  it("refuses every rung when the governed class does not grant the task", () => {
    const plan = planRoute(config(), request({ dataClass: "governed", task: "help.answer" }));
    expect(Object.values(skips(plan))).toEqual(["data_class", "data_class", "data_class", "data_class"]);
    expect(plan.refusal).toBe("data_class_forbidden");
  });

  it("makes every rung usable for public data", () => {
    const plan = planRoute(config(), request({ dataClass: "public" }));
    expect(eligible(plan).map((rung) => rung.id)).toEqual(["own", "deep", "fast", "house"]);
  });
});

describe("a rule cannot lift a guard", () => {
  it("still refuses a governed request that a rule forces onto the deep rung", () => {
    const force: RouterRule = { id: "force", when: { dataClasses: ["governed"] }, ladder: ["deep"] };
    const cfg = config({ rules: [force, ...config().rules] });
    const plan = planRoute(cfg, request({ dataClass: "governed" }));
    expect(plan.ruleId).toBe("force");
    expect(skips(plan)).toEqual({ deep: "data_class" });
    expect(plan.refusal).toBe("data_class_forbidden");
  });
});

describe("foreign rungs", () => {
  it("skips a customer rung owned by another team", () => {
    expect(skips(planRoute(config(), request({ teamId: "team-b" }))).own).toBe("foreign_rung");
  });

  it("skips a customer rung when the request has no team", () => {
    expect(skips(planRoute(config(), request({ teamId: null }))).own).toBe("foreign_rung");
  });

  it("skips a platform rung that has an owner team", () => {
    const cfg = config();
    const house = { ...cfg.rungs.house, ownerTeamId: "team-x" };
    const plan = planRoute({ ...cfg, rungs: { ...cfg.rungs, house } }, request());
    expect(skips(plan).house).toBe("foreign_rung");
  });

  it("reports a disabled foreign rung as disabled", () => {
    const cfg = config();
    const own = { ...cfg.rungs.own, enabled: false };
    const plan = planRoute({ ...cfg, rungs: { ...cfg.rungs, own } }, request({ teamId: "team-b" }));
    expect(skips(plan).own).toBe("disabled");
  });
});

describe("capability", () => {
  it("leaves only the deep rung usable when web search is needed", () => {
    const plan = planRoute(config(), request({ needs: { ...request().needs, webSearch: true } }));
    expect(eligible(plan).map((rung) => rung.id)).toEqual(["deep"]);
  });

  it("skips the small rungs when the input is too large for them", () => {
    const plan = planRoute(config(), request({ needs: { ...request().needs, inputTokens: 30000 } }));
    expect(skips(plan)).toEqual({ own: null, deep: null, fast: "capability", house: "capability" });
  });

  it("skips the small rungs when the output limit is above theirs", () => {
    const plan = planRoute(config(), request({ needs: { ...request().needs, maxOutputTokens: 5000 } }));
    expect(skips(plan).fast).toBe("capability");
    expect(skips(plan).house).toBe("capability");
  });
});

describe("request-level refusals", () => {
  it("refuses an invalid request with no rungs", () => {
    const plan = planRoute(config(), request({ task: untyped<TaskKind>("nope") }));
    expect(plan.refusal).toBe("invalid_request");
    expect(plan.rungs).toEqual([]);
    expect(plan.ruleId).toBeNull();
  });

  it("refuses an anonymous caller that a task does not allow", () => {
    const plan = planRoute(config(), request({ caller: "anonymous", viewerId: null, sourcePermission: "read" }));
    expect(plan.refusal).toBe("caller_not_allowed");
    expect(plan.ruleId).toBeNull();
  });

  it("refuses a disabled task", () => {
    const plan = planRoute(config({ disabledTasks: ["enhance.*"] }), request());
    expect(plan.refusal).toBe("not_enabled");
  });

  it("requires consent for a consent task", () => {
    const plan = planRoute(config(), request({ task: "artifact.ask", consent: false, artifactId: "artifact-1", artifactVisibility: "private" }));
    expect(plan.refusal).toBe("consent_required");
  });

  it("plans a consented consent task from its rule with the rule's hop limit", () => {
    const plan = planRoute(config(), request({ task: "artifact.ask", consent: true, artifactId: "artifact-1", artifactVisibility: "private" }));
    expect(plan.ruleId).toBe("ask");
    expect(plan.maxHops).toBe(1);
    expect(ids(plan)).toEqual(["own", "fast"]);
    expect(plan.refusal).toBeNull();
  });

  it("refuses with not_enabled when no rule matches", () => {
    const plan = planRoute(config({ rules: [] }), request());
    expect(plan.refusal).toBe("not_enabled");
    expect(plan.ruleId).toBeNull();
  });

  it("refuses with not_enabled when the matching rule has an empty ladder", () => {
    const cfg = config({ rules: [{ id: "empty", when: {}, ladder: [] }] });
    const plan = planRoute(cfg, request());
    expect(plan.refusal).toBe("not_enabled");
    expect(plan.ruleId).toBe("empty");
  });
});

describe("validateRequest", () => {
  const limits = config().limits;
  const valid = request();

  it("accepts a fully valid request", () => {
    expect(validateRequest(valid, limits)).toBeNull();
  });

  it("names an unknown task", () => {
    expect(validateRequest(request({ task: untyped<TaskKind>("nope") }), limits)).toBe("unknown task");
  });

  it("names an unknown data class", () => {
    expect(validateRequest(request({ dataClass: untyped<DataClass>("secret") }), limits)).toBe("unknown data class");
  });

  it("names an unknown caller", () => {
    expect(validateRequest(request({ caller: untyped<RouteRequest["caller"]>("root") }), limits)).toBe("unknown caller");
  });

  it("names a bad teamId", () => {
    expect(validateRequest(request({ teamId: "" }), limits)).toBe("bad teamId");
    expect(validateRequest(request({ teamId: "t".repeat(129) }), limits)).toBe("bad teamId");
  });

  it("names a bad viewerId", () => {
    expect(validateRequest(request({ viewerId: "v".repeat(129) }), limits)).toBe("bad viewerId");
  });

  it("names a bad artifactId", () => {
    expect(validateRequest(request({ artifactId: "" }), limits)).toBe("bad artifactId");
  });

  it("refuses an anonymous caller that has a viewer", () => {
    expect(validateRequest(request({ caller: "anonymous", viewerId: "user-1" }), limits)).toBe(
      "an anonymous caller has no viewer",
    );
  });

  it("refuses a signed-in caller with no viewer", () => {
    expect(validateRequest(request({ caller: "user", viewerId: null }), limits)).toBe(
      "a signed-in caller needs a viewer",
    );
  });

  it("names a non-boolean consent", () => {
    expect(validateRequest(request({ consent: untyped<boolean>("yes") }), limits)).toBe("bad consent");
  });

  it("names a bad idempotency key", () => {
    expect(validateRequest(request({ idempotencyKey: "abcdefg" }), limits)).toBe("bad idempotency key");
    expect(validateRequest(request({ idempotencyKey: "a".repeat(129) }), limits)).toBe("bad idempotency key");
    expect(validateRequest(request({ idempotencyKey: "has space1" }), limits)).toBe("bad idempotency key");
    expect(validateRequest(request({ idempotencyKey: "a".repeat(8) }), limits)).toBeNull();
  });

  it("names a bad call", () => {
    expect(validateRequest(request({ call: untyped<RouteRequest["call"]>(null) }), limits)).toBe("bad call");
    expect(validateRequest(request({ call: { user: "" } }), limits)).toBe("bad call");
    expect(validateRequest(request({ call: { user: "x", system: untyped<string>(5) } }), limits)).toBe("bad call");
  });

  it("accepts input exactly at the limit and refuses one character more", () => {
    expect(validateRequest(request({ call: { user: "x".repeat(1000) } }), limits)).toBeNull();
    expect(validateRequest(request({ call: { user: "x".repeat(1001) } }), limits)).toBe("input is too large");
  });

  it("counts the system text toward the input limit", () => {
    expect(validateRequest(request({ call: { system: "s".repeat(500), user: "u".repeat(501) } }), limits)).toBe(
      "input is too large",
    );
  });

  it("names bad needs", () => {
    const needs: Needs = request().needs;
    expect(validateRequest(request({ needs: untyped<Needs>(null) }), limits)).toBe("bad needs");
    expect(validateRequest(request({ needs: { ...needs, inputTokens: -1 } }), limits)).toBe("bad needs");
    expect(validateRequest(request({ needs: { ...needs, inputTokens: 1.5 } }), limits)).toBe("bad needs");
    expect(validateRequest(request({ needs: { ...needs, maxOutputTokens: 0 } }), limits)).toBe("bad needs");
    expect(validateRequest(request({ needs: { ...needs, tools: untyped<boolean>("yes") } }), limits)).toBe(
      "bad needs",
    );
  });

  it("names a bad deadline and accepts a whole one", () => {
    expect(validateRequest(request({ deadlineMs: 0 }), limits)).toBe("bad deadline");
    expect(validateRequest(request({ deadlineMs: 1.5 }), limits)).toBe("bad deadline");
    expect(validateRequest(request({ deadlineMs: 1000 }), limits)).toBeNull();
  });
});

describe("matchRule", () => {
  const base = request();
  it("returns the first rule that matches", () => {
    const rules: RouterRule[] = [
      { id: "a", when: { tasks: ["enhance.*"] }, ladder: [] },
      { id: "b", when: {}, ladder: [] },
    ];
    expect(matchRule(rules, base)?.id).toBe("a");
  });

  it("matches a task pattern with a prefix", () => {
    const rules: RouterRule[] = [{ id: "a", when: { tasks: ["enhance.*"] }, ladder: [] }];
    expect(matchRule(rules, { ...base, task: "enhance.polish" })?.id).toBe("a");
    expect(matchRule(rules, { ...base, task: "help.answer" })).toBeNull();
  });

  it("matches on the caller", () => {
    const rules: RouterRule[] = [{ id: "a", when: { callers: ["agent"] }, ladder: [] }];
    expect(matchRule(rules, base)).toBeNull();
    expect(matchRule(rules, { ...base, caller: "agent" })?.id).toBe("a");
  });

  it("matches on the data class", () => {
    const rules: RouterRule[] = [{ id: "a", when: { dataClasses: ["team"] }, ladder: [] }];
    expect(matchRule(rules, base)?.id).toBe("a");
    expect(matchRule(rules, { ...base, dataClass: "public" })).toBeNull();
  });

  it("matches every request with an empty when", () => {
    expect(matchRule([{ id: "all", when: {}, ladder: [] }], base)?.id).toBe("all");
  });
});

describe("capable", () => {
  const caps: Capabilities = { contextTokens: 10000, maxOutputTokens: 1000, tools: true, vision: false, structuredOutput: false, webSearch: false };
  const needs: Needs = { inputTokens: 5000, maxOutputTokens: 1000, tools: false, vision: false, structuredOutput: false, webSearch: false };
  it("accepts needs that fit the rung", () => {
    expect(capable(caps, needs)).toBe(true);
    expect(capable(caps, { ...needs, tools: true })).toBe(true);
  });

  it("refuses input plus output over the context", () => {
    expect(capable(caps, { ...needs, inputTokens: 9500 })).toBe(false);
  });

  it("refuses output over the rung limit", () => {
    expect(capable(caps, { ...needs, maxOutputTokens: 1001 })).toBe(false);
  });

  it("refuses a capability the rung lacks", () => {
    expect(capable(caps, { ...needs, vision: true })).toBe(false);
  });
});

describe("classAllows", () => {
  const cfg = config();
  it("allows a team rung for a granted team task", () => {
    expect(classAllows(cfg, cfg.rungs.own, "team", "enhance.enrich")).toBe(true);
  });

  it("refuses a task the class policy does not grant", () => {
    expect(classAllows(cfg, cfg.rungs.own, "governed", "help.answer")).toBe(false);
  });

  it("refuses a rung whose ceiling excludes the class", () => {
    expect(classAllows(cfg, cfg.rungs.deep, "governed", "enhance.enrich")).toBe(false);
  });

  it("refuses a rung the class policy does not list", () => {
    expect(classAllows(cfg, cfg.rungs.fast, "governed", "enhance.enrich")).toBe(false);
  });

  it("allows public data on a rung whose ceiling includes it", () => {
    expect(classAllows(cfg, cfg.rungs.deep, "public", "help.answer")).toBe(true);
  });
});

describe("ladder hygiene", () => {
  it("lists a repeated rung once", () => {
    const cfg = config({ rules: [{ id: "dup", when: {}, ladder: ["own", "own", "deep"] }] });
    expect(ids(planRoute(cfg, request()))).toEqual(["own", "deep"]);
  });

  it("ignores a ladder id with no rung", () => {
    const cfg = config({ rules: [{ id: "missing", when: {}, ladder: ["nope", "fast"] }] });
    expect(ids(planRoute(cfg, request()))).toEqual(["fast"]);
  });

  it("ignores prototype names without throwing", () => {
    const cfg = config({ rules: [{ id: "proto", when: {}, ladder: ["constructor", "__proto__", "fast"] }] });
    expect(() => planRoute(cfg, request())).not.toThrow();
    expect(ids(planRoute(cfg, request()))).toEqual(["fast"]);
  });
});

describe("furthestRefusal", () => {
  it("returns not_enabled for no reasons", () => {
    expect(furthestRefusal([])).toBe("not_enabled");
  });

  it("picks the reason that got furthest", () => {
    expect(furthestRefusal(["disabled", "capability"])).toBe("no_capable_rung");
    expect(furthestRefusal(["data_class", "disabled"])).toBe("data_class_forbidden");
    expect(furthestRefusal(["over_budget", "unhealthy"])).toBe("over_budget");
  });
});

describe("eligible", () => {
  it("returns the usable rungs in order", () => {
    const plan = planRoute(config(), request({ dataClass: "governed" }));
    expect(eligible(plan).map((rung) => rung.id)).toEqual(["own", "house"]);
  });

  it("returns nothing for a refused plan", () => {
    expect(eligible(planRoute(config(), request({ task: untyped<TaskKind>("nope") })))).toEqual([]);
  });
});

describe("applyNarrowing", () => {
  it("marks a dropped rung narrowed and reorders the usable rungs", () => {
    const plan = planRoute(config(), request());
    const after = applyNarrowing(plan, config(), request(), narrowing({ dropped: ["deep"], order: ["fast", "own", "house"] }));
    expect(ids(after)).toEqual(["fast", "own", "house", "deep"]);
    expect(skips(after).deep).toBe("narrowed");
    expect(after.refusal).toBeNull();
  });

  it("never widens: a rung skipped by the plan stays skipped", () => {
    const cfg = config();
    const plan = planRoute(cfg, request({ dataClass: "governed" }));
    const after = applyNarrowing(plan, cfg, request({ dataClass: "governed" }), narrowing({ order: ["deep", "fast", "own", "house"] }));
    expect(skips(after).deep).toBe("data_class");
    expect(skips(after).fast).toBe("data_class");
    expect(eligible(after).map((rung) => rung.id)).toEqual(["own", "house"]);
  });

  it("never widens: an id that is not in the plan adds nothing", () => {
    const cfg = config();
    const plan = planRoute(cfg, request({ dataClass: "governed" }));
    const after = applyNarrowing(plan, cfg, request({ dataClass: "governed" }), narrowing({ order: ["ghost", "own", "house"] }));
    expect(ids(after)).not.toContain("ghost");
    expect(eligible(after).map((rung) => rung.id)).toEqual(["own", "house"]);
  });

  it("never widens: raising the class can leave no usable rung", () => {
    const cfg = config({
      classPolicy: {
        public: { rungs: "all", tasks: "all" },
        team: { rungs: ["fast"], tasks: "all" },
        governed: { rungs: ["own", "house"], tasks: "all" },
      },
    });
    const plan = planRoute(cfg, request());
    expect(eligible(plan).map((rung) => rung.id)).toEqual(["fast"]);
    const after = applyNarrowing(plan, cfg, request(), narrowing({ raiseTo: "governed", order: ["own", "house", "fast"] }));
    expect(eligible(after)).toEqual([]);
    expect(skips(after)).toEqual({ own: "data_class", deep: "data_class", fast: "data_class", house: "data_class" });
    expect(after.refusal).toBe("data_class_forbidden");
    expect(after.dataClass).toBe("governed");
  });

  it("does not lower the class when raised to a lower or equal class", () => {
    const plan = planRoute(config(), request({ dataClass: "governed" }));
    const after = applyNarrowing(plan, config(), request({ dataClass: "governed" }), narrowing({ raiseTo: "team" }));
    expect(after.dataClass).toBe("governed");
  });

  it("refuses as screened when the narrowing refuses", () => {
    const plan = planRoute(config(), request());
    expect(applyNarrowing(plan, config(), request(), narrowing({ refuse: true })).refusal).toBe("screened");
  });

  it("refuses as screened when every usable rung is dropped", () => {
    const cfg = config();
    const plan = planRoute(cfg, request({ dataClass: "governed" }));
    const after = applyNarrowing(plan, cfg, request({ dataClass: "governed" }), narrowing({ dropped: ["own", "house"] }));
    expect(after.refusal).toBe("screened");
  });

  it("returns an equal copy for a refused plan", () => {
    const cfg = config();
    const plan = planRoute(cfg, request({ task: untyped<TaskKind>("nope") }));
    const after = applyNarrowing(plan, cfg, request(), narrowing({ refuse: true }));
    expect(after).toEqual(plan);
    expect(after).not.toBe(plan);
  });

  it("does not mutate the input plan", () => {
    const cfg = config();
    const plan = deepFreeze(planRoute(cfg, request()));
    const snapshot = JSON.parse(JSON.stringify(plan)) as RoutePlan;
    expect(() => applyNarrowing(plan, cfg, request(), narrowing({ dropped: ["own"], order: ["house"] }))).not.toThrow();
    expect(plan).toEqual(snapshot);
  });

  it("never adds a usable rung over 200 generated narrowings", () => {
    let seed = 7;
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const pool = ["own", "deep", "fast", "house", "ghost"];
    const tasks: TaskKind[] = ["enhance.enrich", "summarise.audio", "help.answer"];
    const cfg = config();
    for (let i = 0; i < 200; i++) {
      const dataClass = DATA_CLASSES[Math.floor(next() * DATA_CLASSES.length)];
      const task = tasks[Math.floor(next() * tasks.length)];
      const req = request({ dataClass, task });
      const shuffled = [...pool];
      for (let j = shuffled.length - 1; j > 0; j--) {
        const k = Math.floor(next() * (j + 1));
        [shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]];
      }
      const order = shuffled.slice(0, Math.floor(next() * (pool.length + 1)));
      const dropped = pool.filter(() => next() < 0.3);
      const raiseRoll = Math.floor(next() * 4);
      const raiseTo = raiseRoll === 3 ? null : DATA_CLASSES[raiseRoll];
      const random = narrowing({ refuse: next() < 0.2, raiseTo, dropped, order });
      const before = eligible(planRoute(cfg, req)).map((rung) => rung.id);
      const after = eligible(applyNarrowing(planRoute(cfg, req), cfg, req, random)).map((rung) => rung.id);
      for (const id of after) expect(before).toContain(id);
    }
  });
});

describe("planRoute, found in review", () => {
  it("refuses a request that is not an object instead of throwing", () => {
    const limits = { maxHops: 3, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 1000 };
    expect(validateRequest(null as unknown as RouteRequest, limits)).toBe("bad request");
    expect(validateRequest(undefined as unknown as RouteRequest, limits)).toBe("bad request");
    expect(validateRequest("x" as unknown as RouteRequest, limits)).toBe("bad request");
  });
});

describe("planRoute hop limits", () => {
  it("falls back to one hop when the configured limit is not a positive integer", () => {
    expect(planRoute({ ...config(), limits: { ...config().limits, maxHops: Number.NaN } }, request()).maxHops).toBe(1);
  });

  it.each([Number.NaN, 0, -3])("uses the configuration's limit when the rule's hop cap is %s", (maxHops) => {
    const cfg = config({ rules: [{ id: "r", when: {}, ladder: ["own", "house"], maxHops }] });
    expect(planRoute(cfg, request()).maxHops).toBe(3);
  });

  it("takes the smaller of the rule's cap and the limit", () => {
    const low = config({ rules: [{ id: "r", when: {}, ladder: ["own", "house"], maxHops: 2 }] });
    const high = config({ rules: [{ id: "r", when: {}, ladder: ["own", "house"], maxHops: 9 }] });
    expect(planRoute(low, request()).maxHops).toBe(2);
    expect(planRoute(high, request()).maxHops).toBe(3);
  });
});

describe("validateRequest ids", () => {
  const limits = config().limits;

  it.each([["a\nb", "bad teamId"], ["a\u0000b", "bad teamId"], ["a\u007fb", "bad teamId"]])(
    "refuses a team id containing a control character, %j",
    (teamId, message) => {
      expect(validateRequest(request({ teamId }), limits)).toBe(message);
    },
  );

  it("refuses a viewer id and an artifact id with a control character", () => {
    expect(validateRequest(request({ viewerId: "v\nw" }), limits)).toBe("bad viewerId");
    expect(validateRequest(request({ artifactId: "a\u0000" }), limits)).toBe("bad artifactId");
  });

  it("accepts ids made of letters, digits and the separators : - _ .", () => {
    expect(validateRequest(request({ teamId: "Team-a_1:x.y" }), limits)).toBeNull();
  });
});

/** A configuration that would allow every caller, class and rung, with a decision model on. */
function permissiveConfig(): EffectiveConfig {
  const ladder = Object.keys(config().rungs);
  return config({
    callers: { user: "all", agent: "all", system: "all", anonymous: "all" },
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: "all", tasks: "all" },
    },
    rules: [{ id: "everything", when: {}, ladder }],
    consentTasks: [],
    decision: { enabled: true, rung: ladder[0], tasks: "all", onUnavailable: "skip", maxInputChars: 100000, effects: [] },
  });
}

describe("fixed rules: public artifacts", () => {
  const callers = ["user", "agent", "system", "anonymous"] as const;
  for (const dataClass of DATA_CLASSES) {
    for (const caller of callers) {
      it(`refuses a public artifact's ${dataClass} request from a ${caller} caller`, () => {
        const viewerId = caller === "anonymous" ? null : "user-1";
        const sourcePermission = caller === "anonymous" ? "read" : "edit";
        const plan = planRoute(permissiveConfig(), request({ dataClass, caller, viewerId, consent: true, sourcePermission, artifactId: "artifact-1", artifactVisibility: "public" }));
        expect(plan.refusal).toBe("public_artifact");
        expect(plan.rungs).toEqual([]);
        expect(eligible(plan)).toEqual([]);
      });
    }
  }
});

describe("fixed rules: governed content and edit permission", () => {
  it("refuses governed content when the caller can only read it, before any rule or rung", () => {
    const plan = planRoute(permissiveConfig(), request({ dataClass: "governed", sourcePermission: "read" }));
    expect(plan.refusal).toBe("edit_permission_required");
    expect(plan.ruleId).toBeNull();
    expect(eligible(plan)).toEqual([]);
  });

  it("lets governed content proceed when the caller can edit", () => {
    const plan = planRoute(permissiveConfig(), request({ dataClass: "governed", sourcePermission: "edit" }));
    expect(plan.refusal).toBeNull();
    expect(eligible(plan).length).toBeGreaterThan(0);
  });

  it("leaves team and public content alone when the caller can only read it", () => {
    for (const dataClass of ["team", "public"] as const) {
      const plan = planRoute(permissiveConfig(), request({ dataClass, sourcePermission: "read" }));
      expect(plan.refusal).toBeNull();
      expect(eligible(plan).length).toBeGreaterThan(0);
    }
  });
});

describe("fixed rules: the artifact and permission fields are required", () => {
  const limits = { maxHops: 3, deadlineMs: 60000, maxResponseBytes: 1048576, maxInputChars: 1000 };

  it("names the missing or wrong artifact visibility", () => {
    const noVisibility: Record<string, unknown> = { ...request({ artifactId: "artifact-1", artifactVisibility: "private" }) };
    delete noVisibility.artifactVisibility;
    expect(validateRequest(untyped<RouteRequest>(noVisibility), limits)).toBe("bad artifactVisibility");
    expect(validateRequest(request({ artifactId: "artifact-1", artifactVisibility: untyped<"public">("shared") }), limits)).toBe("bad artifactVisibility");
  });

  it("refuses a request with a missing or wrong permission as invalid_request", () => {
    const noPermission: Record<string, unknown> = { ...request() };
    delete noPermission.sourcePermission;
    expect(planRoute(permissiveConfig(), untyped<RouteRequest>(noPermission)).refusal).toBe("invalid_request");
    expect(planRoute(permissiveConfig(), request({ sourcePermission: untyped<RouteRequest["sourcePermission"]>("admin") })).refusal).toBe("invalid_request");
  });
});

const PUBLIC_ARTIFACT = { artifactId: "artifact-1", artifactVisibility: "public" as const };
const PRIVATE_ARTIFACT = { artifactId: "artifact-1", artifactVisibility: "private" as const };
const ALL_CALLERS = { user: "all", agent: "all", system: "all", anonymous: "all" } as const;

/** A configuration that tries to lift the fixed rules: every caller and class is granted, and a rule forces the ladder. */
function overrideConfig(): EffectiveConfig {
  return config({
    callers: { ...ALL_CALLERS },
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: "all", tasks: "all" },
    },
    consentTasks: [],
    disabledTasks: [],
    rules: [
      { id: "team:force", when: { dataClasses: ["public"] }, ladder: ["own", "deep", "fast", "house"] },
      { id: "any", when: {}, ladder: ["own", "deep", "fast", "house"] },
    ],
  });
}

describe("fixed rules: a public artifact never calls a model", () => {
  it.each(TASK_KINDS)("refuses a public artifact's %s request", (task) => {
    const plan = planRoute(config(), request({ task, consent: true, ...PUBLIC_ARTIFACT }));
    expect(plan.refusal).toBe("public_artifact");
    expect(plan.rungs).toEqual([]);
    expect(plan.ruleId).toBeNull();
  });

  it.each(["user", "agent", "system"] as const)("refuses a %s caller on any data class", (caller) => {
    for (const dataClass of ["public", "team", "governed"] as const) {
      const plan = planRoute(config(), request({ caller, dataClass, sourcePermission: "edit", consent: true, ...PUBLIC_ARTIFACT }));
      expect(plan.refusal).toBe("public_artifact");
    }
  });

  it("no configuration overrides the public artifact rule", () => {
    const plan = planRoute(overrideConfig(), request({ task: "enhance.enrich", dataClass: "public", ...PUBLIC_ARTIFACT }));
    expect(plan.refusal).toBe("public_artifact");
    expect(plan.rungs).toEqual([]);
  });

  it("plans the same artifact normally when it is private", () => {
    const plan = planRoute(config(), request({ dataClass: "team", ...PRIVATE_ARTIFACT }));
    expect(plan.refusal).toBeNull();
  });

  it("fails closed: a missing visibility refuses, and no artifact is not refused", () => {
    expect(fixedRefusal({ artifactId: "a", artifactVisibility: null, dataClass: "team", sourcePermission: "edit", caller: "user" })).toBe("public_artifact");
    expect(fixedRefusal({ artifactId: null, artifactVisibility: null, dataClass: "team", sourcePermission: "edit", caller: "user" })).toBeNull();
  });

  it("validates the artifact and permission fields", () => {
    const bad = "bad artifactVisibility";
    const limits = config().limits;
    expect(validateRequest(request({ artifactId: "artifact-1", artifactVisibility: null }), limits)).toBe(bad);
    expect(validateRequest(request({ artifactId: null, artifactVisibility: "private" }), limits)).toBe(bad);
    expect(validateRequest(request({ artifactId: "artifact-1", artifactVisibility: untyped<RouteRequest["artifactVisibility"]>("unlisted") }), limits)).toBe(bad);
    expect(validateRequest(request({ task: "artifact.ask", artifactId: null }), limits)).toBe("an artifact task needs an artifact");
    expect(validateRequest(request({ task: "artifact.complete", artifactId: null }), limits)).toBe("an artifact task needs an artifact");
    expect(validateRequest(request({ sourcePermission: untyped<RouteRequest["sourcePermission"]>("admin") }), limits)).toBe("bad sourcePermission");
    expect(validateRequest(request({ sourcePermission: untyped<RouteRequest["sourcePermission"]>(undefined) }), limits)).toBe("bad sourcePermission");
    expect(validateRequest(request({ caller: "anonymous", viewerId: null, sourcePermission: "edit" }), limits)).toBe("an anonymous caller cannot edit");
  });
});

describe("fixed rules: governed content needs edit permission", () => {
  it("refuses governed content read-only and plans it for an editor", () => {
    const refused = planRoute(config(), request({ task: "enhance.enrich", dataClass: "governed", sourcePermission: "read" }));
    expect(refused.refusal).toBe("edit_permission_required");
    expect(refused.rungs).toEqual([]);
    const planned = planRoute(config(), request({ task: "enhance.enrich", dataClass: "governed", sourcePermission: "edit" }));
    expect(planned.refusal).toBeNull();
    expect(eligible(planned).map((rung) => rung.id)).toEqual(["own", "house"]);
  });

  it.each(["user", "agent", "system"] as const)("gates a %s caller's governed content on edit permission", (caller) => {
    const refused = planRoute(config(), request({ caller, dataClass: "governed", sourcePermission: "read" }));
    expect(refused.refusal).toBe("edit_permission_required");
    const planned = planRoute(config(), request({ caller, dataClass: "governed", sourcePermission: "edit" }));
    expect(planned.refusal).toBeNull();
  });

  it("refuses an artifact acting for a reader", () => {
    const readerConfig = config({
      classPolicy: {
        public: { rungs: "all", tasks: "all" },
        team: { rungs: "all", tasks: "all" },
        governed: { rungs: ["own", "house"], tasks: "all" },
      },
    });
    for (const task of ["artifact.complete", "artifact.ask"] as const) {
      const read = planRoute(readerConfig, request({ task, consent: true, dataClass: "governed", sourcePermission: "read", ...PRIVATE_ARTIFACT }));
      expect(read.refusal).toBe("edit_permission_required");
      const edit = planRoute(readerConfig, request({ task, consent: true, dataClass: "governed", sourcePermission: "edit", ...PRIVATE_ARTIFACT }));
      expect(edit.refusal).toBeNull();
    }
  });

  it("refuses an anonymous caller's governed content even when the config grants anonymous callers", () => {
    const anonymousConfig = config({ callers: { ...ALL_CALLERS } });
    const plan = planRoute(anonymousConfig, request({ caller: "anonymous", viewerId: null, dataClass: "governed", sourcePermission: "read" }));
    expect(plan.refusal).toBe("edit_permission_required");
  });

  it("does not affect team and public content read-only", () => {
    expect(planRoute(config(), request({ dataClass: "team", sourcePermission: "read" })).refusal).toBeNull();
    expect(planRoute(config(), request({ dataClass: "public", sourcePermission: "read" })).refusal).toBeNull();
  });

  it("no configuration overrides the edit permission rule", () => {
    const forced = overrideConfig();
    forced.rules = [{ id: "force", when: { dataClasses: ["governed"] }, ladder: ["own", "house"] }, ...forced.rules];
    const plan = planRoute(forced, request({ dataClass: "governed", sourcePermission: "read" }));
    expect(plan.refusal).toBe("edit_permission_required");
  });

  it("checks the public artifact rule before the edit permission rule", () => {
    const plan = planRoute(config(), request({ dataClass: "governed", sourcePermission: "read", ...PUBLIC_ARTIFACT }));
    expect(plan.refusal).toBe("public_artifact");
  });

  it("refuses a narrowing that raises a team request to governed for a reader, and keeps the edit path", () => {
    const plan = planRoute(config(), request({ dataClass: "team", sourcePermission: "read" }));
    const order = eligible(plan).map((rung) => rung.id);
    const raise = narrowing({ refuse: false, raiseTo: "governed", dropped: [], order, applied: ["x"] });
    const refused = applyNarrowing(plan, config(), request({ dataClass: "team", sourcePermission: "read" }), raise);
    expect(refused.refusal).toBe("edit_permission_required");
    expect(refused.dataClass).toBe("governed");
    expect(eligible(refused)).toEqual([]);
    const refusedToo = applyNarrowing(plan, config(), request({ dataClass: "team", sourcePermission: "read" }), { ...raise, refuse: true });
    expect(refusedToo.refusal).toBe("edit_permission_required");
    const editPlan = planRoute(config(), request({ dataClass: "team", sourcePermission: "edit" }));
    const edited = applyNarrowing(editPlan, config(), request({ dataClass: "team", sourcePermission: "edit" }), {
      ...raise,
      order: eligible(editPlan).map((rung) => rung.id),
    });
    expect(eligible(edited).map((rung) => rung.id)).toEqual(["own", "house"]);
  });
});
