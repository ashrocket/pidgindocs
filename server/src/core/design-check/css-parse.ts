// Stylesheet and HTML reading for the design check. The stylesheet half is written in Rust:
// server/rust/src/design_check/css_parse.rs.

import { decodeHTML, decodeHTMLAttribute } from "entities";
import * as rust from "../wasm";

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
/** Elements whose content is raw text: the scanner does not read tags inside them. */
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "title"]);
/** Elements whose content is left out of the visible text. */
const SKIPPED_ELEMENTS = new Set(["script", "style", "svg", "noscript", "template", "head", "title"]);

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
export const parseCss = (text: string): CssDeclaration[] => rust.parseCss(text);

/** Maps each custom property to its base-theme value, or to its first value when no base definition exists. */
export const customProperties = (decls: CssDeclaration[]): Map<string, string> =>
  new Map(rust.customProperties(decls.filter((d) => d.property.startsWith("--"))));

/** Replaces the var() references in one value with known values. */
export const resolveVars = (value: string, vars: Map<string, string>): string =>
  resolveAllVars([value], vars)[0];

/** Replaces the var() references in many values. Faster than one call for each value. */
export const resolveAllVars = (values: string[], vars: Map<string, string>): string[] =>
  rust.resolveVars(values, vars);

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
  for (const raw of rust.importTargets(cssText)) {
    if (urls.length >= limit) break;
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
