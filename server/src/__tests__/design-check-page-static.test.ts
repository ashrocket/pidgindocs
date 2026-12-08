import { describe, expect, it } from "vitest";
import { parseCss } from "../core/design-check/css-parse";
import { loadStaticPage, type StaticPage } from "../core/design-check/page-static";
import { DesignCheckError } from "../core/design-check/types";

type Route = { body: string; type?: string; status?: number };

/** A fake fetch that answers from a table of URLs and records every address it is asked for. */
function fakeFetch(routes: Record<string, Route>, requested: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    const route = routes[url];
    if (!route) return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
    return new Response(route.body, {
      status: route.status ?? 200,
      headers: { "content-type": route.type ?? "text/html; charset=utf-8" },
    });
  }) as typeof fetch;
}

const PAGE = "https://example.com/app/index.html";
const CSS = "text/css";

/** Every declaration in every stylesheet text the page produced. */
function declarationsOf(cssTexts: string[]) {
  return cssTexts.flatMap((text) => parseCss(text));
}

describe("loadStaticPage", () => {
  it("reads an HTML page with linked sheets, imports, style blocks and style attributes", async () => {
    const html = `<html><head><title>Shop</title>
      <link rel="stylesheet" href="/main.css">
      <link rel="stylesheet" href="/broken.css">
      <style>.inline { color: green; }</style>
      </head><body><p style="color: red">Hi there</p></body></html>`;
    const mainCss = '@import url("/theme.css"); .a { color: blue; }';
    const requested: string[] = [];
    const fetchImpl = fakeFetch(
      {
        [PAGE]: { body: html },
        "https://example.com/main.css": { body: mainCss, type: CSS },
        "https://example.com/theme.css": { body: ":root { --x: 1px; }", type: CSS },
        "https://example.com/broken.css": { body: "nope", status: 500, type: CSS },
      },
      requested,
    );

    const page = await loadStaticPage(PAGE, { fetchImpl });

    expect(page.kind).toBe("html");
    expect(page.title).toBe("Shop");
    expect(page.text).toBe("Hi there");
    expect(page.cssTexts).toEqual([
      ":root { --x: 1px; }",
      mainCss,
      ".inline { color: green; }",
      "[style] { color: red }",
    ]);
    expect(page.notes).toEqual(["A stylesheet could not be read: example.com/broken.css"]);
  });

  it("loads a direct .css address", async () => {
    const page = await loadStaticPage("https://example.com/site.css", {
      fetchImpl: fakeFetch({ "https://example.com/site.css": { body: ".a { color: red; }", type: "text/plain" } }),
    });
    expect(page.kind).toBe("css");
    expect(page.cssTexts).toEqual([".a { color: red; }"]);
  });

  it("reads a JSON address with no CSS", async () => {
    const url = "https://example.com/tokens.json";
    const page = await loadStaticPage(url, {
      fetchImpl: fakeFetch({ [url]: { body: '{"color": "red"}', type: "application/json" } }),
    });
    expect(page.kind).toBe("json");
    expect(page.cssTexts).toEqual([]);
    expect(page.text).toBe("");
  });

  it("rejects with a DesignCheckError when the first fetch fails", async () => {
    const url = "https://example.com/missing.html";
    await expect(loadStaticPage(url, { fetchImpl: fakeFetch({}) })).rejects.toBeInstanceOf(DesignCheckError);
  });

  it("reads at most 8 linked sheets and says so", async () => {
    const links = Array.from({ length: 9 }, (_, n) => `<link rel="stylesheet" href="/s${n + 1}.css">`).join("");
    const routes: Record<string, Route> = { [PAGE]: { body: `<html>${links}</html>` } };
    for (let n = 1; n <= 9; n++) routes[`https://example.com/s${n}.css`] = { body: "a{}", type: CSS };
    const requested: string[] = [];
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch(routes, requested) });
    expect(requested).toContain("https://example.com/s8.css");
    expect(requested).not.toContain("https://example.com/s9.css");
    expect(page.cssTexts).toHaveLength(8);
    expect(page.notes).toContain("Only the first 8 stylesheets were read.");
  });

  it("follows at most 4 imports across the page and says so", async () => {
    const imports = Array.from({ length: 6 }, (_, n) => `@import "/i${n + 1}.css";`).join("\n");
    const routes: Record<string, Route> = {
      [PAGE]: { body: '<link rel="stylesheet" href="/main.css">' },
      "https://example.com/main.css": { body: imports, type: CSS },
    };
    for (let n = 1; n <= 6; n++) routes[`https://example.com/i${n}.css`] = { body: `.i${n} { color: red; }`, type: CSS };
    const requested: string[] = [];
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch(routes, requested) });
    const imported = requested.filter((url) => /\/i\d\.css$/.test(url));
    expect(imported).toHaveLength(4);
    expect(page.notes).toContain("Only the first 4 imported stylesheets were read.");
  });

  it("fetches a sheet that is both linked and imported only once", async () => {
    const routes: Record<string, Route> = {
      [PAGE]: { body: '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">' },
      "https://example.com/a.css": { body: '@import "/b.css"; .a { color: red; }', type: CSS },
      "https://example.com/b.css": { body: ".b { color: blue; }", type: CSS },
    };
    const requested: string[] = [];
    await loadStaticPage(PAGE, { fetchImpl: fakeFetch(routes, requested) });
    expect(requested.filter((url) => url.endsWith("/b.css"))).toHaveLength(1);
  });

  it("passes blockedHostSuffixes and fetchImpl to every fetch and skips a blocked sheet with a note", async () => {
    const routes: Record<string, Route> = {
      [PAGE]: {
        body: '<link rel="stylesheet" href="https://cdn.blocked.example/x.css?v=2"><link rel="stylesheet" href="/ok.css">',
      },
      "https://example.com/ok.css": { body: ".ok { color: red; }", type: CSS },
    };
    const requested: string[] = [];
    const page = await loadStaticPage(PAGE, {
      fetchImpl: fakeFetch(routes, requested),
      blockedHostSuffixes: ["blocked.example"],
    });
    expect(requested).toEqual([PAGE, "https://example.com/ok.css"]);
    expect(page.cssTexts).toEqual([".ok { color: red; }"]);
    expect(page.notes).toEqual(["A stylesheet could not be read: cdn.blocked.example/x.css"]);
  });

  it("detects the kind in order: JSON content type, CSS content type, HTML, then body", async () => {
    const cases: [string, string, string, StaticPage["kind"]][] = [
      ["https://example.com/a", "application/json", "<html>", "json"],
      ["https://example.com/b.css", "text/css", '{"a": 1}', "json"],
      ["https://example.com/c.txt", "text/css", ".a { color: red; }", "css"],
      ["https://example.com/d.css", "", ".a { color: red; }", "css"],
      ["https://example.com/e", "text/html", "hello", "html"],
      ["https://example.com/f", "text/plain", "<p>x</p>", "html"],
      ["https://example.com/g", "text/plain", "plain words", "other"],
    ];
    for (const [url, type, body, kind] of cases) {
      const page = await loadStaticPage(url, { fetchImpl: fakeFetch({ [url]: { body, type } }) });
      expect(page.kind, url).toBe(kind);
    }
  });

  it("keeps an unbalanced ( in one style attribute from hiding the next element's style", async () => {
    const html = '<p style="color: rgb(">one</p><p style="color: red">two</p>';
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch({ [PAGE]: { body: html } }) });
    const values = declarationsOf(page.cssTexts).map((d) => d.value);
    expect(values).toContain("red");
  });

  it("keeps a } in a style attribute from creating a rule", async () => {
    const html = '<p style="color: red } .x { color: blue">one</p>';
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch({ [PAGE]: { body: html } }) });
    const selectors = declarationsOf(page.cssTexts).map((d) => d.selector);
    expect(selectors).not.toContain(".x");
  });

  it("writes the import-cap note once when two sheets both pass the cap", async () => {
    const importsFor = (prefix: string) =>
      Array.from({ length: 5 }, (_, n) => `@import "/${prefix}${n + 1}.css";`).join("\n");
    const routes: Record<string, Route> = {
      [PAGE]: { body: '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">' },
      "https://example.com/a.css": { body: importsFor("ai"), type: CSS },
      "https://example.com/b.css": { body: importsFor("bi"), type: CSS },
    };
    for (let n = 1; n <= 5; n++) {
      routes[`https://example.com/ai${n}.css`] = { body: ".x{}", type: CSS };
      routes[`https://example.com/bi${n}.css`] = { body: ".x{}", type: CSS };
    }
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch(routes) });
    expect(page.notes.filter((note) => note === "Only the first 4 imported stylesheets were read.")).toHaveLength(1);
  });

  it("says the page is very large once when the tag cap cuts the scan", async () => {
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch({ [PAGE]: { body: "<b>".repeat(200_000) } }) });
    expect(
      page.notes.filter((note) => note === "The page is very large, so only part of its HTML was read."),
    ).toHaveLength(1);
  });

  it("shows only the host and a path of at most 80 characters in a stylesheet note", async () => {
    const longPath = `/${"p".repeat(150)}.css`;
    const routes: Record<string, Route> = {
      [PAGE]: { body: `<link rel="stylesheet" href="https://example.com${longPath}?token=secret">` },
    };
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch(routes) });
    expect(page.notes).toHaveLength(1);
    const note = page.notes[0] ?? "";
    expect(note.startsWith("A stylesheet could not be read: example.com/")).toBe(true);
    expect(note).not.toContain("token");
    expect(note.length).toBe("A stylesheet could not be read: ".length + 80);
  });

  it("reads at most 2,000 style attributes and says so", async () => {
    const html = "<p style=\"color: red\"></p>".repeat(2_005);
    const page = await loadStaticPage(PAGE, { fetchImpl: fakeFetch({ [PAGE]: { body: html } }) });
    expect(page.cssTexts).toHaveLength(2_000);
    expect(page.notes).toContain("Only the first 2,000 inline style attributes were read.");
  });
});
