// GET and PUT /api/viewer/preferences: the signed-in viewer's preferences.
import type { Env } from "../types";
import { resolveSessionUserId, unauthorized } from "../middleware";
import { allowsCredentialWrite, boundedText, BodyTooLargeError } from "../bounded-body";
import { checkRateLimit } from "../ratelimit";
import { json } from "../utils";
import {
  defaultViewerPreferences,
  getViewerPreferences,
  setViewerPreferences,
  validateViewerPreferencePatch,
  type ViewerPreferences,
} from "../viewer-preferences";

const MAX_BODY_BYTES = 2048;

/** A 200 that must never sit in a shared cache, since it carries one viewer's preferences. */
function preferencesOk(data: { signed_in: boolean; preferences: ViewerPreferences }): Response {
  const response = json({ ok: true, data });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function savePreferences(request: Request, env: Env, userId: string): Promise<Response> {
  let text: string;
  try {
    text = await boundedText(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return json({ ok: false, error: "body too large" }, 413);
    return json({ ok: false, error: "invalid JSON" }, 400);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return json({ ok: false, error: "invalid JSON" }, 400); }
  const member = body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>).preferences
    : undefined;
  const checked = validateViewerPreferencePatch(member);
  if (!checked.ok) return json({ ok: false, error: checked.error }, 400);
  const preferences = await setViewerPreferences(env, userId, checked.patch);
  return preferencesOk({ signed_in: true, preferences });
}

/** Reads the viewer's preferences, or saves a patch of them, for the caller's web or app session. */
export async function handleViewerPreferences(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET" && request.method !== "PUT") {
    return json({ ok: false, error: "method not allowed" }, 405);
  }
  const userId = await resolveSessionUserId(request, env);
  if (request.method === "GET") {
    if (!userId) return preferencesOk({ signed_in: false, preferences: defaultViewerPreferences() });
    return preferencesOk({ signed_in: true, preferences: await getViewerPreferences(env, userId) });
  }
  if (!allowsCredentialWrite(request)) return json({ ok: false, error: "invalid origin" }, 403);
  if (!userId) return unauthorized();
  if (!await checkRateLimit(env, `viewer-prefs:${userId}`, 60, 60)) {
    return json({ ok: false, error: "rate limit exceeded" }, 429);
  }
  return savePreferences(request, env, userId);
}
