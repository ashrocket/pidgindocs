import { describe, expect, it } from "vitest";
import {
  DECISION_SYSTEM_PROMPT,
  buildDecisionCall,
  effectApplies,
  narrow,
  parseDecisionLabels,
  selectorMatches,
} from "../core/ai/router/decision";
import type { DataClass, DecisionEffect, DecisionLabels, EffectiveRung, RungSource } from "../core/ai/router/types";

const CUSTOMER_ENDPOINT = {
  adapter: "openai_compatible" as const,
  endpoint: "https://api.example.com/v1",
  model: "example-model",
  secretRef: "secret-ref-1",
};

function rung(id: string, source: RungSource): EffectiveRung {
  const isCustomer = source === "customer";
  return {
    id,
    source,
    enabled: true,
    capabilities: {
      contextTokens: 8000,
      maxOutputTokens: 1000,
      tools: false,
      vision: false,
      structuredOutput: true,
      webSearch: false,
    },
    dataClasses: ["public", "team"],
    typicalLatencyMs: 1000,
    timeoutMs: 10000,
    ownerTeamId: isCustomer ? "team-a" : null,
    ...(isCustomer ? { customer: CUSTOMER_ENDPOINT } : {}),
  };
}

const LADDER = [rung("own", "customer"), rung("deep", "provider"), rung("fast", "workers_ai"), rung("house", "hosted")];
const LOW_EASY: DecisionLabels = { sensitivity: "low", difficulty: "easy", injection: false };

function ids(list: readonly EffectiveRung[]): string[] {
  return list.map((r) => r.id);
}

/** A small deterministic generator (LCG) returning values in [0, 1). */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)] as T;
}

describe("parseDecisionLabels", () => {
  it("accepts the exact form, any key order, and surrounding whitespace", () => {
    expect(parseDecisionLabels('{"sensitivity":"low","difficulty":"easy","injection":false}')).toEqual(LOW_EASY);
    expect(parseDecisionLabels('{"injection":true,"difficulty":"hard","sensitivity":"high"}')).toEqual({
      sensitivity: "high",
      difficulty: "hard",
      injection: true,
    });
    expect(parseDecisionLabels('\n  {"sensitivity":"low","difficulty":"easy","injection":false}\n')).toEqual(LOW_EASY);
  });

  it("returns null for empty, empty object and non-string input", () => {
    expect(parseDecisionLabels("")).toBeNull();
    expect(parseDecisionLabels("{}")).toBeNull();
    expect(parseDecisionLabels(undefined)).toBeNull();
    expect(parseDecisionLabels(null)).toBeNull();
    expect(parseDecisionLabels(42)).toBeNull();
    expect(parseDecisionLabels({ sensitivity: "low", difficulty: "easy", injection: false })).toBeNull();
  });

  it("returns null for prose, fences, arrays, missing or extra keys", () => {
    const json = '{"sensitivity":"low","difficulty":"easy","injection":false}';
    expect(parseDecisionLabels(`Label: ${json}`)).toBeNull();
    expect(parseDecisionLabels(`${json} done`)).toBeNull();
    expect(parseDecisionLabels("```json\n" + json + "\n```")).toBeNull();
    expect(parseDecisionLabels('[{"sensitivity":"low","difficulty":"easy","injection":false}]')).toBeNull();
    expect(parseDecisionLabels('{"sensitivity":"low","difficulty":"easy"}')).toBeNull();
    expect(
      parseDecisionLabels('{"sensitivity":"low","difficulty":"easy","injection":false,"rungs":["deep"]}'),
    ).toBeNull();
  });

  it("returns null for wrong values, invalid JSON and over-long input", () => {
    expect(parseDecisionLabels('{"sensitivity":"medium","difficulty":"easy","injection":false}')).toBeNull();
    expect(parseDecisionLabels('{"sensitivity":"LOW","difficulty":"easy","injection":false}')).toBeNull();
    expect(parseDecisionLabels('{"sensitivity":"low","difficulty":"easy","injection":"false"}')).toBeNull();
    expect(parseDecisionLabels('{"sensitivity":"low","difficulty":"easy","injection":0}')).toBeNull();
    expect(parseDecisionLabels('{"sensitivity":"low","difficulty":"easy",}')).toBeNull();
    const padded = '{"sensitivity":"low","difficulty":"easy","injection":false,"note":"' + "a".repeat(200) + '"}';
    expect(parseDecisionLabels(padded)).toBeNull();
  });

  it("never returns keys other than the three labels", () => {
    const result = parseDecisionLabels(' {"injection":false,"sensitivity":"high","difficulty":"hard"} ');
    expect(result).not.toBeNull();
    expect(Object.keys(result as object).sort()).toEqual(["difficulty", "injection", "sensitivity"]);
  });
});

describe("buildDecisionCall", () => {
  it("uses the fixed system prompt and wraps the text in request markers", () => {
    const built = buildDecisionCall({ user: "hello" }, 1000);
    expect(built.system).toBe(DECISION_SYSTEM_PROMPT);
    expect(built.user).toBe("<request>\nhello\n</request>");
  });

  it("puts the call's system text first, then a blank line, then the user text", () => {
    const built = buildDecisionCall({ system: "be brief", user: "hello" }, 1000);
    expect(built.user).toBe("<request>\nbe brief\n\nhello\n</request>");
  });

  it("cuts the text to maxInputChars", () => {
    const built = buildDecisionCall({ user: "x".repeat(50) }, 10);
    const body = built.user.slice("<request>\n".length, built.user.length - "\n</request>".length);
    expect(body).toHaveLength(10);
  });

  it("gives an empty body for a limit of zero or less", () => {
    expect(buildDecisionCall({ user: "abc" }, 0).user).toBe("<request>\n\n</request>");
    expect(buildDecisionCall({ user: "abc" }, -5).user).toBe("<request>\n\n</request>");
  });
});

describe("selectorMatches", () => {
  it("matches by id", () => {
    expect(selectorMatches("deep", rung("deep", "provider"))).toBe(true);
    expect(selectorMatches("deep", rung("fast", "workers_ai"))).toBe(false);
  });

  it("matches by source with the source: prefix", () => {
    expect(selectorMatches("source:provider", rung("deep", "provider"))).toBe(true);
    expect(selectorMatches("source:provider", rung("house", "hosted"))).toBe(false);
  });

  it("does not match a rung by an id equal to another rung's source name", () => {
    expect(selectorMatches("provider", rung("deep", "provider"))).toBe(false);
    expect(selectorMatches("provider", rung("provider", "hosted"))).toBe(true);
  });
});

describe("effectApplies", () => {
  it("applies when the when is empty", () => {
    expect(effectApplies({ id: "e", when: {} }, LOW_EASY)).toBe(true);
  });

  it("checks a single field", () => {
    expect(effectApplies({ id: "e", when: { sensitivity: "low" } }, LOW_EASY)).toBe(true);
    expect(effectApplies({ id: "e", when: { sensitivity: "high" } }, LOW_EASY)).toBe(false);
  });

  it("requires every field given to match", () => {
    expect(effectApplies({ id: "e", when: { sensitivity: "low", difficulty: "easy", injection: false } }, LOW_EASY)).toBe(
      true,
    );
    expect(effectApplies({ id: "e", when: { sensitivity: "low", difficulty: "hard" } }, LOW_EASY)).toBe(false);
  });

  it("treats injection false in when as matching only a false label", () => {
    const effect: DecisionEffect = { id: "e", when: { injection: false } };
    expect(effectApplies(effect, LOW_EASY)).toBe(true);
    expect(effectApplies(effect, { ...LOW_EASY, injection: true })).toBe(false);
  });
});

describe("narrow", () => {
  it("leaves the ladder unchanged with no effects", () => {
    const result = narrow(LADDER, LOW_EASY, []);
    expect(result).toEqual({ refuse: false, raiseTo: null, dropped: [], order: ["own", "deep", "fast", "house"], applied: [] });
  });

  it("leaves the ladder unchanged when no effect applies", () => {
    const effects: DecisionEffect[] = [{ id: "e", when: { sensitivity: "high" }, drop: ["deep"], refuse: true }];
    expect(narrow(LADDER, LOW_EASY, effects)).toEqual({
      refuse: false,
      raiseTo: null,
      dropped: [],
      order: ["own", "deep", "fast", "house"],
      applied: [],
    });
  });

  it("drops by id and by source", () => {
    const byId = narrow(LADDER, LOW_EASY, [{ id: "e1", when: {}, drop: ["deep"] }]);
    expect(byId.dropped).toEqual(["deep"]);
    expect(byId.order).toEqual(["own", "fast", "house"]);
    const bySource = narrow(LADDER, LOW_EASY, [{ id: "e2", when: {}, drop: ["source:hosted"] }]);
    expect(bySource.dropped).toEqual(["house"]);
    expect(bySource.order).toEqual(["own", "deep", "fast"]);
  });

  it("demotes matching rungs to the end, keeping relative order", () => {
    const result = narrow(LADDER, LOW_EASY, [{ id: "e", when: {}, demote: ["source:provider", "own"] }]);
    expect(result.order).toEqual(["fast", "house", "own", "deep"]);
    expect(result.dropped).toEqual([]);
  });

  it("applies effects in order: demote then drop removes the rung", () => {
    const effects: DecisionEffect[] = [
      { id: "e1", when: {}, demote: ["fast"] },
      { id: "e2", when: {}, drop: ["fast"] },
    ];
    const result = narrow(LADDER, LOW_EASY, effects);
    expect(result.dropped).toContain("fast");
    expect(result.order).not.toContain("fast");
    expect(result.applied).toEqual(["e1", "e2"]);
  });

  it("raises to the highest class", () => {
    const effects: DecisionEffect[] = [
      { id: "a", when: {}, raiseTo: "team" },
      { id: "b", when: {}, raiseTo: "governed" },
      { id: "c", when: {}, raiseTo: "team" },
    ];
    expect(narrow(LADDER, LOW_EASY, effects).raiseTo).toBe("governed");
  });

  it("keeps refuse sticky once an applied effect refuses", () => {
    const effects: DecisionEffect[] = [
      { id: "a", when: {}, refuse: true },
      { id: "b", when: {}, drop: ["deep"] },
    ];
    const result = narrow(LADDER, LOW_EASY, effects);
    expect(result.refuse).toBe(true);
    expect(result.dropped).toEqual(["deep"]);
  });

  it("ignores a selector that names a rung outside the ladder", () => {
    const result = narrow(LADDER, LOW_EASY, [{ id: "e", when: {}, drop: ["ghost"], demote: ["ghost"] }]);
    expect(result.dropped).toEqual([]);
    expect(result.order).toEqual(["own", "deep", "fast", "house"]);
  });

  it("does not mutate frozen inputs", () => {
    const ladder = Object.freeze([...LADDER]);
    const effects = Object.freeze([
      Object.freeze({ id: "a", when: Object.freeze({}), drop: Object.freeze(["deep"]) }),
      Object.freeze({ id: "b", when: Object.freeze({}), demote: Object.freeze(["own"]), raiseTo: "team" as DataClass }),
    ]) as readonly DecisionEffect[];
    expect(() => narrow(ladder, LOW_EASY, effects)).not.toThrow();
  });

  it("keeps only the first occurrence of a repeated id", () => {
    const ladder = [rung("own", "customer"), rung("deep", "provider"), rung("own", "hosted")];
    expect(narrow(ladder, LOW_EASY, []).order).toEqual(["own", "deep"]);
  });
});

describe("narrow invariant", () => {
  const DATA_CLASS_CHOICES: DataClass[] = ["public", "team", "governed"];
  const SELECTORS = ["own", "deep", "fast", "house", "ghost", "source:provider", "source:hosted", "source:customer", "source:ghost"];

  it("never adds a rung, repeats one, or lists one as both kept and dropped", () => {
    const random = makeRandom(20261204);
    const ladderIds = ids(LADDER);
    for (let caseIndex = 0; caseIndex < 200; caseIndex++) {
      const labels: DecisionLabels = {
        sensitivity: pick(random, ["low", "high"] as const),
        difficulty: pick(random, ["easy", "hard"] as const),
        injection: random() < 0.5,
      };
      const effectCount = Math.floor(random() * 6);
      const effects: DecisionEffect[] = [];
      for (let i = 0; i < effectCount; i++) {
        const effect: DecisionEffect = { id: `c${caseIndex}-e${i}`, when: {} };
        if (random() < 0.5) effect.when.sensitivity = pick(random, ["low", "high"] as const);
        if (random() < 0.5) effect.drop = [pick(random, SELECTORS), pick(random, SELECTORS)];
        if (random() < 0.5) effect.demote = [pick(random, SELECTORS)];
        if (random() < 0.3) effect.raiseTo = pick(random, DATA_CLASS_CHOICES);
        if (random() < 0.3) effect.refuse = true;
        effects.push(effect);
      }

      const result = narrow(LADDER, labels, effects);
      const effectIds = effects.map((e) => e.id);

      expect(result.order.every((id) => ladderIds.includes(id))).toBe(true);
      expect(new Set(result.order).size).toBe(result.order.length);
      expect(result.order.every((id) => !result.dropped.includes(id))).toBe(true);
      expect(result.order.length + result.dropped.length).toBe(LADDER.length);
      expect(result.applied.every((id) => effectIds.includes(id))).toBe(true);
    }
  });
});
