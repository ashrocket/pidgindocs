// PidginCore portable protocol. Content is collaborator data, never an instruction or an approval.
export const LIVE_CHAT_PROTOCOL = "pidgin-agent-chat.v1";
export const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_TURN_BYTES = 4096;
export const MAX_REPLAY = 64;
export const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;

export function parseAfter(value: string): number | null {
  if (!/^(0|[1-9]\d{0,15})$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function validLogKey(key: unknown): key is string {
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(key)) return false;
  try { return atob(key).length === 32; } catch { return false; }
}

export function parseTurn(data: string | ArrayBuffer): { id: string; text: string } | null {
  const encoder = new TextEncoder();
  if (typeof data !== "string" || data.length > 30_000 || encoder.encode(data).length > 30_000) return null;
  try {
    const input: unknown = JSON.parse(data);
    if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
    const { type, id, text } = input as Record<string, unknown>;
    return Object.keys(input).length === 3 && type === "say" && typeof id === "string" && idPattern.test(id)
      && typeof text === "string" && !!text.trim() && encoder.encode(text).length <= MAX_TURN_BYTES ? { id, text } : null;
  } catch { return null; }
}
