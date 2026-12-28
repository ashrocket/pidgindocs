// A ceiling on tool calls per credential, against a runaway agent loop. It counts in memory, so it is
// approximate (each Worker isolate counts alone) and costs no storage write per call. Tools that need an
// exact limit have their own (ratelimit.ts).
const WINDOW_MS = 60_000;
export const TOOL_CALLS_PER_MINUTE = 300;
const MAX_CALLERS = 5_000;

const windows = new Map<string, { count: number; endsAt: number }>();

/** Counts one call. Returns the seconds to wait when the caller is over the limit, else 0. */
export function toolCallWait(caller: string, now = Date.now()): number {
  const current = windows.get(caller);
  if (!current || current.endsAt <= now) {
    if (windows.size >= MAX_CALLERS) windows.clear();
    windows.set(caller, { count: 1, endsAt: now + WINDOW_MS });
    return 0;
  }
  current.count += 1;
  return current.count > TOOL_CALLS_PER_MINUTE ? Math.ceil((current.endsAt - now) / 1000) : 0;
}
