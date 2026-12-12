import { describe, expect, it } from "vitest";
import {
  baseHex,
  colorDistance,
  extractColors,
  normalizeColor,
  parseColor,
  toHex,
  toHexAlpha,
} from "../core/design-check/color";

describe("parseColor", () => {
  it.each([
    ["#abc", "#aabbcc"],
    ["#abcd", "#aabbccdd"],
    ["#1A1430", "#1a1430"],
    ["#1a143080", "#1a143080"],
    ["rgb(26, 20, 48)", "#1a1430"],
    ["rgb(26 20 48 / 50%)", "#1a143080"],
    ["rgba(0,0,0,0.25)", "#00000040"],
    ["rgb(100% 0% 0%)", "#ff0000"],
    ["hsl(0, 100%, 50%)", "#ff0000"],
    ["hsla(120deg 100% 25% / 0.5)", "#00800080"],
    ["color(srgb 1 0 0)", "#ff0000"],
    ["color(srgb 0 0 1 / 0.5)", "#0000ff80"],
    ["oklab(1 0 0)", "#ffffff"],
    ["rebeccapurple", "#663399"],
    ["RED", "#ff0000"],
    ["  Navy  ", "#000080"],
  ])("parses %s as %s", (input, expected) => {
    expect(normalizeColor(input)).toBe(expected);
  });

  it("parses oklch(0.628 0.2577 29.23) close to red", () => {
    const c = parseColor("oklch(0.628 0.2577 29.23)");
    expect(c).not.toBeNull();
    expect(Math.abs(c!.r - 255)).toBeLessThanOrEqual(2);
    expect(Math.abs(c!.g - 0)).toBeLessThanOrEqual(2);
    expect(Math.abs(c!.b - 0)).toBeLessThanOrEqual(2);
  });

  it.each([
    "currentColor",
    "inherit",
    "var(--x)",
    "linear-gradient(red, blue)",
    "url(a.png)",
    "rgb(1,2)",
    "#12",
    "notacolour",
    "",
  ])("returns null for %s", (input) => {
    expect(parseColor(input)).toBeNull();
  });

  it("returns null for transparent once normalised", () => {
    expect(normalizeColor("transparent")).toBeNull();
    expect(normalizeColor("rgba(0,0,0,0)")).toBeNull();
  });
});

describe("hex formatting", () => {
  it("formats opaque and translucent colours", () => {
    expect(toHex({ r: 255, g: 0, b: 0, a: 0.5 })).toBe("#ff0000");
    expect(toHexAlpha({ r: 255, g: 0, b: 0, a: 1 })).toBe("#ff0000");
    expect(toHexAlpha({ r: 255, g: 0, b: 0, a: 0.5 })).toBe("#ff000080");
  });

  it("takes the base hex from a normalised colour", () => {
    expect(baseHex("#1a143080")).toBe("#1a1430");
  });

  it("measures distance between base colours", () => {
    expect(colorDistance("#000000", "#ffffff")).toBeCloseTo(441.67, 2);
    expect(colorDistance("#1a1430", "#1a143080")).toBe(0);
  });
});

describe("extractColors", () => {
  it("returns every colour in order, normalised", () => {
    expect(extractColors("0 1px 2px rgba(0,0,0,.25), inset 0 0 0 1px #C75000")).toEqual([
      "#00000040",
      "#c75000",
    ]);
  });

  it("counts a named colour outside parentheses", () => {
    expect(extractColors("1px solid red")).toEqual(["#ff0000"]);
  });

  it("ignores a name inside url()", () => {
    expect(extractColors("url(red.png)")).toEqual([]);
  });

  it("reads hex literals inside a gradient", () => {
    expect(extractColors("linear-gradient(90deg, #fff 0%, #ea5f00 100%)")).toEqual([
      "#ffffff",
      "#ea5f00",
    ]);
  });

  it("skips everything inside url()", () => {
    expect(extractColors("fill: url(#fade)")).toEqual([]);
    expect(extractColors("url(#abc)")).toEqual([]);
  });

  it("accepts a newline inside the parentheses", () => {
    expect(parseColor("rgb(\n1,2,3)")).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(extractColors("rgb(\n1,2,3)")).toEqual(["#010203"]);
  });
});

describe("hostile input", () => {
  const fast = (run: () => unknown) => {
    const start = performance.now();
    const result = run();
    expect(performance.now() - start).toBeLessThan(200);
    return result;
  };

  it("rejects a long colour quickly", () => {
    expect(fast(() => parseColor("rgb(" + "1".repeat(100000) + "x,0,0)"))).toBeNull();
    expect(fast(() => parseColor("(".repeat(100000)))).toBeNull();
    expect(fast(() => parseColor("rgb(".repeat(20000) + ")".repeat(20000)))).toBeNull();
    expect(fast(() => parseColor("a".repeat(100000) + "("))).toBeNull();
  });

  it("extracts nothing from long unclosed or malformed input quickly", () => {
    expect(fast(() => extractColors("rgb(" + "1".repeat(100000) + "x,0,0)"))).toEqual([]);
    expect(fast(() => extractColors("(".repeat(100000)))).toEqual([]);
    expect(fast(() => extractColors("rgb(".repeat(20000) + ")".repeat(20000)))).toEqual([]);
    expect(fast(() => extractColors("a".repeat(100000) + "("))).toEqual([]);
  });

  it.each(["hsl(1e999 50% 50%)", "oklch(1e999 0 0)", "oklch(0.5 1e308 0)"])(
    "returns null for the non-finite colour %s",
    (input) => {
      expect(fast(() => parseColor(input))).toBeNull();
      expect(fast(() => normalizeColor(input))).toBeNull();
    },
  );
});
