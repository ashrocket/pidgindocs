// Design system profiles from CSS custom properties, stylesheet values or an ADSF or DTCG token file,
// written in Rust: server/rust/src/design_check/design_system.rs. The caller fetches the text.

import * as rust from "../wasm";
import type { CssDeclaration } from "./css-parse";
import type { DesignSystemProfile, DesignToken } from "./types";

export { rulesFromText } from "../wasm";

/** Classifies one custom property (name starts with "--") into zero or more tokens. */
export const tokensFromCustomProperty = (name: string, resolvedValue: string, rawValue: string): DesignToken[] =>
  rust.tokensFromCustomProperty(name, resolvedValue, rawValue);

/** Named tokens and observed palette values from a stylesheet, capped at 400 in total. */
export const tokensFromCss = (decls: CssDeclaration[]): DesignToken[] => rust.tokensFromCss(decls);

/** A profile from stylesheet texts. Adds a note when no named tokens were found. */
export const profileFromCss = (args: {
  cssTexts: string[];
  url: string;
  name: string;
  text: string;
  notes?: string[];
}): DesignSystemProfile => rust.profileFromCss(args);

/** A profile from an ADSF document or a DTCG token file. Null when no token is found. */
export const profileFromJson = (json: unknown, url: string): DesignSystemProfile | null =>
  rust.profileFromJson(json, url);
