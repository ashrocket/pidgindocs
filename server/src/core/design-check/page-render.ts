// Renders a public page in Cloudflare's headless browser and reads the computed styles of what is
// visible. The URL and the page are untrusted. Request interception covers the page and its dedicated
// workers, but not service workers, WebSocket connections or pop-up windows. The session closes at the
// render deadline, and the browser runs in Cloudflare's Browser Rendering service, outside this deployment.
import type { Env } from "../types";
import { DesignCheckError } from "./types";
import type { StyleUse, SubjectEvidence } from "./types";
import { checkPublicUrl } from "./fetch-guard";
import type { GuardOptions } from "./fetch-guard";
import { categoryForProperty, normalizeForCategory } from "./values";
import { mergeUses } from "./census-static";
import { launchBrowser } from "./browser-launch";

export interface RawStyle { property: string; value: string; count: number; samples: string[] }
export interface PageCensus { title: string; elements: number; textLength: number; raw: RawStyle[] }
export interface RenderedPage extends PageCensus { finalUrl: string; blockedRequests: number }

// Minimal views of the browser API, so tests can pass fakes.
export interface RequestLike { url(): string; continue(): Promise<void>; abort(): Promise<void> }
export interface PageLike {
  setViewport(v: { width: number; height: number }): Promise<void>;
  setRequestInterception(on: boolean): Promise<void>;
  on(event: "request", handler: (req: RequestLike) => void): unknown;
  on(event: "dialog", handler: (dialog: DialogLike) => void): unknown;
  goto(url: string, opts: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  url(): string;
  evaluate(script: string): Promise<unknown>;
}
export interface DialogLike { dismiss(): Promise<void> }
export interface BrowserLike { newPage(): Promise<PageLike>; close(): Promise<void> }
export type Launcher = (binding: Fetcher) => Promise<BrowserLike>;

/** Options for one render. `settleMs` is the wait for fonts and late styles; tests pass 0. */
export type RenderOptions = GuardOptions & { timeoutMs?: number; settleMs?: number };

export interface PageRenderer {
  /** Renders the page and returns what its visible elements use. Refusals are DesignCheckError. */
  render(url: string, opts?: RenderOptions): Promise<RenderedPage>;
}

const RENDER_TIMEOUT_MS = 30_000;
const GOTO_TIMEOUT_MS = 20_000;
const SETTLE_MS = 1200;
const TOO_SLOW = "The page took too long to render.";
const RENDER_FAILED = "The page could not be rendered.";

/**
 * Reads the visible styles of a document. It is turned into text and run inside the page, so it
 * must use only its parameters and built-ins: no helpers, no enums, nothing defined outside it.
 */
export function collectStyles(doc: any, styleOf: (el: any, pseudo: string | null) => any): PageCensus {
  var SKIP = ["SCRIPT", "STYLE", "HEAD", "META", "LINK", "TITLE", "NOSCRIPT", "TEMPLATE", "BR", "BASE"];
  var SVG = ["path", "circle", "rect", "line", "polygon", "polyline", "ellipse", "text"];
  var SIDES = ["Top", "Right", "Bottom", "Left"];
  var map = new Map<string, RawStyle>();
  var list: RawStyle[] = [];

  // Helpers are methods of one object literal. The bundler's keep-names pass wraps inner function
  // declarations and variable-assigned functions in a helper the page does not have; methods do not get wrapped.
  var h = {
    note(property: string, value: string, sample: string): void {
      if (!value) return;
      var key = property + "|" + value;
      var entry = map.get(key);
      if (!entry) {
        entry = { property: property, value: value, count: 0, samples: [] };
        map.set(key, entry);
        list.push(entry);
      }
      entry.count++;
      if (entry.samples.length < 3 && entry.samples.indexOf(sample) < 0) entry.samples.push(sample);
    },
    ownText(el: any): string {
      var text = "";
      for (var c = 0; c < el.childNodes.length; c++) {
        if (el.childNodes[c].nodeType === 3) text += el.childNodes[c].textContent || "";
      }
      return text;
    },
    sampleOf(el: any, tag: string, text: string): string {
      var out = tag;
      var names = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 2) : [];
      for (var i = 0; i < names.length; i++) out += "." + names[i];
      if (text) out += ' "' + text.replace(/\s+/g, " ").trim().slice(0, 30) + '"';
      return out;
    },
  };

  var all = doc.querySelectorAll("*");
  var limit = Math.min(all.length, 6000);
  var elements = 0;
  for (var i = 0; i < limit; i++) {
    var el = all[i];
    var tag = String(el.tagName).toUpperCase();
    if (SKIP.indexOf(tag) >= 0) continue;
    if (el.getClientRects().length === 0) continue;
    var s = styleOf(el, null);
    if (s.visibility === "hidden" || s.opacity === "0") continue;
    elements++;

    var lower = tag.toLowerCase();
    var text = h.ownText(el);
    var hasText = text.trim() !== "";
    var sample = h.sampleOf(el, lower, hasText ? text : "");
    var bg = s.backgroundColor || "";
    var hasBg = bg !== "" && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";

    if (hasText) {
      h.note("color", s.color, sample);
      h.note("font-family", s.fontFamily, sample);
      h.note("font-size", s.fontSize, sample);
      h.note("font-weight", s.fontWeight, sample);
    }
    if (hasBg) h.note("background-color", bg, sample);

    // A border counts only when it is drawn: a width above zero and a style other than none or hidden.
    var hasBorder = false;
    var seen: string[] = [];
    for (var k = 0; k < SIDES.length; k++) {
      var width = s["border" + SIDES[k] + "Width"];
      var style = s["border" + SIDES[k] + "Style"];
      if (!width || width === "0px" || style === "none" || style === "hidden") continue;
      var colour = s["border" + SIDES[k] + "Color"];
      hasBorder = true;
      if (seen.indexOf(colour) < 0) {
        seen.push(colour);
        h.note("border-color", colour, sample);
      }
    }

    if (SVG.indexOf(lower) >= 0) {
      if (s.fill !== "none") h.note("fill", s.fill, sample);
      if (s.stroke !== "none") h.note("stroke", s.stroke, sample);
    }

    // A radius only means something on a box that has a background or a border.
    var radius = s.borderTopLeftRadius;
    if (radius && radius !== "0px" && (hasBg || hasBorder)) h.note("border-radius", radius, sample);
  }

  var raw: RawStyle[] = list;
  raw.sort(function (a, b) {
    return b.count - a.count;
  });
  var title = typeof doc.title === "string" ? doc.title.slice(0, 200) : "";
  var textLength = doc.body && typeof doc.body.innerText === "string" ? doc.body.innerText.length : 0;
  return { title: title, elements: elements, textLength: textLength, raw: raw.slice(0, 400) };
}

/** The script to evaluate in the page: collectStyles with the real computed-style lookup. */
export function collectScript(): string {
  // The Worker bundle wraps named functions in __name(...) calls. That helper does not exist in the
  // page, so the script defines it as an identity function.
  return `(() => { const __name = (f) => f; return (${collectStyles.toString()})(document, (el, pseudo) => getComputedStyle(el, pseudo)); })()`;
}

/** The renderer for this deployment, or null when the Browser Rendering binding is not configured. */
export function browserRenderer(env: Env, launch: Launcher = launchWithPuppeteer): PageRenderer | null {
  const binding = env.BROWSER;
  if (!binding) return null;
  return {
    render: (url, opts = {}) => renderPage(url, binding, launch, opts),
  };
}

// The library is loaded on first use (see browser-launch.js), so deployments and tests without the
// binding never load it.
async function launchWithPuppeteer(binding: Fetcher): Promise<BrowserLike> {
  return (await launchBrowser(binding)) as BrowserLike;
}

/** One browser session, so the timeout can close it while the render is still waiting. */
interface Session {
  browser?: BrowserLike;
  stopped: boolean;
}

async function renderPage(url: string, binding: Fetcher, launch: Launcher, opts: RenderOptions): Promise<RenderedPage> {
  checkPublicUrl(url, opts);
  const timeoutMs = opts.timeoutMs ?? RENDER_TIMEOUT_MS;
  const session: Session = { stopped: false };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DesignCheckError(TOO_SLOW, 504, "render_failed"));
      void closeSession(session);
    }, timeoutMs);
  });
  try {
    return await Promise.race([capture(url, binding, launch, opts, session), deadline]);
  } catch (err) {
    if (err instanceof DesignCheckError) throw err;
    throw new DesignCheckError(RENDER_FAILED, 502, "render_failed");
  } finally {
    clearTimeout(timer);
  }
}

async function capture(
  url: string,
  binding: Fetcher,
  launch: Launcher,
  opts: RenderOptions,
  session: Session,
): Promise<RenderedPage> {
  try {
    session.browser = await launch(binding);
    // The deadline may have passed while the browser was starting; stop before doing more work.
    if (session.stopped) throw new DesignCheckError(TOO_SLOW, 504, "render_failed");
    const page = await session.browser.newPage();
    const blocked = { count: 0 };
    await page.setViewport({ width: 1440, height: 900 });
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      void answerRequest(req, opts, blocked);
    });
    // A dialog waits for an answer, which would stall the render until the deadline.
    page.on("dialog", (dialog) => {
      void dismissDialog(dialog);
    });
    await page.goto(url, { waitUntil: "load", timeout: GOTO_TIMEOUT_MS });
    await delay(opts.settleMs ?? SETTLE_MS);
    checkPublicUrl(page.url(), opts);
    const census = readCensus(await page.evaluate(collectScript()));
    return { ...census, finalUrl: page.url(), blockedRequests: blocked.count };
  } finally {
    await closeSession(session);
  }
}

// Every request gets exactly one answer, so the page never waits on a request that was ignored.
async function answerRequest(req: RequestLike, opts: GuardOptions, blocked: { count: number }): Promise<void> {
  let allowed = false;
  try {
    allowed = allowedRequest(req.url(), opts);
  } catch {
    allowed = false;
  }
  if (!allowed) blocked.count++;
  try {
    if (allowed) await req.continue();
    else await req.abort();
  } catch {
    // The page may already have closed; there is nothing left to answer.
  }
}

function allowedRequest(url: string, opts: GuardOptions): boolean {
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  try {
    checkPublicUrl(url, opts);
    return true;
  } catch {
    return false;
  }
}

async function dismissDialog(dialog: DialogLike): Promise<void> {
  try {
    await dialog.dismiss();
  } catch {
    // The dialog may already be gone.
  }
}

async function closeSession(session: Session): Promise<void> {
  session.stopped = true;
  const browser = session.browser;
  session.browser = undefined;
  if (!browser) return;
  try {
    await browser.close();
  } catch {
    // The browser may already be gone.
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Checks the census from the page, which is untrusted, and drops or cuts anything that does not fit. */
function readCensus(value: unknown): PageCensus {
  const obj: Record<string, unknown> = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const raw: RawStyle[] = [];
  if (Array.isArray(obj.raw)) {
    for (const item of obj.raw.slice(0, 400)) {
      const clean = readStyle(item);
      if (clean) raw.push(clean);
    }
  }
  return {
    title: typeof obj.title === "string" ? obj.title.slice(0, 200) : "",
    elements: finiteOrZero(obj.elements),
    textLength: finiteOrZero(obj.textLength),
    raw,
  };
}

function readStyle(item: unknown): RawStyle | null {
  if (!item || typeof item !== "object") return null;
  const o = item as Record<string, unknown>;
  if (typeof o.property !== "string" || typeof o.value !== "string") return null;
  if (typeof o.count !== "number" || !Number.isFinite(o.count) || o.count <= 0) return null;
  const samples = Array.isArray(o.samples) ? o.samples.slice(0, 3) : null;
  if (!samples || !samples.every((s) => typeof s === "string")) return null;
  return {
    property: o.property.slice(0, 300),
    value: o.value.slice(0, 300),
    count: o.count,
    samples: (samples as string[]).map((s) => s.slice(0, 120)),
  };
}

function finiteOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Turns rendered styles into the uses the design check compares, with the same normalising as the static pages. */
export function usesFromRendered(raw: RawStyle[]): StyleUse[] {
  const lists: StyleUse[][] = [];
  for (const item of raw) {
    const category = categoryForProperty(item.property);
    if (!category) continue;
    const values = normalizeForCategory(category, item.value);
    const isColour = category === "color";
    lists.push(
      values.map((value) => ({
        category,
        property: item.property,
        value,
        raw: isColour ? value : item.value.slice(0, 80),
        count: item.count,
        samples: item.samples,
      })),
    );
  }
  return mergeUses(lists);
}

/** True when two addresses have the same origin, path and query. The hash is ignored; an address that does not parse is compared as text. */
function sameAddress(a: string, b: string): boolean {
  try {
    const first = new URL(a);
    const second = new URL(b);
    return first.origin === second.origin && first.pathname === second.pathname && first.search === second.search;
  } catch {
    return a === b;
  }
}

/** The evidence the design check reads for a rendered page, with notes the report can show. */
export function evidenceFromRendered(url: string, page: RenderedPage): SubjectEvidence {
  const notes = [`Rendered in a browser at 1440 by 900: ${page.elements} visible elements.`];
  if (page.elements < 5 || page.textLength < 20) {
    notes.push("The page rendered almost nothing. It may need sign-in, or it may refuse automated browsers.");
  }
  if (page.blockedRequests > 0) {
    notes.push(`${page.blockedRequests} requests to addresses that are not public https were blocked.`);
  }
  if (!sameAddress(page.finalUrl, url)) {
    notes.push(`The address redirected to ${new URL(page.finalUrl).host}.`);
  }
  return { kind: "page-rendered", url, title: page.title || undefined, uses: usesFromRendered(page.raw), notes };
}
