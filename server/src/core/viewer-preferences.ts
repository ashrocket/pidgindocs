// What each viewer chose for the pages they open, written in Rust: server/rust/src/viewer_preferences.rs.
// Its KNOWN list names the preferences.

import type { Env } from "./types";
import * as rust from "./wasm";

export { framePreferenceNames } from "./wasm";

export type ViewerPreferences = Record<string, boolean>;

/** The preferences a viewer has when they have set none. */
export const defaultViewerPreferences = (): ViewerPreferences => rust.defaultViewerPreferences();

/** Checks a client's preference patch. Only known names of the right type pass; the result is a fresh object. */
export const validateViewerPreferencePatch = (input: unknown):
  { ok: true; patch: ViewerPreferences } | { ok: false; error: string } => rust.validateViewerPreferencePatch(input);

/** The viewer's preferences: defaults overlaid with stored values that are still known. */
export const getViewerPreferences = (env: Pick<Env, "DB">, userId: string): Promise<ViewerPreferences> =>
  rust.getViewerPreferences(env.DB, userId);

/** Stores each preference in the patch and returns the viewer's preferences afterwards. */
export const setViewerPreferences = (
  env: Pick<Env, "DB">,
  userId: string,
  patch: ViewerPreferences,
): Promise<ViewerPreferences> => rust.setViewerPreferences(env.DB, userId, patch);
