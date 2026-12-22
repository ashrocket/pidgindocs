/**
 * The guard on a customer's own model endpoint, against server-side request forgery.
 * It checks the text of a URL: https only, no credentials, port 443, no address literal,
 * no reserved or single-label name, and in `known_hosts` mode a host on the operator's list.
 * It cannot see what a name resolves to, so a public name that points at a private address
 * passes in `any_public_https` mode. That is why `known_hosts` is the default, and why the
 * code that calls an endpoint must use the returned `url` and must not follow redirects.
 */
import type { EndpointPolicy, Validated } from "./types";

const MAX_LENGTH = 2048;
const MAX_HOST_LENGTH = 253;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d+(\.\d+){3}$/;
const ALL_DIGITS = /^\d+$/;
const RESERVED_SUFFIXES = [
  "localhost", "local", "internal", "intranet", "lan", "home", "corp",
  "private", "test", "invalid", "example", "onion", "arpa",
];

/** True when `host` equals `pattern`, or `pattern` is `*.suffix` and `host` is a subdomain of `suffix`. */
export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p === "" || p === "*") return false;
  if (!p.startsWith("*.")) return h === p;
  const suffix = p.slice(2);
  return suffix !== "" && h.length > suffix.length && h.endsWith("." + suffix);
}

/** Decides whether a customer's endpoint URL may be called. Callers must use the returned `url`, never the text they were given. */
export function checkCustomerEndpoint(input: unknown, policy: EndpointPolicy): Validated<{ url: string; host: string }> {
  if (typeof input !== "string" || input.length === 0 || input.length > MAX_LENGTH) {
    return refuse("endpoint must be a URL of at most 2048 characters");
  }
  if (hasSpaceOrControl(input)) return refuse("endpoint must not contain spaces or control characters");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return refuse("endpoint is not a valid URL");
  }
  if (url.protocol !== "https:") return refuse("endpoint must use https");
  if (url.username !== "" || url.password !== "" || typedAuthority(input).includes("@")) {
    return refuse("endpoint must not contain credentials");
  }
  if (url.port !== "" && url.port !== "443") return refuse("endpoint must use port 443");
  if (url.hash !== "" || input.includes("#")) return refuse("endpoint must not contain a fragment");
  const host = cleanHost(url.hostname);
  if (!isPublicHostName(host)) return refuse("endpoint host must be a public host name");
  if (matchesAny(host, policy.blockedHosts)) return refuse("endpoint host is blocked");
  if (policy.mode === "known_hosts" && !matchesAny(host, policy.hosts)) {
    return refuse("endpoint host is not on the allowed list");
  }
  return { ok: true, value: { url: `https://${host}${url.pathname}${url.search}`, host } };
}

/** The text between the scheme and the path, as typed, so that an empty `@` is seen even though the parser drops it. */
function typedAuthority(input: string): string {
  const rest = input.slice(input.indexOf(":") + 1).replace(/^[/\\]+/, "");
  const end = rest.search(/[/\\?#]/);
  return end === -1 ? rest : rest.slice(0, end);
}

function refuse(message: string): { ok: false; errors: string[] } {
  return { ok: false, errors: [message] };
}

function hasSpaceOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function cleanHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

function isPublicHostName(host: string): boolean {
  if (host.startsWith("[") || IPV4.test(host)) return false;
  if (host === "" || host.length > MAX_HOST_LENGTH || !host.includes(".")) return false;
  const labels = host.split(".");
  if (!labels.every((label) => LABEL.test(label))) return false;
  if (ALL_DIGITS.test(labels[labels.length - 1])) return false;
  return !RESERVED_SUFFIXES.some((suffix) => host === suffix || host.endsWith("." + suffix));
}

function matchesAny(host: string, patterns: string[]): boolean {
  return patterns.some((pattern) => hostMatches(host, pattern));
}
