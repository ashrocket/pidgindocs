/**
 * In-memory fakes of the model router's ports, for tests. The Worker does not use this file.
 * Nothing here calls a model or stores data outside memory, and each fake records what it was asked.
 */
import type {
  AdapterCall, AdapterResult, BreakerState, BudgetLedger, EffectiveRung, HealthStore,
  IdempotencyBegin, IdempotencyStore, ModelAdapter, Pricer, ReserveInput, ReserveResult,
  RouteTrace, RouterDeps, TraceSink,
} from "./types";

/** What a fake adapter answers: one result, a queue of results used in turn (the last one repeats), or a function of the call. */
export type AdapterScript = AdapterResult | AdapterResult[] | ((call: AdapterCall) => AdapterResult | Promise<AdapterResult>);

export interface FakeAdapters {
  adapter(rung: EffectiveRung): ModelAdapter | null;
  /** Every call any fake adapter received, in order, as given (the full AdapterCall). */
  calls: AdapterCall[];
  /** The ids of the rungs called, in order. */
  called(): string[];
}

export interface FakeLedger extends BudgetLedger {
  /** Every reserve input, in order, including refused ones. */
  reserved: ReserveInput[];
  /** Every settle call, in order. */
  settled: Array<{ key: string; microUsd: number }>;
  /** Micro-dollars of plan allowance left. */
  planLeft(): number;
  /** Total settled micro-dollars for a payer. */
  spent(payer: "plan" | "customer"): number;
}

export interface FakeLedgerOptions {
  /** The plan allowance in micro-dollars. Default Infinity. */
  planMicroUsd?: number;
  /** Forced results keyed by reserve key: a matching reserve returns this instead of the normal check. */
  refuse?: Record<string, ReserveResult>;
  /** Forced results for every reserve whose key ends with ":" + rung id. Checked after `refuse`. */
  refuseRung?: Record<string, ReserveResult>;
  /** When true, `reserve` rejects (throws) to imitate an unavailable meter. */
  failReserve?: boolean;
  /** When true, `settle` rejects. */
  failSettle?: boolean;
}

export interface FakeHealth extends HealthStore {
  states: Map<string, BreakerState>;
  /** Every key read, in order. */
  reads: string[];
}

export interface FakeIdempotency extends IdempotencyStore {
  state: Map<string, "in_flight" | "done">;
}

export interface FakeTrace extends TraceSink {
  traces: RouteTrace[];
}

export interface FakeClock {
  now(): number;
  advance(ms: number): void;
}

export interface FakeDeps extends RouterDeps {
  adapters: FakeAdapters;
  ledger: FakeLedger;
  health: FakeHealth;
  idempotency: FakeIdempotency;
  trace: FakeTrace;
  clock: FakeClock;
}

const has = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

/** Adapters keyed by rung id. A rung with no script has no adapter (returns null). A script that throws makes `complete` reject. */
export function fakeAdapters(scripts: Record<string, AdapterScript>): FakeAdapters {
  const calls: AdapterCall[] = [];
  const cursor = new Map<string, number>();

  const answer = (rungId: string, script: AdapterScript, call: AdapterCall): AdapterResult | Promise<AdapterResult> => {
    if (typeof script === "function") return script(call);
    if (!Array.isArray(script)) return script;
    if (script.length === 0) throw new Error(`no results scripted for rung ${rungId}`);
    const index = cursor.get(rungId) ?? 0;
    cursor.set(rungId, index + 1);
    return script[Math.min(index, script.length - 1)];
  };

  return {
    calls,
    called: () => calls.map((call) => call.rung.id),
    adapter(rung: EffectiveRung): ModelAdapter | null {
      if (!has(scripts, rung.id)) return null;
      const script = scripts[rung.id];
      return {
        async complete(call: AdapterCall): Promise<AdapterResult> {
          calls.push(call);
          return answer(rung.id, script, call);
        },
      };
    },
  };
}

/** A budget ledger held in memory. It enforces the plan allowance and records every reserve and settle. */
export function fakeLedger(options: FakeLedgerOptions = {}): FakeLedger {
  const planMicroUsd = options.planMicroUsd ?? Infinity;
  const holds = new Map<string, { payer: ReserveInput["payer"]; microUsd: number }>();
  const settledKeys = new Set<string>();
  const totals: Record<ReserveInput["payer"], number> = { plan: 0, customer: 0 };
  const reserved: ReserveInput[] = [];
  const settled: Array<{ key: string; microUsd: number }> = [];

  const planLeft = (): number => {
    let held = 0;
    for (const hold of holds.values()) {
      if (hold.payer === "plan") held += hold.microUsd;
    }
    return planMicroUsd - held - totals.plan;
  };

  const forcedFor = (key: string): ReserveResult | undefined => {
    if (options.refuse && has(options.refuse, key)) return options.refuse[key];
    const rungs = options.refuseRung ?? {};
    for (const rungId of Object.keys(rungs)) {
      if (key.endsWith(":" + rungId)) return rungs[rungId];
    }
    return undefined;
  };

  return {
    reserved,
    settled,
    planLeft,
    spent: (payer) => totals[payer],
    async reserve(input: ReserveInput): Promise<ReserveResult> {
      reserved.push(input);
      if (options.failReserve) throw new Error("meter unavailable");
      const forced = forcedFor(input.key);
      if (forced !== undefined) return forced;
      if (holds.has(input.key) || settledKeys.has(input.key)) return { ok: true };
      if (input.payer === "plan" && (input.microUsd > planLeft() || planLeft() <= 0)) {
        return { ok: false, reason: "over_budget", scope: "plan" };
      }
      holds.set(input.key, { payer: input.payer, microUsd: input.microUsd });
      return { ok: true };
    },
    async settle(key: string, microUsd: number): Promise<void> {
      settled.push({ key, microUsd });
      if (options.failSettle) throw new Error("settle unavailable");
      const hold = holds.get(key);
      if (hold === undefined) return;
      holds.delete(key);
      settledKeys.add(key);
      totals[hold.payer] += microUsd;
    },
  };
}

/** Breaker states held in memory, seeded by `initial`. A read or write can be made to fail. */
export function fakeHealth(
  initial: Record<string, BreakerState> = {},
  options: { failGet?: boolean; failPut?: boolean } = {},
): FakeHealth {
  const states = new Map<string, BreakerState>(Object.entries(initial));
  const reads: string[] = [];
  return {
    states,
    reads,
    async get(key: string): Promise<BreakerState | null> {
      reads.push(key);
      if (options.failGet) throw new Error("health unavailable");
      return states.get(key) ?? null;
    },
    async put(key: string, state: BreakerState): Promise<void> {
      if (options.failPut) throw new Error("health unavailable");
      states.set(key, state);
    },
  };
}

/** An idempotency store held in memory. `begin` claims a key, and `finish` marks it done or frees it. */
export function fakeIdempotency(
  initial: Record<string, "in_flight" | "done"> = {},
  options: { failBegin?: boolean } = {},
): FakeIdempotency {
  const state = new Map<string, "in_flight" | "done">(Object.entries(initial));
  return {
    state,
    async begin(key: string): Promise<IdempotencyBegin> {
      if (options.failBegin) throw new Error("idempotency unavailable");
      const held = state.get(key);
      if (held !== undefined) return held;
      state.set(key, "in_flight");
      return "started";
    },
    async finish(key: string, result: "done" | "failed"): Promise<void> {
      if (result === "done") state.set(key, "done");
      else state.delete(key);
    },
  };
}

/** A trace sink that keeps every trace in memory. With `fail`, a write rejects. */
export function fakeTrace(options: { fail?: boolean } = {}): FakeTrace {
  const traces: RouteTrace[] = [];
  return {
    traces,
    async write(trace: RouteTrace): Promise<void> {
      if (options.fail) throw new Error("trace unavailable");
      traces.push(trace);
    },
  };
}

/** Prices in micro-dollars per token, by rung id. A rung with no entry costs 1 per input token and 1 per output token. */
export function fakePricer(prices: Record<string, { in: number; out: number }> = {}): Pricer {
  return {
    microUsd(rung: EffectiveRung, inputTokens: number, outputTokens: number): number {
      const p = has(prices, rung.id) ? prices[rung.id] : { in: 1, out: 1 };
      return inputTokens * p.in + outputTokens * p.out;
    },
  };
}

/** A clock that moves only when told to, so that tests are deterministic. */
export function fakeClock(start = 1_000_000): FakeClock {
  let current = start;
  return {
    now: () => current,
    advance(ms: number): void {
      current += ms;
    },
  };
}

/** A full set of fakes. Anything not given is created with defaults. Trace ids are "trace-1", "trace-2", and so on. */
export function fakeDeps(parts: {
  adapters?: FakeAdapters;
  ledger?: FakeLedger;
  health?: FakeHealth;
  idempotency?: FakeIdempotency;
  trace?: FakeTrace;
  pricer?: Pricer;
  clock?: FakeClock;
} = {}): FakeDeps {
  const adapters = parts.adapters ?? fakeAdapters({});
  const clock = parts.clock ?? fakeClock();
  let traceCount = 0;
  return {
    adapters,
    ledger: parts.ledger ?? fakeLedger(),
    health: parts.health ?? fakeHealth(),
    idempotency: parts.idempotency ?? fakeIdempotency(),
    trace: parts.trace ?? fakeTrace(),
    pricer: parts.pricer ?? fakePricer(),
    clock,
    adapter: (rung: EffectiveRung) => adapters.adapter(rung),
    now: () => clock.now(),
    newTraceId: () => {
      traceCount += 1;
      return `trace-${traceCount}`;
    },
  };
}
