// Stylesheet and HTML reading for the design check, written in Rust:
// server/rust/src/design_check/css_parse.rs and html.rs.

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
  /** True when a limit ended the scan before the end of the HTML. */
  scanCut: boolean;
  /** Absolute https URLs of linked stylesheets, at most 12, no duplicates. */
  stylesheetUrls: string[];
}

/** One tag, comment or declaration. Comments have name "#comment". */
export interface HtmlTag {
  name: string;
  /** Raw attribute text between the tag name and the closing ">". */
  attrs: string;
  closing: boolean;
}

/** Parses stylesheet text into at most 20,000 declarations. Malformed input never throws. */
export const parseCss = (text: string): CssDeclaration[] => rust.parseCss(text);

/** Maps each custom property to its base-theme value, or to its first value when no base definition exists. */
export const customProperties = (decls: CssDeclaration[]): Map<string, string> =>
  new Map(rust.customProperties(decls));

/** Replaces var(--name) and var(--name, fallback) with known values. */
export const resolveVars = (value: string, vars: Map<string, string>): string => rust.resolveVars(value, vars);

/** Reads the title, styles, visible text and linked stylesheets from an HTML document. */
export const stylesFromHtml = (html: string, baseUrl: string): HtmlStyles => rust.stylesFromHtml(html, baseUrl);

/** The distinct https URLs of @import statements in stylesheet text, resolved against baseUrl. */
export const importUrls = (cssText: string, baseUrl: string, limit = 4): string[] =>
  rust.importUrls(cssText, baseUrl, limit);

/** The links of an HTML document, from its first 300,000 characters and at most 2,000 of them. */
export const linksInHtml = (html: string): { href: string; text: string }[] => rust.linksInHtml(html);

/** Every tag, comment and declaration in order, at most 150,000. Raw text elements are not read inside. */
export const htmlTags = (html: string): HtmlTag[] => rust.htmlTags(html);

/** The attributes in a tag's raw attribute text. Names are lower case; the first of a repeated name wins. */
export const attributes = (attrs: string): Map<string, string> => new Map(rust.attributes(attrs));
