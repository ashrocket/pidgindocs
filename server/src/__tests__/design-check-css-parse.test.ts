import { describe, expect, it } from "vitest";
import {
  attributes,
  customProperties,
  htmlTags,
  importUrls,
  parseCss,
  resolveVars,
  stylesFromHtml,
} from "../core/design-check/css-parse";

const BASE = "https://example.com/docs/page.html";

describe("parseCss", () => {
  it("reads a simple rule", () => {
    expect(parseCss(".a { color: red; }")).toEqual([
      { selector: ".a", property: "color", value: "red", line: 1 },
    ]);
  });

  it("keeps a selector list as one selector text", () => {
    const decls = parseCss("h1, h2 { margin: 0 }");
    expect(decls.map((d) => d.selector)).toEqual(["h1, h2"]);
    expect(decls[0]?.property).toBe("margin");
  });

  it("keeps line numbers across multi-line comments", () => {
    const css = "/* one\ntwo\nthree */\n.a {\n  color: red;\n}\n/* x */ .b {\n  color: blue;\n}";
    const decls = parseCss(css);
    expect(decls.map((d) => [d.selector, d.line])).toEqual([
      [".a", 5],
      [".b", 8],
    ]);
  });

  it("removes !important from the value", () => {
    expect(parseCss(".a { color: red !important; }")[0]?.value).toBe("red");
  });

  it("keeps a data URL with semicolons as one value", () => {
    const decls = parseCss(".a { background: url(data:image/svg+xml;base64,AAA;BBB) no-repeat; }");
    expect(decls).toHaveLength(1);
    expect(decls[0]?.value).toBe("url(data:image/svg+xml;base64,AAA;BBB) no-repeat");
  });

  it("does not split on ; } inside a string", () => {
    const decls = parseCss('.a::after { content: "a;}b"; color: red; }');
    expect(decls.map((d) => [d.property, d.value])).toEqual([
      ["content", '"a;}b"'],
      ["color", "red"],
    ]);
  });

  it("sets atRule for declarations inside @media", () => {
    const decls = parseCss("@media (min-width: 48rem) { .a { color: red; } }");
    expect(decls).toEqual([
      { selector: ".a", property: "color", value: "red", line: 1, atRule: "@media (min-width: 48rem)" },
    ]);
  });

  it("keeps the innermost at-rule for @supports inside @media", () => {
    const decls = parseCss("@media print { @supports (display: grid) { .a { display: grid; } } }");
    expect(decls[0]?.atRule).toBe("@supports (display: grid)");
  });

  it("skips @font-face and @keyframes blocks", () => {
    const css = "@font-face { font-family: X; src: url(x.woff); }\n@keyframes spin { from { color: red; } }\n.a { color: blue; }";
    expect(parseCss(css).map((d) => d.selector)).toEqual([".a"]);
  });

  it("skips @import, @charset and @layer statements", () => {
    const css = '@charset "UTF-8";\n@import url("x.css");\n@layer a, b;\n.a { color: red; }';
    expect(parseCss(css).map((d) => [d.selector, d.property])).toEqual([[".a", "color"]]);
  });

  it("resolves CSS nesting selectors", () => {
    const decls = parseCss(".a { color: red; &:hover { color: blue; } .b { color: green; } }");
    expect(decls.map((d) => [d.selector, d.value])).toEqual([
      [".a", "red"],
      [".a:hover", "blue"],
      [".a .b", "green"],
    ]);
  });

  it("reads a rule with a missing final brace", () => {
    expect(parseCss(".a { color: red")).toEqual([
      { selector: ".a", property: "color", value: "red", line: 1 },
    ]);
  });

  it("keeps custom property names in their case and lower-cases other properties", () => {
    const decls = parseCss(":root { --Brand-Color: #FFF; COLOR: Red; }");
    expect(decls.map((d) => d.property)).toEqual(["--Brand-Color", "color"]);
    expect(decls[0]?.value).toBe("#FFF");
  });

  it("returns an empty list for empty input", () => {
    expect(parseCss("")).toEqual([]);
  });
});

describe("customProperties", () => {
  it(":root wins over later dark-theme overrides", () => {
    const css = `
      :root { --bg: #fff; }
      [data-theme="dark"] { --bg: #000; }
      @media (prefers-color-scheme: dark) { :root { --bg: #111; } }
    `;
    expect(customProperties(parseCss(css)).get("--bg")).toBe("#fff");
  });

  it("the last of two :root definitions wins", () => {
    const css = ":root { --ink: red; } :root { --ink: blue; }";
    expect(customProperties(parseCss(css)).get("--ink")).toBe("blue");
  });

  it("finds a name defined only under .card", () => {
    const css = ".card { --radius: 8px; }";
    expect(customProperties(parseCss(css)).get("--radius")).toBe("8px");
  });
});

describe("resolveVars", () => {
  const vars = new Map([
    ["--a", "red"],
    ["--b", "blue"],
    ["--chain", "var(--b)"],
    ["--loop", "var(--loop)"],
  ]);

  it("replaces a plain variable", () => {
    expect(resolveVars("var(--a)", vars)).toBe("red");
  });

  it("resolves chained variables", () => {
    expect(resolveVars("var(--chain)", vars)).toBe("blue");
  });

  it("uses the fallback for an unknown name", () => {
    expect(resolveVars("var(--missing, green)", vars)).toBe("green");
  });

  it("keeps a fallback that contains commas and parentheses", () => {
    expect(resolveVars("var(--missing, rgba(0, 0, 0, .5))", vars)).toBe("rgba(0, 0, 0, .5)");
  });

  it("leaves an unknown name without a fallback as text", () => {
    expect(resolveVars("1px var(--nope) 2px", vars)).toBe("1px var(--nope) 2px");
  });

  it("ends a cycle", () => {
    expect(resolveVars("var(--loop)", vars)).toBe("var(--loop)");
  });
});

describe("stylesFromHtml", () => {
  it("reads the title", () => {
    expect(stylesFromHtml("<html><head><title> Hello &amp; bye </title></head></html>", BASE).title).toBe(
      "Hello & bye",
    );
  });

  it("collects every style element in order", () => {
    const html = "<style>a{color:red}</style><p>x</p><style type='text/css'>b{color:blue}</style>";
    expect(stylesFromHtml(html, BASE).inlineCss).toEqual(["a{color:red}", "b{color:blue}"]);
  });

  it("reads double- and single-quoted style attributes", () => {
    const html = `<div style="color: red">a</div><span style='margin: 0 &amp; 1px'>b</span>`;
    expect(stylesFromHtml(html, BASE).styleAttributes).toEqual(["color: red", "margin: 0 & 1px"]);
  });

  it("resolves a linked stylesheet against the base URL", () => {
    const html = '<link rel="stylesheet" href="/a.css">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual(["https://example.com/a.css"]);
  });

  it("counts a rel that contains stylesheet among other words", () => {
    const html = '<link rel="preload stylesheet" href="/b.css" as="style">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual(["https://example.com/b.css"]);
  });

  it("ignores a link that is not a stylesheet", () => {
    const html = '<link rel="icon" href="/favicon.png">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual([]);
  });

  it("ignores a stylesheet that is not https", () => {
    const html = '<link rel="stylesheet" href="http://example.com/a.css">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual([]);
  });

  it("honours a base href", () => {
    const html = '<base href="/static/"><link rel="stylesheet" href="site.css">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual(["https://example.com/static/site.css"]);
  });

  it("returns visible text without script, style or head content, with entities decoded", () => {
    const html = `<head><title>T</title><style>p{}</style></head><body><!-- hidden --><script>var x = 1;</script><p>Tom &amp; Jerry</p><svg><text>no</text></svg></body>`;
    const { text } = stylesFromHtml(html, BASE);
    expect(text).toBe("Tom & Jerry");
  });
});

describe("importUrls", () => {
  it("reads the three import syntaxes", () => {
    const css = '@import url("https://a.example/one.css");\n@import url(two.css);\n@import "https://a.example/three.css";';
    expect(importUrls(css, "https://example.com/css/main.css")).toEqual([
      "https://a.example/one.css",
      "https://example.com/css/two.css",
      "https://a.example/three.css",
    ]);
  });

  it("caps the list at four", () => {
    const css = ['@import "1.css";', '@import "2.css";', '@import "3.css";', '@import "4.css";', '@import "5.css";'].join("\n");
    expect(importUrls(css, "https://example.com/")).toHaveLength(4);
  });
});

describe("hostile input", () => {
  const cases: [string, string][] = [
    ["repeated <a", "<a".repeat(200_000)],
    ["repeated <link", "<link ".repeat(100_000)],
    ["repeated <base", "<base".repeat(100_000)],
    ["repeated style attributes", '<a style="'.repeat(50_000)],
    ["repeated <title>", "<title>".repeat(100_000)],
    ["a million bare <", "<".repeat(1_000_000)],
    ["a 1 MB tag with no >", `<a ${"x".repeat(1_000_000)}`],
    ["an open quote and 1.4 MB of text", `<a '${"x".repeat(1_400_000)}`],
    ["repeated <script> with no close", "<script>".repeat(100_000)],
    ["repeated <style> with no close", "<style>".repeat(100_000)],
  ];
  for (const [label, html] of cases) {
    it(`stylesFromHtml and its visible text stay under 300 ms on ${label}`, () => {
      const started = performance.now();
      const styles = stylesFromHtml(html, BASE);
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(300);
      expect(styles.text.length).toBeLessThanOrEqual(8_000);
    });
  }

  it("expands a self-repeating variable within 50 ms and 2,000 characters", () => {
    const vars = customProperties(parseCss(":root { --a: var(--a) var(--a) var(--a) var(--a) var(--a); }"));
    const started = performance.now();
    const out = resolveVars("var(--a)", vars);
    expect(performance.now() - started).toBeLessThan(50);
    expect(out.length).toBeLessThanOrEqual(2_000);
  });

  it("matches var( without regard to case", () => {
    expect(resolveVars("VAR(--a)", new Map([["--a", "red"]]))).toBe("red");
  });

  it("parses 250,000 nested siblings under a 900,000 character selector in under 2 s", () => {
    const selector = ".s".repeat(450_000);
    const css = `${selector} { ${"&x{}".repeat(250_000)} color: red; &x { color: blue; } }`;
    const started = performance.now();
    const decls = parseCss(css);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(decls.map((d) => d.property)).toEqual(["color", "color"]);
    expect(decls.every((d) => d.selector.length <= 1_000)).toBe(true);
  });

  it("stops at 20,000 declarations", () => {
    const css = ".a { color: red; }".repeat(25_000);
    expect(parseCss(css)).toHaveLength(20_000);
  });
});

describe("attribute reading", () => {
  it("reads a > inside a quoted attribute without closing the tag", () => {
    expect(stylesFromHtml('<p title="a>b" style="color: red">', BASE).styleAttributes).toEqual(["color: red"]);
  });

  it("does not match style inside another attribute's value", () => {
    const html = `<p data-x='style="color: blue"' style="color: red">`;
    expect(stylesFromHtml(html, BASE).styleAttributes).toEqual(["color: red"]);
  });

  it("keeps the first of a repeated name and lower-cases names", () => {
    const map = attributes('HREF="/a" href="/b" rel=stylesheet data-empty');
    expect([...map.entries()]).toEqual([
      ["href", "/a"],
      ["rel", "stylesheet"],
      ["data-empty", ""],
    ]);
  });

  it("reads both href values through htmlTags and attributes", () => {
    const hrefs = [...htmlTags(`<a href="/a">A</a><A HREF='/b' >B</A>`)]
      .filter((tag) => tag.name === "a" && !tag.closing)
      .map((tag) => attributes(tag.attrs).get("href"));
    expect(hrefs).toEqual(["/a", "/b"]);
  });

  it("drops the visible text of scripts, comments and doctypes", () => {
    const html = "<!DOCTYPE html><p>Hi</p><!-- <p>x</p> --><script>var a = 1;</script>";
    expect(stylesFromHtml(html, BASE).text).toBe("Hi");
  });
});

describe("scan limits and markup rules", () => {
  it("reads a link and a style after 21,805 ordinary tags without a cut", () => {
    const html = `${"<b>".repeat(21_805)}<link rel="stylesheet" href="/late.css"><style>.late { color: red; }</style>`;
    const styles = stylesFromHtml(html, BASE);
    expect(styles.scanCut).toBe(false);
    expect(styles.stylesheetUrls).toEqual(["https://example.com/late.css"]);
    expect(styles.inlineCss).toEqual([".late { color: red; }"]);
  });

  it("reports a cut when the tag cap ends a 200,000 tag page", () => {
    expect(stylesFromHtml("<b>".repeat(200_000), BASE).scanCut).toBe(true);
  });

  it("reports a cut when the walk budget stops the scan", () => {
    // Each block opens a quote that hides its own ">", so every tag walk fails and uses up the budget.
    const block = `<a "${"x".repeat(1_000)}>"`;
    expect(stylesFromHtml(block.repeat(500), BASE).scanCut).toBe(true);
  });

  it("leaves no raw markup in the text after a stop", () => {
    const styles = stylesFromHtml(`<p>Visible</p>${"<b>".repeat(200_000)}<i>hidden</i>`, BASE);
    expect(styles.scanCut).toBe(true);
    expect(styles.text).toBe("Visible");
  });

  it("decodes entities in attribute values, but keeps bare ampersands in query strings", () => {
    const html = '<link rel="stylesheet" href="/c.css?v=1&section=2&timestamp=3&notify=1">';
    expect(stylesFromHtml(html, BASE).stylesheetUrls).toEqual([
      "https://example.com/c.css?v=1&section=2&timestamp=3&notify=1",
    ]);
    expect(stylesFromHtml('<link rel="stylesheet" href="/d.css?a=1&amp;b=2">', BASE).stylesheetUrls).toEqual([
      "https://example.com/d.css?a=1&b=2",
    ]);
  });

  it("matches rel tokens: not-stylesheet and alternate stylesheet are not sheets", () => {
    expect(stylesFromHtml('<link rel="not-stylesheet" href="/x.css">', BASE).stylesheetUrls).toEqual([]);
    expect(stylesFromHtml('<link rel="alternate stylesheet" href="/x.css">', BASE).stylesheetUrls).toEqual([]);
    expect(stylesFromHtml('<link rel="preload stylesheet" href="/x.css">', BASE).stylesheetUrls).toEqual([
      "https://example.com/x.css",
    ]);
  });

  it("skips links and styles inside template", () => {
    const html = '<template><style>.t{}</style><link rel="stylesheet" href="/t.css"></template><style>.s{}</style>';
    const styles = stylesFromHtml(html, BASE);
    expect(styles.inlineCss).toEqual([".s{}"]);
    expect(styles.stylesheetUrls).toEqual([]);
  });

  it("skips style and link elements whose media is exactly print", () => {
    const html =
      '<style media="print">.p{}</style><style>.s{}</style><link rel="stylesheet" media="print" href="/p.css"><link rel="stylesheet" href="/s.css">';
    const styles = stylesFromHtml(html, BASE);
    expect(styles.inlineCss).toEqual([".s{}"]);
    expect(styles.stylesheetUrls).toEqual(["https://example.com/s.css"]);
  });
});
