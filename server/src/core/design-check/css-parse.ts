import { decodeHTML, decodeHTMLAttribute } from "entities";

/** One declaration found in a stylesheet, with the rule it belongs to. */
export interface CssDeclaration {
  /** The rule's selector, white space collapsed, at most 1,000 characters. "" outside any rule. */
  selector: string;
  /** Lower case, except custom properties ("--Name" keeps its case). */
  property: string;
  /** Trimmed, with "!important" removed. */
  value: string;
  /** 1-based line of the property name in the input. */
  line: number;
  /** The innermost enclosing at-rule prelude, at most 1,000 characters. */
  atRule?: string;
}

/** Page content taken from an HTML document, ready for the style checks. */
export interface HtmlStyles {
  title: string;
  /** Visible text, at most 8_000 characters. */
  text: string;
  /** Contents of every <style> element, in order. */
  inlineCss: string[];
  /** Values of style="" attributes, at most 2_000 of them. */
  styleAttributes: string[];
  /** True when the document had more than 2_000 style attributes and the rest were not read. */
  styleAttributesCut: boolean;
  /** True when the tag cap or the walk budget ended the scan before the end of the HTML. */
  scanCut: boolean;
  /** Absolute https URLs of linked stylesheets, at most 12, no duplicates. */
  stylesheetUrls: string[];
}

const MAX_INPUT_CHARS = 2_000_000;
const MAX_DEPTH = 32;
/** parseCss stops after this many declarations. */
const MAX_DECLARATIONS = 20_000;
const MAX_SELECTOR_CHARS = 1_000;
const GROUPING_AT_RULE = /^@(?:media|supports|layer|container|scope)(?![\w-])/i;
const MAX_STYLE_ATTRIBUTES = 2_000;
const MAX_STYLESHEETS = 12;
const MAX_TITLE = 200;
const MAX_TEXT = 8_000;
const MAX_IMPORTS = 4;
const MAX_TAG_NAME = 40;
/** htmlTags yields at most this many items per document by default. */
const DEFAULT_MAX_TAGS = 150_000;
const MAX_TAG_CHARS = 8_000;
const MAX_ATTRIBUTES = 60;
const MAX_RESOLVED = 2_000;
const MAX_SUBSTITUTIONS = 200;
/** Elements whose content is raw text: the scanner does not read tags inside them. */
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "title"]);
/** Elements whose content is left out of the visible text. */
const SKIPPED_ELEMENTS = new Set(["script", "style", "svg", "noscript", "template", "head", "title"]);
const BASE_SELECTORS = new Set([":root", "html", "body"]);

interface Statement {
  prelude: string;
  line: number;
  /** Present when the statement is followed by a block. */
  body?: Statement[];
}

interface Source {
  text: string;
  /** Offsets where each line starts, for line numbers. */
  starts: number[];
}

interface RuleContext {
  selector: string;
  atRule?: string;
}

/** One tag, comment or declaration found by htmlTags. Comments have name "#comment". */
export interface HtmlTag {
  name: string;
  /** Raw attribute text between the tag name and the closing ">". */
  attrs: string;
  start: number;
  end: number;
  closing: boolean;
}

/** Shared work counter for the tag scanner, so hostile input cannot make it quadratic. */
interface ScanBudget {
  steps: number;
  /** Index of the next ">" at or after the last search start, -2 before the first search, -1 when none. */
  nextGt: number;
  exhausted: boolean;
}

/**
 * Parses stylesheet text into declarations. Tolerant: malformed input never throws.
 * Stops after 20,000 declarations, and cuts each selector and at-rule prelude to 1,000 characters.
 */
export function parseCss(text: string): CssDeclaration[] {
  const clean = stripComments(text.slice(0, MAX_INPUT_CHARS));
  const src: Source = { text: clean, starts: lineStarts(clean) };
  const { statements } = readBlock(src, 0, 0, false);
  const out: CssDeclaration[] = [];
  collect(statements, { selector: "" }, out);
  return out;
}

/** Maps each custom property to its base-theme value, or to its first value when no base definition exists. */
export function customProperties(decls: CssDeclaration[]): Map<string, string> {
  const preferred = new Map<string, string>();
  const fallback = new Map<string, string>();
  for (const decl of decls) {
    if (!decl.property.startsWith("--")) continue;
    if (!decl.atRule && isBaseSelector(decl.selector)) {
      preferred.set(decl.property, decl.value);
    } else if (!fallback.has(decl.property)) {
      fallback.set(decl.property, decl.value);
    }
  }
  for (const [name, value] of fallback) {
    if (!preferred.has(name)) preferred.set(name, value);
  }
  return preferred;
}

/**
 * Replaces var(--name) and var(--name, fallback) with known values, up to depth levels of nesting.
 * Output stops at 2,000 characters and after 200 substitutions; the rest of the text is left as it is.
 */
export function resolveVars(value: string, vars: Map<string, string>, depth = 8): string {
  return expandVars(value, vars, depth, { substitutions: 0 });
}

/** Reads the title, styles and linked stylesheets from an HTML document in one pass. */
export function stylesFromHtml(html: string, baseUrl: string): HtmlStyles {
  const lower = asciiLower(html);
  let title = "";
  let titleSeen = false;
  let baseHref: string | undefined;
  const inlineCss: string[] = [];
  const styleAttributes: string[] = [];
  let styleAttributesCut = false;
  const rawLinks: string[] = [];
  const scan = { cut: false };
  // Inside <template> the markup is inert: nothing in it applies to the page.
  let templateDepth = 0;

  for (const tag of htmlTags(html, undefined, scan)) {
    if (tag.name === "template") {
      templateDepth = tag.closing ? Math.max(0, templateDepth - 1) : templateDepth + 1;
      continue;
    }
    if (tag.closing || tag.name === "#comment" || templateDepth > 0) continue;
    const attrs = attributes(tag.attrs);
    if (tag.name === "base" && baseHref === undefined) {
      baseHref = attrs.get("href");
    } else if (tag.name === "title" && !titleSeen) {
      titleSeen = true;
      title = collapse(decodeHTML(elementContent(html, lower, tag))).slice(0, MAX_TITLE);
    } else if (tag.name === "style" && !isPrintOnly(attrs)) {
      inlineCss.push(elementContent(html, lower, tag));
    } else if (tag.name === "link" && !isPrintOnly(attrs)) {
      const href = attrs.get("href");
      if (href !== undefined && isStylesheetRel(attrs.get("rel") ?? "")) rawLinks.push(href);
    }
    const style = attrs.get("style")?.trim();
    if (style) {
      if (styleAttributes.length < MAX_STYLE_ATTRIBUTES) styleAttributes.push(style);
      else styleAttributesCut = true;
    }
  }

  const base = (baseHref !== undefined ? resolveUrl(baseHref, baseUrl) : undefined) ?? baseUrl;
  const stylesheetUrls: string[] = [];
  for (const href of rawLinks) {
    if (stylesheetUrls.length >= MAX_STYLESHEETS) break;
    const url = resolveHttps(href, base);
    if (url && !stylesheetUrls.includes(url)) stylesheetUrls.push(url);
  }

  const textScan = { cut: false };
  return {
    title,
    text: visibleText(html, textScan),
    inlineCss,
    styleAttributes,
    styleAttributesCut,
    scanCut: scan.cut || textScan.cut,
    stylesheetUrls,
  };
}

/** True for a link or style element whose media attribute is exactly "print". */
function isPrintOnly(attrs: Map<string, string>): boolean {
  return attrs.get("media")?.trim() === "print";
}

/** True when the rel tokens include "stylesheet" and not "alternate". */
function isStylesheetRel(rel: string): boolean {
  const tokens = rel.toLowerCase().split(/\s+/);
  return tokens.includes("stylesheet") && !tokens.includes("alternate");
}

/**
 * Lists the https URLs of @import statements in stylesheet text, resolved against baseUrl.
 * Returns at most `limit` distinct URLs (default 4).
 */
export function importUrls(cssText: string, baseUrl: string, limit = MAX_IMPORTS): string[] {
  const urls: string[] = [];
  const pattern = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|"([^"]*)"|'([^']*)')/gi;
  const clean = stripComments(cssText.slice(0, MAX_INPUT_CHARS));
  for (const match of clean.matchAll(pattern)) {
    if (urls.length >= limit) break;
    const raw = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
    if (!raw) continue;
    const url = resolveHttps(raw, baseUrl);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * Reads the attributes of a tag's raw attribute text in one pass. Names are lower-cased,
 * the first of a repeated name wins, and at most 60 attributes are read.
 */
export function attributes(attrs: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  let count = 0;
  while (i < attrs.length && count < MAX_ATTRIBUTES) {
    while (i < attrs.length && (isSpace(attrs.charAt(i)) || attrs.charAt(i) === "/")) i++;
    if (i >= attrs.length) break;
    const nameStart = i;
    while (i < attrs.length && !isSpace(attrs.charAt(i)) && attrs.charAt(i) !== "=" && attrs.charAt(i) !== "/") i++;
    const name = attrs.slice(nameStart, i).toLowerCase();
    while (i < attrs.length && isSpace(attrs.charAt(i))) i++;
    let value = "";
    if (attrs.charAt(i) === "=") {
      i++;
      while (i < attrs.length && isSpace(attrs.charAt(i))) i++;
      const quote = attrs.charAt(i);
      if (quote === '"' || quote === "'") {
        const close = attrs.indexOf(quote, i + 1);
        const end = close < 0 ? attrs.length : close;
        value = attrs.slice(i + 1, end);
        i = end + 1;
      } else {
        const valueStart = i;
        while (i < attrs.length && !isSpace(attrs.charAt(i))) i++;
        value = attrs.slice(valueStart, i);
      }
    }
    count++;
    if (name !== "" && !map.has(name)) map.set(name, decodeHTMLAttribute(value));
  }
  return map;
}

/**
 * Walks the HTML once and yields each tag, comment and declaration in order, as
 * { name, attrs, start, end, closing }. Names are lower case; comments are yielded with name
 * "#comment" and "<!" / "<?" constructs with "#declaration". Bounds:
 * - at most maxTags items (default 150,000) are yielded;
 * - a tag gives up if its ">" is not found within 8,000 characters of its "<" (quoted values
 *   are skipped while looking), and the "<" is then passed over;
 * - the total characters walked while looking for tag ends is capped at 4 × html.length + 100,000,
 *   after which the scan stops and yields nothing more.
 * Raw-text elements (script, style, title) are yielded as opening tags and their content is skipped.
 * When the tag cap or the walk budget ends the scan early and markup remains, `state.cut` is set
 * to true (the optional state argument is written, never read).
 */
export function* htmlTags(
  html: string,
  maxTags = DEFAULT_MAX_TAGS,
  state?: { cut: boolean },
): Generator<HtmlTag> {
  const lower = asciiLower(html);
  const budget: ScanBudget = { steps: html.length * 4 + 100_000, nextGt: -2, exhausted: false };
  let pos = 0;
  let yielded = 0;
  for (;;) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return;
    if (yielded >= maxTags) {
      if (state) state.cut = true;
      return;
    }
    pos = lt + 1;
    let tag: HtmlTag | undefined;
    if (html.startsWith("<!--", lt)) {
      const close = html.indexOf("-->", lt + 4);
      const end = close < 0 ? html.length : close + 3;
      tag = { name: "#comment", attrs: "", start: lt, end, closing: false };
    } else if (html.charAt(lt + 1) === "!" || html.charAt(lt + 1) === "?") {
      const close = html.indexOf(">", lt + 2);
      const end = close < 0 ? html.length : close + 1;
      tag = { name: "#declaration", attrs: "", start: lt, end, closing: false };
    } else {
      tag = readElementTag(html, lt, budget);
      if (budget.exhausted) {
        if (state) state.cut = true;
        return;
      }
    }
    if (!tag) continue;
    yielded++;
    pos = tag.end;
    if (!tag.closing && RAW_TEXT_ELEMENTS.has(tag.name)) {
      // Skip to the closing tag, so markup inside raw text is not read as tags.
      const close = lower.indexOf(`</${tag.name}`, tag.end);
      pos = close < 0 ? html.length : close;
    }
    yield tag;
  }
}

function readElementTag(html: string, lt: number, budget: ScanBudget): HtmlTag | undefined {
  let i = lt + 1;
  const closing = html.charAt(i) === "/";
  if (closing) i++;
  if (!/[a-zA-Z]/.test(html.charAt(i))) return undefined;
  const nameStart = i;
  while (i < html.length && i - nameStart < MAX_TAG_NAME && /[a-zA-Z0-9-]/.test(html.charAt(i))) i++;
  const name = html.slice(nameStart, i).toLowerCase();
  const end = tagEnd(html, i, lt, budget);
  if (end < 0) return undefined;
  return { name, attrs: html.slice(i, end - 1), start: lt, end, closing };
}

/** Finds the ">" that closes a tag, honouring quoted attribute values. Returns the index after it, or -1. */
function tagEnd(html: string, from: number, lt: number, budget: ScanBudget): number {
  const windowEnd = Math.min(html.length, lt + MAX_TAG_CHARS);
  if (budget.nextGt === -2 || (budget.nextGt >= 0 && budget.nextGt < from)) {
    budget.nextGt = html.indexOf(">", from);
  }
  // No ">" before the window ends: the tag cannot close, so do not walk it.
  if (budget.nextGt < 0 || budget.nextGt >= windowEnd) return -1;
  let quote = "";
  for (let j = from; j < windowEnd; j++) {
    if (--budget.steps <= 0) {
      budget.exhausted = true;
      return -1;
    }
    const ch = html.charAt(j);
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return j + 1;
    }
  }
  return -1;
}

/** Content of a raw-text element, from its opening tag to its closing tag (or the end). */
function elementContent(html: string, lower: string, tag: HtmlTag): string {
  const close = lower.indexOf(`</${tag.name}`, tag.end);
  return html.slice(tag.end, close < 0 ? html.length : close);
}

/** Visible text of an HTML document: no scripts, styles, head, comments or tags. */
function visibleText(html: string, scan: { cut: boolean }): string {
  const lower = asciiLower(html);
  let out = "";
  let at = 0;
  for (const tag of htmlTags(html, undefined, scan)) {
    if (tag.start < at) continue;
    out += `${html.slice(at, tag.start)} `;
    at = tag.end;
    if (!tag.closing && SKIPPED_ELEMENTS.has(tag.name)) {
      const close = lower.indexOf(`</${tag.name}`, tag.end);
      if (close < 0) {
        at = html.length;
      } else {
        const closeEnd = html.indexOf(">", close);
        at = closeEnd < 0 ? html.length : closeEnd + 1;
      }
    }
  }
  // After an early stop the markup that follows is not read, so none of it is added as text.
  if (!scan.cut) out += html.slice(at);
  return collapse(decodeHTML(out)).slice(0, MAX_TEXT);
}

/** Lower-cases ASCII letters only, so indexes into the result match the input. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (match) => match.toLowerCase());
}

function expandVars(value: string, vars: Map<string, string>, depth: number, budget: { substitutions: number }): string {
  if (depth <= 0) return clip(value);
  let out = "";
  let last = 0;
  const pattern = /var\(/gi;
  let match: RegExpExecArray | null;
  while (out.length < MAX_RESOLVED && budget.substitutions < MAX_SUBSTITUTIONS && (match = pattern.exec(value)) !== null) {
    const start = match.index;
    const close = matchingParen(value, start + 3);
    if (close < 0) break;
    budget.substitutions++;
    out += value.slice(last, start);
    const inner = value.slice(start + 4, close);
    const comma = topLevelComma(inner);
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    const replacement = vars.get(name) ?? fallback;
    out += replacement === undefined ? value.slice(start, close + 1) : expandVars(replacement, vars, depth - 1, budget);
    last = close + 1;
    pattern.lastIndex = last;
  }
  return clip(out + value.slice(last));
}

function clip(text: string): string {
  return text.length > MAX_RESOLVED ? text.slice(0, MAX_RESOLVED) : text;
}

/** Replaces comments with spaces, keeping newlines so line numbers stay right. Text in quotes is left alone. */
function stripComments(text: string): string {
  const parts: string[] = [];
  let segmentStart = 0;
  let quote = "";
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "/" && text.charAt(i + 1) === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      parts.push(text.slice(segmentStart, i));
      parts.push(text.slice(i, end).replace(/[^\n]/g, " "));
      i = end;
      segmentStart = end;
      continue;
    }
    i++;
  }
  parts.push(text.slice(segmentStart));
  return parts.join("");
}

/** Reads statements up to the matching "}" (nested) or the end of the text. */
function readBlock(src: Source, from: number, depth: number, nested: boolean): { statements: Statement[]; end: number } {
  const text = src.text;
  const out: Statement[] = [];
  let stmtStart = from;
  let quote = "";
  let parens = 0;
  let i = from;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      parens++;
    } else if (ch === ")") {
      if (parens > 0) parens--;
    } else if (parens === 0 && ch === ";") {
      pushStatement(out, src, stmtStart, i);
      stmtStart = i + 1;
    } else if (parens === 0 && ch === "{") {
      if (depth >= MAX_DEPTH) {
        i = skipBlock(text, i + 1);
        stmtStart = i;
        continue;
      }
      const inner = readBlock(src, i + 1, depth + 1, true);
      pushStatement(out, src, stmtStart, i, inner.statements);
      i = inner.end;
      stmtStart = i;
      continue;
    } else if (parens === 0 && ch === "}") {
      if (nested) {
        pushStatement(out, src, stmtStart, i);
        return { statements: out, end: i + 1 };
      }
      stmtStart = i + 1;
    }
    i++;
  }
  pushStatement(out, src, stmtStart, text.length);
  return { statements: out, end: text.length };
}

function pushStatement(out: Statement[], src: Source, from: number, to: number, body?: Statement[]): void {
  const prelude = collapse(src.text.slice(from, to));
  if (prelude === "") return;
  let first = from;
  while (first < to && isSpace(src.text.charAt(first))) first++;
  out.push({ prelude, line: lineOf(src.starts, first), ...(body ? { body } : {}) });
}

/** Returns the index just after the "}" that closes a block whose content starts at from. */
function skipBlock(text: string, from: number): number {
  let depth = 1;
  let quote = "";
  for (let i = from; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function collect(statements: Statement[], ctx: RuleContext, out: CssDeclaration[]): void {
  for (const st of statements) {
    if (out.length >= MAX_DECLARATIONS) return;
    if (st.body === undefined) {
      if (!st.prelude.startsWith("@")) addDeclaration(st, ctx, out);
      continue;
    }
    if (st.prelude.startsWith("@")) {
      // Only grouping at-rules hold rules; other at-rule blocks (@font-face, @keyframes) are skipped.
      if (GROUPING_AT_RULE.test(st.prelude)) {
        const atRule = st.prelude.slice(0, MAX_SELECTOR_CHARS);
        collect(st.body, { selector: ctx.selector, atRule }, out);
      }
      continue;
    }
    const selector = nestedSelector(ctx.selector, st.prelude.slice(0, MAX_SELECTOR_CHARS));
    collect(st.body, { selector, atRule: ctx.atRule }, out);
  }
}

function addDeclaration(st: Statement, ctx: RuleContext, out: CssDeclaration[]): void {
  const colon = st.prelude.indexOf(":");
  if (colon < 0) return;
  const rawProperty = st.prelude.slice(0, colon).trim();
  if (rawProperty === "") return;
  const property = rawProperty.startsWith("--") ? rawProperty : rawProperty.toLowerCase();
  const value = st.prelude
    .slice(colon + 1)
    .replace(/!\s*important\s*$/i, "")
    .trim();
  if (value === "") return;
  out.push({
    selector: ctx.selector,
    property,
    value,
    line: st.line,
    ...(ctx.atRule ? { atRule: ctx.atRule } : {}),
  });
}

/** CSS nesting: "&" stands for the parent selector, anything else is a descendant. Built from the cut parent. */
function nestedSelector(parent: string, own: string): string {
  let joined: string;
  if (parent === "") joined = own;
  else if (own.startsWith("&")) joined = parent + own.slice(1);
  else joined = `${parent} ${own}`;
  return collapse(joined).slice(0, MAX_SELECTOR_CHARS);
}

function isBaseSelector(selector: string): boolean {
  return selector.split(",").some((part) => BASE_SELECTORS.has(part.trim().toLowerCase()));
}

function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function topLevelComma(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) return i;
  }
  return -1;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineOf(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function resolveUrl(raw: string, base: string): string | undefined {
  try {
    return new URL(raw, base).toString();
  } catch {
    return undefined;
  }
}

function resolveHttps(raw: string, base: string): string | undefined {
  const url = resolveUrl(raw, base);
  return url !== undefined && url.startsWith("https://") ? url : undefined;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
