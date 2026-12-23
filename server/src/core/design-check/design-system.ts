// Builds a design system profile from its CSS custom properties, its stylesheet values or an ADSF
// or DTCG token file. Pure functions only: the caller fetches the text.

import { normalizeColor, toHexAlpha, baseHex, type Rgba } from "./color";
import { customProperties, parseCss, resolveAllVars, type CssDeclaration } from "./css-parse";
import type { DesignSystemProfile, DesignToken, TokenCategory } from "./types";
import {
  categoryForProperty,
  firstFontFamily,
  isGenericFontFamily,
  normalizeFontWeight,
  normalizeForCategory,
  normalizeLength,
  parseFontShorthand,
} from "./values";

const MAX_TOKENS = 400;
const MAX_RULES = 20;
const MAX_ADSF_RULES = 40;
const MAX_TOKEN_DEPTH = 12;
const MAX_ALIAS_DEPTH = 8;
const RULE_SENTENCE = /\b(must|never|always|only|do not|don't|avoid|should|shall|required|not allowed|reserved for|use .{1,40} for)\b/i;
/** CSS-wide keywords are never values; they say "take it from elsewhere". */
const CSS_WIDE = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const FAMILY_NAME = /font|family|typeface/;
const NOT_FAMILY_NAME = /size|weight|style|variant|stretch|feature|smoothing|kerning|height|spacing/;
/** Keywords that a font-* custom property can hold but that are not family names. */
const NOT_FAMILY_VALUES = new Set([
  "bold", "bolder", "lighter", "normal", "italic", "oblique", "swap", "block", "fallback",
  "optional", "auto", "none", "small-caps",
]);

/** Classifies one custom property (name starts with "--") into zero or more tokens. */
export function tokensFromCustomProperty(
  name: string,
  resolvedValue: string,
  rawValue: string,
): DesignToken[] {
  const value = resolvedValue.trim();
  if (CSS_WIDE.has(value.toLowerCase())) return [];
  const n = name.toLowerCase();

  const color = normalizeColor(value);
  if (color !== null) return [{ name, category: "color", value: color, raw: rawValue }];

  const weight = normalizeFontWeight(value);
  if (n.includes("weight") && weight !== null) {
    return [{ name, category: "font-weight", value: weight, raw: rawValue }];
  }

  const px = normalizeLength(value);
  if (px !== null) return [{ name, category: lengthCategory(n), value: px, raw: rawValue }];

  if (/type|font|text|heading|body|label|title/.test(n)) {
    const shorthand = parseFontShorthand(value);
    if (shorthand !== null) return shorthandTokens(name, shorthand, rawValue);
  }
  return familyToken(n, name, value, rawValue);
}

/** Named tokens and observed palette values from a stylesheet, capped at 400 in total. */
export function tokensFromCss(decls: CssDeclaration[]): DesignToken[] {
  const vars = customProperties(decls);
  const named: DesignToken[] = [];
  const resolved = resolveAllVars([...vars.values()], vars);
  for (const [i, [name, value]] of [...vars].entries()) {
    named.push(...tokensFromCustomProperty(name, resolved[i], value));
  }
  const capped = named.slice(0, MAX_TOKENS);
  const observed = observedTokens(decls, vars, capped);
  return [...capped, ...observed].slice(0, MAX_TOKENS);
}

/** Plain-language rule sentences from a design system's text. */
export function rulesFromText(text: string): string[] {
  const seen = new Set<string>();
  const rules: string[] = [];
  for (const piece of text.split(/[.!?\r\n]+/)) {
    if (rules.length >= MAX_RULES) break;
    const sentence = piece.replace(/\s+/g, " ").trim();
    if (sentence.length < 20 || sentence.length > 300) continue;
    if (!RULE_SENTENCE.test(sentence)) continue;
    const key = sentence.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(sentence);
  }
  return rules;
}

/** A profile from stylesheet texts. Adds a note when no named tokens were found. */
export function profileFromCss(args: {
  cssTexts: string[];
  url: string;
  name: string;
  text: string;
  notes?: string[];
}): DesignSystemProfile {
  const all = args.cssTexts.flatMap((t) => parseCss(t));
  const tokens = tokensFromCss(all);
  const notes = [...(args.notes ?? [])];
  if (tokens.every((t) => t.observed === true)) {
    notes.push(
      "The design system declares no named tokens (CSS custom properties); the values its own pages use were taken as the palette.",
    );
  }
  return {
    kind: "css",
    url: args.url,
    name: args.name,
    tokens,
    rules: rulesFromText(args.text),
    text: args.text.slice(0, 8_000),
    notes,
  };
}

/** A profile from an ADSF document or a DTCG token file. Null when no token is found. */
export function profileFromJson(json: unknown, url: string): DesignSystemProfile | null {
  if (!isObject(json)) return null;
  const adsf = json.format === "adsf";
  const root = adsf ? json.tokens : json;
  if (!isObject(root)) return null;

  const tokens = collectTokens(root);
  if (tokens.length === 0) return null;

  const host = hostOf(url);
  const name = adsf
    ? typeof json.name === "string" ? json.name : host
    : typeof json.$name === "string" ? json.$name
    : typeof json.name === "string" ? json.name : host;
  const description = adsf ? json.description : json.$description;
  return {
    kind: adsf ? "adsf" : "tokens-json",
    url,
    name,
    tokens,
    rules: adsf ? adsfRules(json.rules) : [],
    text: typeof description === "string" ? description.slice(0, 8_000) : "",
    notes: [],
  };
}

/** Named tokens whose values a stylesheet uses, but which have no name of their own. */
function observedTokens(
  decls: CssDeclaration[],
  vars: Map<string, string>,
  named: DesignToken[],
): DesignToken[] {
  const known = new Set<string>();
  for (const t of named) {
    if (t.category === "color" || t.category === "font-family") known.add(memberKey(t.category, t.value));
  }
  const found: DesignToken[] = [];
  const add = (category: TokenCategory, value: string): void => {
    if (CSS_WIDE.has(value) || (category === "font-family" && isGenericFontFamily(value))) return;
    const key = memberKey(category, value);
    if (known.has(key)) return;
    known.add(key);
    found.push({ name: "unnamed " + value, category, value, raw: value, observed: true });
  };
  const values = resolveAllVars(decls.map((d) => d.value), vars);
  for (const [i, decl] of decls.entries()) {
    if (decl.property.startsWith("--")) continue;
    const resolved = values[i];
    if (CSS_WIDE.has(resolved.trim().toLowerCase())) continue;
    const category = categoryForProperty(decl.property);
    if (category === "color" || category === "font-family") {
      for (const v of normalizeForCategory(category, resolved)) add(category, v);
    }
    if (decl.property.toLowerCase() === "font") {
      const family = parseFontShorthand(resolved)?.family;
      if (family !== undefined) add("font-family", family);
    }
  }
  found.sort((a, b) => a.category.localeCompare(b.category) || a.value.localeCompare(b.value));
  return found.slice(0, Math.max(0, MAX_TOKENS - named.length));
}

/** Key for "already named" checks: colours compare by their "#rrggbb" part only. */
function memberKey(category: TokenCategory, value: string): string {
  return category === "color" ? `${category}:${baseHex(value)}` : `${category}:${value}`;
}

function shorthandTokens(
  name: string,
  parsed: { weight?: string; sizePx?: string; family?: string },
  raw: string,
): DesignToken[] {
  const out: DesignToken[] = [];
  if (parsed.sizePx !== undefined) {
    out.push({ name: name + "#size", category: "font-size", value: parsed.sizePx, raw });
  }
  if (parsed.weight !== undefined) {
    out.push({ name: name + "#weight", category: "font-weight", value: parsed.weight, raw });
  }
  if (parsed.family !== undefined && !isGenericFontFamily(parsed.family)) {
    out.push({ name: name + "#family", category: "font-family", value: parsed.family, raw });
  }
  return out;
}

/** A font-family token for a custom property, or none. Font-* names that hold other values are skipped. */
function familyToken(lowerName: string, name: string, value: string, raw: string): DesignToken[] {
  if (!FAMILY_NAME.test(lowerName) || NOT_FAMILY_NAME.test(lowerName)) return [];
  if (value.includes("(") || /^[\d.+-]/.test(value)) return [];
  const family = firstFontFamily(value);
  if (family === null || isGenericFontFamily(family) || NOT_FAMILY_VALUES.has(family)) return [];
  return [{ name, category: "font-family", value: family, raw }];
}

/** The category of a length token, from its lower-case name. */
function lengthCategory(lowerName: string): TokenCategory {
  if (/radius|rounded|corner/.test(lowerName)) return "radius";
  if (/font-size|text-size|type-size|fontsize|(^|-)fs-|(^|-)text-(xs|sm|base|md|lg|xl|\d)/.test(lowerName)) {
    return "font-size";
  }
  if (/space|spacing|gap|pad|margin|inset|gutter/.test(lowerName)) return "space";
  return "other";
}

/** Walks a DTCG-style token tree and returns its tokens, aliases resolved. */
function collectTokens(root: Record<string, unknown>): DesignToken[] {
  const out: DesignToken[] = [];
  const walk = (node: unknown, path: string[], inherited: string | undefined, depth: number): void => {
    if (!isObject(node) || depth > MAX_TOKEN_DEPTH || out.length >= MAX_TOKENS) return;
    const groupType = typeof node.$type === "string" ? node.$type : inherited;
    if (hasOwn(node, "$value")) {
      out.push(...tokenFrom(path.join("."), node, groupType, root));
      return;
    }
    for (const key of Object.keys(node)) {
      if (key.startsWith("$")) continue;
      walk(node[key], [...path, key], groupType, depth + 1);
    }
  };
  walk(root, [], undefined, 0);
  return out.slice(0, MAX_TOKENS);
}

/** Turns one token node into tokens. A typography token yields one token per part. */
function tokenFrom(
  name: string,
  node: Record<string, unknown>,
  inheritedType: string | undefined,
  root: Record<string, unknown>,
): DesignToken[] {
  const type = (typeof node.$type === "string" ? node.$type : inheritedType ?? "").toLowerCase();
  const raw = rawText(node.$value);
  const description = typeof node.$description === "string" ? node.$description : undefined;
  const value = resolveAlias(node.$value, root, 0);
  if (value === undefined) return [];
  const withDescription = (t: DesignToken): DesignToken =>
    description === undefined ? t : { ...t, description };

  if (type === "") {
    const color = typeof value === "string" ? normalizeColor(value) : null;
    return color === null ? [] : [withDescription({ name, category: "color", value: color, raw })];
  }
  if (type === "color") {
    const color = colorOf(value);
    return color === null ? [] : [withDescription({ name, category: "color", value: color, raw })];
  }
  if (type === "fontfamily") {
    const family = familyOf(value);
    return family === null ? [] : [withDescription({ name, category: "font-family", value: family, raw })];
  }
  if (type === "fontweight") {
    const weight = typeof value === "number" || typeof value === "string" ? normalizeFontWeight(String(value)) : null;
    return weight === null ? [] : [withDescription({ name, category: "font-weight", value: weight, raw })];
  }
  if (type === "dimension") {
    const px = lengthOf(value);
    return px === null
      ? []
      : [withDescription({ name, category: dimensionCategory(name), value: px, raw })];
  }
  if (type === "typography" && isObject(value)) {
    return typographyTokens(name, value, root, raw, description);
  }
  return [];
}

/** The category of a DTCG dimension, from its path. */
function dimensionCategory(path: string): TokenCategory {
  const lower = path.toLowerCase();
  if (/radius|rounded|corner/.test(lower)) return "radius";
  if (/font-?size|text-?size|type-?size|(^|\.)size\./.test(lower)) return "font-size";
  if (/space|spacing|gap|pad|margin|inset|gutter/.test(lower)) return "space";
  return "other";
}

function typographyTokens(
  name: string,
  value: Record<string, unknown>,
  root: Record<string, unknown>,
  raw: string,
  description: string | undefined,
): DesignToken[] {
  const parts: DesignToken[] = [];
  const family = familyOf(resolveAlias(value.fontFamily, root, 0));
  if (family !== null) parts.push({ name: name + ".fontFamily", category: "font-family", value: family, raw });
  const size = lengthOf(resolveAlias(value.fontSize, root, 0));
  if (size !== null) parts.push({ name: name + ".fontSize", category: "font-size", value: size, raw });
  const weightRaw = resolveAlias(value.fontWeight, root, 0);
  const weight = typeof weightRaw === "number" || typeof weightRaw === "string"
    ? normalizeFontWeight(String(weightRaw))
    : null;
  if (weight !== null) parts.push({ name: name + ".fontWeight", category: "font-weight", value: weight, raw });
  return description === undefined ? parts : parts.map((p) => ({ ...p, description }));
}

/** The first family of a fontFamily value (string or array), null when absent, generic or unknown. */
function familyOf(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== "string") return null;
  const family = firstFontFamily(first);
  return family === null || isGenericFontFamily(family) ? null : family;
}

/** The "#rrggbb[aa]" value of a colour string or a DTCG colour object, or null. */
function colorOf(value: unknown): string | null {
  if (typeof value === "string") return normalizeColor(value);
  if (!isObject(value) || value.colorSpace !== "srgb") return null;
  const comps = value.components;
  if (!Array.isArray(comps) || comps.length !== 3) return null;
  if (!comps.every((c) => typeof c === "number" && c >= 0 && c <= 1)) return null;
  const alpha = typeof value.alpha === "number" ? value.alpha : 1;
  if (alpha <= 0 || alpha > 1) return null;
  const [r, g, b] = (comps as number[]).map((c) => Math.round(c * 255));
  const rgba: Rgba = { r, g, b, a: alpha };
  return toHexAlpha(rgba);
}

/** Pixel string for a DTCG dimension ("16px" or { value, unit }), or null. */
function lengthOf(value: unknown): string | null {
  if (typeof value === "string") return normalizeLength(value);
  if (!isObject(value)) return null;
  if (typeof value.value !== "number") return null;
  if (value.unit !== "px" && value.unit !== "rem") return null;
  return normalizeLength(`${value.value}${value.unit}`);
}

/** Follows "{a.b.c}" references through the tree, at most eight levels. Undefined when unresolved. */
function resolveAlias(value: unknown, root: Record<string, unknown>, depth: number): unknown {
  const m = typeof value === "string" ? /^\{([^{}]+)\}$/.exec(value.trim()) : null;
  if (!m) return value;
  if (depth >= MAX_ALIAS_DEPTH) return undefined;
  let node: unknown = root;
  for (const key of m[1].split(".")) {
    if (!isObject(node) || !hasOwn(node, key)) return undefined;
    node = node[key];
  }
  if (!isObject(node) || !hasOwn(node, "$value")) return undefined;
  return resolveAlias(node.$value, root, depth + 1);
}

/** The ADSF rule texts: description plus rationale, at most 40. */
function adsfRules(rules: unknown): string[] {
  if (!Array.isArray(rules)) return [];
  const out: string[] = [];
  for (const item of rules) {
    if (out.length >= MAX_ADSF_RULES) break;
    if (!isObject(item) || typeof item.description !== "string") continue;
    const text = item.description + (typeof item.rationale === "string" ? " " + item.rationale : "");
    out.push(text.slice(0, 300));
  }
  return out;
}

/** The raw $value as text for a token's raw field: strings as they are, objects as JSON, cut to 120. */
function rawText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  return text.slice(0, 120);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
