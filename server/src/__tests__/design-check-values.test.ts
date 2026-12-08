import { describe, expect, it } from "vitest";
import {
  categoryForProperty,
  firstFontFamily,
  isGenericFontFamily,
  normalizeFontWeight,
  normalizeForCategory,
  normalizeLength,
  parseFontShorthand,
  parseLengthPx,
} from "../core/design-check/values";

describe("parseLengthPx", () => {
  it.each([
    ["16px", 16],
    ["1rem", 16],
    ["1em", 16],
    ["0", 0],
    ["12.5px", 12.5],
    [".5rem", 8],
  ])("parses %s as %s", (input, expected) => {
    expect(parseLengthPx(input)).toBe(expected);
  });

  it.each(["50%", "calc(1px + 2px)", "10vw", "2vh", "auto", "-4px", "1px 2px", "16", "abc"])(
    "rejects %s",
    (input) => {
      expect(parseLengthPx(input)).toBeNull();
    },
  );
});

describe("normalizeLength", () => {
  it("gives the shortest decimal string", () => {
    expect(normalizeLength("16px")).toBe("16");
    expect(normalizeLength("12.5px")).toBe("12.5");
    expect(normalizeLength("1rem")).toBe("16");
    expect(normalizeLength("50%")).toBeNull();
  });
});

describe("font families", () => {
  it("takes the first family, unquoted and lower case", () => {
    expect(firstFontFamily("'Poppins', sans-serif")).toBe("poppins");
    expect(firstFontFamily("\"Open   Sans\", serif")).toBe("open sans");
  });

  it("returns null for an empty value or a var() reference", () => {
    expect(firstFontFamily("")).toBeNull();
    expect(firstFontFamily("var(--font)")).toBeNull();
  });

  it("recognises generic families", () => {
    expect(isGenericFontFamily("sans-serif")).toBe(true);
    expect(isGenericFontFamily("System-UI")).toBe(true);
    expect(isGenericFontFamily("arial")).toBe(false);
  });
});

describe("normalizeFontWeight", () => {
  it.each([
    ["normal", "400"],
    ["bold", "700"],
    ["600", "600"],
    ["1000", "1000"],
  ])("maps %s to %s", (input, expected) => {
    expect(normalizeFontWeight(input)).toBe(expected);
  });

  it.each(["bolder", "lighter", "0", "1001"])("rejects %s", (input) => {
    expect(normalizeFontWeight(input)).toBeNull();
  });
});

describe("parseFontShorthand", () => {
  it("parses weight, size, line height and family", () => {
    expect(parseFontShorthand("700 18px/1.25 'Poppins', sans-serif")).toEqual({
      weight: "700",
      sizePx: "18",
      family: "poppins",
    });
    expect(parseFontShorthand("600 14px/20px Mulish")).toEqual({
      weight: "600",
      sizePx: "14",
      family: "mulish",
    });
  });

  it("skips leading keywords", () => {
    expect(parseFontShorthand("italic 400 1rem Georgia, serif")).toEqual({
      weight: "400",
      sizePx: "16",
      family: "georgia",
    });
  });

  it("accepts a size without weight", () => {
    expect(parseFontShorthand("16px Arial")).toEqual({ sizePx: "16", family: "arial" });
  });

  it("omits the family for a var() reference", () => {
    expect(parseFontShorthand("16px var(--font)")).toEqual({ sizePx: "16" });
  });

  it("returns null when no size is found", () => {
    expect(parseFontShorthand("bold")).toBeNull();
    expect(parseFontShorthand("Georgia")).toBeNull();
  });
});

describe("categoryForProperty", () => {
  it("maps one property of each category", () => {
    expect(categoryForProperty("background-color")).toBe("color");
    expect(categoryForProperty("font-family")).toBe("font-family");
    expect(categoryForProperty("font-size")).toBe("font-size");
    expect(categoryForProperty("font-weight")).toBe("font-weight");
    expect(categoryForProperty("border-top-left-radius")).toBe("radius");
    expect(categoryForProperty("margin-left")).toBe("space");
  });

  it("returns null for font and unrelated properties", () => {
    expect(categoryForProperty("font")).toBeNull();
    expect(categoryForProperty("display")).toBeNull();
  });
});

describe("normalizeForCategory", () => {
  it("splits spacing shorthands into pixel values", () => {
    expect(normalizeForCategory("space", "12px 1rem")).toEqual(["12", "16"]);
  });

  it("drops parts that do not parse", () => {
    expect(normalizeForCategory("radius", "8px / 50%")).toEqual(["8"]);
  });

  it("returns colours for the colour category", () => {
    expect(normalizeForCategory("color", "1px solid red")).toEqual(["#ff0000"]);
  });

  it("returns an empty list for an unsupported category", () => {
    expect(normalizeForCategory("shadow", "0 1px red")).toEqual([]);
  });
});

describe("hostile values", () => {
  const hostile = "1".repeat(100000) + "x";

  it("rejects a very long length quickly", () => {
    const start = performance.now();
    expect(parseLengthPx(hostile)).toBeNull();
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("normalises a very long spacing value quickly to nothing", () => {
    const start = performance.now();
    expect(normalizeForCategory("space", hostile)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("rejects very long font values and weights", () => {
    expect(firstFontFamily("a".repeat(300))).toBeNull();
    expect(parseFontShorthand("16px " + "a".repeat(300))).toBeNull();
    expect(normalizeFontWeight("1".repeat(300))).toBeNull();
  });
});
