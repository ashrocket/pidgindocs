import { describe, expect, it } from "vitest";
import { parseCss, customProperties, resolveVars } from "../core/design-check/css-parse";
import {
  profileFromCss,
  profileFromJson,
  rulesFromText,
  tokensFromCss,
  tokensFromCustomProperty,
} from "../core/design-check/design-system";

function named(name: string, resolved: string, raw = resolved) {
  return tokensFromCustomProperty(name, resolved, raw);
}

describe("tokensFromCustomProperty", () => {
  it("classifies colours, with alpha", () => {
    expect(named("--orange", "#C75000")).toEqual([
      { name: "--orange", category: "color", value: "#c75000", raw: "#C75000" },
    ]);
    expect(named("--color-shadow-ink", "rgba(0,0,0,0.25)")[0].value).toBe("#00000040");
  });

  it("classifies font families and skips generic stacks", () => {
    expect(named("--font-heading", "'Poppins', sans-serif")).toEqual([
      { name: "--font-heading", category: "font-family", value: "poppins", raw: "'Poppins', sans-serif" },
    ]);
    expect(named("--font-stack", "system-ui, sans-serif")).toEqual([]);
  });

  it("classifies weights and lengths", () => {
    expect(named("--font-weight-bold", "700")[0]).toMatchObject({ category: "font-weight", value: "700" });
    expect(named("--radius-md", "8px")[0]).toMatchObject({ category: "radius", value: "8" });
    expect(named("--space-3", "0.75rem")[0]).toMatchObject({ category: "space", value: "12" });
    expect(named("--text-lg", "18px")[0]).toMatchObject({ category: "font-size", value: "18" });
    expect(named("--font-size-lg", "18px")).toEqual([
      { name: "--font-size-lg", category: "font-size", value: "18", raw: "18px" },
    ]);
    expect(named("--header-height", "64px")[0]).toMatchObject({ category: "other", value: "64" });
  });

  it("splits a font shorthand into size, weight and family tokens", () => {
    const tokens = named(
      "--type-h2-card-title",
      "700 18px/1.25 'Poppins', sans-serif",
      "700 18px/1.25 var(--font-heading)",
    );
    expect(tokens.map((t) => [t.name, t.category, t.value])).toEqual([
      ["--type-h2-card-title#size", "font-size", "18"],
      ["--type-h2-card-title#weight", "font-weight", "700"],
      ["--type-h2-card-title#family", "font-family", "poppins"],
    ]);
    expect(tokens.every((t) => t.raw === "700 18px/1.25 var(--font-heading)")).toBe(true);
  });

  it("ignores easing functions", () => {
    expect(named("--easing", "cubic-bezier(.2,.8,.2,1)")).toEqual([]);
  });

  it("ignores CSS-wide keywords in any case", () => {
    expect(named("--x", "inherit")).toEqual([]);
    expect(named("--color-x", " Unset ")).toEqual([]);
    expect(named("--x", "revert-layer")).toEqual([]);
    expect(named("--font-x", "inherit")).toEqual([]);
  });

  it("reads a length in a font-size name as a font size, even with a leading dot", () => {
    expect(named("--font-size-sm", ".875rem")).toEqual([
      { name: "--font-size-sm", category: "font-size", value: "14", raw: ".875rem" },
    ]);
  });

  it("does not read a function value or a keyword in a font name as a family", () => {
    expect(named("--font-size-fluid", "clamp(1rem, 2vw, 1.5rem)")).toEqual([]);
    expect(named("--font-style", "italic")).toEqual([]);
    expect(named("--font-display", "swap")).toEqual([]);
  });

  it("reads a quoted display family as a family", () => {
    expect(named("--font-display", '"Playfair Display", serif')).toEqual([
      { name: "--font-display", category: "font-family", value: "playfair display", raw: '"Playfair Display", serif' },
    ]);
  });

  it("reads the bold keyword in a weight name as weight 700", () => {
    expect(named("--font-weight-bold", "bold")).toEqual([
      { name: "--font-weight-bold", category: "font-weight", value: "700", raw: "bold" },
    ]);
  });
});

describe("tokensFromCss", () => {
  const sheet = `:root{--navy:#1a1430;--orange:#c75000;--white:#ffffff;--font-body:Mulish,system-ui,sans-serif;--font-heading:Poppins,system-ui,sans-serif}
body{color:var(--navy);background:#fff;font-family:var(--font-body)}
.swatch{background:#ea5f00}
a{color:var(--orange)}`;

  it("names the custom properties and observes only unnamed colours", () => {
    const tokens = tokensFromCss(parseCss(sheet));
    const namedTokens = tokens.filter((t) => !t.observed);
    expect(namedTokens.map((t) => t.name)).toEqual(["--navy", "--orange", "--white", "--font-body", "--font-heading"]);
    const observed = tokens.filter((t) => t.observed);
    expect(observed).toEqual([
      { name: "unnamed #ea5f00", category: "color", value: "#ea5f00", raw: "#ea5f00", observed: true },
    ]);
  });

  it("does not observe CSS-wide keywords as font families", () => {
    expect(tokensFromCss(parseCss(".x{font-family:inherit;color:inherit}"))).toEqual([]);
  });

  it("adds the no-named-tokens note when there are only observed values", () => {
    const profile = profileFromCss({
      cssTexts: [".a{color:#123456} .b{background:#abcdef}"],
      url: "https://ds.example/site.css",
      name: "ds",
      text: "",
    });
    expect(profile.kind).toBe("css");
    expect(profile.tokens.every((t) => t.observed)).toBe(true);
    expect(profile.notes).toEqual([
      "The design system declares no named tokens (CSS custom properties); the values its own pages use were taken as the palette.",
    ]);
  });
});

describe("rulesFromText", () => {
  it("keeps rule sentences, drops short, long and duplicate ones, and caps at 20", () => {
    const long = "Never " + "x".repeat(300) + ".";
    const text = [
      "Never use brand gray as text on white.",
      "Orange is reserved for actions.",
      "Heading.",
      long,
      "never use brand gray as text on white.",
    ].join("\n");
    expect(rulesFromText(text)).toEqual([
      "Never use brand gray as text on white",
      "Orange is reserved for actions",
    ]);
    const many = Array.from({ length: 30 }, (_, i) => `Always keep spacing rule number ${i}.`).join(" ");
    expect(rulesFromText(many)).toHaveLength(20);
  });
});

describe("profileFromJson", () => {
  const adsf = {
    format: "adsf",
    version: "0.1.0",
    name: "Example",
    description: "Design decisions.",
    tokens: { color: { action: { primary: { $type: "color", $value: "#2563eb", $description: "Primary action." } } } },
    rules: [
      {
        id: "background-color-token",
        description: "Backgrounds use color tokens.",
        rationale: "Semantic tokens preserve themeability.",
        selector: "$.components.*.style.background",
        assert: { operator: "token-reference", category: "color" },
        severity: "error",
        decision: [{ when: { operator: "always" }, action: { type: "report" } }],
      },
    ],
  };

  it("reads an ADSF document", () => {
    const profile = profileFromJson(adsf, "https://ds.example/adsf.json");
    expect(profile).not.toBeNull();
    expect(profile!.kind).toBe("adsf");
    expect(profile!.name).toBe("Example");
    expect(profile!.text).toBe("Design decisions.");
    expect(profile!.tokens).toEqual([
      {
        name: "color.action.primary",
        category: "color",
        value: "#2563eb",
        raw: "#2563eb",
        description: "Primary action.",
      },
    ]);
    expect(profile!.rules).toHaveLength(1);
    expect(profile!.rules[0].startsWith("Backgrounds use color tokens.")).toBe(true);
  });

  it("reads a DTCG file with inheritance, aliases, composites and drops unresolved aliases", () => {
    const dtcg = {
      $name: "Acme",
      $description: "Acme tokens.",
      color: {
        $type: "color",
        brand: { $value: "#112233" },
        accent: { $value: "{color.brand}" },
        broken: { $value: "{color.missing}" },
      },
      radius: {
        md: { $type: "dimension", $value: { value: 6, unit: "px" } },
      },
      font: {
        family: { $type: "fontFamily", $value: ["Inter", "sans-serif"] },
        heading: {
          $type: "typography",
          $value: { fontFamily: "{font.family}", fontSize: "20px", fontWeight: 600 },
        },
      },
    };
    const profile = profileFromJson(dtcg, "https://ds.example/tokens.json");
    expect(profile!.kind).toBe("tokens-json");
    expect(profile!.name).toBe("Acme");
    expect(profile!.text).toBe("Acme tokens.");
    expect(profile!.rules).toEqual([]);
    const byName = new Map(profile!.tokens.map((t) => [t.name, t]));
    expect(byName.get("color.brand")).toMatchObject({ category: "color", value: "#112233" });
    expect(byName.get("color.accent")).toMatchObject({ category: "color", value: "#112233" });
    expect(byName.has("color.broken")).toBe(false);
    expect(byName.get("radius.md")).toMatchObject({ category: "radius", value: "6" });
    expect(byName.get("font.family")).toMatchObject({ category: "font-family", value: "inter" });
    expect(byName.get("font.heading.fontFamily")).toMatchObject({ category: "font-family", value: "inter" });
    expect(byName.get("font.heading.fontSize")).toMatchObject({ category: "font-size", value: "20" });
    expect(byName.get("font.heading.fontWeight")).toMatchObject({ category: "font-weight", value: "600" });
  });

  it("reads a DTCG colour object", () => {
    const profile = profileFromJson(
      { brand: { $type: "color", $value: { colorSpace: "srgb", components: [1, 0, 0] } } },
      "https://ds.example/t.json",
    );
    expect(profile!.tokens[0]).toMatchObject({ name: "brand", value: "#ff0000" });
  });

  it("returns null for non-objects and documents without tokens", () => {
    expect(profileFromJson([], "https://ds.example/x")).toBeNull();
    expect(profileFromJson("x", "https://ds.example/x")).toBeNull();
    expect(profileFromJson({}, "https://ds.example/x")).toBeNull();
    expect(profileFromJson({ format: "adsf", name: "Empty", tokens: {} }, "https://ds.example/x")).toBeNull();
  });

  it("caps the token list at 400", () => {
    const group: Record<string, unknown> = { $type: "color" };
    for (let i = 0; i < 500; i++) {
      group[`t${i}`] = { $value: `#${(i + 1).toString(16).padStart(6, "0")}` };
    }
    const profile = profileFromJson({ group }, "https://ds.example/many.json");
    expect(profile!.tokens).toHaveLength(400);
    expect(profile!.tokens[0].name).toBe("group.t0");
    expect(profile!.tokens[399].name).toBe("group.t399");
  });

  it("ends an alias cycle and keeps the other tokens", () => {
    const profile = profileFromJson(
      {
        a: { $type: "color", $value: "{b}" },
        b: { $type: "color", $value: "{a}" },
        self: { $type: "color", $value: "{self}" },
        ok: { $type: "color", $value: "#101010" },
      },
      "https://ds.example/cycle.json",
    );
    expect(profile!.tokens.map((t) => t.name)).toEqual(["ok"]);
  });

  it("keeps a token at depth 12 and drops one at depth 13", () => {
    const nested = (segments: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { $type: "color", $value: "#abcdef" };
      for (let i = 0; i < segments; i++) node = { [`k${i}`]: node };
      return node;
    };
    const kept = profileFromJson(nested(12), "https://ds.example/depth.json");
    expect(kept!.tokens).toHaveLength(1);
    expect(kept!.tokens[0].name.split(".")).toHaveLength(12);
    expect(profileFromJson(nested(13), "https://ds.example/depth.json")).toBeNull();
  });

  it("ignores __proto__ and constructor keys unless they are real token nodes", () => {
    const withoutValue = JSON.parse(
      '{"__proto__": {"x": {"$type": "color", "$value": "#101010"}}, "constructor": {"y": "text"}, "ok": {"$type": "color", "$value": "#303030"}}',
    );
    const profile = profileFromJson(withoutValue, "https://ds.example/proto.json");
    expect(profile!.tokens.map((t) => t.name)).toEqual(["__proto__.x", "ok"]);

    const ownValue = JSON.parse('{"__proto__": {"$type": "color", "$value": "#101010"}}');
    expect(profileFromJson(ownValue, "https://ds.example/proto.json")!.tokens.map((t) => t.name)).toEqual([
      "__proto__",
    ]);

    expect(profileFromJson(JSON.parse('{"constructor": {"y": "text"}}'), "https://ds.example/proto.json")).toBeNull();
  });

  it("refuses JSON that nests very deeply, and still works afterwards", () => {
    const deep = JSON.parse(`{"a":`.repeat(20_000) + "1" + "}".repeat(20_000));
    expect(profileFromJson(deep, "https://ds.example/deep.json")).toBeNull();
    const ok = { a: { $type: "color", $value: "#101010" } };
    expect(profileFromJson(ok, "https://ds.example/ok.json")!.tokens).toHaveLength(1);
  });
});

describe("custom property helpers used by the design system", () => {
  it("resolves the composite font shorthand fixture", () => {
    const decls = parseCss(":root{--font-heading:'Poppins', sans-serif;--type-x:700 18px/1.25 var(--font-heading)}");
    const vars = customProperties(decls);
    expect(resolveVars(vars.get("--type-x")!, vars)).toBe("700 18px/1.25 'Poppins', sans-serif");
  });
});
