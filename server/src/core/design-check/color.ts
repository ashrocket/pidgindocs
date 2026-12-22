// Colour parsing and normalisation for the design check. Every colour becomes "#rrggbb" or
// "#rrggbbaa", so tokens and page styles can be compared as plain strings. Pure functions only.

/** An sRGB colour: r, g and b are integers 0..255; a is 0..1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Longer inputs are never colours; the cap keeps every pattern below cheap. */
const MAX_INPUT = 200;
/** extractColors reads at most this many characters of a value. */
const MAX_EXTRACT = 4000;
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/;
const HUE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:deg)?$/;
const COLOUR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "oklch", "oklab", "color"]);
const WORD_CHAR = /[a-z0-9-]/i;
const NON_COLOURS = new Set(["currentcolor", "inherit", "initial", "unset", "none"]);

const NAMED_TABLE = `
aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff
beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2
brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50
cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b
darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b
darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000
darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f
darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969
dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22
fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080
green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c
indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00
lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2
lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a
lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899
lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff
maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db
mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc
mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5
navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500
orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee
palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd
powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1
saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d
silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa
springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347
turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00
yellowgreen 9acd32
`;

/** The CSS named colours, lower-case name to six hex digits (without "#"). */
const NAMED_COLOURS = new Map<string, string>();
{
  const words = NAMED_TABLE.trim().split(/\s+/);
  for (let i = 0; i < words.length; i += 2) NAMED_COLOURS.set(words[i], words[i + 1]);
}

const HEX_LITERAL = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-f])/gi;

interface Call {
  name: string;
  /** Index of the first character of the name. */
  start: number;
  /** Index of the "(". */
  open: number;
  /** Index of the matching ")", or -1 when the call is never closed. */
  close: number;
}

interface Found {
  at: number;
  text: string;
}

/**
 * Parses one CSS colour value. Returns null for keywords that inherit or are unset, for
 * var(), gradients, url() and anything it does not recognise.
 */
export function parseColor(raw: string): Rgba | null {
  const value = raw.trim().toLowerCase();
  if (value.length > MAX_INPUT) return null;
  if (!value || NON_COLOURS.has(value) || value.includes("var(") || /gradient\(|url\(/.test(value)) {
    return null;
  }
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (value.startsWith("#")) return parseHex(value);
  const call = /^([a-z]+)\(([\s\S]*)\)$/.exec(value);
  if (call) return parseFunction(call[1], call[2]);
  const named = NAMED_COLOURS.get(value);
  return named === undefined ? null : parseHex(`#${named}`);
}

/** Formats a colour as "#rrggbb" in lower case. The alpha is ignored. */
export function toHex(c: Rgba): string {
  return "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Formats a colour as "#rrggbb" when it is opaque, otherwise as "#rrggbbaa". */
export function toHexAlpha(c: Rgba): string {
  const base = toHex(c);
  if (c.a >= 0.999) return base;
  return base + Math.round(c.a * 255).toString(16).padStart(2, "0");
}

/** The normalised form of a colour, or null when it is not a colour or is fully transparent. */
export function normalizeColor(raw: string): string | null {
  const c = parseColor(raw);
  if (!c || c.a <= 0) return null;
  return toHexAlpha(c);
}

/** The "#rrggbb" part of a normalised colour. */
export function baseHex(normalized: string): string {
  return normalized.slice(0, 7);
}

/** Euclidean distance in sRGB between the base colours of two hex values (0..441.67). */
export function colorDistance(aHex: string, bHex: string): number {
  const a = rgbOfBase(baseHex(aHex));
  const b = rgbOfBase(baseHex(bHex));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Every colour in a CSS value, in order, normalised. Alpha-0 colours are dropped. Anything inside
 * url() is skipped, and named colours count only outside parentheses, so url(red.png) yields
 * nothing. Only the first MAX_EXTRACT characters are read.
 */
export function extractColors(value: string): string[] {
  const text = value.slice(0, MAX_EXTRACT);
  const calls = scanCalls(text);
  const urls = calls.filter((c) => c.name === "url");
  const inUrl = (at: number) =>
    urls.some((c) => at >= c.open && (c.close < 0 || at <= c.close));
  const found: Found[] = [];
  for (const call of calls) {
    if (call.close >= 0 && COLOUR_FUNCTIONS.has(call.name) && !inUrl(call.start)) {
      found.push({ at: call.start, text: text.slice(call.start, call.close + 1) });
    }
  }
  for (const m of text.matchAll(HEX_LITERAL)) {
    const at = m.index ?? 0;
    if (!inUrl(at)) found.push({ at, text: m[0] });
  }
  for (const word of topLevelWords(text)) {
    const name = word.text.toLowerCase();
    if (NAMED_COLOURS.has(name)) found.push({ at: word.at, text: name });
  }
  return found
    .sort((x, y) => x.at - y.at)
    .map((f) => normalizeColor(f.text))
    .filter((c): c is string => c !== null);
}

function parseHex(value: string): Rgba | null {
  const m = HEX.exec(value);
  if (!m) return null;
  let digits = m[1];
  if (digits.length <= 4) digits = digits.split("").map((ch) => ch + ch).join("");
  const byte = (i: number) => parseInt(digits.slice(i, i + 2), 16);
  return { r: byte(0), g: byte(2), b: byte(4), a: digits.length === 8 ? byte(6) / 255 : 1 };
}

function parseFunction(name: string, body: string): Rgba | null {
  if (name === "color") {
    const srgb = /^srgb\s+([\s\S]*)$/.exec(body.trim());
    return srgb ? parseSrgb(srgb[1]) : null;
  }
  const { parts, alpha } = splitArguments(body);
  const a = alpha === undefined ? 1 : percentOr(alpha, 1);
  if (a === null || parts.length !== 3) return null;
  switch (name) {
    case "rgb":
    case "rgba": {
      const c = numbers(parts, 255);
      return c ? makeRgba(c[0], c[1], c[2], a) : null;
    }
    case "hsl":
    case "hsla":
      return parseHsl(parts, a);
    case "oklch":
      return parseOklch(parts, a);
    case "oklab":
      return parseOklab(parts, a);
    default:
      return null;
  }
}

function parseSrgb(body: string): Rgba | null {
  const { parts, alpha } = splitArguments(body);
  const a = alpha === undefined ? 1 : percentOr(alpha, 1);
  const c = parts.length === 3 ? numbers(parts, 1) : null;
  if (a === null || !c) return null;
  return makeRgba(c[0] * 255, c[1] * 255, c[2] * 255, a);
}

function parseHsl(parts: string[], a: number): Rgba | null {
  const h = hue(parts[0]);
  const s = percentOr(parts[1], 1);
  const l = percentOr(parts[2], 1);
  if (h === null || s === null || l === null) return null;
  const [r, g, b] = hslToRgb(h, clamp01(s), clamp01(l));
  return makeRgba(r * 255, g * 255, b * 255, a);
}

function parseOklch(parts: string[], a: number): Rgba | null {
  const L = percentOr(parts[0], 1);
  const C = percentOr(parts[1], 0.4);
  const h = hue(parts[2]);
  if (L === null || C === null || h === null) return null;
  const radians = (h * Math.PI) / 180;
  return oklabToRgba(L, C * Math.cos(radians), C * Math.sin(radians), a);
}

function parseOklab(parts: string[], a: number): Rgba | null {
  const L = percentOr(parts[0], 1);
  const A = percentOr(parts[1], 0.4);
  const B = percentOr(parts[2], 0.4);
  if (L === null || A === null || B === null) return null;
  return oklabToRgba(L, A, B, a);
}

/** OKLab to sRGB with the standard matrices and the sRGB transfer function. */
function oklabToRgba(L: number, A: number, B: number, alpha: number): Rgba | null {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  // Huge inputs overflow to Infinity; clamping would turn them into white, so refuse them.
  if (!linear.every(Number.isFinite)) return null;
  const [r, g, b] = linear.map((c) => encodeSrgb(c) * 255);
  return makeRgba(r, g, b, alpha);
}

function encodeSrgb(linear: number): number {
  const x = clamp01(linear);
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue360 = ((h % 360) + 360) % 360;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((hue360 / 60) % 2) - 1));
  const m = l - chroma / 2;
  const sector = Math.floor(hue360 / 60);
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][Math.min(sector, 5)];
  return [r + m, g + m, b + m];
}

function makeRgba(r: number, g: number, b: number, a: number): Rgba | null {
  if (![r, g, b, a].every((v) => Number.isFinite(v))) return null;
  const channel = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  return { r: channel(r), g: channel(g), b: channel(b), a: clamp01(a) };
}

/** Splits function arguments. Accepts "a b c / alpha" and "a, b, c, alpha" as well as "a, b, c". */
function splitArguments(body: string): { parts: string[]; alpha?: string } {
  const slash = body.split("/");
  if (slash.length === 2) return { parts: words(slash[0]), alpha: slash[1].trim() };
  const commas = body.split(",").map((s) => s.trim());
  if (commas.length === 4) return { parts: commas.slice(0, 3), alpha: commas[3] };
  if (commas.length === 3) return { parts: commas };
  return { parts: words(body) };
}

function words(s: string): string[] {
  return s.trim().split(/\s+/).filter(Boolean);
}

/** A number, or a percentage scaled so that 100% is `full`. Null when the token is not numeric. */
function percentOr(token: string | undefined, full: number): number | null {
  if (token === undefined || !NUMBER.test(token)) return null;
  const n = parseFloat(token);
  const scaled = token.endsWith("%") ? (n / 100) * full : n;
  return Number.isFinite(scaled) ? scaled : null;
}

function numbers(tokens: string[], full: number): number[] | null {
  const out: number[] = [];
  for (const token of tokens) {
    const n = percentOr(token, full);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

/** A hue in degrees, with an optional "deg" suffix. */
function hue(token: string | undefined): number | null {
  const m = HUE.exec(token ?? "");
  if (!m) return null;
  const degrees = parseFloat(m[1]);
  return Number.isFinite(degrees) ? degrees : null;
}

function rgbOfBase(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Every parenthesised call, found in one pass with a stack of open parentheses. */
function scanCalls(value: string): Call[] {
  const calls: Call[] = [];
  const stack: Call[] = [];
  let runStart = -1;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") {
      const start = runStart >= 0 ? runStart : i;
      const call = { name: value.slice(start, i).toLowerCase(), start, open: i, close: -1 };
      calls.push(call);
      stack.push(call);
    } else if (ch === ")") {
      const call = stack.pop();
      if (call) call.close = i;
    }
    runStart = WORD_CHAR.test(ch) ? (runStart >= 0 ? runStart : i) : -1;
  }
  return calls;
}

/** The words that sit outside every parenthesis, split on white space and commas. */
function topLevelWords(value: string): Found[] {
  const words: Found[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i <= value.length; i++) {
    const ch = i < value.length ? value[i] : " ";
    if (ch === "(") {
      depth++;
      start = -1;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      start = -1;
    } else if (depth === 0 && /[\s,]/.test(ch)) {
      if (start >= 0) words.push({ at: start, text: value.slice(start, i) });
      start = -1;
    } else if (depth === 0 && start < 0) {
      start = i;
    }
  }
  return words;
}
