// Limits per check, worst case, counted from this file and the loaders it calls
// (redirect hops are not counted; each fetch can follow up to five):
// - design system web page: 1 page + up to 8 linked sheets + 4 imports + 2 linked pages = 15 fetches
// - subject web page: 1 page + up to 8 linked sheets + 4 imports = 13 fetches (plus the browser, if bound)
// - GitHub repository: 1 repository + 1 tree + up to 20 files = 22 requests; pull request: 2 requests
// - both sides at most: web + web = 28 fetches, repository + repository = 44 requests; both within 45.
// - time: the loads share one 40-second budget; the judge gets min(25 s, max(8 s, 60 s - elapsed)),
//   so one check takes at most about 65 seconds (40 s of loads and a 25 s judge, when the loads
//   used all their budget the judge gets 20 s, so 60 s in total).
// - CSS: at most 3,000,000 characters reach the parser per design system and per subject.
import { decodeHTML } from "entities";
import { getDesignSystem, isValidDesignSystemName } from "../design-systems";
import { checkRateLimit } from "../ratelimit";
import type { Env } from "../types";
import { mergeUses, usesFromCss, usesFromSourceLines } from "./census-static";
import { attributes, customProperties, htmlTags, parseCss, stylesFromHtml } from "./css-parse";
import { profileFromCss, profileFromJson } from "./design-system";
import { checkPublicUrl, fetchText, parseHostList, type GuardOptions } from "./fetch-guard";
import { enforce } from "./enforce";
import {
  fetchPullRequestFiles,
  fetchRepoFiles,
  githubAccessFromEnv,
  parseGithubUrl,
  type GithubAccess,
  type GithubFile,
  type GithubRef,
} from "./github";
import { judge } from "./judge";
import { browserRenderer, evidenceFromRendered, type PageRenderer } from "./page-render";
import { loadStaticPage, type StaticPage } from "./page-static";
import { composeReport } from "./report";
import {
  DesignCheckError,
  type DesignCheckInput,
  type DesignCheckReport,
  type DesignSystemProfile,
  type SubjectEvidence,
} from "./types";

/** Test seams and operator overrides for one design check. */
export interface DesignCheckDeps {
  /** Replaces the global fetch for every request. */
  fetchImpl?: typeof fetch;
  /** undefined means browserRenderer(env); null means no browser. */
  renderer?: PageRenderer | null;
  /** Defaults to the deployment's GitHub settings, with fetchImpl. */
  github?: GithubAccess;
  /** Reads a stored design system by name. Defaults to core/design-systems for the user. */
  storedSystem?: (name: string) => Promise<{ tokens: unknown; css?: string } | null>;
  /** Tests only: skips the per-user rate limit. */
  skipRateLimit?: boolean;
  /** Hosts refused in addition to DESIGN_CHECK_BLOCKED_HOSTS, for example the deployment's own host. */
  extraBlockedHosts?: string[];
  /** Tests only: replaces the whole-check budget. */
  deadlineMs?: number;
}

/** Which parts of the design check this deployment offers. */
export interface DesignCheckConfig {
  enabled: boolean;
  defaultDesignSystem: string;
  browser: boolean;
  ai: boolean;
  github: boolean;
}

const MAX_SOURCE_LENGTH = 2000;
const RATE_LIMIT_ATTEMPTS = 12;
const RATE_LIMIT_WINDOW_SECS = 600;
// The loads of one check, from the start of runDesignCheck, may take this long.
const RUN_BUDGET_MS = 40_000;
const FETCH_TIMEOUT_MS = 15_000;
const LINKED_PAGE_LIMIT = 2;
const LINKED_PAGE_BYTES = 300_000;
const LINK_SCAN_CHARS = 300_000;
const LINK_LIMIT = 2_000;
const LINK_TEXT_CHARS = 80;
const CSS_CHARS_LIMIT = 3_000_000;
const CHECK_SPAN_MS = 60_000;
const JUDGE_MIN_MS = 8_000;
const JUDGE_MAX_MS = 25_000;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WHITESPACE = /\s/;
// Paths and link texts that point at the written rules of a design system.
const RULE_LINK = /colou?r|palette|typograph|font|token|rule|foundation|brand|principle|guideline|style/i;
const STYLE_FILE = /\.(?:css|scss|sass|less)$/i;
export const CSS_CUT_NOTE = "Some style sheets were left out because the page has too much CSS.";

/** Reads the deployment's design check settings from the Worker environment. */
export function designCheckConfig(env: Env): DesignCheckConfig {
  return {
    enabled: env.DESIGN_CHECK_ENABLED !== "false",
    defaultDesignSystem: env.DESIGN_CHECK_DEFAULT_SYSTEM_URL?.trim() ?? "",
    browser: !!env.BROWSER,
    ai: !!env.AI,
    github: !!env.DESIGN_CHECK_GITHUB_TOKEN?.trim() && githubAccessFromEnv(env).allowedRepos.length > 0,
  };
}

/** Loads the design system at an address, a stored name or a default. Refuses with DesignCheckError. */
export async function loadDesignSystem(
  env: Env,
  userId: string,
  source: string,
  deps?: DesignCheckDeps,
): Promise<DesignSystemProfile> {
  const raw = prepareDesignSource(env, source);
  const run = startRun(env, deps);
  try {
    return await designSystemFrom(run, userId, raw);
  } finally {
    finish(run);
  }
}

/** Loads the page, pull request or repository to check, with its style uses. Refuses with DesignCheckError. */
export async function loadSubject(env: Env, source: string, deps?: DesignCheckDeps): Promise<SubjectEvidence> {
  const raw = prepareSubjectSource(source);
  const run = startRun(env, deps);
  try {
    return await subjectFrom(run, raw);
  } finally {
    finish(run);
  }
}

/** Checks a subject against a design system and returns the report. Refuses with DesignCheckError. */
export async function runDesignCheck(
  env: Env,
  userId: string,
  input: DesignCheckInput,
  deps?: DesignCheckDeps,
  ctx?: ExecutionContext,
): Promise<DesignCheckReport> {
  const started = Date.now();
  if (!designCheckConfig(env).enabled) {
    throw new DesignCheckError("The design check is off for this deployment.", 404, "disabled");
  }
  if (typeof input.designSystem !== "string" || typeof input.subject !== "string") {
    throw new DesignCheckError("Give two addresses as text.", 400, "invalid_request");
  }
  // Every refusal about the request itself comes before the rate limiter, so it spends no allowance.
  const designSource = prepareDesignSource(env, input.designSystem);
  const subjectSource = prepareSubjectSource(input.subject);
  // An address the guard refuses is refused here too, so it never spends the user's allowance.
  const blocked = blockedHosts(env, deps);
  if (!isStoredName(designSource)) checkPublicUrl(designSource, { blockedHostSuffixes: blocked });
  checkPublicUrl(subjectSource, { blockedHostSuffixes: blocked });
  if (!deps?.skipRateLimit) {
    const allowed = await checkRateLimit(env, `design-check:${userId}`, RATE_LIMIT_ATTEMPTS, RATE_LIMIT_WINDOW_SECS);
    if (!allowed) throw new DesignCheckError("Too many design checks. Try again in a few minutes.", 429, "rate_limited");
  }

  const run = startRun(env, deps, started);
  const [system, subject] = await loadBoth(run, userId, designSource, subjectSource);
  const enforced = enforce(system, subject);
  const judgeOpts = { timeoutMs: judgeBudgetMs(Date.now() - started) };
  const judged = await judge(env, { system, subject, enforced }, ctx, judgeOpts);
  return composeReport({ system, subject, enforced, judged, durationMs: Date.now() - started });
}

/** The state of one check: its deadline, its abort controller and its guarded fetch. */
interface Run {
  env: Env;
  deps: DesignCheckDeps | undefined;
  deadline: number;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  guard: GuardOptions & { fetchImpl: typeof fetch };
  github: GithubAccess;
  /** The first load failure. The run rejects with it, not with the abort that the failure caused. */
  failure?: { error: unknown };
}

function startRun(env: Env, deps: DesignCheckDeps | undefined, started = Date.now()): Run {
  const controller = new AbortController();
  const deadline = started + (deps?.deadlineMs ?? RUN_BUDGET_MS);
  const timer = setTimeout(() => stop(controller, timeoutError()), Math.max(0, deadline - Date.now()));
  const blocked = blockedHosts(env, deps);
  const base = deps?.github ?? { ...githubAccessFromEnv(env), fetchImpl: deps?.fetchImpl };
  return {
    env,
    deps,
    deadline,
    controller,
    timer,
    guard: { blockedHostSuffixes: blocked, fetchImpl: boundedFetch(deps?.fetchImpl, controller) },
    github: { ...base, fetchImpl: boundedFetch(base.fetchImpl, controller) },
  };
}

function finish(run: Run): void {
  clearTimeout(run.timer);
}

/** Loads both sides at once. The first failure stops the other load and is the error the run rejects with. */
async function loadBoth(
  run: Run,
  userId: string,
  designSource: string,
  subjectSource: string,
): Promise<[DesignSystemProfile, SubjectEvidence]> {
  try {
    return await Promise.all([
      guarded(run, designSystemFrom(run, userId, designSource)),
      guarded(run, subjectFrom(run, subjectSource)),
    ]);
  } catch (error) {
    throw run.failure?.error ?? error;
  } finally {
    finish(run);
  }
}

/** Records the first failure of a load and stops the run. The losing load's error is kept handled. */
function guarded<T>(run: Run, work: Promise<T>): Promise<T> {
  return work.catch((error: unknown) => {
    if (!run.failure) {
      run.failure = { error };
      stop(run.controller, error);
    }
    throw error;
  });
}

function stop(controller: AbortController, reason: unknown): void {
  if (!controller.signal.aborted) controller.abort(reason);
}

/** Trims the address, or takes the deployment's default, and refuses when neither is set. */
function prepareDesignSource(env: Env, source: string): string {
  const typed = cleanSource(source);
  const raw = typed || cleanSource(designCheckConfig(env).defaultDesignSystem);
  if (!raw) throw new DesignCheckError("Give the address of the design system.", 400, "missing_design_system");
  return raw;
}

function prepareSubjectSource(source: string): string {
  const raw = cleanSource(source);
  if (!raw) throw new DesignCheckError("Give the address of the page, pull request or repository to check.", 400, "missing_subject");
  return raw;
}

/** Trims the address and adds https:// to a bare host such as "example.com/page". */
function cleanSource(raw: string): string {
  const source = typeof raw === "string" ? raw.trim() : "";
  if (source.length > MAX_SOURCE_LENGTH) {
    throw new DesignCheckError("The address is too long.", 400, "invalid_request");
  }
  const bareHost = source.includes(".") && !WHITESPACE.test(source) && !SCHEME.test(source) && !source.startsWith("/");
  return bareHost ? `https://${source}` : source;
}

/** The deployment's blocked hosts plus the caller's extra hosts. */
function blockedHosts(env: Env, deps: DesignCheckDeps | undefined): string[] {
  return [...parseHostList(env.DESIGN_CHECK_BLOCKED_HOSTS), ...hostList(deps?.extraBlockedHosts)];
}

function hostList(hosts: string[] | undefined): string[] {
  return (hosts ?? []).map((host) => host.trim().toLowerCase()).filter((host) => host.length > 0);
}

/**
 * A fetch that stops when the run's controller aborts (at the deadline, or when the other load fails).
 * Once aborted it starts no request, and its errors are the run's error, so the code stays "timeout".
 */
function boundedFetch(base: typeof fetch | undefined, controller: AbortController): typeof fetch {
  const doFetch = base ?? fetch;
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (controller.signal.aborted) return Promise.reject(abortError(controller));
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(abortError(controller));
      const detach = () => controller.signal.removeEventListener("abort", onAbort);
      controller.signal.addEventListener("abort", onAbort, { once: true });
      let pending: Promise<Response>;
      try {
        pending = doFetch(input, { ...init, signal });
      } catch (err) {
        detach();
        reject(err);
        return;
      }
      pending.then(
        (response) => {
          detach();
          resolve(response);
        },
        (err: unknown) => {
          detach();
          reject(err);
        },
      );
    });
  }) as typeof fetch;
}

function timeoutError(): DesignCheckError {
  return new DesignCheckError("The check took too long.", 504, "timeout");
}

/** The error for an aborted run: the failure that caused the abort, or the timeout. */
function abortError(controller: AbortController): DesignCheckError {
  const reason: unknown = controller.signal.reason;
  return reason instanceof DesignCheckError ? reason : timeoutError();
}

/** Milliseconds left in the run; 0 once it is aborted. */
function timeLeft(run: Run): number {
  if (run.controller.signal.aborted) return 0;
  return Math.max(0, run.deadline - Date.now());
}

/** Milliseconds left in the run. Throws when none are left, so a load that swallowed an error cannot finish as a report. */
function checkTime(run: Run): number {
  const left = timeLeft(run);
  if (left <= 0) throw abortError(run.controller);
  return left;
}

/** Guard options for one fetch, with its timeout cut to the time left in the run. */
function fetchOptions(run: Run): GuardOptions & { fetchImpl: typeof fetch; timeoutMs: number } {
  return { ...run.guard, timeoutMs: Math.min(FETCH_TIMEOUT_MS, checkTime(run)) };
}

function judgeBudgetMs(elapsedMs: number): number {
  return Math.min(JUDGE_MAX_MS, Math.max(JUDGE_MIN_MS, CHECK_SPAN_MS - elapsedMs));
}

/** A bare name with no dot that a design system store accepts is stored, not an address. */
function isStoredName(raw: string): boolean {
  return !raw.includes(".") && isValidDesignSystemName(raw);
}

async function designSystemFrom(run: Run, userId: string, raw: string): Promise<DesignSystemProfile> {
  let profile: DesignSystemProfile | null;
  if (isStoredName(raw)) {
    profile = await storedProfile(run, userId, raw);
  } else {
    const ref = parseGithubUrl(raw);
    if (ref?.kind === "pr") {
      throw new DesignCheckError("A pull request cannot be the design system. Give a repository or a page.", 400, "invalid_request");
    }
    profile = ref ? await profileFromGithubRepo(run, raw, ref) : await profileFromPage(run, raw);
  }
  if (!profile || profile.tokens.length === 0) {
    throw new DesignCheckError("No design tokens were found at the design system address.", 422, "no_tokens");
  }
  return profile;
}

async function subjectFrom(run: Run, raw: string): Promise<SubjectEvidence> {
  const ref = parseGithubUrl(raw);
  let evidence: SubjectEvidence;
  if (ref?.kind === "pr") {
    evidence = await subjectFromPull(run, raw, ref);
  } else if (ref?.kind === "repo") {
    evidence = await subjectFromRepo(run, raw, ref);
  } else {
    evidence = await subjectFromPage(run, raw);
  }
  if (evidence.uses.length === 0) throw new DesignCheckError("No style values were found to check.", 422, "no_styles");
  return evidence;
}

/** Stored design system: its tokens, or its CSS when the tokens are not in token form. */
async function storedProfile(run: Run, userId: string, name: string): Promise<DesignSystemProfile | null> {
  const stored = run.deps?.storedSystem
    ? await run.deps.storedSystem(name)
    : await readStoredSystem(run.env, userId, name);
  if (!stored) throw new DesignCheckError("No stored design system has this name.", 404, "design_system_not_found");
  const url = `design-system:${name}`;
  const fromJson = profileFromJson(stored.tokens, url);
  if (fromJson) return { ...fromJson, name };
  if (!stored.css) return null;
  const capped = capCss([stored.css]);
  return profileFromCss({
    cssTexts: capped.texts,
    url,
    name,
    text: "",
    notes: capped.cut ? [CSS_CUT_NOTE] : [],
  });
}

async function readStoredSystem(
  env: Env,
  userId: string,
  name: string,
): Promise<{ tokens: unknown; css?: string } | null> {
  const definition = await getDesignSystem(env, userId, name);
  return definition ? { tokens: definition.tokens, css: definition.css } : null;
}

async function profileFromGithubRepo(
  run: Run,
  source: string,
  ref: Extract<GithubRef, { kind: "repo" }>,
): Promise<DesignSystemProfile> {
  const files = await fetchRepoFiles(ref, run.github, "design-system");
  checkTime(run);
  for (const file of files.files) {
    if (!file.path.toLowerCase().endsWith(".json")) continue;
    const parsed = parseJsonText(file.text);
    const profile = profileFromJson(parsed, source);
    if (profile) {
      // A file that names itself keeps its name; otherwise the repository's title names it.
      const name = namedInJson(parsed) ? profile.name : files.title;
      return { ...profile, name, notes: [...profile.notes, ...files.notes] };
    }
  }
  const sheets = capFiles(files.files.filter((file) => !file.path.toLowerCase().endsWith(".json")));
  return profileFromCss({
    cssTexts: sheets.files.map((file) => file.text),
    url: source,
    name: files.title,
    text: "",
    notes: [...files.notes, ...(sheets.cut ? [CSS_CUT_NOTE] : [])],
  });
}

/** Reads a page or file address as a design system. */
async function profileFromPage(run: Run, source: string): Promise<DesignSystemProfile> {
  const page = await loadStaticPage(source, fetchOptions(run));
  checkTime(run);
  if (page.kind === "json") {
    const profile = profileFromJson(parseJsonText(page.body), source);
    if (!profile) {
      throw new DesignCheckError("The JSON at the design system address is not a token file.", 422, "no_tokens");
    }
    return profile;
  }
  if (page.kind === "css") {
    const capped = capCss(page.cssTexts);
    return profileFromCss({
      cssTexts: capped.texts,
      url: source,
      name: hostOf(page.finalUrl),
      text: "",
      notes: [...page.notes, ...(capped.cut ? [CSS_CUT_NOTE] : [])],
    });
  }
  if (page.kind === "html") return profileFromHtmlSite(run, source, page);
  throw new DesignCheckError("The design system address is not a web page, a stylesheet or a token file.", 422, "no_tokens");
}

/** Reads the home page of a design system and up to two linked pages about its rules. */
async function profileFromHtmlSite(run: Run, source: string, page: StaticPage): Promise<DesignSystemProfile> {
  const linked = await loadLinkedPages(run, page);
  const capped = capCss(uniqueTexts(page.cssTexts));
  const notes = [...page.notes, ...(capped.cut ? [CSS_CUT_NOTE] : [])];
  for (let i = 0; i < linked.failed; i++) {
    notes.push("A linked page of the design system could not be read.");
  }
  if (linked.texts.length > 0) notes.push(linkedPagesNote(linked.texts.length));
  const text = [page.text, ...linked.texts].filter((t) => t.length > 0).join("\n\n");
  return profileFromCss({
    cssTexts: capped.texts,
    url: source,
    name: page.title || hostOf(page.finalUrl),
    text,
    notes,
  });
}

function linkedPagesNote(count: number): string {
  return count === 1
    ? "Also read 1 linked page of the design system."
    : `Also read ${count} linked pages of the design system.`;
}

/** Reads up to two linked pages, as HTML only, one request each. Their sheets are not loaded. */
async function loadLinkedPages(
  run: Run,
  page: StaticPage,
): Promise<{ texts: string[]; failed: number }> {
  const texts: string[] = [];
  let failed = 0;
  for (const url of linkedUrls(page.body, new URL(page.finalUrl)).slice(0, LINKED_PAGE_LIMIT)) {
    const options = fetchOptions(run);
    const got = await fetchText(url, { ...options, maxBytes: LINKED_PAGE_BYTES, accept: "text/html" }).catch(() => undefined);
    checkTime(run);
    if (got?.contentType.includes("html")) {
      texts.push(stylesFromHtml(got.text, got.url).text);
    } else {
      failed++;
    }
  }
  return { texts, failed };
}

/** Same-host https links to other paths that name the design system's rules, in page order. */
function linkedUrls(html: string, base: URL): string[] {
  const urls = new Set<string>();
  for (const anchor of anchorsIn(html)) {
    let target: URL;
    try {
      target = new URL(anchor.href, base);
    } catch {
      continue;
    }
    if (target.protocol !== "https:" || target.host !== base.host || target.pathname === base.pathname) continue;
    if (!RULE_LINK.test(target.pathname) && !RULE_LINK.test(anchor.text)) continue;
    target.hash = "";
    urls.add(target.toString());
  }
  return [...urls];
}

/** Anchor hrefs and their link text, from the first 300,000 characters and at most 2,000 anchors. */
function anchorsIn(html: string): { href: string; text: string }[] {
  const head = html.slice(0, LINK_SCAN_CHARS);
  const out: { href: string; text: string }[] = [];
  for (const tag of htmlTags(head)) {
    if (tag.closing || tag.name !== "a") continue;
    const href = attributes(tag.attrs).get("href");
    if (href === undefined) continue;
    out.push({ href: decodeHTML(href), text: linkText(head, tag.end) });
    if (out.length >= LINK_LIMIT) break;
  }
  return out;
}

/** The text after a tag, up to the next "<" and at most 80 characters. */
function linkText(html: string, from: number): string {
  const next = html.indexOf("<", from);
  const end = Math.min(next === -1 ? html.length : next, from + LINK_TEXT_CHARS);
  return decodeHTML(html.slice(from, end)).replace(/\s+/g, " ").trim();
}

async function subjectFromPull(
  run: Run,
  source: string,
  ref: Extract<GithubRef, { kind: "pr" }>,
): Promise<SubjectEvidence> {
  const files = await fetchPullRequestFiles(ref, run.github);
  checkTime(run);
  const styles = capFiles(files.files.filter((file) => STYLE_FILE.test(file.path.toLowerCase())));
  const cappedByPath = new Map(styles.files.map((file) => [file.path, file]));
  const lists = files.files.flatMap((file) => {
    if (!STYLE_FILE.test(file.path.toLowerCase())) return [usesFromSourceLines(file.path, file.addedLines ?? [])];
    const kept = cappedByPath.get(file.path);
    if (!kept) return [];
    const decls = parseCss(kept.text);
    // A declaration's line is in the joined added lines; map it back to the line in the file.
    const lineOf = (line: number) => file.addedLines?.[line - 1]?.line ?? line;
    return [usesFromCss(decls, customProperties(decls), (d) => `${file.path}:${lineOf(d.line)}`)];
  });
  return {
    kind: "github-pr",
    url: source,
    title: files.title,
    uses: mergeUses(lists),
    notes: [
      ...files.notes,
      ...(styles.cut ? [CSS_CUT_NOTE] : []),
      `Read the added lines of ${files.files.length} changed files.`,
    ],
  };
}

async function subjectFromRepo(run: Run, source: string, ref: Extract<GithubRef, { kind: "repo" }>): Promise<SubjectEvidence> {
  const files = await fetchRepoFiles(ref, run.github, "subject");
  checkTime(run);
  const capped = capFiles(files.files);
  const parsed = capped.files.map((file) => ({ path: file.path, decls: parseCss(file.text) }));
  const vars = customProperties(parsed.flatMap((p) => p.decls));
  const lists = parsed.map((p) => usesFromCss(p.decls, vars, (d) => `${p.path}:${d.line}`));
  return {
    kind: "github-repo",
    url: source,
    title: files.title,
    uses: mergeUses(lists),
    notes: [
      ...files.notes,
      ...(capped.cut ? [CSS_CUT_NOTE] : []),
      `Read ${capped.files.length} style files. Declared styles are counted, including rules that no page may use.`,
    ],
  };
}

async function subjectFromPage(run: Run, source: string): Promise<SubjectEvidence> {
  checkPublicUrl(source, run.guard);
  const renderer = run.deps?.renderer !== undefined ? run.deps.renderer : browserRenderer(run.env);
  if (!renderer) return staticSubject(run, source);

  const rendered = await renderedSubject(run, renderer, source);
  if (rendered) return rendered;
  const fallback = await staticSubject(run, source);
  return {
    ...fallback,
    notes: [
      "The browser could not read the page, so its HTML and CSS were read without rendering.",
      ...fallback.notes,
    ],
  };
}

/** Evidence from a rendered page, or null when the browser failed or found no style uses. */
async function renderedSubject(run: Run, renderer: PageRenderer, source: string): Promise<SubjectEvidence | null> {
  try {
    const page = await renderer.render(source, { ...run.guard, timeoutMs: checkTime(run) });
    checkTime(run);
    const evidence = evidenceFromRendered(source, page);
    return evidence.uses.length > 0 ? evidence : null;
  } catch (err) {
    if (err instanceof DesignCheckError && err.code === "url_not_allowed") throw err;
    if (run.controller.signal.aborted) throw abortError(run.controller);
    return null;
  }
}

async function staticSubject(run: Run, source: string): Promise<SubjectEvidence> {
  const page = await loadStaticPage(source, fetchOptions(run));
  checkTime(run);
  if (page.kind === "json" || page.kind === "other") {
    throw new DesignCheckError("The subject address is not a web page or a stylesheet.", 422, "no_styles");
  }
  const capped = capCss(page.cssTexts);
  const decls = capped.texts.flatMap((text) => parseCss(text));
  return {
    kind: "page-static",
    url: source,
    title: page.title || undefined,
    uses: usesFromCss(decls, customProperties(decls)),
    notes: [
      ...page.notes,
      ...(capped.cut ? [CSS_CUT_NOTE] : []),
      "Read the page's HTML and CSS without a browser. Declared styles are counted, including rules the page may not use.",
    ],
  };
}

/**
 * The one CSS budget: texts are kept in order while they fit in CSS_CHARS_LIMIT characters. The text
 * that crosses the limit is kept up to the limit, and everything after it is left out.
 */
function capCss(texts: string[]): { texts: string[]; cut: boolean } {
  const kept: string[] = [];
  let total = 0;
  for (const text of texts) {
    const room = CSS_CHARS_LIMIT - total;
    if (text.length > room) {
      if (room > 0) kept.push(text.slice(0, room));
      return { texts: kept, cut: true };
    }
    kept.push(text);
    total += text.length;
  }
  return { texts: kept, cut: false };
}

/** The same budget for repository and pull request files: each file keeps its path and added lines. */
function capFiles<T extends GithubFile>(files: T[]): { files: T[]; cut: boolean } {
  const capped = capCss(files.map((file) => file.text));
  return {
    files: capped.texts.map((text, i) => ({ ...files[i], text })),
    cut: capped.cut,
  };
}

/** Parses JSON text. Null when it does not parse, so callers can ignore the file. */
function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** True when a token file gives its own name, as "name" or "$name". */
function namedInJson(json: unknown): boolean {
  if (typeof json !== "object" || json === null) return false;
  const record = json as Record<string, unknown>;
  return typeof record.name === "string" || typeof record.$name === "string";
}

function uniqueTexts(texts: string[]): string[] {
  return [...new Set(texts)];
}

function hostOf(url: string): string {
  return new URL(url).host;
}
