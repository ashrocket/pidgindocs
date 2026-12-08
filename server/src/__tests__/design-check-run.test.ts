import { env as bindings } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEditionHooks } from "../core/edition-hooks";
import { judge } from "../core/design-check/judge";
import {
  CSS_CUT_NOTE,
  designCheckConfig,
  loadDesignSystem,
  loadSubject,
  runDesignCheck,
  type DesignCheckDeps,
} from "../core/design-check/run";
import type { PageRenderer } from "../core/design-check/page-render";
import { DesignCheckError } from "../core/design-check/types";
import type { Env } from "../core/types";

vi.mock("../core/design-check/judge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/design-check/judge")>();
  return { ...actual, judge: vi.fn(actual.judge) };
});

const DS_HOME = "https://design.example.com/";
const DS_HTML = `<!doctype html><html><head><title>Example Design System</title>
<link rel="stylesheet" href="/assets/site.css"></head><body>
<p>Orange is reserved for actions. Never use gray as text on white.</p>
<a href="/foundations/colors">Colors</a> <a href="/blog">Blog</a></body></html>`;
const DS_CSS = ":root{--navy:#1a1430;--orange:#c75000;--white:#ffffff;--font-body:Mulish,system-ui,sans-serif;--font-heading:Poppins,system-ui,sans-serif}";
const DS_COLORS = `<html><head><title>Colors</title></head><body><p>Orange is for actions only.</p></body></html>`;
const DS_BLOG = `<html><head><title>Blog</title></head><body><p>News.</p></body></html>`;

const GOOD_HTML = `<html><head><title>Good page</title><style>
body{color:#1a1430;background:#ffffff;font-family:Mulish,system-ui,sans-serif}
h1{color:#c75000;font-family:Poppins,system-ui,sans-serif} .btn{background:#c75000;color:#ffffff}
</style></head><body><h1>Hello</h1><a class="btn" href="#">Go</a></body></html>`;
const BAD_HTML = `<html><head><title>Bad page</title><style>
body{color:#222;background:#fafafa;font-family:Arial,sans-serif} a{color:#0000ee} .btn{background:#ff00aa}
</style></head><body><a class="btn" href="#">Go</a></body></html>`;
const PLAIN_HTML = `<html><head><title>Plain</title></head><body><p>No styles here.</p></body></html>`;

const ADSF_EXAMPLE = {
  format: "adsf",
  version: "0.1.0",
  name: "Example",
  description: "d",
  tokens: { color: { action: { primary: { $type: "color", $value: "#2563eb" } } } },
  rules: [],
};

const API = "https://api.github.com";

interface Route {
  body: string;
  type?: string;
  status?: number;
}

/** A fetch fake that serves the routes by full URL and records every request. */
function fakeFetch(routes: Record<string, Route>, calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response("not found", { status: 404 });
    return new Response(route.body, {
      status: route.status ?? 200,
      headers: { "content-type": route.type ?? "text/html; charset=utf-8" },
    });
  }) as unknown as typeof fetch;
}

const siteRoutes: Record<string, Route> = {
  [DS_HOME]: { body: DS_HTML },
  [`${DS_HOME}assets/site.css`]: { body: DS_CSS, type: "text/css" },
  [`${DS_HOME}foundations/colors`]: { body: DS_COLORS },
  [`${DS_HOME}blog`]: { body: DS_BLOG },
  "https://good.example.com/": { body: GOOD_HTML },
  "https://bad.example.com/": { body: BAD_HTML },
  "https://plain.example.com/": { body: PLAIN_HTML },
  "https://example.com/page": { body: GOOD_HTML },
};

function makeEnv(extra: Partial<Record<keyof Env, unknown>> = {}): Env {
  return {
    ...bindings,
    AI: undefined,
    BROWSER: undefined,
    DESIGN_CHECK_DEFAULT_SYSTEM_URL: undefined,
    DESIGN_CHECK_GITHUB_TOKEN: undefined,
    DESIGN_CHECK_GITHUB_REPOS: undefined,
    DESIGN_CHECK_BLOCKED_HOSTS: undefined,
    DESIGN_CHECK_ENABLED: undefined,
    ...extra,
  } as unknown as Env;
}

function deps(routes: Record<string, Route> = siteRoutes, extra: DesignCheckDeps = {}): DesignCheckDeps {
  return { fetchImpl: fakeFetch(routes), renderer: null, skipRateLimit: true, ...extra };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof DesignCheckError ? err.code : `other:${String(err)}`;
  }
  return "resolved";
}

describe("designCheckConfig", () => {
  it("reads each field from the environment", () => {
    expect(designCheckConfig(makeEnv())).toEqual({
      enabled: true,
      defaultDesignSystem: "",
      browser: false,
      ai: false,
      github: false,
    });
    expect(designCheckConfig(makeEnv({ DESIGN_CHECK_ENABLED: "false" })).enabled).toBe(false);
    expect(designCheckConfig(makeEnv({ DESIGN_CHECK_DEFAULT_SYSTEM_URL: "  https://design.example.com/  " })).defaultDesignSystem)
      .toBe("https://design.example.com/");
    expect(designCheckConfig(makeEnv({ BROWSER: {} })).browser).toBe(true);
    expect(designCheckConfig(makeEnv({ AI: {} })).ai).toBe(true);
    expect(designCheckConfig(makeEnv({ DESIGN_CHECK_GITHUB_TOKEN: "t" })).github).toBe(false);
    expect(designCheckConfig(makeEnv({ DESIGN_CHECK_GITHUB_TOKEN: "t", DESIGN_CHECK_GITHUB_REPOS: "acme/*" })).github).toBe(true);
  });
});

describe("static page check", () => {
  it("passes an on-brand page with no browser and no AI", async () => {
    const report = await runDesignCheck(
      makeEnv(),
      "user-1",
      { designSystem: DS_HOME, subject: "https://good.example.com/" },
      deps(),
    );
    expect(report.verdict).toBe("pass");
    expect(report.score).toBe(100);
    expect(report.judge.ran).toBe(false);
    expect(report.subject.kind).toBe("page-static");
    expect(report.designSystem.name).toBe("Example Design System");
  });

  it("fails an off-brand page with colour and font findings", async () => {
    const report = await runDesignCheck(
      makeEnv(),
      "user-1",
      { designSystem: DS_HOME, subject: "https://bad.example.com/" },
      deps(),
    );
    expect(report.verdict).toBe("fail");
    const ids = report.findings.map((f) => f.rule_id);
    expect(ids).toContain("color-token");
    expect(ids).toContain("font-family-token");
  });
});

describe("AI judge", () => {
  const run = vi.fn();

  beforeEach(() => {
    run.mockReset();
    installEditionHooks({
      aiBudgetLeft: async () => 1_000_000,
      recordAiUsage: async () => {},
    });
  });
  afterEach(() => {
    installEditionHooks({});
  });

  it("adds the judge's summary and keeps the off-brand verdict", async () => {
    run.mockResolvedValue({ response: JSON.stringify({ summary: "Headings follow the written rules.", findings: [] }) });
    const env = makeEnv({ AI: { run } });
    const report = await runDesignCheck(env, "user-1", { designSystem: DS_HOME, subject: "https://bad.example.com/" }, deps());
    expect(report.judge.ran).toBe(true);
    expect(report.summary).toContain("Headings follow the written rules.");
    expect(report.verdict).toBe("fail");
  });
});

describe("page renderer", () => {
  it("uses the renderer for a page subject", async () => {
    const renderer: PageRenderer = {
      render: async (url) => ({
        finalUrl: url,
        title: "Rendered",
        elements: 20,
        textLength: 200,
        blockedRequests: 0,
        raw: [{ property: "color", value: "rgb(199, 80, 0)", count: 4, samples: [".btn"] }],
      }),
    };
    const subject = await loadSubject(makeEnv(), "https://good.example.com/", deps(siteRoutes, { renderer }));
    expect(subject.kind).toBe("page-rendered");
    expect(subject.uses.length).toBeGreaterThan(0);
  });

  it("falls back to static reading with a note when the renderer throws", async () => {
    const renderer: PageRenderer = { render: async () => { throw new Error("browser crashed"); } };
    const subject = await loadSubject(makeEnv(), "https://good.example.com/", deps(siteRoutes, { renderer }));
    expect(subject.kind).toBe("page-static");
    expect(subject.notes).toContain("The browser could not read the page, so its HTML and CSS were read without rendering.");
  });

  it("rejects when the renderer refuses the address", async () => {
    const renderer: PageRenderer = {
      render: async () => { throw new DesignCheckError("Use a public host name.", 400, "url_not_allowed"); },
    };
    expect(await codeOf(loadSubject(makeEnv(), "https://good.example.com/", deps(siteRoutes, { renderer }))))
      .toBe("url_not_allowed");
  });
});

describe("design system sources", () => {
  it("uses DESIGN_CHECK_DEFAULT_SYSTEM_URL when the design system is empty", async () => {
    const env = makeEnv({ DESIGN_CHECK_DEFAULT_SYSTEM_URL: DS_HOME });
    const profile = await loadDesignSystem(env, "user-1", "", deps());
    expect(profile.name).toBe("Example Design System");
  });

  it("refuses an empty design system when there is no default", async () => {
    expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", "", deps()))).toBe("missing_design_system");
  });

  it("reads an ADSF token file", async () => {
    const routes = { "https://tokens.example.com/adsf.json": { body: JSON.stringify(ADSF_EXAMPLE), type: "application/json" } };
    const profile = await loadDesignSystem(makeEnv(), "user-1", "https://tokens.example.com/adsf.json", deps(routes));
    expect(profile.kind).toBe("adsf");
    expect(profile.tokens.length).toBeGreaterThan(0);
  });

  it("refuses a JSON file that is not a token file", async () => {
    const routes = { "https://tokens.example.com/other.json": { body: JSON.stringify({ hello: "world" }), type: "application/json" } };
    expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", "https://tokens.example.com/other.json", deps(routes))))
      .toBe("no_tokens");
  });

  it("reads a stored design system by name", async () => {
    const storedSystem = async (name: string) =>
      name === "acme" ? { tokens: { color: { action: { primary: { $type: "color", $value: "#2563eb" } } } } } : null;
    const profile = await loadDesignSystem(makeEnv(), "user-1", "acme", deps(siteRoutes, { storedSystem }));
    expect(profile.name).toBe("acme");
    expect(profile.tokens.length).toBeGreaterThan(0);
  });

  it("refuses an unknown stored name", async () => {
    const storedSystem = async () => null;
    expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", "nope", deps(siteRoutes, { storedSystem }))))
      .toBe("design_system_not_found");
  });

  it("includes the linked colour page and skips the blog page", async () => {
    const calls: string[] = [];
    const routes = { ...siteRoutes };
    const profile = await loadDesignSystem(makeEnv(), "user-1", DS_HOME, {
      ...deps(routes),
      fetchImpl: fakeFetch(routes, calls),
    });
    expect(profile.text).toContain("Orange is for actions only.");
    expect(calls).toContain(`${DS_HOME}foundations/colors`);
    expect(calls).not.toContain(`${DS_HOME}blog`);
    expect(profile.notes).toContain("Also read 1 linked page of the design system.");
  });
});

describe("GitHub sources", () => {
  const repoTree = {
    tree: [
      { path: "tokens.json", type: "blob", size: 200 },
      { path: "src/app.css", type: "blob", size: 80 },
    ],
  };
  const tokensJson = JSON.stringify({ color: { action: { primary: { $type: "color", $value: "#2563eb" } } } });
  const githubRoutes: Record<string, Route> = {
    [`${API}/repos/acme/ds`]: { body: JSON.stringify({ full_name: "acme/ds", html_url: "https://github.com/acme/ds", default_branch: "main" }), type: "application/json" },
    [`${API}/repos/acme/ds/git/trees/main?recursive=1`]: { body: JSON.stringify(repoTree), type: "application/json" },
    [`${API}/repos/acme/ds/contents/tokens.json?ref=main`]: { body: tokensJson, type: "text/plain" },
    [`${API}/repos/acme/ds/contents/src/app.css?ref=main`]: { body: ".btn{background:#ff00aa}", type: "text/plain" },
    [`${API}/repos/acme/web`]: { body: JSON.stringify({ full_name: "acme/web", html_url: "https://github.com/acme/web", default_branch: "main" }), type: "application/json" },
    [`${API}/repos/acme/web/git/trees/main?recursive=1`]: { body: JSON.stringify({ tree: [{ path: "src/app.css", type: "blob", size: 80 }] }), type: "application/json" },
    [`${API}/repos/acme/web/contents/src/app.css?ref=main`]: { body: ".btn{background:#ff00aa}", type: "text/plain" },
    [`${API}/repos/acme/web/pulls/7`]: { body: JSON.stringify({ title: "Fix colours", html_url: "https://github.com/acme/web/pull/7" }), type: "application/json" },
    [`${API}/repos/acme/web/pulls/7/files?per_page=100`]: {
      body: JSON.stringify([{ filename: "src/app.css", status: "modified", patch: "@@ -0,0 +1,1 @@\n+.btn{background:#ff00aa}" }]),
      type: "application/json",
    },
  };
  const github = { allowedRepos: [], fetchImpl: fakeFetch(githubRoutes) };

  it("reads a repository as the design system", async () => {
    const profile = await loadDesignSystem(makeEnv(), "user-1", "https://github.com/acme/ds", deps(siteRoutes, { github }));
    expect(profile.url).toBe("https://github.com/acme/ds");
    expect(profile.name).toBe("acme/ds");
    expect(profile.tokens.length).toBeGreaterThan(0);
  });

  it("names a repository design system by its title when the JSON names nothing", async () => {
    const profile = await loadDesignSystem(makeEnv(), "user-1", "https://github.com/acme/ds", deps(siteRoutes, { github }));
    expect(profile.name).toBe("acme/ds");
  });

  it("keeps the name a repository's JSON gives itself", async () => {
    const routes: Record<string, Route> = {
      ...githubRoutes,
      [`${API}/repos/acme/named`]: { body: JSON.stringify({ full_name: "acme/named", html_url: "https://github.com/acme/named", default_branch: "main" }), type: "application/json" },
      [`${API}/repos/acme/named/git/trees/main?recursive=1`]: { body: JSON.stringify({ tree: [{ path: "tokens.json", type: "blob", size: 200 }] }), type: "application/json" },
      [`${API}/repos/acme/named/contents/tokens.json?ref=main`]: {
        body: JSON.stringify({ $name: "Acme Tokens", color: { action: { primary: { $type: "color", $value: "#2563eb" } } } }),
        type: "text/plain",
      },
    };
    const named = { allowedRepos: [], fetchImpl: fakeFetch(routes) };
    const profile = await loadDesignSystem(makeEnv(), "user-1", "https://github.com/acme/named", deps(siteRoutes, { github: named }));
    expect(profile.name).toBe("Acme Tokens");
  });

  it("reads a repository as the subject", async () => {
    const subject = await loadSubject(makeEnv(), "https://github.com/acme/web", deps(siteRoutes, { github }));
    expect(subject.kind).toBe("github-repo");
    expect(subject.uses.some((u) => u.value === "#ff00aa")).toBe(true);
  });

  it("reads a pull request as the subject with file and line samples", async () => {
    const subject = await loadSubject(makeEnv(), "https://github.com/acme/web/pull/7", deps(siteRoutes, { github }));
    expect(subject.kind).toBe("github-pr");
    expect(subject.title).toBe("Fix colours");
    expect(subject.uses.find((u) => u.value === "#ff00aa")?.samples).toContain("src/app.css:1");
  });

  it("refuses a pull request as the design system", async () => {
    await expect(loadDesignSystem(makeEnv(), "user-1", "https://github.com/acme/web/pull/7", deps())).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("bare hosts and stored names", () => {
  it("fetches a bare host design system as https and never looks it up as a stored name", async () => {
    const calls: string[] = [];
    const storedSystem = vi.fn(async () => null);
    const profile = await loadDesignSystem(makeEnv(), "user-1", "design.example.com", {
      ...deps(),
      fetchImpl: fakeFetch(siteRoutes, calls),
      storedSystem,
    });
    expect(calls).toContain(DS_HOME);
    expect(storedSystem).not.toHaveBeenCalled();
    expect(profile.name).toBe("Example Design System");
  });

  it("fetches a bare host subject as https", async () => {
    const calls: string[] = [];
    const subject = await loadSubject(makeEnv(), "example.com/page", { ...deps(), fetchImpl: fakeFetch(siteRoutes, calls) });
    expect(calls).toContain("https://example.com/page");
    expect(subject.url).toBe("https://example.com/page");
  });

  it("never looks up a stored name that contains a dot", async () => {
    const storedSystem = vi.fn(async () => null);
    expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", "acme.v1", deps(siteRoutes, { storedSystem }))))
      .not.toBe("design_system_not_found");
    expect(storedSystem).not.toHaveBeenCalled();
  });

  it("reads a built-in design system through the default stored path", async () => {
    const report = await runDesignCheck(
      makeEnv(),
      "user-1",
      { designSystem: "boardroom", subject: "https://good.example.com/" },
      deps(),
    );
    expect(report.designSystem.tokens).toBeGreaterThan(0);
    expect(report.subject.kind).toBe("page-static");
    expect(report.judge.ran).toBe(false);
  });
});

describe("subject refusals", () => {
  it("refuses an http address", async () => {
    expect(await codeOf(loadSubject(makeEnv(), "http://good.example.com/", deps()))).toBe("url_not_allowed");
  });

  it("refuses an IP address", async () => {
    expect(await codeOf(loadSubject(makeEnv(), "https://127.0.0.1/", deps()))).toBe("url_not_allowed");
  });

  it("refuses an empty subject", async () => {
    expect(await codeOf(loadSubject(makeEnv(), "  ", deps()))).toBe("missing_subject");
  });

  it("refuses a page with no CSS", async () => {
    expect(await codeOf(loadSubject(makeEnv(), "https://plain.example.com/", deps()))).toBe("no_styles");
  });
});

describe("run guards", () => {
  it("refuses when the check is disabled", async () => {
    const env = makeEnv({ DESIGN_CHECK_ENABLED: "false" });
    expect(await codeOf(runDesignCheck(env, "user-1", { designSystem: DS_HOME, subject: "https://good.example.com/" }, deps())))
      .toBe("disabled");
  });

  it("refuses the 13th call within the window", async () => {
    const env = makeEnv();
    const userId = crypto.randomUUID();
    const input = { designSystem: DS_HOME, subject: "https://good.example.com/" };
    const limited = { fetchImpl: fakeFetch(siteRoutes), renderer: null };
    for (let i = 0; i < 12; i++) {
      expect(await codeOf(runDesignCheck(env, userId, input, limited))).toBe("resolved");
    }
    expect(await codeOf(runDesignCheck(env, userId, input, limited))).toBe("rate_limited");
  });

  it("refuses non-text addresses", async () => {
    const input = { designSystem: 1, subject: "https://good.example.com/" } as unknown as { designSystem: string; subject: string };
    expect(await codeOf(runDesignCheck(makeEnv(), "user-1", input, deps()))).toBe("invalid_request");
  });

  it("refuses an address longer than 2000 characters", async () => {
    const long = `https://good.example.com/${"a".repeat(2000)}`;
    expect(await codeOf(loadSubject(makeEnv(), long, deps()))).toBe("invalid_request");
  });
});

describe("linked pages, budgets and deadline", () => {
  it("parses 4,000 unclosed anchors and a 1.5 MB run of anchor openers in under 500 ms", async () => {
    const unclosed = `<html><head><title>T</title></head><body>${'<a href="x">'.repeat(4000)}</body></html>`;
    const openers = `<html><head><title>T</title></head><body>${"<a ".repeat(500_000)}</body></html>`;
    for (const body of [unclosed, openers]) {
      const routes = { "https://slow.example.com/": { body } };
      const started = Date.now();
      expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", "https://slow.example.com/", deps(routes)))).toBe("no_tokens");
      expect(Date.now() - started).toBeLessThan(500);
    }
  });

  it("reads at most two linked pages, one request each", async () => {
    const home = `<html><head><title>DS</title><link rel="stylesheet" href="/assets/site.css"></head><body>
      <a href="/foundations/colors">Colors</a><a href="/typography">Type</a><a href="/tokens/palette">Palette</a></body></html>`;
    const calls: string[] = [];
    const routes: Record<string, Route> = {
      [DS_HOME]: { body: home },
      [`${DS_HOME}assets/site.css`]: { body: DS_CSS, type: "text/css" },
      [`${DS_HOME}foundations/colors`]: { body: DS_COLORS },
      [`${DS_HOME}typography`]: { body: DS_COLORS },
      [`${DS_HOME}tokens/palette`]: { body: DS_COLORS },
    };
    const profile = await loadDesignSystem(makeEnv(), "user-1", DS_HOME, { ...deps(routes), fetchImpl: fakeFetch(routes, calls) });
    expect(calls.filter((u) => u === `${DS_HOME}foundations/colors`)).toHaveLength(1);
    expect(calls.filter((u) => u === `${DS_HOME}typography`)).toHaveLength(1);
    expect(calls).not.toContain(`${DS_HOME}tokens/palette`);
    expect(profile.notes).toContain("Also read 2 linked pages of the design system.");
  });

  it("notes a linked page that fails and still returns the check", async () => {
    const home = `<html><head><title>DS</title><link rel="stylesheet" href="/assets/site.css"></head><body>
      <a href="/typography">Type</a></body></html>`;
    const routes: Record<string, Route> = {
      [DS_HOME]: { body: home },
      [`${DS_HOME}assets/site.css`]: { body: DS_CSS, type: "text/css" },
    };
    const profile = await loadDesignSystem(makeEnv(), "user-1", DS_HOME, deps(routes));
    expect(profile.notes).toContain("A linked page of the design system could not be read.");
    expect(profile.tokens.length).toBeGreaterThan(0);
  });

  it("leaves out sheets past the CSS budget and says so", async () => {
    const sheet = ".a{color:#000}".repeat(37_143);
    const links = [1, 2, 3, 4, 5, 6].map((i) => `<link rel="stylesheet" href="/s${i}.css">`).join("");
    const routes: Record<string, Route> = {
      "https://big.example.com/": { body: `<html><head><title>Big</title>${links}</head><body><p>x</p></body></html>` },
    };
    for (let i = 1; i <= 6; i++) routes[`https://big.example.com/s${i}.css`] = { body: sheet, type: "text/css" };
    const subject = await loadSubject(makeEnv(), "https://big.example.com/", deps(routes));
    expect(subject.notes).toContain("Some style sheets were left out because the page has too much CSS.");
  }, 20_000);

  it("gives the timeout code when the run's budget ends", async () => {
    const never = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
    expect(await codeOf(loadDesignSystem(makeEnv(), "user-1", DS_HOME, { fetchImpl: never, renderer: null, deadlineMs: 30 })))
      .toBe("timeout");
  });

  it("refuses a design system while the subject is still pending, with one error", async () => {
    const mixed = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new URL(url).hostname === "good.example.com") return new Promise<Response>(() => {});
      return new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const error = await runDesignCheck(
      makeEnv(),
      "user-1",
      { designSystem: "https://design.example.com/missing", subject: "https://good.example.com/" },
      { fetchImpl: mixed, renderer: null, skipRateLimit: true, deadlineMs: 100 },
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(DesignCheckError);
    await new Promise((resolve) => setTimeout(resolve, 150));
  });

  it("gives the static error when the render and the static fallback both fail", async () => {
    const renderer: PageRenderer = { render: async () => { throw new Error("browser crashed"); } };
    const error = await loadSubject(makeEnv(), "https://missing.example.com/", deps(siteRoutes, { renderer })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DesignCheckError);
    expect((error as DesignCheckError).code).toBe("fetch_failed");
  });

  it("refuses a blocked own host given as an extra host, before any fetch", async () => {
    const calls: string[] = [];
    const error = await loadSubject(makeEnv(), "https://good.example.com/", {
      ...deps(),
      fetchImpl: fakeFetch(siteRoutes, calls),
      extraBlockedHosts: [" Good.Example.COM "],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DesignCheckError);
    expect((error as DesignCheckError).code).toBe("url_not_allowed");
    expect(calls).toHaveLength(0);
  });

  it("refuses a redirect from the subject to a blocked host", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://redirect.example.com/") {
        return new Response(null, { status: 302, headers: { location: "https://blocked.example.net/page" } });
      }
      return new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;
    const env = makeEnv({ DESIGN_CHECK_BLOCKED_HOSTS: "blocked.example.net" });
    const error = await loadSubject(env, "https://redirect.example.com/", deps(siteRoutes, { fetchImpl })).catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("url_not_allowed");
  });

  it("refuses hostile addresses before any fetch", async () => {
    const hostile = ["javascript:alert(1)", "user@example.com/x", "example.com:8443", "//example.com", "http://example.com"];
    for (const address of hostile) {
      const calls: string[] = [];
      const deps = { fetchImpl: fakeFetch(siteRoutes, calls), renderer: null, skipRateLimit: true };
      const subjectError = await loadSubject(makeEnv(), address, deps).catch((e: unknown) => e);
      const systemError = await loadDesignSystem(makeEnv(), "user-1", address, deps).catch((e: unknown) => e);
      expect(subjectError).toBeInstanceOf(DesignCheckError);
      expect(systemError).toBeInstanceOf(DesignCheckError);
      expect(calls).toHaveLength(0);
    }
  });

  it("reads a JSON design system that has only $name as its name", async () => {
    const json = { $name: "Named Tokens", color: { action: { primary: { $type: "color", $value: "#2563eb" } } } };
    const routes = { "https://tokens.example.com/named.json": { body: JSON.stringify(json), type: "application/json" } };
    const profile = await loadDesignSystem(makeEnv(), "user-1", "https://tokens.example.com/named.json", deps(routes));
    expect(profile.name).toBe("Named Tokens");
  });

  it("invalid requests do not spend the rate limit", async () => {
    const spy = { get: vi.fn(async () => null), put: vi.fn(async () => {}) };
    const env = makeEnv({ SESSIONS: spy });
    const fetchDeps = { fetchImpl: fakeFetch(siteRoutes), renderer: null };
    const bad = [
      { designSystem: "", subject: "https://good.example.com/" },
      { designSystem: DS_HOME, subject: "   " },
      { designSystem: DS_HOME, subject: `https://good.example.com/${"a".repeat(2000)}` },
      { designSystem: 1, subject: "https://good.example.com/" },
    ];
    for (const input of bad) {
      const code = await codeOf(runDesignCheck(env, "user-1", input as never, fetchDeps));
      expect(code).not.toBe("rate_limited");
    }
    expect(spy.get).not.toHaveBeenCalled();
    expect(spy.put).not.toHaveBeenCalled();
  });
});

describe("budget, abort and failure order", () => {
  it("gives timeout, not no_styles, when every linked sheet hangs past the deadline", async () => {
    const page = `<html><head><title>S</title><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css"></head><body><p>x</p></body></html>`;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://hang.example.com/") return new Response(page, { headers: { "content-type": "text/html" } });
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const error = await loadSubject(makeEnv(), "https://hang.example.com/", { fetchImpl, renderer: null, deadlineMs: 150 })
      .catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("timeout");
  });

  it("rejects with the 404 and aborts the pending subject fetch, which starts nothing more", async () => {
    const seen: AbortSignal[] = [];
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (new URL(url).hostname === "good.example.com") {
        seen.push(init?.signal as AbortSignal);
        return new Promise<Response>(() => {});
      }
      return new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const error = await runDesignCheck(
      makeEnv(),
      "user-1",
      { designSystem: "https://design.example.com/missing", subject: "https://good.example.com/" },
      { fetchImpl, renderer: null, skipRateLimit: true },
    ).catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("fetch_failed");
    expect(seen).toHaveLength(1);
    expect(seen[0].aborted).toBe(true);
    const before = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.length).toBe(before);
  });

  it("leaves no timer behind when fetch throws synchronously", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = (() => { throw new Error("sync boom"); }) as unknown as typeof fetch;
      const error = await loadDesignSystem(makeEnv(), "user-1", DS_HOME, { fetchImpl, renderer: null }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DesignCheckError);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks an extra host and its subdomains, not a look-alike", async () => {
    const routes = { ...siteRoutes, "https://evil-team.example.com/": { body: GOOD_HTML } };
    const options = { ...deps(routes), extraBlockedHosts: ["team.example.com"] };
    for (const url of ["https://team.example.com/", "https://sub.team.example.com/"]) {
      const error = await loadSubject(makeEnv(), url, options).catch((e: unknown) => e);
      expect((error as DesignCheckError).code).toBe("url_not_allowed");
    }
    const subject = await loadSubject(makeEnv(), "https://evil-team.example.com/", options);
    expect(subject.kind).toBe("page-static");
  });

  it("reads a default design system with padding or without a scheme", async () => {
    for (const value of ["  design.example.com  ", "design.example.com", "https://design.example.com/"]) {
      const profile = await loadDesignSystem(makeEnv({ DESIGN_CHECK_DEFAULT_SYSTEM_URL: value }), "user-1", "", deps());
      expect(profile.name).toBe("Example Design System");
    }
  });

  it("keeps stored CSS up to the budget and says so", async () => {
    const css = ":root{--navy:#1a1430}" + ".a{color:#000}".repeat(220_000);
    const storedSystem = async () => ({ tokens: {}, css });
    const profile = await loadDesignSystem(makeEnv(), "user-1", "acme", deps(siteRoutes, { storedSystem }));
    expect(profile.notes).toContain(CSS_CUT_NOTE);
    expect(profile.tokens.length).toBeGreaterThan(0);
  }, 30_000);

  it("gives the judge a timeout between 8 and 25 seconds", async () => {
    await runDesignCheck(makeEnv(), "user-1", { designSystem: DS_HOME, subject: "https://good.example.com/" }, deps());
    const calls = vi.mocked(judge).mock.calls;
    const opts = calls[calls.length - 1][3] as { timeoutMs: number };
    expect(opts.timeoutMs).toBeGreaterThanOrEqual(8_000);
    expect(opts.timeoutMs).toBeLessThanOrEqual(25_000);
  });
});

describe("refusals before the rate limiter", () => {
  const spyKv = () => ({ get: vi.fn(async () => null), put: vi.fn(async () => {}) });
  const fetchDeps = () => ({ fetchImpl: fakeFetch(siteRoutes), renderer: null });

  it("refuses a subject on a blocked host without spending the allowance", async () => {
    const spy = spyKv();
    const env = makeEnv({ SESSIONS: spy, DESIGN_CHECK_BLOCKED_HOSTS: "blocked.example.net" });
    const error = await runDesignCheck(env, "user-1", { designSystem: DS_HOME, subject: "https://blocked.example.net/" }, fetchDeps())
      .catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("url_not_allowed");
    expect(spy.get).not.toHaveBeenCalled();
  });

  it("refuses an http subject without spending the allowance", async () => {
    const spy = spyKv();
    const error = await runDesignCheck(makeEnv({ SESSIONS: spy }), "user-1", { designSystem: DS_HOME, subject: "http://good.example.com/" }, fetchDeps())
      .catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("url_not_allowed");
    expect(spy.get).not.toHaveBeenCalled();
  });

  it("refuses a design system on an extra blocked host without spending the allowance", async () => {
    const spy = spyKv();
    const error = await runDesignCheck(
      makeEnv({ SESSIONS: spy }),
      "user-1",
      { designSystem: DS_HOME, subject: "https://good.example.com/" },
      { ...fetchDeps(), extraBlockedHosts: ["design.example.com"] },
    ).catch((e: unknown) => e);
    expect((error as DesignCheckError).code).toBe("url_not_allowed");
    expect(spy.get).not.toHaveBeenCalled();
  });

  it("a valid request calls the rate limiter once", async () => {
    const spy = spyKv();
    const report = await runDesignCheck(makeEnv({ SESSIONS: spy }), "user-1", { designSystem: DS_HOME, subject: "https://good.example.com/" }, fetchDeps());
    expect(report.verdict).toBe("pass");
    expect(spy.get).toHaveBeenCalledTimes(1);
  });
});
