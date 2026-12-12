import type { Env } from "./types";

/** How one viewer preference is typed, defaulted and exposed to artifact frames. */
export interface ViewerPreferenceSpec {
  type: "boolean";
  default: boolean;
  /** Whether artifact frames may read it. */
  frame: boolean;
}

/** The preferences the server knows. A name not listed here is refused and never read back. */
export const VIEWER_PREFERENCES: Readonly<Record<string, ViewerPreferenceSpec>> = {
  "autoplay.disabled": { type: "boolean", default: false, frame: true },
};

export type ViewerPreferences = Record<string, boolean>;

const MAX_PATCH_KEYS = 16;

/** The preferences a viewer has when they have set none. */
export function defaultViewerPreferences(): ViewerPreferences {
  const defaults: ViewerPreferences = {};
  for (const [name, spec] of Object.entries(VIEWER_PREFERENCES)) defaults[name] = spec.default;
  return defaults;
}

/** Names of the preferences that artifact frames may read. */
export function framePreferenceNames(): string[] {
  return Object.keys(VIEWER_PREFERENCES).filter(name => VIEWER_PREFERENCES[name].frame);
}

/** Checks a client's preference patch. Only known names of the right type pass; the result is a fresh object. */
export function validateViewerPreferencePatch(input: unknown):
  { ok: true; patch: ViewerPreferences } | { ok: false; error: string } {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "preferences must be an object" };
  }
  const names = Object.keys(input);
  if (names.length === 0) return { ok: false, error: "no preferences given" };
  if (names.length > MAX_PATCH_KEYS) return { ok: false, error: "too many preferences" };
  const patch: ViewerPreferences = {};
  for (const name of names) {
    // Object.hasOwn keeps names such as "constructor" and "__proto__" out of the registry lookup.
    if (!Object.hasOwn(VIEWER_PREFERENCES, name)) return { ok: false, error: `unknown preference: ${name}` };
    const value = (input as Record<string, unknown>)[name];
    if (typeof value !== VIEWER_PREFERENCES[name].type) return { ok: false, error: `invalid value for ${name}` };
    patch[name] = value as boolean;
  }
  return { ok: true, patch };
}

/** The viewer's preferences: defaults overlaid with stored values that still match the registry. */
export async function getViewerPreferences(env: Pick<Env, "DB">, userId: string): Promise<ViewerPreferences> {
  const preferences = defaultViewerPreferences();
  let rows: { results: { name: string; value: string }[] };
  try {
    rows = await env.DB.prepare("SELECT name, value FROM viewer_preferences WHERE user_id = ?")
      .bind(userId).all<{ name: string; value: string }>();
  } catch {
    // The table is missing until the migration runs; the defaults still apply.
    return preferences;
  }
  for (const row of rows.results) {
    if (!Object.hasOwn(VIEWER_PREFERENCES, row.name)) continue;
    const spec = VIEWER_PREFERENCES[row.name];
    let parsed: unknown;
    try { parsed = JSON.parse(row.value); } catch { continue; }
    if (typeof parsed === spec.type) preferences[row.name] = parsed as boolean;
  }
  return preferences;
}

/** Stores each preference in the patch and returns the viewer's preferences afterwards. */
export async function setViewerPreferences(env: Pick<Env, "DB">, userId: string, patch: ViewerPreferences): Promise<ViewerPreferences> {
  const statements = Object.entries(patch).map(([name, value]) => env.DB.prepare(
    `INSERT INTO viewer_preferences (user_id, name, value, updated_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(userId, name, JSON.stringify(value)));
  if (statements.length) await env.DB.batch(statements);
  return getViewerPreferences(env, userId);
}
