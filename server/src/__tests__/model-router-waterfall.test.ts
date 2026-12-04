import { describe, expect, it } from "vitest";
import { idempotencyScope, routeModel } from "../core/ai/router/waterfall";
import {
  fakeClock,
  fakeDeps,
  fakeHealth,
  fakeIdempotency,
  fakeLedger,
  fakePricer,
  fakeTrace,
  fakeAdapters,
} from "../core/ai/router/testing";
import type {
  AdapterScript,
  FakeClock,
  FakeDeps,
  FakeHealth,
  FakeIdempotency,
  FakeLedger,
  FakeTrace,
} from "../core/ai/router/testing";
import type { AdapterResult, EffectiveConfig, EffectiveRung, FailKind, Pricer, RouterLimits } from "../core/ai/router/types";
import { answer, fail, routeRequest, routerConfig } from "./model-router-fixtures";

type Parts = Partial<{
  ledger: FakeLedger;
  health: FakeHealth;
  idempotency: FakeIdempotency;
  trace: FakeTrace;
  pricer: Pricer;
  clock: FakeClock;
}>;

/** Fake deps whose adapters answer by rung id. */
function harness(scripts: Record<string, AdapterScript>, parts: Parts = {}): FakeDeps {
  return fakeDeps({ ...parts, adapters: fakeAdapters(scripts) });
}

/** The default configuration with some rungs changed, such as `{ own: { enabled: false } }`. */
function configWith(changes: Record<string, Partial<EffectiveRung>>, overrides: Partial<EffectiveConfig> = {}): EffectiveConfig {
  const base = routerConfig(overrides);
  const rungs: Record<string, EffectiveRung> = { ...base.rungs };
  for (const id of Object.keys(changes)) rungs[id] = { ...base.rungs[id], ...changes[id] };
  return { ...base, rungs };
}

function limitsWith(patch: Partial<RouterLimits>): RouterLimits {
  return { ...routerConfig().limits, ...patch };
}

const KINDS: FailKind[] = ["timeout", "rate_limited", "server_error", "unavailable", "credential", "too_large"];
const REFUSED_BY_METER = { ok: false as const, reason: "over_budget" as const, scope: "plan" as const };

/** Fails the test if any adapter call was given a timeout of zero or less. */
function expectPositiveTimeouts(deps: FakeDeps): void {
  expect(deps.adapters.calls.every((call) => call.timeoutMs > 0)).toBe(true);
}

/** A ledger whose reserve first moves the clock by `ms`, as a slow meter would. */
function slowLedger(clock: FakeClock, ms: number): FakeLedger {
  const inner = fakeLedger();
  return {
    ...inner,
    async reserve(input) {
      clock.advance(ms);
      return inner.reserve(input);
    },
  };
}

describe("routeModel: waterfall", () => {
  it("answers from the first rung and records one answered trace", async () => {
    const d = harness({ own: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({
      ok: true,
      text: "ANSWER-TEXT-quokka",
      rung: "own",
      source: "customer",
      payer: "customer",
      fellBack: false,
      hops: 1,
    });
    expect(d.adapters.called()).toEqual(["own"]);
    expect(d.idempotency.state.get(idempotencyScope("team-a", "req-00000001"))).toBe("done");
    expect(d.trace.traces).toHaveLength(1);
    expect(d.trace.traces[0].outcome).toBe("answered");
  });

  it.each(KINDS)("falls through to the next rung after %s", async (kind) => {
    const d = harness({ own: fail(kind), deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep", fellBack: true, hops: 2 });
    expect(d.adapters.called()).toEqual(["own", "deep"]);
    expect(d.trace.traces[0].steps[0]).toMatchObject({ rung: "own", verdict: "failed", reason: kind });
  });

  it("stops the waterfall at a provider rejection", async () => {
    const d = harness({ own: fail("rejected"), deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "provider_rejected", hops: 1 });
    expect(d.adapters.called()).toEqual(["own"]);
  });

  it("treats an adapter that throws as a server error and tries the next rung", async () => {
    const d = harness({
      own: () => {
        throw new Error("boom");
      },
      deep: answer(),
    });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toMatchObject({ rung: "own", verdict: "failed", reason: "server_error" });
  });

  it("treats an answer longer than maxResponseBytes as too_large and settles the tokens it reported", async () => {
    const d = harness({ own: answer("x".repeat(2000), 10, 20), deep: answer() });
    const config = routerConfig({ limits: limitsWith({ maxResponseBytes: 1024 }) });
    const out = await routeModel(d, config, routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toMatchObject({ verdict: "failed", reason: "too_large" });
    expect(d.ledger.settled[0]).toMatchObject({ microUsd: 30 });
    expect(d.ledger.settled[0].key.endsWith(":own")).toBe(true);
  });

  it("treats a non-text answer as a server error", async () => {
    const d = harness({ own: { ok: true, text: 42 as unknown as string, inputTokens: 10, outputTokens: 20 }, deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toMatchObject({ verdict: "failed", reason: "server_error" });
  });

  it("skips a rung with no adapter and refuses as unavailable when no rung has one", async () => {
    const d = harness({ deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toMatchObject({ rung: "own", verdict: "skipped", reason: "no_adapter" });

    const none = harness({});
    const refused = await routeModel(none, routerConfig(), routeRequest({ idempotencyKey: "req-00000002" }));
    expect(refused).toMatchObject({ ok: false, refusal: "unavailable", hops: 0 });
  });
});

describe("routeModel: data class", () => {
  it("never sends governed data past the class policy", async () => {
    const d = harness({ own: fail("server_error"), house: fail("server_error"), deep: answer(), fast: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ dataClass: "governed" }));
    expect(out).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(d.adapters.called()).toEqual(["own", "house"]);
  });

  it("refuses governed data for a task the class policy does not grant, without touching any port", async () => {
    const d = harness({ own: answer(), deep: answer(), fast: answer(), house: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ dataClass: "governed", task: "help.answer" }));
    expect(out).toMatchObject({ ok: false, refusal: "data_class_forbidden" });
    expect(d.adapters.calls).toEqual([]);
    expect(d.ledger.reserved).toEqual([]);
    expect(d.idempotency.state.size).toBe(0);
  });

  it("never calls a team's rung for another team", async () => {
    const d = harness({ own: answer(), deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ teamId: "team-b", idempotencyKey: "req-00000001" }));
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.adapters.called()).toEqual(["deep"]);
    expect(d.trace.traces[0].steps[0]).toMatchObject({ rung: "own", verdict: "skipped", reason: "foreign_rung" });
  });

  it("does not let a rule lift the data class guard", async () => {
    const config = routerConfig({
      rules: [{ id: "force", when: { dataClasses: ["governed"] }, ladder: ["deep", "fast"] }],
    });
    const d = harness({ deep: answer(), fast: answer() });
    const out = await routeModel(d, config, routeRequest({ dataClass: "governed" }));
    expect(out).toMatchObject({ ok: false, refusal: "data_class_forbidden" });
    expect(d.adapters.calls).toEqual([]);
  });
});

describe("routeModel: hops", () => {
  it("stops at maxHops with max_hops", async () => {
    const d = harness({ own: fail("server_error"), deep: fail("server_error"), fast: fail("server_error"), house: fail("server_error") });
    const out = await routeModel(d, routerConfig({ limits: limitsWith({ maxHops: 2 }) }), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "max_hops", hops: 2 });
    expect(d.adapters.called()).toEqual(["own", "deep"]);
  });

  it("applies a rule's maxHops to an artifact ask", async () => {
    const d = harness({ own: fail("server_error"), fast: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ task: "artifact.ask", consent: true, artifactId: "artifact-1", artifactVisibility: "private" }));
    expect(out).toMatchObject({ ok: false, refusal: "max_hops" });
    expect(d.adapters.called()).toEqual(["own"]);
  });

  it("does not count a skipped rung as a hop", async () => {
    const config = configWith({ own: { enabled: false } }, { limits: limitsWith({ maxHops: 2 }) });
    const health = fakeHealth({ "-:deep": { failures: 3, openUntil: 9_999_999_999, cooldownMs: 30000 } });
    const d = harness({ fast: fail("server_error"), house: fail("server_error") }, { health });
    const out = await routeModel(d, config, routeRequest());
    expect(d.adapters.called()).toEqual(["fast", "house"]);
    expect(out).toMatchObject({ ok: false, refusal: "unavailable", hops: 2 });
  });

  it("reports unavailable, not max_hops, when the last usable rung fails at the hop limit", async () => {
    const config = configWith({ deep: { enabled: false }, house: { enabled: false } }, { limits: limitsWith({ maxHops: 2 }) });
    const d = harness({ own: fail("server_error"), fast: fail("server_error") });
    const out = await routeModel(d, config, routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "unavailable", hops: 2 });
  });
});

describe("routeModel: budget", () => {
  it("lets the customer's own rung answer with no plan allowance", async () => {
    const d = harness({ own: answer(), deep: answer() }, { ledger: fakeLedger({ planMicroUsd: 0 }) });
    const first = await routeModel(d, routerConfig(), routeRequest());
    expect(first).toMatchObject({ ok: true, rung: "own" });

    const second = await routeModel(d, configWith({ own: { enabled: false } }), routeRequest({ idempotencyKey: "req-00000002" }));
    expect(second).toMatchObject({ ok: false, refusal: "over_budget" });
    expect(d.adapters.called()).toEqual(["own"]);
  });

  it("skips a plan rung whose worst case exceeds the allowance and uses a cheaper one", async () => {
    const d = harness(
      { deep: answer(), fast: answer() },
      { ledger: fakeLedger({ planMicroUsd: 1500 }), pricer: fakePricer({ fast: { in: 0.1, out: 0.1 } }) },
    );
    const out = await routeModel(d, configWith({ own: { enabled: false } }), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "fast" });
    expect(d.adapters.called()).toEqual(["fast"]);
    expect(d.trace.traces[0].steps[1]).toMatchObject({ rung: "deep", verdict: "skipped", reason: "over_budget" });
  });

  it("settles a success at its actual cost", async () => {
    const d = harness({ deep: answer("ANSWER-TEXT-quokka", 10, 20) });
    const out = await routeModel(d, configWith({ own: { enabled: false } }), routeRequest());
    expect(out).toMatchObject({ ok: true, usage: { planMicroUsd: 30 } });
    expect(d.ledger.settled).toHaveLength(1);
    expect(d.ledger.settled[0].microUsd).toBe(30);
    expect(d.ledger.spent("plan")).toBe(30);
  });

  it("charges a timeout for its input only", async () => {
    const d = harness({ deep: fail("timeout"), fast: answer() });
    const out = await routeModel(d, configWith({ own: { enabled: false } }), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "fast" });
    expect(d.ledger.settled[0].microUsd).toBe(1000);
    expect(d.ledger.settled[1].microUsd).toBe(30);
    expect(out).toMatchObject({ usage: { planMicroUsd: 1030, inputTokens: 1010 } });
  });

  it("settles a server error at zero", async () => {
    const d = harness({ deep: fail("server_error") });
    await routeModel(d, configWith({ own: { enabled: false } }), routeRequest());
    expect(d.ledger.settled[0].microUsd).toBe(0);
  });

  it("splits usage by payer", async () => {
    const d = harness({ own: fail("timeout"), deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, usage: { customerMicroUsd: 1000, planMicroUsd: 30 } });
  });

  it("refuses over_budget with nothing called when the meter fails", async () => {
    const d = harness({ own: answer(), deep: answer() }, { ledger: fakeLedger({ failReserve: true }) });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "over_budget" });
    expect(d.adapters.calls).toEqual([]);
  });

  it("still returns the answer when settling fails", async () => {
    const d = harness({ own: answer() }, { ledger: fakeLedger({ failSettle: true }) });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, text: "ANSWER-TEXT-quokka" });
  });

  it("returns the meter's rate limit with its retry hint", async () => {
    const refuse = { ok: false as const, reason: "rate_limited" as const, scope: "viewer" as const, retryAfterMs: 5000 };
    const refuseRung = { own: refuse, deep: refuse, fast: refuse, house: refuse };
    const d = harness({ own: answer(), deep: answer() }, { ledger: fakeLedger({ refuseRung }) });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "rate_limited", retryAfterMs: 5000 });
    expect(d.adapters.calls).toEqual([]);
  });

  it("sends only the budgets whose tasks match to the ledger", async () => {
    const budgets = [
      { id: "ask-only", scope: "viewer_artifact" as const, window: "hour" as const, maxCalls: 20, tasks: ["artifact.*"] },
      { id: "everything", scope: "team" as const, window: "month" as const, maxMicroUsd: 5000000, tasks: "all" as const },
    ];
    const d = harness({ own: answer() });
    await routeModel(d, routerConfig({ budgets }), routeRequest());
    expect(d.ledger.reserved[0].limits.map((limit) => limit.id)).toEqual(["everything"]);
  });

  it("reserves the customer's rung on the customer and a plan rung on the plan, at worst case", async () => {
    const d = harness({ own: fail("server_error"), deep: answer() });
    await routeModel(d, routerConfig(), routeRequest());
    expect(d.ledger.reserved[0]).toMatchObject({
      payer: "customer",
      microUsd: 2000,
      task: "enhance.enrich",
      teamId: "team-a",
      viewerId: "user-1",
      artifactId: null,
    });
    expect(d.ledger.reserved[1]).toMatchObject({ payer: "plan", microUsd: 2000 });
  });

  it("gives every attempt a distinct reserve key ending in its rung id", async () => {
    const refuse = { ok: false as const, reason: "rate_limited" as const, scope: "viewer" as const };
    const refuseRung = { own: refuse, deep: refuse, fast: refuse, house: refuse };
    const everyRung = { own: answer(), deep: answer(), fast: answer(), house: answer() };
    const d = harness(everyRung, { ledger: fakeLedger({ refuseRung }) });
    const first = await routeModel(d, routerConfig(), routeRequest());
    expect(first).toMatchObject({ ok: false, refusal: "rate_limited" });
    const keysForFirst = d.ledger.reserved.map((input) => input.key);
    const retry = fakeLedger();
    const second = await routeModel({ ...d, ledger: retry }, routerConfig(), routeRequest());
    expect(second).toMatchObject({ ok: true, rung: "own" });
    const keys = [...keysForFirst, ...retry.reserved.map((input) => input.key)];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.map((key) => key.split(":").pop())).toEqual(["own", "deep", "fast", "house", "own"]);
  });
});

describe("routeModel: health", () => {
  it("never calls a rung whose breaker is open", async () => {
    const health = fakeHealth({ "team-a:own": { failures: 3, openUntil: 9_999_999_999, cooldownMs: 30000 } });
    const d = harness({ own: answer(), deep: answer() }, { health });
    await routeModel(d, routerConfig(), routeRequest());
    expect(d.adapters.called()).toEqual(["deep"]);
    expect(d.health.reads).toContain("team-a:own");
  });

  it("opens the breaker after the failure threshold", async () => {
    const d = harness({ own: fail("server_error"), deep: answer() });
    for (const n of [1, 2, 3]) {
      await routeModel(d, routerConfig(), routeRequest({ idempotencyKey: `req-0000000${n}` }));
    }
    expect(d.adapters.called().filter((id) => id === "own")).toHaveLength(3);
    await routeModel(d, routerConfig(), routeRequest({ idempotencyKey: "req-00000004" }));
    expect(d.adapters.called().filter((id) => id === "own")).toHaveLength(3);
  });

  it("opens the breaker at once on a credential failure", async () => {
    const d = harness({ own: fail("credential"), deep: answer() });
    await routeModel(d, routerConfig(), routeRequest());
    await routeModel(d, routerConfig(), routeRequest({ idempotencyKey: "req-00000002" }));
    expect(d.adapters.called().filter((id) => id === "own")).toHaveLength(1);
  });

  it("closes the breaker when a probe succeeds", async () => {
    const health = fakeHealth({ "team-a:own": { failures: 3, openUntil: 999_000, cooldownMs: 30000 } });
    const d = harness({ own: answer() }, { health });
    await routeModel(d, routerConfig(), routeRequest());
    expect(health.states.get("team-a:own")).toEqual({ failures: 0, openUntil: 0, cooldownMs: 0 });
  });

  it("answers even when the health store fails", async () => {
    const health = fakeHealth({}, { failGet: true, failPut: true });
    const d = harness({ own: answer() }, { health });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "own" });
  });
});

describe("routeModel: idempotency", () => {
  it("refuses a duplicate while the key is in flight or done, calling nothing", async () => {
    const inFlight = harness({ own: answer() }, { idempotency: fakeIdempotency({ [idempotencyScope("team-a", "req-00000001")]: "in_flight" }) });
    const first = await routeModel(inFlight, routerConfig(), routeRequest());
    expect(first).toMatchObject({ ok: false, refusal: "duplicate" });
    expect(inFlight.adapters.calls).toEqual([]);
    expect(inFlight.ledger.reserved).toEqual([]);
    expect(inFlight.idempotency.state.get(idempotencyScope("team-a", "req-00000001"))).toBe("in_flight");

    const done = harness({ own: answer() }, { idempotency: fakeIdempotency({ [idempotencyScope("team-a", "req-00000001")]: "done" }) });
    expect(await routeModel(done, routerConfig(), routeRequest())).toMatchObject({ ok: false, refusal: "duplicate" });
  });

  it("frees the key after a refusal and marks it done after a success", async () => {
    const idempotency = fakeIdempotency();
    const failing = harness({ own: answer(), deep: answer() }, { idempotency, ledger: fakeLedger({ failReserve: true }) });
    expect(await routeModel(failing, routerConfig(), routeRequest())).toMatchObject({ refusal: "over_budget" });
    expect(idempotency.state.size).toBe(0);

    const working = harness({ own: answer() }, { idempotency });
    expect(await routeModel(working, routerConfig(), routeRequest())).toMatchObject({ ok: true });
    expect(idempotency.state.get(idempotencyScope("team-a", "req-00000001"))).toBe("done");
    expect(await routeModel(working, routerConfig(), routeRequest())).toMatchObject({ ok: false, refusal: "duplicate" });
  });

  it("scopes keys by team", async () => {
    const d = harness({ own: answer() }, { idempotency: fakeIdempotency({ [idempotencyScope("team-b", "req-00000001")]: "done" }) });
    expect(await routeModel(d, routerConfig(), routeRequest())).toMatchObject({ ok: true, rung: "own" });
  });

  it("refuses as unavailable when the key store fails, calling nothing", async () => {
    const d = harness({ own: answer() }, { idempotency: fakeIdempotency({}, { failBegin: true }) });
    expect(await routeModel(d, routerConfig(), routeRequest())).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(d.adapters.calls).toEqual([]);
  });

  it("does not claim the key for a plan refusal, but writes a trace", async () => {
    const d = harness({ own: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ task: "artifact.ask", consent: false, artifactId: "artifact-1", artifactVisibility: "private" }));
    expect(out).toMatchObject({ ok: false, refusal: "consent_required" });
    expect(d.idempotency.state.size).toBe(0);
    expect(d.trace.traces).toHaveLength(1);
  });
});

describe("routeModel: deadline", () => {
  it("skips a rung too slow for the time left and calls the next with the rest of the deadline", async () => {
    const clock = fakeClock();
    const d = harness(
      {
        own: () => {
          clock.advance(50000);
          return fail("timeout");
        },
        deep: answer(),
        fast: answer(),
      },
      { clock },
    );
    const config = configWith({ deep: { typicalLatencyMs: 20000 } });
    const out = await routeModel(d, config, routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "fast" });
    expect(d.trace.traces[0].steps[1]).toMatchObject({ rung: "deep", verdict: "skipped", reason: "too_slow" });
    expect(d.adapters.calls.find((call) => call.rung.id === "fast")?.timeoutMs).toBe(10000);
  });

  it("refuses deadline_exceeded when the deadline passes during a hop", async () => {
    const clock = fakeClock();
    const d = harness(
      {
        own: () => {
          clock.advance(70000);
          return fail("server_error");
        },
        deep: answer(),
      },
      { clock },
    );
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "deadline_exceeded" });
    expect(d.adapters.called()).toEqual(["own"]);
  });

  it("lets a request lower the deadline but not raise it", async () => {
    const lowered = harness({ own: answer() });
    await routeModel(lowered, routerConfig(), routeRequest({ deadlineMs: 5000 }));
    expect(lowered.adapters.calls[0].timeoutMs).toBe(5000);

    const raised = harness({ own: answer() });
    await routeModel(raised, routerConfig(), routeRequest({ deadlineMs: 999999 }));
    expect(raised.adapters.calls[0].timeoutMs).toBe(30000);

    const longRung = harness({ own: answer() });
    await routeModel(longRung, configWith({ own: { timeoutMs: 90000 } }), routeRequest({ deadlineMs: 999999 }));
    expect(longRung.adapters.calls[0].timeoutMs).toBe(60000);
  });
});

describe("routeModel: trace and outcome", () => {
  it("keeps prompt, answer and system text out of the trace", async () => {
    const d = harness({ own: answer() });
    const request = routeRequest({ call: { system: "SYSTEM-TEXT-okapi", user: "PROMPT-TEXT-zebra" } });
    await routeModel(d, routerConfig(), request);
    const text = JSON.stringify(d.trace.traces[0]);
    expect(text).not.toContain("PROMPT-TEXT-zebra");
    expect(text).not.toContain("ANSWER-TEXT-quokka");
    expect(text).not.toContain("SYSTEM-TEXT-okapi");

    const refused = harness({ own: answer() }, { ledger: fakeLedger({ failReserve: true }) });
    await routeModel(refused, routerConfig(), request);
    expect(JSON.stringify(refused.trace.traces[0])).not.toContain("PROMPT-TEXT-zebra");
  });

  it("lists every rung in order with its verdict and reason", async () => {
    const clock = fakeClock();
    const d = harness(
      {
        own: fail("server_error"),
        fast: fail("server_error"),
        house: () => {
          clock.advance(250);
          return answer();
        },
      },
      { clock },
    );
    await routeModel(d, routerConfig(), routeRequest());
    const [trace] = d.trace.traces;
    expect(trace.steps.map((step) => [step.rung, step.verdict, step.reason])).toEqual([
      ["own", "failed", "server_error"],
      ["deep", "skipped", "no_adapter"],
      ["fast", "failed", "server_error"],
      ["house", "answered", undefined],
    ]);
    expect(trace.inputChars).toBe("PROMPT-TEXT-zebra".length);
    expect(trace.ruleId).toBe("default");
    expect(trace.durationMs).toBe(250);
  });

  it("answers even when the trace write fails", async () => {
    const d = harness({ own: answer() }, { trace: fakeTrace({ fail: true }) });
    expect(await routeModel(d, routerConfig(), routeRequest())).toMatchObject({ ok: true, rung: "own" });
  });

  it("refuses an invalid request with no trace, no port touched and no key claimed", async () => {
    const d = harness({ own: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ idempotencyKey: "short" }));
    expect(out).toMatchObject({ ok: false, refusal: "invalid_request" });
    expect(typeof out.traceId).toBe("string");
    expect(d.trace.traces).toEqual([]);
    expect(d.adapters.calls).toEqual([]);
    expect(d.ledger.reserved).toEqual([]);
    expect(d.idempotency.state.size).toBe(0);
  });

  it("reports the refusal of the rung that got furthest", async () => {
    const refuseRung = { fast: REFUSED_BY_METER };
    const config = configWith(
      { own: { enabled: false }, fast: { capabilities: { ...routerConfig().rungs.own.capabilities, webSearch: true } } },
    );
    const d = harness({ deep: answer(), fast: answer() }, { ledger: fakeLedger({ refuseRung }) });
    const out = await routeModel(d, config, routeRequest({ needs: { ...routeRequest().needs, webSearch: true } }));
    expect(out).toMatchObject({ ok: false, refusal: "over_budget" });
  });

  it("carries the retry hint on unavailable after a rate limit", async () => {
    const d = harness({ own: fail("rate_limited", { retryAfterMs: 7000 }) });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "unavailable", retryAfterMs: 7000 });
  });

  it("passes the system and user text, the needs and the limits to the adapter", async () => {
    const d = harness({ own: answer() });
    const config = configWith({ own: { capabilities: { ...routerConfig().rungs.own.capabilities, webSearch: true } } });
    const request = routeRequest({
      call: { system: "SYSTEM-TEXT-okapi", user: "PROMPT-TEXT-zebra" },
      needs: { ...routeRequest().needs, maxOutputTokens: 500, webSearch: true },
    });
    await routeModel(d, config, request);
    expect(d.adapters.calls[0]).toMatchObject({
      system: "SYSTEM-TEXT-okapi",
      user: "PROMPT-TEXT-zebra",
      maxOutputTokens: 500,
      webSearch: true,
      teamId: "team-a",
      maxResponseBytes: 1048576,
    });
  });
});

describe("routeModel: idempotency scope", () => {
  it("keeps a team id and a key that contains a colon apart from a longer team id", () => {
    expect(idempotencyScope("a", "bbbbbbbb:cccccccc")).not.toBe(idempotencyScope("a:bbbbbbbb", "cccccccc"));
    expect(idempotencyScope(null, "kkkkkkkk")).not.toBe(idempotencyScope("-", "kkkkkkkk"));
  });

  it("does not refuse a request whose scope only collides with another team's done key", async () => {
    const idempotency = fakeIdempotency({ [idempotencyScope("a:bbbbbbbb", "cccccccc")]: "done" });
    const d = harness({ own: answer(), deep: answer() }, { idempotency });
    const out = await routeModel(d, routerConfig(), routeRequest({ teamId: "a", idempotencyKey: "bbbbbbbb:cccccccc" }));
    expect(out).toMatchObject({ ok: true, rung: "deep" });
  });

  it("does not block a request without a team by a done key for the team named '-'", async () => {
    const idempotency = fakeIdempotency({ [idempotencyScope("-", "kkkkkkkk")]: "done" });
    const d = harness({ own: answer(), deep: answer() }, { idempotency });
    const out = await routeModel(d, routerConfig(), routeRequest({ teamId: null, idempotencyKey: "kkkkkkkk" }));
    expect(out).toMatchObject({ ok: true, rung: "deep" });
  });
});

/** The settle keys must equal the reserve keys, each once: every accepted reservation is settled. */
function everyReservationSettledOnce(d: FakeDeps): void {
  const reserved = d.ledger.reserved.map((r) => r.key).sort();
  const settled = d.ledger.settled.map((s) => s.key).sort();
  expect(settled).toEqual(reserved);
}

describe("routeModel: malformed adapter results", () => {
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "text"],
    ["an empty object", {}],
    ["an unknown kind", { ok: false, kind: "exploded" }],
  ])("reads %s as a server error, settles the reservation and moves on", async (_name, value) => {
    const d = harness({ own: [value as unknown as AdapterResult], deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toMatchObject({ rung: "own", verdict: "failed", reason: "server_error" });
    everyReservationSettledOnce(d);
  });

  it("every accepted reservation is settled exactly once", async () => {
    const d = harness({
      own: fail("timeout"),
      deep: fail("server_error"),
      fast: answer("x".repeat(1_048_577)),
      house: answer(),
    });
    const out = await routeModel(d, routerConfig({ limits: limitsWith({ maxHops: 4 }) }), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "house" });
    expect(d.ledger.reserved).toHaveLength(4);
    everyReservationSettledOnce(d);
    expect(new Set(d.ledger.settled.map((s) => s.key)).size).toBe(d.ledger.settled.length);
  });
});

describe("routeModel: priced costs", () => {
  it.each([
    ["NaN", () => Number.NaN],
    ["a negative price", () => -5],
  ])("skips a rung whose price is %s as over budget, without a meter or a call", async (_name, price) => {
    const pricer: Pricer = { microUsd: (rung) => (rung.id === "own" ? price() : 1) };
    const d = harness({ own: answer(), deep: answer() }, { pricer });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toEqual({ rung: "own", verdict: "skipped", reason: "over_budget" });
    expect(d.adapters.called()).not.toContain("own");
    expect(d.ledger.reserved.some((r) => r.key.endsWith(":own"))).toBe(false);
  });

  it("skips a rung whose pricer throws as over budget", async () => {
    const pricer: Pricer = {
      microUsd: (rung) => {
        if (rung.id === "own") throw new Error("no price");
        return 1;
      },
    };
    const d = harness({ own: answer(), deep: answer() }, { pricer });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    expect(d.trace.traces[0].steps[0]).toEqual({ rung: "own", verdict: "skipped", reason: "over_budget" });
    expect(d.ledger.reserved.some((r) => r.key.endsWith(":own"))).toBe(false);
  });

  it("settles at the reserved amount when the price is NaN only at settle time", async () => {
    const priced = new Set<string>();
    const pricer: Pricer = {
      microUsd: (rung) => {
        if (priced.has(rung.id)) return Number.NaN;
        priced.add(rung.id);
        return 2000;
      },
    };
    const d = harness({ own: answer() }, { pricer });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "own" });
    expect(d.ledger.settled).toEqual([{ key: d.ledger.reserved[0].key, microUsd: 2000 }]);
    expect(d.trace.traces[0].steps[0].microUsd).toBe(2000);
  });

  it.each([1e300, -4, Number.NaN, Number.POSITIVE_INFINITY])("keeps adapter token count %s finite and non-negative", async (tokens) => {
    const d = harness({ own: answer("ok", tokens, tokens) });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out.usage.inputTokens).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(out.usage.inputTokens)).toBe(true);
    expect(Number.isFinite(out.usage.outputTokens)).toBe(true);
    expect(out.usage.outputTokens).toBeGreaterThanOrEqual(0);
    expect(d.ledger.settled.every((s) => Number.isFinite(s.microUsd) && s.microUsd >= 0)).toBe(true);
  });

  it.each([Number.NaN, -1])("drops a retry hint of %s from a rate-limited refusal", async (retryAfterMs) => {
    const d = harness({ own: fail("rate_limited", { retryAfterMs }) }, {});
    const out = await routeModel(d, routerConfig({ rules: [{ id: "only", when: {}, ladder: ["own"] }] }), routeRequest());
    expect(out.ok).toBe(false);
    expect("retryAfterMs" in out).toBe(false);
  });

  it("caps a retry hint at a day", async () => {
    const d = harness({ own: fail("rate_limited", { retryAfterMs: 1e12 }) });
    const out = await routeModel(d, routerConfig({ rules: [{ id: "only", when: {}, ladder: ["own"] }] }), routeRequest());
    expect(out).toMatchObject({ ok: false, retryAfterMs: 86_400_000 });
  });

  it("returns usage that the caller cannot change in the trace", async () => {
    const d = harness({ own: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest());
    out.usage.inputTokens = 999;
    expect(d.trace.traces[0].usage.inputTokens).toBe(10);
  });
});

describe("routeModel: time left at the call", () => {
  it("gives the adapter no more time than is left after the meter answers", async () => {
    const clock = fakeClock();
    const d = harness({ own: answer() }, { ledger: slowLedger(clock, 59_000), clock });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "own" });
    expect(d.adapters.calls[0].timeoutMs).toBeLessThanOrEqual(1_000);
    expectPositiveTimeouts(d);
  });

  it("refuses deadline_exceeded and releases the reservation when the deadline passes at the meter", async () => {
    const clock = fakeClock();
    const d = harness({ own: answer(), deep: answer() }, { ledger: slowLedger(clock, 61_000), clock });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "deadline_exceeded", hops: 0 });
    expect(d.adapters.calls).toEqual([]);
    expectPositiveTimeouts(d);
    expect(d.ledger.settled).toEqual([{ key: d.ledger.reserved[0].key, microUsd: 0 }]);
    expect(d.trace.traces[0].steps[0]).toEqual({ rung: "own", verdict: "skipped" });
  });
});

describe("routeModel: unexpected throws and claim failures", () => {
  it("settles every open reservation and frees the key when the run throws", async () => {
    const clock = fakeClock();
    let armed = false;
    const failingClock: FakeClock = {
      now: () => {
        if (armed) throw new Error("clock down");
        return clock.now();
      },
      advance: (ms) => clock.advance(ms),
    };
    const d = harness(
      {
        own: () => {
          armed = true;
          return fail("server_error");
        },
        deep: answer(),
      },
      { clock: failingClock },
    );
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(d.ledger.reserved).toHaveLength(1);
    everyReservationSettledOnce(d);
    expect(d.idempotency.state.has(idempotencyScope("team-a", "req-00000001"))).toBe(false);
  });

  it("lists every rung in the trace of a duplicate, calling nothing", async () => {
    const idempotency = fakeIdempotency({ [idempotencyScope("team-a", "req-00000001")]: "in_flight" });
    const d = harness({ own: answer() }, { idempotency });
    expect(await routeModel(d, routerConfig(), routeRequest())).toMatchObject({ ok: false, refusal: "duplicate" });
    expect(d.trace.traces[0].steps.map((step) => step.rung)).toEqual(["own", "deep", "fast", "house"]);
    expect(d.adapters.calls).toEqual([]);
  });

  it("lists every rung in the trace when the key store fails", async () => {
    const d = harness({ own: answer() }, { idempotency: fakeIdempotency({}, { failBegin: true }) });
    expect(await routeModel(d, routerConfig(), routeRequest())).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(d.trace.traces[0].steps.map((step) => step.rung)).toEqual(["own", "deep", "fast", "house"]);
    expect(d.adapters.calls).toEqual([]);
  });
});

describe("routeModel: cost bounds", () => {
  it("caps each priced cost so that the totals stay finite", async () => {
    const d = harness({ own: fail("timeout"), deep: answer() }, { pricer: { microUsd: () => 1e308 } });
    const out = await routeModel(d, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: true, rung: "deep" });
    const total = out.usage.planMicroUsd + out.usage.customerMicroUsd;
    expect(Number.isFinite(total)).toBe(true);
    expect(total).toBeLessThanOrEqual(2e15);
    expect(d.ledger.settled.every((s) => s.microUsd <= 1e15)).toBe(true);
  });
});

describe("routeModel: a throw after a rung was called", () => {
  it("lists the called rung as failed, and every other rung, in the trace", async () => {
    let armed = false;
    let thrown = false;
    const deps = fakeDeps({ adapters: fakeAdapters({ own: () => { armed = true; return answer(); }, deep: answer() }) });
    const now = deps.now;
    const flaky = {
      ...deps,
      now: () => {
        if (armed && !thrown) {
          thrown = true;
          throw new Error("clock");
        }
        return now();
      },
    };
    const out = await routeModel(flaky, routerConfig(), routeRequest());
    expect(out).toMatchObject({ ok: false, refusal: "unavailable" });
    expect(deps.adapters.called()).toEqual(["own"]);
    const steps = deps.trace.traces[0].steps;
    expect(steps.map((step) => step.rung)).toEqual(["own", "deep", "fast", "house"]);
    expect(steps[0]).toEqual({ rung: "own", verdict: "failed", reason: "server_error" });
    expect(deps.ledger.settled.map((entry) => entry.key)).toEqual(deps.ledger.reserved.map((entry) => entry.key));
  });
});

describe("routeModel: fixed rules", () => {
  it("refuses a public artifact before any call, reservation or key claim", async () => {
    const d = harness({ own: answer(), deep: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ task: "artifact.complete", artifactId: "artifact-1", artifactVisibility: "public" }));
    expect(out).toMatchObject({ ok: false, refusal: "public_artifact", hops: 0 });
    expect(d.adapters.calls).toEqual([]);
    expect(d.ledger.reserved).toEqual([]);
    expect(d.idempotency.state.size).toBe(0);
    expect(d.trace.traces).toHaveLength(1);
    expect(d.trace.traces[0]).toMatchObject({ outcome: "public_artifact", artifactVisibility: "public" });
  });

  it("refuses governed content read-only before any call, reservation or key claim", async () => {
    const d = harness({ own: answer(), house: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ dataClass: "governed", sourcePermission: "read" }));
    expect(out).toMatchObject({ ok: false, refusal: "edit_permission_required" });
    expect(d.adapters.calls).toEqual([]);
    expect(d.ledger.reserved).toEqual([]);
    expect(d.idempotency.state.size).toBe(0);
    expect(d.trace.traces[0]).toMatchObject({ sourcePermission: "read" });
  });

  it("answers governed content for an editor from the rung the policy grants", async () => {
    const d = harness({ own: answer() });
    const out = await routeModel(d, routerConfig(), routeRequest({ dataClass: "governed", sourcePermission: "edit" }));
    expect(out).toMatchObject({ ok: true, rung: "own" });
  });
});
