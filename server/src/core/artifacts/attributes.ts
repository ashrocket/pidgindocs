import { appPath } from "../base-path";
import { editionSlug } from "../wire-names";

export const BRIDGE_CHANNEL = "artifact-bridge";
export const BRIDGE_VERSION = 1;
export const CORE_ATTRIBUTE_SLUG = "pidgin";

const SLUG_PATTERN = /^[a-z][a-z0-9]*$/;
const NONCE_PATTERN = /^[A-Za-z0-9-]{16,64}$/;

/** The slugs an attribute may be spelled with: the core's, then the edition's when it differs. */
export function attributePrefixes(): string[] {
  const slug = editionSlug();
  const prefixes = [CORE_ATTRIBUTE_SLUG];
  if (slug !== CORE_ATTRIBUTE_SLUG && SLUG_PATTERN.test(slug)) prefixes.push(slug);
  return prefixes;
}

/** Whether authored HTML carries a platform attribute (autoplay, on or scroller) on an element. */
export function contentUsesAttributes(content: string): boolean {
  const prefixes = attributePrefixes();
  const pattern = new RegExp(
    "<[a-zA-Z](?:[^>\"']|\"[^\"]*\"|'[^']*')*\\sdata-(?:" + prefixes.join("|") + ")-(?:autoplay|on|scroller)(?=[\\s=>/])",
    "i",
  );
  return pattern.test(content);
}

/** A frame nonce from the query string, or null when the value is not one. */
export function frameNonce(value: string | null): string | null {
  return value !== null && NONCE_PATTERN.test(value) ? value : null;
}

export interface AttributesBlockInput {
  base: string;
  artifactId: string;
  version: number;
  frame?: { nonce: string; parentOrigin: string };
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The script tag that loads the attribute runtime. */
export function attributesBlock(input: AttributesBlockInput): string {
  const pairs: Array<[string, string]> = [
    ["src", appPath(input.base, "/a/assets/attributes.js")],
    ["crossorigin", "anonymous"],
  ];
  const tail: Array<[string, string]> = [
    ["data-artifact-id", input.artifactId],
    ["data-version", String(input.version)],
    ["data-prefixes", attributePrefixes().join(" ")],
  ];
  if (input.frame) {
    tail.push(["data-bridge-nonce", input.frame.nonce]);
    tail.push(["data-parent-origin", input.frame.parentOrigin]);
  }
  const rendered = [
    ...pairs.map(([name, value]) => `${name}="${escapeAttribute(value)}"`),
    "defer",
    ...tail.map(([name, value]) => `${name}="${escapeAttribute(value)}"`),
  ].join(" ");
  return `<script ${rendered}></script>`;
}
