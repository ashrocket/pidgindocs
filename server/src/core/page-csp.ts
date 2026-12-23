/**
 * Headers for a first-party HTML page that runs its own scripts.
 *
 * Only a script that carries the page nonce runs, so an injected inline script or
 * event-handler attribute stays inert. Styles stay inline. withWebTranslation
 * (web/translation.ts) leaves a style-src with 'unsafe-inline' alone and reuses the
 * script nonce.
 *
 * frame-ancestors 'self' keeps another site from framing a signed-in page (clickjacking).
 * Same-origin framing stays allowed.
 */
export function pageCsp(nonce: string): string {
  return `script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'`;
}

export function pageHeaders(nonce: string): Record<string, string> {
  return { "Content-Type": "text/html", "Content-Security-Policy": pageCsp(nonce) };
}
