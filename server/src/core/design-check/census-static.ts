// Style uses from CSS source and from the added lines of template files (JSX, HTML and the like).
// Each use counts one declaration or one occurrence; mergeUses adds the counts. Pure functions only.
// usesFromCss and mergeUses are written in Rust: server/rust/src/design_check/census.rs.

import { normalizeColor } from "./color";
import * as rust from "../wasm";
import type { CssDeclaration } from "./css-parse";
import type { StyleUse } from "./types";
import { firstFontFamily } from "./values";

/** CSS-wide keywords are never style values. */
const CSS_WIDE = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const URL_CALL = /url\([^)]*\)/gi;
const HTML_ENTITY = /&#[^;\s]*;/g;
const ID_REFERENCE = /href=(["'])#[^"']*\1/gi;
/** "#" plus 3, 4, 6 or 8 hex digits, not followed by a word character. */
const HEX_LITERAL = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![a-z0-9_])/gi;
/** Colour functions with at most 120 characters before their closing parenthesis. */
const COLOUR_CALL = /(?<![\w-])(?:rgba?|hsla?|oklch|oklab|color)\([^)]{0,120}\)/gi;
/** An attribute whose value is an id or an anchor, so "#..." after it is not a colour. */
const REFERENCE_ATTRIBUTE = /(?<![\w-])(?:xlink:)?(?:href|id|for|to|aria-controls|data-target)\s*=\s*["']?$/i;
/** Words that introduce an issue, PR or anchor number when they precede "#" and white space. */
const REFERENCE_WORDS =
  /\b(?:issue|issues|pr|pull|bug|ticket|fixes|fix|closes|close|resolves|refs|see|no|number)\s+$/i;
/** Characters that start a value when they come right before a "#" literal. */
const VALUE_OPENERS = "\"'`[(,:";
const FONT_FAMILY_CSS = /\bfont-family\s*:\s*("[^"]*"|'[^']*'|[^;}"'\s][^;}"']*)/i;
const FONT_FAMILY_JS = /\bfontFamily\s*:\s*(["'])(.*?)\1/;

/** The style values that CSS source declares, one use per normalised value. */
export const usesFromCss = (
  decls: CssDeclaration[],
  vars: Map<string, string>,
  sample?: (d: CssDeclaration) => string,
): StyleUse[] => rust.usesFromCss(decls, vars, sample && decls.map(sample));

/** Style values in the added lines of a non-CSS source file, as "file:line" samples. */
export function usesFromSourceLines(file: string, lines: { line: number; text: string }[]): StyleUse[] {
  const all: StyleUse[] = [];
  for (const { line, text } of lines) {
    const masked = maskNonColours(text.slice(0, 2_000));
    const place = `${file}:${line}`;
    for (const value of colourLiterals(masked)) {
      all.push({ category: "color", property: "color", value, raw: value, count: 1, samples: [place] });
    }
    const family = fontFamilyIn(masked);
    if (family !== null && !CSS_WIDE.has(family)) {
      all.push({ category: "font-family", property: "font-family", value: family, raw: family, count: 1, samples: [place] });
    }
  }
  return mergeUses([all]);
}

/** Joins lists of uses: same category, property and value become one. Capped at 600. */
export const mergeUses = (lists: StyleUse[][]): StyleUse[] => rust.mergeUses(lists.flat());

/** Blanks url(...) contents, HTML entities and "#id" links so their fragments are not read as values. */
function maskNonColours(text: string): string {
  return text
    .replace(URL_CALL, "url()")
    .replace(HTML_ENTITY, " ")
    .replace(ID_REFERENCE, "href=$1$1");
}

/**
 * Colours written as literals in a line, normalised, in order. Named colours are never read from
 * source, because prose and JSX text contain words such as "red".
 */
function colourLiterals(text: string): string[] {
  const found: Array<{ at: number; value: string }> = [];
  for (const m of text.matchAll(HEX_LITERAL)) {
    const at = m.index ?? 0;
    if (!hexLiteralAllowed(text, at, m[1])) continue;
    const value = normalizeColor(m[0]);
    if (value !== null) found.push({ at, value });
  }
  for (const m of text.matchAll(COLOUR_CALL)) {
    const value = normalizeColor(m[0]);
    if (value !== null) found.push({ at: m.index ?? 0, value });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.value);
}

/**
 * Whether a "#" literal at `at` is a colour. The character before must start a value, a
 * reference attribute value is refused, and a decimal-only literal (an issue number, say) needs a
 * value-like context.
 */
function hexLiteralAllowed(text: string, at: number, digits: string): boolean {
  const before = text.slice(0, at);
  const prev = before.slice(-1);
  if (prev !== "" && !/[\s"'`[(:,=]/.test(prev)) return false;
  if (REFERENCE_ATTRIBUTE.test(before)) return false;
  if (/\s/.test(prev) && REFERENCE_WORDS.test(before)) return false;
  if (/^\d+$/.test(digits)) {
    if (prev !== "" && VALUE_OPENERS.includes(prev)) return true;
    if (!/\s/.test(prev)) return false;
    const nearest = before.trimEnd().slice(-1);
    return before.includes(":") || (nearest !== "" && VALUE_OPENERS.includes(nearest));
  }
  return true;
}

/** The first family named by a font-family declaration in a line, or null. */
function fontFamilyIn(text: string): string | null {
  const css = FONT_FAMILY_CSS.exec(text);
  if (css) return firstFontFamily(css[1]);
  const js = FONT_FAMILY_JS.exec(text);
  return js ? firstFontFamily(js[2]) : null;
}
