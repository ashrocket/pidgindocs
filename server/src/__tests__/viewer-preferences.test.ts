import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleViewerPreferences } from "../core/routes/viewer-preferences";
import type { Env } from "../core/types";
import {
  defaultViewerPreferences,
  framePreferenceNames,
  getViewerPreferences,
  setViewerPreferences,
  validateViewerPreferencePatch,
} from "../core/viewer-preferences";

const bindings = env as unknown as { DB: D1Database; SESSIONS: KVNamespace; TEST_MIGRATIONS: D1Migration[] };
const db = bindings.DB;
const testEnv = env as unknown as Env;
const URL_PREFS = "https://example.test/api/viewer/preferences";
const VIEWER = "viewer-1";

beforeAll(async () => {
  await applyD1Migrations(db, bindings.TEST_MIGRATIONS);
  await db.prepare("INSERT OR IGNORE INTO users (id, email) VALUES ('viewer-1', 'viewer@example.test')").run();
  await bindings.SESSIONS.put("session:test-session", "viewer@example.test");
});

beforeEach(async () => {
  await db.prepare("DELETE FROM viewer_preferences").run();
});

function get(headers: Record<string, string> = {}): Request {
  return new Request(URL_PREFS, { method: "GET", headers });
}

function put(headers: Record<string, string> = {}, body: string = JSON.stringify({ preferences: { "autoplay.disabled": true } })): Request {
  return new Request(URL_PREFS, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body });
}

const COOKIE = { Cookie: "session=test-session" };
const SAME_ORIGIN = { ...COOKIE, Origin: "https://example.test" };

describe("viewer preferences store", () => {
  it("returns the defaults for a new user", async () => {
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": false });
    expect(defaultViewerPreferences()).toEqual({ "autoplay.disabled": false });
  });

  it("stores true and false in one row", async () => {
    await setViewerPreferences(testEnv, VIEWER, { "autoplay.disabled": true });
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": true });
    await setViewerPreferences(testEnv, VIEWER, { "autoplay.disabled": false });
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": false });
    const count = await db.prepare("SELECT COUNT(*) AS n FROM viewer_preferences WHERE user_id = ?").bind(VIEWER).first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("keeps D1's own error text, because callers read it", async () => {
    await expect(setViewerPreferences(testEnv, "no-such-user", { "autoplay.disabled": true }))
      .rejects.toThrow(/^D1_ERROR: FOREIGN KEY constraint failed/);
  });

  it("keeps parallel requests apart", async () => {
    await setViewerPreferences(testEnv, VIEWER, { "autoplay.disabled": true });
    const users = Array.from({ length: 40 }, (_, i) => (i % 2 ? VIEWER : `other-${i}`));
    const found = await Promise.all(users.map((user) => getViewerPreferences(testEnv, user)));
    expect(found.map((p) => p["autoplay.disabled"])).toEqual(users.map((user) => user === VIEWER));
  });

  it("ignores a stored row with an unknown name", async () => {
    await db.prepare("INSERT INTO viewer_preferences (user_id, name, value) VALUES (?, 'bogus.pref', 'true')").bind(VIEWER).run();
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": false });
  });

  it("ignores a stored value of the wrong type", async () => {
    await db.prepare("INSERT INTO viewer_preferences (user_id, name, value) VALUES (?, 'autoplay.disabled', '\"yes\"')").bind(VIEWER).run();
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": false });
  });

  it("refuses malformed or unknown patches", () => {
    const refused: unknown[] = [null, [], {}, { bogus: true }, { "autoplay.disabled": "yes" }, JSON.parse('{"__proto__": true}')];
    for (const input of refused) expect(validateViewerPreferencePatch(input).ok).toBe(false);
  });

  it("accepts a known boolean patch", () => {
    expect(validateViewerPreferencePatch({ "autoplay.disabled": true })).toEqual({ ok: true, patch: { "autoplay.disabled": true } });
  });

  it("lists the frame-readable preferences", () => {
    expect(framePreferenceNames()).toEqual(["autoplay.disabled"]);
  });
});

describe("viewer preferences route", () => {
  it("GET without a session returns the defaults, not stored for anyone", async () => {
    const response = await handleViewerPreferences(get(), testEnv);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data: { signed_in: false, preferences: { "autoplay.disabled": false } } });
  });

  it("GET with a cookie session reports signed_in", async () => {
    const response = await handleViewerPreferences(get(COOKIE), testEnv);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json() as { data: { signed_in: boolean } };
    expect(body.data.signed_in).toBe(true);
  });

  it("PUT with a same-origin cookie session saves the preference", async () => {
    const response = await handleViewerPreferences(put({ ...COOKIE, Origin: "https://example.test" }), testEnv);
    expect(response.status).toBe(200);
    const after = await handleViewerPreferences(get(COOKIE), testEnv);
    const body = await after.json() as { data: { preferences: Record<string, boolean> } };
    expect(body.data.preferences).toEqual({ "autoplay.disabled": true });
  });

  it("PUT from a foreign origin is refused and stores nothing", async () => {
    const response = await handleViewerPreferences(put({ ...COOKIE, Origin: "https://evil.test" }), testEnv);
    expect(response.status).toBe(403);
    expect(await getViewerPreferences(testEnv, VIEWER)).toEqual({ "autoplay.disabled": false });
  });

  it("PUT with a cookie session and no Origin is refused", async () => {
    const response = await handleViewerPreferences(put(COOKIE), testEnv);
    expect(response.status).toBe(403);
  });

  it("PUT with a same origin and no session is 401", async () => {
    const response = await handleViewerPreferences(put({ Origin: "https://example.test" }), testEnv);
    expect(response.status).toBe(401);
  });

  it("PUT with an API key and no cookie is 401", async () => {
    const response = await handleViewerPreferences(put({ Authorization: "Bearer some-key" }), testEnv);
    expect(response.status).toBe(401);
  });

  it("PUT with a Session header from a native app needs no Origin", async () => {
    const response = await handleViewerPreferences(put({ Authorization: "Session test-session" }), testEnv);
    expect(response.status).toBe(200);
  });

  it("PUT with an unknown name is 400", async () => {
    const response = await handleViewerPreferences(put(SAME_ORIGIN, JSON.stringify({ preferences: { bogus: true } })), testEnv);
    expect(response.status).toBe(400);
  });

  it("PUT with a body that is not JSON is 400", async () => {
    const response = await handleViewerPreferences(put(SAME_ORIGIN, "not json"), testEnv);
    expect(response.status).toBe(400);
  });

  it("PUT with a body over 2048 bytes is 413", async () => {
    const body = JSON.stringify({ preferences: { "autoplay.disabled": true }, pad: "x".repeat(3000) });
    const response = await handleViewerPreferences(put(SAME_ORIGIN, body), testEnv);
    expect(response.status).toBe(413);
  });

  it("DELETE is 405", async () => {
    const response = await handleViewerPreferences(new Request(URL_PREFS, { method: "DELETE", headers: COOKIE }), testEnv);
    expect(response.status).toBe(405);
  });
});
