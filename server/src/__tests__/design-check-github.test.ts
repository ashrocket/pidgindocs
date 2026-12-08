import { describe, expect, it } from "vitest";
import {
  addedLinesFromPatch,
  fetchPullRequestFiles,
  fetchRepoFiles,
  githubAccessFromEnv,
  parseGithubUrl,
  tokenFor,
  type GithubAccess,
} from "../core/design-check/github";
import { DesignCheckError } from "../core/design-check/types";

interface Call {
  url: string;
  auth?: string;
}

type Handler = (url: string) => Response;

/** A fake fetch that records every call and answers from a handler. */
function fakeFetch(handler: Handler, calls: Call[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(input), auth: headers.Authorization });
    return handler(String(input));
  }) as typeof fetch;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

async function errorOf(promise: Promise<unknown>): Promise<{ code?: string; status?: number } | null> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof DesignCheckError) return { code: err.code, status: err.status };
    throw err;
  }
  return null;
}

function blob(path: string, size: number) {
  return { path, type: "blob", size };
}

describe("parseGithubUrl", () => {
  it.each([
    ["https://github.com/a/b", { kind: "repo", owner: "a", repo: "b" }],
    ["https://www.github.com/a/b/", { kind: "repo", owner: "a", repo: "b" }],
    ["https://github.com/a/b.git", { kind: "repo", owner: "a", repo: "b" }],
    ["https://github.com/a/b/pull/12", { kind: "pr", owner: "a", repo: "b", number: 12 }],
    ["https://github.com/a/b/pull/12/files", { kind: "pr", owner: "a", repo: "b", number: 12 }],
    ["https://github.com/a/b/pull/12/commits", { kind: "pr", owner: "a", repo: "b", number: 12 }],
    ["https://github.com/a/b/pull/12/checks", { kind: "pr", owner: "a", repo: "b", number: 12 }],
    ["https://github.com/a/b/tree/main", { kind: "repo", owner: "a", repo: "b", ref: "main" }],
    [
      "https://github.com/a/b/tree/main/src/css",
      { kind: "repo", owner: "a", repo: "b", ref: "main", path: "src/css" },
    ],
    [
      "https://github.com/a/b/blob/main/x/y.css",
      { kind: "repo", owner: "a", repo: "b", ref: "main", path: "x/y.css" },
    ],
  ])("accepts %s", (raw, expected) => {
    expect(parseGithubUrl(raw)).toEqual(expected);
  });

  it.each([
    "https://gitlab.com/a/b",
    "http://github.com/a/b",
    "https://github.com/a",
    "https://github.com/a/b/pull/x",
    "https://github.com/a/b/tree/main/../x",
    "https://github.com/a/b/issues/1",
    `https://github.com/a/b/pull/${"9".repeat(30)}`,
    "https://github.com/a/b/pull/1234567890",
  ])("returns null for %s", (raw) => {
    expect(parseGithubUrl(raw)).toBeNull();
  });
});

describe("githubAccessFromEnv and tokenFor", () => {
  it("reads the token and the lower-case allow-list", () => {
    const access = githubAccessFromEnv({
      DESIGN_CHECK_GITHUB_TOKEN: " tok ",
      DESIGN_CHECK_GITHUB_REPOS: "A/B, c/*,, ",
    });
    expect(access).toEqual({ token: "tok", allowedRepos: ["a/b", "c/*"] });
  });

  it("returns undefined without a token", () => {
    expect(tokenFor({ allowedRepos: ["a/b"] }, "a", "b")).toBeUndefined();
  });

  it("never sends the token with an empty allow-list", () => {
    expect(tokenFor({ token: "tok", allowedRepos: [] }, "a", "b")).toBeUndefined();
  });

  it("matches an exact repository, an owner wildcard and ignores case", () => {
    expect(tokenFor({ token: "tok", allowedRepos: ["a/b"] }, "a", "b")).toBe("tok");
    expect(tokenFor({ token: "tok", allowedRepos: ["a/*"] }, "a", "zzz")).toBe("tok");
    expect(tokenFor({ token: "tok", allowedRepos: ["A/B"] }, "a", "b")).toBe("tok");
  });

  it("does not send the token to another owner", () => {
    expect(tokenFor({ token: "tok", allowedRepos: ["a/b"] }, "c", "b")).toBeUndefined();
  });
});

describe("GitHub requests", () => {
  const prHandler: Handler = (url) => {
    if (url.endsWith("/repos/a/b/pulls/1")) return json({ title: "Fix", html_url: "https://github.com/a/b/pull/1" });
    if (url.includes("/pulls/1/files")) return json([]);
    return new Response("unexpected", { status: 500 });
  };
  const ref = { kind: "pr" as const, owner: "a", repo: "b", number: 1 };

  it("sends the token to an allowed repository", async () => {
    const calls: Call[] = [];
    const access: GithubAccess = { token: "tok", allowedRepos: ["a/b"], fetchImpl: fakeFetch(prHandler, calls) };
    await fetchPullRequestFiles(ref, access);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.auth === "Bearer tok")).toBe(true);
  });

  it("omits the token for an unlisted repository but still makes the request", async () => {
    const calls: Call[] = [];
    const access: GithubAccess = { token: "tok", allowedRepos: ["other/*"], fetchImpl: fakeFetch(prHandler, calls) };
    await fetchPullRequestFiles(ref, access);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.auth === undefined)).toBe(true);
  });

  it("gives github_no_access for a 404", async () => {
    const access: GithubAccess = {
      allowedRepos: [],
      fetchImpl: fakeFetch(() => new Response("missing", { status: 404 })),
    };
    expect(await errorOf(fetchPullRequestFiles(ref, access))).toEqual({ code: "github_no_access", status: 404 });
  });

  it("gives github_rate_limited for a 403 with no remaining quota", async () => {
    const access: GithubAccess = {
      allowedRepos: [],
      fetchImpl: fakeFetch(() => new Response("slow down", { status: 403, headers: { "x-ratelimit-remaining": "0" } })),
    };
    expect(await errorOf(fetchPullRequestFiles(ref, access))).toEqual({ code: "github_rate_limited", status: 429 });
  });

  it("refuses a redirect to another host without calling that host", async () => {
    const calls: Call[] = [];
    const handler: Handler = (url) => {
      if (url.endsWith("/repos/a/b/pulls/1")) {
        return new Response(null, { status: 302, headers: { Location: "https://evil.example.net/x" } });
      }
      return json([]);
    };
    const access: GithubAccess = { allowedRepos: [], fetchImpl: fakeFetch(handler, calls) };
    expect(await errorOf(fetchPullRequestFiles(ref, access))).toEqual({ code: "github_failed", status: 502 });
    expect(calls.some((call) => new URL(call.url).hostname === "evil.example.net")).toBe(false);
  });

  it("refuses a downgrade to http on the API host without requesting it", async () => {
    const calls: Call[] = [];
    const handler: Handler = (url) => {
      if (url.endsWith("/repos/a/b/pulls/1")) {
        return new Response(null, { status: 302, headers: { Location: "http://api.github.com/repos/a/b/pulls/1" } });
      }
      return json([]);
    };
    const access: GithubAccess = { allowedRepos: [], fetchImpl: fakeFetch(handler, calls) };
    expect(await errorOf(fetchPullRequestFiles(ref, access))).toEqual({ code: "github_failed", status: 502 });
    expect(calls.some((call) => call.url.startsWith("http://"))).toBe(false);
  });

  it("refuses more than three same-origin redirects", async () => {
    const calls: Call[] = [];
    const handler: Handler = () =>
      new Response(null, { status: 302, headers: { Location: "https://api.github.com/loop" } });
    const access: GithubAccess = { allowedRepos: [], fetchImpl: fakeFetch(handler, calls) };
    expect(await errorOf(fetchPullRequestFiles(ref, access))).toEqual({ code: "github_failed", status: 502 });
    expect(calls.length).toBe(4);
  });

  it("does not send the token to a look-alike owner", async () => {
    const calls: Call[] = [];
    const handler: Handler = (url) => {
      if (url.includes("/files?")) return json([]);
      return json({ title: "t", html_url: "https://github.com/a-evil/x/pull/1" });
    };
    const access: GithubAccess = { token: "tok", allowedRepos: ["a/*"], fetchImpl: fakeFetch(handler, calls) };
    await fetchPullRequestFiles({ kind: "pr", owner: "a-evil", repo: "x", number: 1 }, access);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.auth === undefined)).toBe(true);
  });
});

describe("addedLinesFromPatch", () => {
  it("numbers added lines in the new file across two hunks", () => {
    const patch = ["@@ -1,3 +1,4 @@", " a", "-b", "+c", "+d", " e", "@@ -10,2 +11,2 @@", " x", "+y"].join("\n");
    expect(addedLinesFromPatch(patch)).toEqual([
      { line: 2, text: "c" },
      { line: 3, text: "d" },
      { line: 12, text: "y" },
    ]);
  });

  it("treats a line that starts with +++ as added content", () => {
    expect(addedLinesFromPatch("@@ -0,0 +1,3 @@\n+a\n++++\n+b")).toEqual([
      { line: 1, text: "a" },
      { line: 2, text: "+++" },
      { line: 3, text: "b" },
    ]);
  });
});

describe("fetchPullRequestFiles", () => {
  it("keeps style files and drops images, removed files and build output", async () => {
    const changed = [
      { filename: "src/app.css", status: "modified", patch: "@@ -1 +1,2 @@\n a\n+color: red;" },
      { filename: "src/Card.tsx", status: "added", patch: "@@ -0,0 +1 @@\n+export const x = 1;" },
      { filename: "img/logo.png", status: "added", patch: "@@ -0,0 +1 @@\n+x" },
      { filename: "src/old.css", status: "removed", patch: "@@ -1 +0,0 @@\n-a" },
      { filename: "dist/app.css", status: "modified", patch: "@@ -1 +1 @@\n+x" },
    ];
    const handler: Handler = (url) => {
      if (url.endsWith("/repos/a/b/pulls/1")) return json({ title: "Fix", html_url: "https://github.com/a/b/pull/1" });
      return json(changed);
    };
    const result = await fetchPullRequestFiles(
      { kind: "pr", owner: "a", repo: "b", number: 1 },
      { allowedRepos: [], fetchImpl: fakeFetch(handler) },
    );
    expect(result.title).toBe("Fix");
    expect(result.files.map((file) => file.path)).toEqual(["src/app.css", "src/Card.tsx"]);
    expect(result.files[0].text).toBe("color: red;");
    expect(result.files[0].addedLines).toEqual([{ line: 2, text: "color: red;" }]);
    expect(result.notes).toEqual([]);
  });

  it("skips a file over the character cap and keeps reading later files", async () => {
    const changed = [
      { filename: "a.css", status: "added", patch: `@@ -0,0 +1 @@\n+${"x".repeat(150_000)}` },
      { filename: "b.css", status: "added", patch: `@@ -0,0 +1 @@\n+${"y".repeat(100_000)}` },
      { filename: "c.css", status: "added", patch: `@@ -0,0 +1 @@\n+${"z".repeat(40_000)}` },
    ];
    const handler: Handler = (url) => {
      if (url.endsWith("/repos/a/b/pulls/1")) return json({ title: "Big", html_url: "https://github.com/a/b/pull/1" });
      return json(changed);
    };
    const result = await fetchPullRequestFiles(
      { kind: "pr", owner: "a", repo: "b", number: 1 },
      { allowedRepos: [], fetchImpl: fakeFetch(handler) },
    );
    expect(result.files.map((file) => file.path)).toEqual(["a.css", "c.css"]);
    expect(result.notes).toEqual(["Some changed files were not read because the pull request is large."]);
  });

  it("reports no style files only when none matched", async () => {
    const changed = [{ filename: "img/logo.png", status: "added", patch: "@@ -0,0 +1 @@\n+x" }];
    const handler: Handler = (url) => {
      if (url.endsWith("/repos/a/b/pulls/1")) return json({ title: "Img", html_url: "https://github.com/a/b/pull/1" });
      return json(changed);
    };
    const result = await fetchPullRequestFiles(
      { kind: "pr", owner: "a", repo: "b", number: 1 },
      { allowedRepos: [], fetchImpl: fakeFetch(handler) },
    );
    expect(result.files).toEqual([]);
    expect(result.notes).toEqual(["The pull request changes no style files."]);
  });
});

describe("fetchRepoFiles", () => {
  const tree = [
    blob("tokens.json", 200),
    blob("src/theme.css", 50),
    blob("src/zz.css", 10),
    blob("src/brand/colors.scss", 20),
    blob("src/other.css", 5),
    blob("srcx/no.css", 1),
    blob("node_modules/x/a.css", 1),
    blob("dist/out.css", 1),
    blob("src/big.css", 400_000),
    blob("src/app.css.map", 1),
    blob("README.md", 1),
    { path: "src/theme", type: "tree", size: 0 },
  ];
  const handler: Handler = (url) => {
    if (url.endsWith("/repos/a/b")) {
      return json({ full_name: "a/b", html_url: "https://github.com/a/b", default_branch: "main" });
    }
    if (url.includes("/git/trees/main?recursive=1")) return json({ tree, truncated: false });
    const match = /\/contents\/([^?]+)\?ref=main$/.exec(url);
    if (match) return new Response(`/* ${decodeURIComponent(match[1])} */`);
    return new Response("unexpected", { status: 500 });
  };

  it("orders design-system candidates: token JSON, token-like paths, then the rest", async () => {
    const result = await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b" },
      { allowedRepos: [], fetchImpl: fakeFetch(handler) },
      "design-system",
    );
    expect(result.title).toBe("a/b");
    expect(result.files.map((file) => file.path)).toEqual([
      "tokens.json",
      "src/brand/colors.scss",
      "src/theme.css",
      "srcx/no.css",
      "src/other.css",
      "src/zz.css",
    ]);
    expect(result.files[0].text).toBe("/* tokens.json */");
  });

  it("orders subject files by size and keeps only the path prefix", async () => {
    const result = await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b", path: "src" },
      { allowedRepos: [], fetchImpl: fakeFetch(handler) },
      "subject",
    );
    expect(result.files.map((file) => file.path)).toEqual([
      "src/other.css",
      "src/zz.css",
      "src/brand/colors.scss",
      "src/theme.css",
    ]);
    expect(result.notes).toEqual(["A large file was skipped."]);
  });
});

interface TreeEntry {
  path: string;
  type: string;
  size?: number;
}

/** A repository fake that serves one tree and records every content request path. */
function repoFake(tree: TreeEntry[], texts: Record<string, string>, requested: string[]): typeof fetch {
  return fakeFetch((url) => {
    if (url.endsWith("/repos/a/b")) {
      return json({ full_name: "a/b", html_url: "https://github.com/a/b", default_branch: "main" });
    }
    if (url.includes("/git/trees/main?recursive=1")) return json({ tree, truncated: false });
    const match = /\/contents\/([^?]+)\?ref=main$/.exec(url);
    if (match) {
      const path = decodeURIComponent(match[1]);
      requested.push(path);
      return new Response(texts[path] ?? "");
    }
    return new Response("unexpected", { status: 500 });
  });
}

describe("fetchRepoFiles reading limits", () => {
  it("skips a file that would pass the character cap and still reads a later smaller file", async () => {
    const tree = [blob("a.css", 1), blob("b.css", 2), blob("c.css", 3)];
    const texts = { "a.css": "x".repeat(250_000), "b.css": "y".repeat(200_000), "c.css": "z".repeat(100) };
    const requested: string[] = [];
    const result = await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b" },
      { allowedRepos: [], fetchImpl: repoFake(tree, texts, requested) },
      "subject",
    );
    expect(result.files.map((file) => file.path)).toEqual(["a.css", "c.css"]);
    expect(requested).toEqual(["a.css", "b.css", "c.css"]);
    expect(result.notes).toEqual(["Some files were not read because the repository is large."]);
  });

  it("reads at most 20 content files", async () => {
    const tree = Array.from({ length: 30 }, (_, i) => blob(`f${String(i).padStart(2, "0")}.css`, i + 1));
    const requested: string[] = [];
    const result = await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b" },
      { allowedRepos: [], fetchImpl: repoFake(tree, {}, requested) },
      "subject",
    );
    expect(requested.length).toBe(20);
    expect(result.files.length).toBe(20);
    expect(result.notes).toEqual(["Some files were not read because the repository is large."]);
  });

  it("makes at most 20 content requests for a 5000-candidate tree", async () => {
    const tree = Array.from({ length: 5000 }, (_, i) => blob(`f${String(i).padStart(4, "0")}.css`, i));
    const requested: string[] = [];
    await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b" },
      { allowedRepos: [], fetchImpl: repoFake(tree, {}, requested) },
      "subject",
    );
    expect(requested.length).toBeLessThanOrEqual(20);
  });

  it("skips A.MIN.CSS and app.css.MAP in any letter case", async () => {
    const tree = [blob("A.MIN.CSS", 1), blob("app.css.MAP", 1), blob("ok.css", 2)];
    const requested: string[] = [];
    const result = await fetchRepoFiles(
      { kind: "repo", owner: "a", repo: "b" },
      { allowedRepos: [], fetchImpl: repoFake(tree, {}, requested) },
      "subject",
    );
    expect(result.files.map((file) => file.path)).toEqual(["ok.css"]);
    expect(requested).toEqual(["ok.css"]);
  });
});
