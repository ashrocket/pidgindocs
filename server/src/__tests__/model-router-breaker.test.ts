import { describe, expect, it } from "vitest";
import {
  CLOSED_BREAKER,
  breakerAfter,
  breakerGate,
  healthKey,
} from "../core/ai/router/breaker";
import type { BreakerPolicy, BreakerState, EffectiveRung, FailKind } from "../core/ai/router/types";

const policy: BreakerPolicy = {
  failureThreshold: 3,
  cooldownMs: 30_000,
  maxCooldownMs: 600_000,
  credentialCooldownMs: 900_000,
};

function rungOf(source: "workers_ai" | "customer", id: string, ownerTeamId: string | null): EffectiveRung {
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
    dataClasses: ["team"],
    typicalLatencyMs: 1000,
    timeoutMs: 10000,
    ownerTeamId,
    ...(source === "customer"
      ? {
          customer: {
            adapter: "openai_compatible" as const,
            endpoint: "https://api.example.com/v1",
            model: "example-model",
            secretRef: "secret-ref-1",
          },
        }
      : {}),
  };
}

describe("breakerGate", () => {
  it("treats a missing state as closed", () => {
    expect(breakerGate(null, 1000)).toBe("closed");
  });

  it("treats CLOSED_BREAKER as closed", () => {
    expect(breakerGate(CLOSED_BREAKER, 1000)).toBe("closed");
  });

  it("is open before openUntil", () => {
    expect(breakerGate({ failures: 3, openUntil: 5000, cooldownMs: 30_000 }, 4999)).toBe("open");
  });

  it("allows a probe at openUntil", () => {
    expect(breakerGate({ failures: 3, openUntil: 5000, cooldownMs: 30_000 }, 5000)).toBe("probe");
  });

  it("keeps allowing a probe after openUntil", () => {
    expect(breakerGate({ failures: 3, openUntil: 5000, cooldownMs: 30_000 }, 9999)).toBe("probe");
  });
});

describe("breakerAfter", () => {
  it("stays closed until the failure threshold is reached", () => {
    const first = breakerAfter(null, "timeout", 1000, policy);
    const second = breakerAfter(first, "timeout", 1100, policy);
    expect(second).toEqual({ failures: 2, openUntil: 0, cooldownMs: 0 });
  });

  it("opens for the cooldown on the third failure", () => {
    const first = breakerAfter(null, "timeout", 1000, policy);
    const second = breakerAfter(first, "timeout", 1100, policy);
    const third = breakerAfter(second, "timeout", 1200, policy);
    expect(third).toEqual({ failures: 3, openUntil: 1200 + 30_000, cooldownMs: 30_000 });
  });

  it.each<FailKind>(["timeout", "server_error", "unavailable", "too_large"])(
    "counts %s as a failure",
    (kind) => {
      const next = breakerAfter(null, kind, 1000, policy);
      expect(next).toEqual({ failures: 1, openUntil: 0, cooldownMs: 0 });
    },
  );

  it("resets to closed on success after two failures", () => {
    const two: BreakerState = { failures: 2, openUntil: 0, cooldownMs: 0 };
    expect(breakerAfter(two, "success", 1000, policy)).toEqual({ failures: 0, openUntil: 0, cooldownMs: 0 });
  });

  it("closes the breaker on a successful probe", () => {
    const open: BreakerState = { failures: 3, openUntil: 30_000, cooldownMs: 30_000 };
    expect(breakerAfter(open, "success", 30_000, policy)).toEqual({ failures: 0, openUntil: 0, cooldownMs: 0 });
  });

  it("doubles the cooldown when a probe fails", () => {
    const open: BreakerState = { failures: 3, openUntil: 30_000, cooldownMs: 30_000 };
    const next = breakerAfter(open, "timeout", 31_000, policy);
    expect(next.cooldownMs).toBe(60_000);
    expect(next.openUntil).toBe(31_000 + 60_000);
  });

  it("caps the doubled cooldown at maxCooldownMs", () => {
    let state: BreakerState = { failures: 3, openUntil: 30_000, cooldownMs: 30_000 };
    for (let i = 0; i < 10; i++) {
      state = breakerAfter(state, "server_error", state.openUntil, policy);
      expect(state.cooldownMs).toBeLessThanOrEqual(600_000);
    }
    expect(state.cooldownMs).toBe(600_000);
  });

  it("keeps openUntil and cooldownMs for a failure reported while open", () => {
    const open: BreakerState = { failures: 3, openUntil: 35_000, cooldownMs: 30_000 };
    expect(breakerAfter(open, "timeout", 10_000, policy)).toEqual({
      failures: 4,
      openUntil: 35_000,
      cooldownMs: 30_000,
    });
  });

  it("opens at once on a credential failure from null", () => {
    expect(breakerAfter(null, "credential", 1000, policy)).toEqual({
      failures: 1,
      openUntil: 1000 + 900_000,
      cooldownMs: 900_000,
    });
  });

  it("opens at once on rate_limited with a retry hint of 5000", () => {
    expect(breakerAfter(null, "rate_limited", 1000, policy, 5000)).toEqual({
      failures: 1,
      openUntil: 1000 + 5000,
      cooldownMs: 5000,
    });
  });

  it("uses the policy cooldown on rate_limited without a hint", () => {
    expect(breakerAfter(null, "rate_limited", 1000, policy).openUntil).toBe(1000 + 30_000);
  });

  it("floors a rate_limited hint at 1000 ms", () => {
    expect(breakerAfter(null, "rate_limited", 1000, policy, 10).openUntil).toBe(1000 + 1000);
  });

  it("caps a rate_limited hint at maxCooldownMs", () => {
    expect(breakerAfter(null, "rate_limited", 1000, policy, 9_999_999).openUntil).toBe(1000 + 600_000);
  });

  it("treats a NaN, zero or negative rate_limited hint as absent", () => {
    for (const hint of [Number.NaN, 0, -5]) {
      expect(breakerAfter(null, "rate_limited", 1000, policy, hint).openUntil).toBe(1000 + 30_000);
    }
  });

  it("leaves a closed state closed on rejected", () => {
    const closed: BreakerState = { failures: 1, openUntil: 0, cooldownMs: 0 };
    const next = breakerAfter(closed, "rejected", 1000, policy);
    expect(next).toEqual(closed);
    expect(next).not.toBe(closed);
  });

  it("leaves an open state exactly as it was on rejected", () => {
    const open: BreakerState = { failures: 3, openUntil: 35_000, cooldownMs: 30_000 };
    const next = breakerAfter(open, "rejected", 10_000, policy);
    expect(next).toEqual(open);
    expect(next).not.toBe(open);
  });

  it("never mutates a frozen input and leaves CLOSED_BREAKER unchanged", () => {
    const frozen = Object.freeze({ failures: 2, openUntil: 30_000, cooldownMs: 30_000 });
    const kinds: Array<"success" | FailKind> = [
      "success", "rejected", "credential", "rate_limited", "timeout",
      "server_error", "unavailable", "too_large",
    ];
    for (const kind of kinds) {
      expect(() => breakerAfter(frozen, kind, 31_000, policy, 5000)).not.toThrow();
      expect(() => breakerAfter(CLOSED_BREAKER, kind, 1000, policy)).not.toThrow();
    }
    expect(CLOSED_BREAKER).toEqual({ failures: 0, openUntil: 0, cooldownMs: 0 });
  });
});

describe("healthKey", () => {
  it("uses a dash for a platform rung with no owner team", () => {
    expect(healthKey(rungOf("workers_ai", "fast", null))).toBe("-:fast");
  });

  it("includes the owner team for a customer rung", () => {
    expect(healthKey(rungOf("customer", "own-key", "team-a"))).toBe("team-a:own-key");
  });
});

describe("breakerAfter, found in review", () => {
  it("never opens for longer than maxCooldownMs, even when cooldownMs is set above it", () => {
    const odd = { failureThreshold: 1, cooldownMs: 900_000, maxCooldownMs: 600_000, credentialCooldownMs: 900_000 };
    expect(breakerAfter(null, "timeout", 1_000, odd)).toEqual({ failures: 1, openUntil: 601_000, cooldownMs: 600_000 });
  });
});

describe("breakerAfter with an unknown result", () => {
  it("treats an unknown result as a server error", () => {
    expect(breakerAfter(null, "weird" as unknown as FailKind, 1000, policy)).toEqual(breakerAfter(null, "server_error", 1000, policy));
  });
});
