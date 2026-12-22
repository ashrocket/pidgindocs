import { describe, expect, it } from "vitest";
import { customProperties, parseCss } from "../core/design-check/css-parse";
import { mergeUses, usesFromCss, usesFromSourceLines } from "../core/design-check/census-static";
import type { StyleUse } from "../core/design-check/types";

function pick(uses: StyleUse[], category: string, value: string): StyleUse | undefined {
  return uses.find((u) => u.category === category && u.value === value);
}

function use(category: StyleUse["category"], property: string, value: string, count = 1, samples = ["x"]): StyleUse {
  return { category, property, value, raw: value, count, samples };
}

/** Colour values found in one line of source. */
function coloursIn(text: string): string[] {
  return usesFromSourceLines("src/a.tsx", [{ line: 1, text }])
    .filter((u) => u.category === "color")
    .map((u) => u.value);
}

describe("usesFromCss", () => {
  const css = `.a{color:#1A1430;background:linear-gradient(#fff,#ea5f00)}
.b{color:#1a1430;padding:12px 1rem;border-radius:8px;font:700 18px/1.25 Poppins,sans-serif}
.c{color:var(--missing)}
:root{--navy:#1a1430}`;

  it("counts colours, spaces, radius and font parts", () => {
    const decls = parseCss(css);
    const uses = usesFromCss(decls, customProperties(decls));
    const navy = pick(uses, "color", "#1a1430")!;
    expect(navy.count).toBe(2);
    expect(navy.samples).toEqual([".a", ".b"]);
    expect(pick(uses, "color", "#ffffff")).toMatchObject({ property: "background" });
    expect(pick(uses, "color", "#ea5f00")).toMatchObject({ property: "background" });
    expect(pick(uses, "space", "12")).toBeDefined();
    expect(pick(uses, "space", "16")).toBeDefined();
    expect(pick(uses, "radius", "8")).toMatchObject({ property: "border-radius" });
    expect(pick(uses, "font-size", "18")).toBeDefined();
    expect(pick(uses, "font-weight", "700")).toBeDefined();
    expect(pick(uses, "font-family", "poppins")).toBeDefined();
  });

  it("skips unresolved var() references and custom property definitions", () => {
    const decls = parseCss(css);
    const uses = usesFromCss(decls, customProperties(decls));
    expect(uses.some((u) => u.samples.includes(".c"))).toBe(false);
    expect(uses.some((u) => u.property.startsWith("--"))).toBe(false);
  });

  it("uses the caller's sample function when given", () => {
    const decls = parseCss(".a{color:#123456}");
    const uses = usesFromCss(decls, new Map(), (d) => `custom ${d.selector}`);
    expect(uses[0].samples).toEqual(["custom .a"]);
  });

  it("gives no use for CSS-wide keywords", () => {
    const decls = parseCss(".x{font-family:inherit;color:inherit;background:unset}");
    expect(usesFromCss(decls, new Map())).toEqual([]);
  });
});

describe("usesFromSourceLines", () => {
  it("reads colours and font families from JSX, ignoring links and url()", () => {
    const uses = usesFromSourceLines("src/App.tsx", [
      { line: 12, text: `<div style={{ color: "#C75000", fontFamily: "Poppins" }} className="bg-[#1a1430]">` },
      { line: 13, text: `<a href="#fff">x</a>` },
      { line: 14, text: `<img style="background:url(#abc)">` },
    ]);
    const colours = uses.filter((u) => u.category === "color").map((u) => u.value).sort();
    expect(colours).toEqual(["#1a1430", "#c75000"]);
    const family = uses.find((u) => u.category === "font-family")!;
    expect(family.value).toBe("poppins");
    expect(family.samples).toEqual(["src/App.tsx:12"]);
    expect(uses.every((u) => !u.samples.some((s) => s.endsWith(":13") || s.endsWith(":14")))).toBe(true);
  });

  it("reads quoted families in CSS and JS forms", () => {
    const uses = usesFromSourceLines("src/a.css.tsx", [
      { line: 1, text: `font-family: "Poppins", sans-serif` },
      { line: 2, text: `font-family: 'Poppins'` },
      { line: 3, text: `fontFamily: "Poppins"` },
      { line: 4, text: `fontFamily: 'Poppins, sans-serif'` },
    ]);
    const family = uses.filter((u) => u.category === "font-family");
    expect(family).toHaveLength(1);
    expect(family[0]).toMatchObject({ value: "poppins", count: 4 });
  });

  it("gives no font family for CSS-wide keywords", () => {
    const uses = usesFromSourceLines("src/a.tsx", [{ line: 1, text: `font-family: inherit;` }]);
    expect(uses).toEqual([]);
  });

  it("never reads named colours from prose or JSX text", () => {
    expect(coloursIn("<p>The red, tan and gold cat</p>")).toEqual([]);
  });

  it("reads colour functions and rejects ones longer than 120 characters", () => {
    expect(coloursIn("color: rgb(199 80 0)")).toEqual(["#c75000"]);
    expect(coloursIn(`color: rgb(${"1 ".repeat(70)})`)).toEqual([]);
  });

  it("reads all-decimal hex literals in CSS value positions", () => {
    expect(coloursIn("border: 1px solid #333;")).toEqual(["#333333"]);
    expect(coloursIn("box-shadow: 0 0 0 1px #000")).toEqual(["#000000"]);
    expect(coloursIn("linear-gradient(#000, #111)")).toEqual(["#000000", "#111111"]);
  });

  it("drops decimal literals that follow a reference word", () => {
    expect(coloursIn("Note: see issue #123")).toEqual([]);
    expect(coloursIn("fix: closes #4567")).toEqual([]);
    expect(coloursIn("See issue #123 and PR #4567")).toEqual([]);
    expect(coloursIn("# 404")).toEqual([]);
  });

  it("drops letter hex literals after a reference word but keeps them after a property", () => {
    expect(coloursIn("Fixes #abc")).toEqual([]);
    expect(coloursIn("closes #fade")).toEqual([]);
    expect(coloursIn("color: #abc")).toEqual(["#aabbcc"]);
    expect(coloursIn("fill #abc")).toEqual(["#aabbcc"]);
  });

  it("reads hex literals only in value positions", () => {
    expect(coloursIn("color: #123456")).toEqual(["#123456"]);
    expect(coloursIn(`"#123456"`)).toEqual(["#123456"]);
    expect(coloursIn("bg-[#111]")).toEqual(["#111111"]);
    expect(coloursIn("color: #1A1430")).toEqual(["#1a1430"]);
    expect(coloursIn("issue #123")).toEqual([]);
    expect(coloursIn("error # 404")).toEqual([]);
    expect(coloursIn("# abc")).toEqual([]);
    expect(coloursIn(`href="#abc"`)).toEqual([]);
    expect(coloursIn("href=#abc")).toEqual([]);
    expect(coloursIn("<use xlink:href=#fff>")).toEqual([]);
    expect(coloursIn("https://x.test/#abc")).toEqual([]);
    expect(coloursIn("x&#fff")).toEqual([]);
    expect(coloursIn("wordc#fff")).toEqual([]);
  });
});

describe("mergeUses", () => {
  it("adds counts, caps samples at three and orders by category then count", () => {
    const merged = mergeUses([
      [use("space", "padding", "8", 1, ["a"])],
      [use("color", "color", "#000000", 1, ["b"]), use("space", "padding", "8", 2, ["c", "d", "e"])],
      [use("color", "color", "#000000", 5, ["b", "f"]), use("color", "color", "#111111", 9, ["g"])],
    ]);
    expect(merged.map((u) => [u.category, u.value, u.count])).toEqual([
      ["color", "#111111", 9],
      ["color", "#000000", 6],
      ["space", "8", 3],
    ]);
    expect(merged[1].samples).toEqual(["b", "f"]);
    expect(merged[2].samples).toEqual(["a", "c", "d"]);
  });

  it("keeps at most 600 uses, dropping the lowest counts", () => {
    const many: StyleUse[] = Array.from({ length: 650 }, (_, i) =>
      use("other", "width", `v${i}`, i + 1),
    );
    const merged = mergeUses([many]);
    expect(merged).toHaveLength(600);
    expect(merged.some((u) => u.value === "v0")).toBe(false);
    expect(merged.some((u) => u.value === "v649")).toBe(true);
  });
});
