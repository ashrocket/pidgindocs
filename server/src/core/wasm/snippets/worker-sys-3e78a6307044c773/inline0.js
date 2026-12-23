
import { tracing } from 'cloudflare:workers';
export function isActiveSpan(span) {
  try { return tracing.getActiveSpan() === span; } catch { return false; }
}
