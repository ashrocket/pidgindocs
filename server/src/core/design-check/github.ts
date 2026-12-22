import { DesignCheckError } from "./types";

/** A GitHub address the design check can read. */
export type GithubRef =
  | { kind: "pr"; owner: string; repo: string; number: number }
  | { kind: "repo"; owner: string; repo: string; ref?: string; path?: string };

/** The operator's GitHub settings. The token is sent only to repositories in allowedRepos. */
export interface GithubAccess {
  token?: string;
  /** Entries are "owner/repo" or "owner/*", lower case. */
  allowedRepos: string[];
  /** Replaces the global fetch, for tests. */
  fetchImpl?: typeof fetch;
  /** Replaces https://api.github.com, for tests. */
  apiBase?: string;
}

export interface GithubFile {
  path: string;
  text: string;
  addedLines?: { line: number; text: string }[];
}

export interface GithubFiles {
  title: string;
  htmlUrl: string;
  files: GithubFile[];
  notes: string[];
}

export type RepoPurpose = "design-system" | "subject";

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const PULL_SUFFIXES = new Set(["files", "commits", "checks"]);
// Matches "." and ".." as the raw address spells them, before the URL parser resolves them.
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;
const DEFAULT_API_BASE = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 15_000;
const REDIRECT_LIMIT = 3;
const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);

const STYLE_EXTENSIONS = [".css", ".scss", ".sass", ".less", ".html", ".htm", ".vue", ".svelte", ".astro", ".jsx", ".tsx", ".mdx"];
const PR_SKIP_DIRS = ["node_modules", "dist", "build", "vendor"];
const PR_FILE_LIMIT = 40;
const PR_TEXT_LIMIT = 200_000;
const PAGE_SIZE = 100;

const REPO_SKIP_DIRS = ["node_modules", "dist", "build", "vendor", "storybook-static", ".git"];
const REPO_STYLE_PATTERN = /\.(?:css|scss|sass|less)$/i;
const TOKEN_JSON_NAMES = new Set(["adsf.json", "design-system.json", "tokens.json", "design-tokens.json"]);
const TOKEN_PATH_PATTERN = /token|theme|variable|color|palette|typograph|design/;
const REPO_FILE_LIMIT = 20;
const REPO_TEXT_LIMIT = 400_000;
const REPO_MAX_FILE_SIZE = 300_000;

interface GithubRepoJson {
  full_name: string;
  html_url: string;
  default_branch: string;
}

interface GithubPullJson {
  title: string;
  html_url: string;
}

interface GithubPullFileJson {
  filename: string;
  status: string;
  patch?: string;
}

interface TreeEntry {
  path: string;
  type: string;
  size?: number;
}

interface GithubTreeJson {
  tree: TreeEntry[];
  truncated?: boolean;
}

/** Reads a github.com pull request, repository, tree or blob address. Returns null for anything else. */
export function parseGithubUrl(raw: string): GithubRef | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  // Checked on the raw text: the URL parser would resolve "../" before we could see it.
  const rawPath = (raw.split(/[?#]/)[0] ?? "").split("/");
  if (rawPath.some((segment) => DOT_SEGMENT.test(segment))) return null;

  let parts: string[];
  try {
    parts = url.pathname.split("/").filter((segment) => segment !== "").map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  const [owner, rawRepo, kind, ...rest] = parts;
  if (!owner || !rawRepo || !OWNER_PATTERN.test(owner)) return null;
  const repo = rawRepo.replace(/\.git$/, "");
  if (!REPO_PATTERN.test(repo) || repo === "." || repo === "..") return null;

  if (kind === undefined) return { kind: "repo", owner, repo };
  if (kind === "pull") return parsePull(owner, repo, rest);
  if (kind === "tree" || kind === "blob") {
    const [ref, ...pathParts] = rest;
    if (!ref) return null;
    if (kind === "blob" && pathParts.length === 0) return null;
    const path = pathParts.join("/");
    return path ? { kind: "repo", owner, repo, ref, path } : { kind: "repo", owner, repo, ref };
  }
  return null;
}

function parsePull(owner: string, repo: string, rest: string[]): GithubRef | null {
  const [num, suffix, ...extra] = rest;
  if (!num || !/^\d{1,9}$/.test(num)) return null;
  const value = Number(num);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  if (suffix !== undefined && !PULL_SUFFIXES.has(suffix)) return null;
  if (extra.length > 0) return null;
  return { kind: "pr", owner, repo, number: value };
}

/** Reads the GitHub settings from the Worker environment. */
export function githubAccessFromEnv(env: {
  DESIGN_CHECK_GITHUB_TOKEN?: string;
  DESIGN_CHECK_GITHUB_REPOS?: string;
}): GithubAccess {
  const token = env.DESIGN_CHECK_GITHUB_TOKEN?.trim() || undefined;
  const allowedRepos = (env.DESIGN_CHECK_GITHUB_REPOS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  return { token, allowedRepos };
}

/** Returns the token only when the operator listed this repository (or its owner with "/*"). */
export function tokenFor(access: GithubAccess, owner: string, repo: string): string | undefined {
  if (!access.token) return undefined;
  const exact = `${owner}/${repo}`.toLowerCase();
  const wildcard = `${owner}/*`.toLowerCase();
  const listed = access.allowedRepos.some((entry) => {
    const lower = entry.toLowerCase();
    return lower === exact || lower === wildcard;
  });
  return listed ? access.token : undefined;
}

/** Reads a pull request's title and its style files' added lines. */
export async function fetchPullRequestFiles(
  ref: Extract<GithubRef, { kind: "pr" }>,
  access: GithubAccess,
): Promise<GithubFiles> {
  const { owner, repo, number } = ref;
  const pullPath = `${repoPath(owner, repo)}/pulls/${number}`;
  const pull = await getJson<GithubPullJson>(access, owner, repo, pullPath, JSON_ACCEPT);
  const changed = await getJson<GithubPullFileJson[]>(
    access,
    owner,
    repo,
    `${pullPath}/files?per_page=${PAGE_SIZE}`,
    JSON_ACCEPT,
  );

  const notes: string[] = [];
  if (changed.length === PAGE_SIZE) notes.push("Only the first 100 changed files were read.");
  const styleFiles = changed.filter(isPrStyleFile);
  const files: GithubFile[] = [];
  let chars = 0;
  let dropped = false;
  for (const file of styleFiles) {
    if (files.length >= PR_FILE_LIMIT) {
      dropped = true;
      break;
    }
    const addedLines = addedLinesFromPatch(file.patch ?? "");
    const text = addedLines.map((line) => line.text).join("\n");
    if (chars + text.length > PR_TEXT_LIMIT) {
      dropped = true;
      continue;
    }
    chars += text.length;
    files.push({ path: file.filename, text, addedLines });
  }
  if (dropped) notes.push("Some changed files were not read because the pull request is large.");
  if (styleFiles.length === 0) notes.push("The pull request changes no style files.");
  return { title: pull.title, htmlUrl: pull.html_url, files, notes };
}

/** Reads the style files of a repository, or a folder of it, for a design system or a subject. */
export async function fetchRepoFiles(
  ref: Extract<GithubRef, { kind: "repo" }>,
  access: GithubAccess,
  purpose: RepoPurpose,
): Promise<GithubFiles> {
  const { owner, repo } = ref;
  const base = repoPath(owner, repo);
  const info = await getJson<GithubRepoJson>(access, owner, repo, base, JSON_ACCEPT);
  const branch = ref.ref ?? info.default_branch;
  const tree = await getJson<GithubTreeJson>(
    access,
    owner,
    repo,
    `${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    JSON_ACCEPT,
  );

  const notes: string[] = [];
  if (tree.truncated === true) notes.push("The file list was cut short by GitHub.");
  const { candidates, largeSkipped } = rankCandidates(tree.tree, ref.path, purpose);
  if (largeSkipped) notes.push("A large file was skipped.");
  if (candidates.length === 0) notes.push("No style files were found.");

  const files: GithubFile[] = [];
  let chars = 0;
  let reads = 0;
  let dropped = false;
  for (const entry of candidates) {
    if (reads >= REPO_FILE_LIMIT) {
      dropped = true;
      break;
    }
    reads++;
    const contentPath = `${base}/contents/${encodePath(entry.path)}?ref=${encodeURIComponent(branch)}`;
    const text = await getText(access, owner, repo, contentPath);
    if (chars + text.length > REPO_TEXT_LIMIT) {
      dropped = true;
      continue;
    }
    chars += text.length;
    files.push({ path: entry.path, text });
  }
  if (dropped) notes.push("Some files were not read because the repository is large.");
  return { title: info.full_name, htmlUrl: info.html_url, files, notes };
}

/** Collects the added lines of a unified diff patch, with their line numbers in the new file. */
export function addedLinesFromPatch(patch: string): { line: number; text: string }[] {
  const added: { line: number; text: string }[] = [];
  let next = 0;
  for (const raw of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      next = Number(hunk[1]);
    } else if (raw.startsWith("+")) {
      added.push({ line: next, text: raw.slice(1) });
      next++;
    } else if (raw.startsWith(" ")) {
      next++;
    }
  }
  return added;
}

const JSON_ACCEPT = "application/vnd.github+json";
const RAW_ACCEPT = "application/vnd.github.raw";

function repoPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function isPrStyleFile(file: GithubPullFileJson): boolean {
  const name = file.filename.toLowerCase();
  return (
    file.status !== "removed" &&
    typeof file.patch === "string" &&
    STYLE_EXTENSIONS.some((extension) => name.endsWith(extension)) &&
    !isSkippedPath(file.filename, PR_SKIP_DIRS)
  );
}

function isSkippedPath(path: string, dirs: string[]): boolean {
  const padded = `/${path}`;
  return dirs.some((dir) => padded.includes(`/${dir}/`)) || path.toLowerCase().endsWith(".min.css");
}

function isTokenJson(path: string): boolean {
  const name = (path.split("/").pop() ?? "").toLowerCase();
  return TOKEN_JSON_NAMES.has(name) || name.endsWith(".tokens.json");
}

function rankCandidates(
  entries: TreeEntry[],
  prefix: string | undefined,
  purpose: RepoPurpose,
): { candidates: TreeEntry[]; largeSkipped: boolean } {
  const wanted = entries.filter(
    (entry) =>
      entry.type === "blob" &&
      inScope(entry.path, prefix) &&
      !isSkippedPath(entry.path, REPO_SKIP_DIRS) &&
      !entry.path.toLowerCase().endsWith(".map") &&
      isCandidate(entry.path, purpose),
  );
  const largeSkipped = wanted.some((entry) => (entry.size ?? 0) > REPO_MAX_FILE_SIZE);
  const picked = wanted.filter((entry) => (entry.size ?? 0) <= REPO_MAX_FILE_SIZE);
  const bySizeThenPath = (a: TreeEntry, b: TreeEntry) => (a.size ?? 0) - (b.size ?? 0) || comparePaths(a.path, b.path);
  const candidates =
    purpose === "subject"
      ? picked.sort(bySizeThenPath)
      : picked.sort((a, b) => tokenRank(a.path) - tokenRank(b.path) || bySizeThenPath(a, b));
  return { candidates, largeSkipped };
}

function inScope(path: string, prefix: string | undefined): boolean {
  return prefix === undefined || path === prefix || path.startsWith(`${prefix}/`);
}

function isCandidate(path: string, purpose: RepoPurpose): boolean {
  if (REPO_STYLE_PATTERN.test(path)) return true;
  return purpose === "design-system" && isTokenJson(path);
}

// Token files come first, then files whose path suggests tokens, then the rest.
function tokenRank(path: string): number {
  if (isTokenJson(path)) return 0;
  return TOKEN_PATH_PATTERN.test(path.toLowerCase()) ? 1 : 2;
}

function comparePaths(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

async function getJson<T>(
  access: GithubAccess,
  owner: string,
  repo: string,
  path: string,
  accept: string,
): Promise<T> {
  const response = await githubGet(access, owner, repo, path, accept);
  assertOk(response);
  try {
    return (await response.json()) as T;
  } catch {
    throw failedError();
  }
}

async function getText(access: GithubAccess, owner: string, repo: string, path: string): Promise<string> {
  const response = await githubGet(access, owner, repo, path, RAW_ACCEPT);
  assertOk(response);
  try {
    return await response.text();
  } catch {
    throw failedError();
  }
}

// Sends the token only when tokenFor allows this repository. Follows a few same-host redirects.
async function githubGet(access: GithubAccess, owner: string, repo: string, path: string, accept: string): Promise<Response> {
  const base = (access.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, "");
  const baseOrigin = new URL(base).origin;
  const token = tokenFor(access, owner, repo);
  const headers: Record<string, string> = {
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "design-check",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const doFetch = access.fetchImpl ?? fetch;

  let url = `${base}${path}`;
  for (let hop = 0; ; hop++) {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "GET",
        redirect: "manual",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw failedError();
    }
    const location = response.headers.get("Location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) return response;
    await response.body?.cancel().catch(() => {});
    const next = resolveSameOrigin(location, url, baseOrigin);
    if (hop >= REDIRECT_LIMIT) throw failedError();
    url = next;
  }
}

// Same origin, not just same host: an http:// redirect to the API host is a downgrade and is refused.
function resolveSameOrigin(location: string, from: string, origin: string): string {
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    throw failedError();
  }
  if (next.origin !== origin) throw failedError();
  return next.toString();
}

function assertOk(response: Response): void {
  if (response.ok) return;
  void response.body?.cancel().catch(() => {});
  const status = response.status;
  if (status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) {
    throw new DesignCheckError("GitHub refused the request because of its rate limit. Try again later.", 429, "github_rate_limited");
  }
  if (status === 401 || status === 403 || status === 404) {
    throw new DesignCheckError(
      "GitHub did not find this repository or pull request, or this deployment has no access to it.",
      404,
      "github_no_access",
    );
  }
  throw failedError();
}

function failedError(): DesignCheckError {
  return new DesignCheckError("GitHub did not answer.", 502, "github_failed");
}
