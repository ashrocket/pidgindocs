import { describe, expect, it } from "vitest";
import { routeModel } from "../core/ai/router/waterfall";
import { fakeAdapters, fakeDeps } from "../core/ai/router/testing";
import type { AdapterScript, FakeDeps } from "../core/ai/router/testing";
import { DECISION_SYSTEM_PROMPT } from "../core/ai/router/decision";
import type { CallerKind, DataClass, DecisionEffect, EffectiveConfig, RouteRequest } from "../core/ai/router/types";
import { answer, routeRequest, routerConfig } from "./model-router-fixtures";

const ALL_RUNGS = ["own", "deep", "fast", "house"];
const HIGH_SENSITIVITY = '{"sensitivity":"high","difficulty":"hard","injection":false}';
const CALLERS: CallerKind[] = ["user", "agent", "system", "anonymous"];
const CLASSES: DataClass[] = ["public", "team", "governed"];

/** Answers from every rung, including the decision rung, so that any call is visible. */
function harness(): FakeDeps {
  const script: Record<string, AdapterScript> = Object.fromEntries(ALL_RUNGS.map((id) => [id, answer()]));
  return fakeDeps({ adapters: fakeAdapters(script) });
}

/** Like harness, but the decision rung answers with high-sensitivity labels to the classifier prompt. */
function classifyingHarness(): FakeDeps {
  const script: Record<string, AdapterScript> = Object.fromEntries(ALL_RUNGS.map((id) => [id, answer()]));
  script.fast = (call) => (call.system === DECISION_SYSTEM_PROMPT ? answer(HIGH_SENSITIVITY) : answer());
  return fakeDeps({ adapters: fakeAdapters(script) });
}

/** A configuration that allows every caller, class and rung, with a decision model on. */
function permissive(effects: DecisionEffect[] = []): EffectiveConfig {
  return routerConfig({
    callers: { user: "all", agent: "all", system: "all", anonymous: "all" },
    classPolicy: {
      public: { rungs: "all", tasks: "all" },
      team: { rungs: "all", tasks: "all" },
      governed: { rungs: "all", tasks: "all" },
    },
    rules: [{ id: "everything", when: {}, ladder: ALL_RUNGS }],
    consentTasks: [],
    decision: { enabled: true, rung: "fast", tasks: "all", onUnavailable: "skip", maxInputChars: 100000, effects },
  });
}

/** A request with the given keys removed, for testing a missing field. */
function without(request: RouteRequest, ...keys: (keyof RouteRequest)[]): RouteRequest {
  const copy: Record<string, unknown> = { ...request };
  for (const key of keys) delete copy[key];
  return copy as unknown as RouteRequest;
}

describe("fixed rules at the waterfall: public artifacts", () => {
  for (const dataClass of CLASSES) {
    for (const caller of CALLERS) {
      it(`refuses a ${dataClass} request from a public artifact's ${caller} caller without calling anything`, async () => {
        const d = harness();
        const viewerId = caller === "anonymous" ? null : "user-1";
        const request = routeRequest({
          dataClass,
          caller,
          viewerId,
          consent: true,
          artifactId: "artifact-1",
          artifactVisibility: "public",
          sourcePermission: caller === "anonymous" ? "read" : "edit",
        });
        const out = await routeModel(d, permissive(), request);
        expect(out).toMatchObject({ ok: false, refusal: "public_artifact", hops: 0 });
        expect(d.adapters.calls).toEqual([]);
        expect(d.ledger.reserved).toEqual([]);
        expect(d.idempotency.state.size).toBe(0);
        expect(d.trace.traces).toHaveLength(1);
        expect(d.trace.traces[0]).toMatchObject({ outcome: "public_artifact", steps: [], ruleId: null });
      });
    }
  }
});

describe("fixed rules at the waterfall: governed content and edit permission", () => {
  for (const caller of ["user", "agent", "system"] as const) {
    it(`refuses governed content a ${caller} can only read, with no classifier call`, async () => {
      const d = harness();
      const out = await routeModel(d, permissive(), routeRequest({ dataClass: "governed", caller, sourcePermission: "read" }));
      expect(out).toMatchObject({ ok: false, refusal: "edit_permission_required", hops: 0 });
      expect(d.adapters.calls).toEqual([]);
      expect(d.ledger.reserved).toEqual([]);
      expect(d.idempotency.state.size).toBe(0);
      expect(d.trace.traces).toHaveLength(1);
      expect(d.trace.traces[0]).toMatchObject({ outcome: "edit_permission_required", steps: [] });
    });

    it(`answers governed content a ${caller} can edit`, async () => {
      const d = harness();
      const out = await routeModel(d, permissive(), routeRequest({ dataClass: "governed", caller, sourcePermission: "edit" }));
      expect(out).toMatchObject({ ok: true });
    });
  }

  it("answers team and public content a caller can only read", async () => {
    for (const dataClass of ["team", "public"] as const) {
      const out = await routeModel(harness(), permissive(), routeRequest({ dataClass, sourcePermission: "read" }));
      expect(out).toMatchObject({ ok: true });
    }
  });
});

describe("fixed rules at the waterfall: missing or wrong fields", () => {
  it("answers invalid_request with no call and no trace when artifactVisibility is missing or wrong", async () => {
    const withArtifact = routeRequest({ artifactId: "artifact-1", artifactVisibility: "private" });
    const wrong = { ...withArtifact, artifactVisibility: "shared" } as unknown as RouteRequest;
    for (const request of [without(withArtifact, "artifactVisibility"), wrong]) {
      const d = harness();
      const out = await routeModel(d, permissive(), request);
      expect(out).toMatchObject({ ok: false, refusal: "invalid_request" });
      expect(d.adapters.calls).toEqual([]);
      expect(d.idempotency.state.size).toBe(0);
      expect(d.trace.traces).toEqual([]);
    }
  });

  it("answers invalid_request with no call and no trace when sourcePermission is missing or wrong", async () => {
    const wrong = { ...routeRequest(), sourcePermission: "admin" } as unknown as RouteRequest;
    for (const request of [without(routeRequest(), "sourcePermission"), wrong]) {
      const d = harness();
      const out = await routeModel(d, permissive(), request);
      expect(out).toMatchObject({ ok: false, refusal: "invalid_request" });
      expect(d.adapters.calls).toEqual([]);
      expect(d.idempotency.state.size).toBe(0);
      expect(d.trace.traces).toEqual([]);
    }
  });
});

describe("fixed rules at the waterfall: a raise to governed", () => {
  const raise: DecisionEffect[] = [{ id: "sensitive", when: { sensitivity: "high" }, raiseTo: "governed" }];

  it("refuses a team request the caller can only read, after the classifier raises it", async () => {
    const d = classifyingHarness();
    const out = await routeModel(d, permissive(raise), routeRequest({ dataClass: "team", sourcePermission: "read" }));
    expect(out).toMatchObject({ ok: false, refusal: "edit_permission_required" });
    expect(d.adapters.calls).toHaveLength(1);
    expect(d.adapters.calls[0].system).toBe(DECISION_SYSTEM_PROMPT);
    expect(d.adapters.called()).toEqual(["fast"]);
    expect(d.trace.traces[0]).toMatchObject({ effectiveDataClass: "governed", outcome: "edit_permission_required" });
    expect(d.idempotency.state.size).toBe(0);
  });

  it("answers the same team request when the caller can edit, through a rung granted for governed data", async () => {
    const d = classifyingHarness();
    const out = await routeModel(d, permissive(raise), routeRequest({ dataClass: "team", sourcePermission: "edit" }));
    expect(out).toMatchObject({ ok: true, rung: "own" });
    expect(d.adapters.calls[0].system).toBe(DECISION_SYSTEM_PROMPT);
    expect(d.trace.traces[0]).toMatchObject({ effectiveDataClass: "governed", outcome: "answered" });
  });
});
