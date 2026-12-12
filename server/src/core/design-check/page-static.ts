import { fetchText, type FetchTextOptions } from "./fetch-guard";
import { importUrls, stylesFromHtml } from "./css-parse";

/** A page or file read without a browser, with the CSS that applies to it. */
export interface StaticPage {
  finalUrl: string;
  contentType: string;
  kind: "html" | "css" | "json" | "other";
  /** The fetched text of the address itself. */
  body: string;
  title: string;
  /** Visible text for html; "" otherwise. */
  text: string;
  /**
   * Every stylesheet text that applies: linked sheets, imports, <style> blocks and one entry per
   * style attribute. Each entry is a separate sheet, so a broken one cannot affect another.
   */
  cssTexts: string[];
  notes: string[];
}

const MAX_LINKED_SHEETS = 8;
const MAX_IMPORTS = 4;
/** How many @import statements are looked at per sheet when counting the ones that are dropped. */
const IMPORT_SCAN_LIMIT = 1_000;
const SHEET_MAX_BYTES = 600_000;
const SHEET_ACCEPT = "text/css,*/*;q=0.5";
const STYLE_ATTRIBUTE_CHARS = 2_000;

/** Bookkeeping shared by the sheet and import reads of one page. */
interface ReadState {
  opts: FetchTextOptions;
  notes: string[];
  importsUsed: number;
  cut: boolean;
  /** Addresses already fetched, so each one is read once. */
  fetched: Set<string>;
  /** Linked sheets the page reads itself; an import of one of them is left to that read. */
  linked: Set<string>;
  /** Set once the import-cap note is written, so it appears at most once per page. */
  importCapNoted: boolean;
}

/** Reads a public address and gathers the stylesheet text that applies to it. */
export async function loadStaticPage(url: string, opts: FetchTextOptions = {}): Promise<StaticPage> {
  const first = await fetchText(url, opts);
  const notes: string[] = [];
  const kind = detectKind(first.contentType, first.url, first.text);
  const page: StaticPage = {
    finalUrl: first.url,
    contentType: first.contentType,
    kind,
    body: first.text,
    title: "",
    text: "",
    cssTexts: [],
    notes,
  };
  const state: ReadState = {
    opts,
    notes,
    importsUsed: 0,
    cut: first.truncated,
    fetched: new Set(),
    linked: new Set(),
    importCapNoted: false,
  };

  if (kind === "css") {
    page.cssTexts.push(first.text);
    await readImports(first.text, first.url, page.cssTexts, state);
  } else if (kind === "html") {
    const styles = stylesFromHtml(first.text, first.url);
    page.title = styles.title;
    page.text = styles.text;
    if (styles.scanCut) notes.push("The page is very large, so only part of its HTML was read.");
    if (styles.stylesheetUrls.length > MAX_LINKED_SHEETS) {
      notes.push("Only the first 8 stylesheets were read.");
    }
    const linked = styles.stylesheetUrls.slice(0, MAX_LINKED_SHEETS);
    for (const sheetUrl of linked) state.linked.add(sheetUrl);
    await readLinkedSheets(linked, page.cssTexts, state);
    page.cssTexts.push(...styles.inlineCss);
    if (styles.styleAttributesCut) {
      notes.push("Only the first 2,000 inline style attributes were read.");
    }
    for (const value of styles.styleAttributes) {
      page.cssTexts.push(`[style] { ${cleanStyleValue(value)} }`);
    }
  }

  if (state.cut) notes.push("A file was cut because it is large.");
  return page;
}

function detectKind(contentType: string, finalUrl: string, body: string): StaticPage["kind"] {
  const trimmed = body.trimStart();
  if (contentType.includes("json") || trimmed.startsWith("{")) return "json";
  if (contentType.includes("text/css") || new URL(finalUrl).pathname.endsWith(".css")) return "css";
  if (contentType.includes("html") || trimmed.startsWith("<")) return "html";
  return "other";
}

async function readLinkedSheets(sheetUrls: string[], cssTexts: string[], state: ReadState): Promise<void> {
  for (const sheetUrl of sheetUrls) {
    if (state.fetched.has(sheetUrl)) continue;
    state.fetched.add(sheetUrl);
    try {
      const sheet = await fetchText(sheetUrl, sheetOptions(state.opts));
      state.cut = state.cut || sheet.truncated;
      await readImports(sheet.text, sheet.url, cssTexts, state);
      cssTexts.push(sheet.text);
    } catch {
      state.notes.push(`A stylesheet could not be read: ${hostAndPath(sheetUrl)}`);
    }
  }
}

/** Fetches the @import targets of one sheet, one level deep, within the page's import budget. */
async function readImports(cssText: string, baseUrl: string, cssTexts: string[], state: ReadState): Promise<void> {
  const candidates = importUrls(cssText, baseUrl, IMPORT_SCAN_LIMIT).filter(
    (importUrl) => !state.linked.has(importUrl) && !state.fetched.has(importUrl),
  );
  const budget = Math.max(0, MAX_IMPORTS - state.importsUsed);
  if (candidates.length > budget && !state.importCapNoted) {
    state.importCapNoted = true;
    state.notes.push("Only the first 4 imported stylesheets were read.");
  }
  for (const importUrl of candidates.slice(0, budget)) {
    state.importsUsed++;
    state.fetched.add(importUrl);
    try {
      const imported = await fetchText(importUrl, sheetOptions(state.opts));
      state.cut = state.cut || imported.truncated;
      cssTexts.push(imported.text);
    } catch {
      state.notes.push(`A stylesheet could not be read: ${hostAndPath(importUrl)}`);
    }
  }
}

function sheetOptions(opts: FetchTextOptions): FetchTextOptions {
  return { ...opts, maxBytes: SHEET_MAX_BYTES, accept: SHEET_ACCEPT };
}

/** Cuts a style attribute and removes braces and angle brackets, so it cannot close its own sheet. */
function cleanStyleValue(value: string): string {
  return value.slice(0, STYLE_ATTRIBUTE_CHARS).replace(/[{}<>]/g, " ");
}

/** Host and path of an address, without the query string, cut to 80 characters, for notes. */
function hostAndPath(url: string): string {
  const parsed = new URL(url);
  return `${parsed.host}${parsed.pathname}`.slice(0, 80);
}
