import type { BreakerPolicy, BreakerState, EffectiveRung, FailKind } from "./types";

/** The state of a rung that has never failed. */
export const CLOSED_BREAKER: Readonly<BreakerState> = Object.freeze({ failures: 0, openUntil: 0, cooldownMs: 0 });

export type BreakerGate = "closed" | "open" | "probe";

/** Whether a rung may be called now: `closed` yes, `open` no, `probe` yes as a test after a cooldown. */
export function breakerGate(state: BreakerState | null, now: number): BreakerGate {
  if (state === null || state.openUntil === 0) return "closed";
  if (now < state.openUntil) return "open";
  return "probe";
}

/** The state after a call. `result` is "success" or how the call failed. */
export function breakerAfter(
  state: BreakerState | null,
  result: "success" | FailKind,
  now: number,
  policy: BreakerPolicy,
  retryAfterMs?: number,
): BreakerState {
  const prev: BreakerState = state ?? CLOSED_BREAKER;
  switch (result) {
    case "success":
      return { failures: 0, openUntil: 0, cooldownMs: 0 };
    case "rejected":
      return { failures: prev.failures, openUntil: prev.openUntil, cooldownMs: prev.cooldownMs };
    case "credential":
      return {
        failures: prev.failures + 1,
        openUntil: now + policy.credentialCooldownMs,
        cooldownMs: policy.credentialCooldownMs,
      };
    case "rate_limited": {
      // A missing or nonsensical Retry-After falls back to the policy's cooldown.
      const hint = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : undefined;
      const cooldown = Math.min(Math.max(hint ?? policy.cooldownMs, 1000), policy.maxCooldownMs);
      return { failures: prev.failures + 1, openUntil: now + cooldown, cooldownMs: cooldown };
    }
    default:
      return afterFailure(prev, now, policy);
  }
}

/** The state after a failure that counts toward opening the breaker. */
function afterFailure(prev: BreakerState, now: number, policy: BreakerPolicy): BreakerState {
  const failures = prev.failures + 1;
  const gate = breakerGate(prev, now);
  if (gate === "probe") {
    const cooldown = Math.min(Math.max(prev.cooldownMs, policy.cooldownMs) * 2, policy.maxCooldownMs);
    return { failures, openUntil: now + cooldown, cooldownMs: cooldown };
  }
  if (gate === "open") {
    return { failures, openUntil: prev.openUntil, cooldownMs: prev.cooldownMs };
  }
  if (failures >= policy.failureThreshold) {
    const cooldown = Math.min(policy.cooldownMs, policy.maxCooldownMs);
    return { failures, openUntil: now + cooldown, cooldownMs: cooldown };
  }
  return { failures, openUntil: 0, cooldownMs: 0 };
}

/** The key a rung's state is stored under. A customer rung's key carries its team, so one team's failures never close another's rung. */
export function healthKey(rung: EffectiveRung): string {
  return `${rung.ownerTeamId ?? "-"}:${rung.id}`;
}
