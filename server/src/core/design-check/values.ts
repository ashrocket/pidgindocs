// Value normalisation for the non-colour style categories: lengths, font families, font weights
// and the properties that belong to each category. Pure functions only.

import { extractColors } from "./color";
import type { TokenCategory } from "./types";

const LENGTH = /^(\d+(?:\.\d*)?|\.\d+)(px|rem|em)?$/;
/** The root font size that converts rem and em to pixels. */
const ROOT_FONT_PX = 16;
/** Longer inputs are never a single value; the cap keeps every pattern below cheap. */
const MAX_INPUT = 200;
/** normalizeForCategory reads at most this many characters of a value. */
const MAX_VALUE = 4000;

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

const FONT_KEYWORDS = new Set(["italic", "oblique", "normal", "small-caps"]);

const PROPERTY_GROUPS: Array<[TokenCategory, string[]]> = [
  [
    "color",
    [
      "color",
      "background-color",
      "background",
      "background-image",
      "border-color",
      "border-top-color",
      "border-right-color",
      "border-bottom-color",
      "border-left-color",
      "border",
      "border-top",
      "border-right",
      "border-bottom",
      "border-left",
      "outline-color",
      "outline",
      "fill",
      "stroke",
      "caret-color",
      "accent-color",
      "text-decoration-color",
      "column-rule-color",
      "box-shadow",
      "text-shadow",
    ],
  ],
  ["font-family", ["font-family"]],
  ["font-size", ["font-size"]],
  ["font-weight", ["font-weight"]],
  [
    "radius",
    [
      "border-radius",
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
    ],
  ],
  [
    "space",
    [
      "padding",
      "margin",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "margin-top",
      "margin-right",
      "margin-bottom",
      "margin-left",
      "gap",
      "row-gap",
      "column-gap",
    ],
  ],
];

const PROPERTY_CATEGORIES = new Map<string, TokenCategory>();
for (const [category, names] of PROPERTY_GROUPS) {
  for (const name of names) PROPERTY_CATEGORIES.set(name, category);
}

/** Pixels for one length ("16px", "1rem", "1em", "0"). Null for anything else, including negatives. */
export function parseLengthPx(raw: string): number | null {
  const value = raw.trim().toLowerCase();
  if (value.length > MAX_INPUT) return null;
  const m = LENGTH.exec(value);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (m[2] === undefined) return n === 0 ? 0 : null;
  const px = m[2] === "px" ? n : n * ROOT_FONT_PX;
  return Number.isFinite(px) ? px : null;
}

/** A length as a plain pixel number string, rounded to three decimals ("16", "12.5"). */
export function normalizeLength(raw: string): string | null {
  const px = parseLengthPx(raw);
  return px === null ? null : String(Number(px.toFixed(3)));
}

/** The first family in a font-family list: unquoted, lower case, white space collapsed. */
export function firstFontFamily(raw: string): string | null {
  const value = raw.trim();
  if (value.length > MAX_INPUT) return null;
  if (!value || value.toLowerCase().startsWith("var(")) return null;
  const unquoted = value.split(",")[0].trim().replace(/^(['"])(.*)\1$/, "$2");
  const name = unquoted.replace(/\s+/g, " ").trim().toLowerCase();
  return name || null;
}

/** True for the CSS generic family keywords and the system UI font aliases. */
export function isGenericFontFamily(name: string): boolean {
  return GENERIC_FAMILIES.has(name.trim().toLowerCase());
}

/** A font weight as a number string: "normal" is 400, "bold" is 700, integers 1..1000 pass through. */
export function normalizeFontWeight(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value.length > MAX_INPUT) return null;
  if (value === "normal") return "400";
  if (value === "bold") return "700";
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= 1000 ? String(n) : null;
}

/**
 * Parses a font shorthand such as "700 18px/1.25 'Poppins', sans-serif". Null when no size is
 * found. The family is omitted when it is a var() reference.
 */
export function parseFontShorthand(
  raw: string,
): { weight?: string; sizePx?: string; family?: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_INPUT) return null;
  const parts = trimmed.split(/\s+/).filter(Boolean);
  while (parts.length > 0 && FONT_KEYWORDS.has(parts[0].toLowerCase())) parts.shift();
  const result: { weight?: string; sizePx?: string; family?: string } = {};
  let i = 0;
  const weight = parts.length > 0 ? normalizeFontWeight(parts[0]) : null;
  if (weight !== null) {
    result.weight = weight;
    i++;
  }
  if (i >= parts.length) return null;
  const sizePx = normalizeLength(parts[i].split("/")[0]);
  if (sizePx === null) return null;
  result.sizePx = sizePx;
  i++;
  if (parts[i] === "/") i += 2;
  const family = firstFontFamily(parts.slice(i).join(" "));
  if (family !== null) result.family = family;
  return result;
}

/** The token category a CSS property belongs to, or null when the check does not compare it. */
export function categoryForProperty(property: string): TokenCategory | null {
  return PROPERTY_CATEGORIES.get(property.toLowerCase()) ?? null;
}

/** The normalised values of one raw value for a category. An empty list means nothing to compare. */
export function normalizeForCategory(category: TokenCategory, raw: string): string[] {
  const value = raw.slice(0, MAX_VALUE);
  switch (category) {
    case "color":
      return extractColors(value);
    case "font-family":
      return single(firstFontFamily(value));
    case "font-size":
      return single(normalizeLength(value));
    case "font-weight":
      return single(normalizeFontWeight(value));
    case "radius":
      return lengthParts(value, 8);
    case "space":
      return lengthParts(value, 4);
    default:
      return [];
  }
}

function single(value: string | null): string[] {
  return value === null ? [] : [value];
}

/** The first `max` white-space or slash separated parts of a shorthand, as pixel strings. */
function lengthParts(raw: string, max: number): string[] {
  return raw
    .trim()
    .split(/[\s/]+/)
    .filter(Boolean)
    .slice(0, max)
    .map((part) => normalizeLength(part))
    .filter((v): v is string => v !== null);
}
