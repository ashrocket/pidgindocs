// Value normalisation for the design check's non-colour categories, written in Rust:
// server/rust/src/design_check/values.rs.

import * as rust from "../wasm";
import type { TokenCategory } from "./types";

export { isGenericFontFamily } from "../wasm";

/** Pixels for one length ("16px", "1rem", "1em", "0"). Null for anything else, including negatives. */
export const parseLengthPx = (raw: string): number | null => rust.parseLengthPx(raw) ?? null;

/** A length as a plain pixel number string, rounded to three decimals ("16", "12.5"). */
export const normalizeLength = (raw: string): string | null => rust.normalizeLength(raw) ?? null;

/** The first family in a font-family list: unquoted, lower case, white space collapsed. */
export const firstFontFamily = (raw: string): string | null => rust.firstFontFamily(raw) ?? null;

/** A font weight as a number string: "normal" is 400, "bold" is 700, integers 1..1000 pass through. */
export const normalizeFontWeight = (raw: string): string | null => rust.normalizeFontWeight(raw) ?? null;

/** Parses a font shorthand such as "700 18px/1.25 'Poppins', sans-serif". Null when no size is found. */
export const parseFontShorthand = (
  raw: string,
): { weight?: string; sizePx?: string; family?: string } | null => rust.parseFontShorthand(raw);

/** The token category a CSS property belongs to, or null when the check does not compare it. */
export const categoryForProperty = (property: string): TokenCategory | null =>
  (rust.categoryForProperty(property) as TokenCategory | undefined) ?? null;

/** The normalised values of one raw value for a category. An empty list means nothing to compare. */
export const normalizeForCategory = (category: TokenCategory, raw: string): string[] =>
  rust.normalizeForCategory(category, raw);
