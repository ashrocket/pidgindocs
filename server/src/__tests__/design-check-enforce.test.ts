import { describe, expect, it } from "vitest";
import { enforce, nearestToken, verdictFor } from "../core/design-check/enforce";
import type {
  DesignSystemProfile,
  DesignToken,
  Finding,
  StyleUse,
  SubjectEvidence,
  TokenCategory,
} from "../core/design-check/types";

const tokens: DesignToken[] = [
  { name: "--navy", category: "color", value: "#1a1430", raw: "#1a1430" },
  { name: "--orange", category: "color", value: "#c75000", raw: "#c75000" },
  { name: "--white", category: "color", value: "#ffffff", raw: "#ffffff" },
  {
    name: "--observed-grey",
    category: "color",
    value: "#edeae8",
    raw: "#edeae8",
    observed: true,
  },
  { name: "poppins", category: "font-family", value: "poppins", raw: "Poppins" },
  { name: "mulish", category: "font-family", value: "mulish", raw: "Mulish" },
  { name: "--radius-md", category: "radius", value: "8", raw: "8px" },
];

const system: DesignSystemProfile = {
  kind: "tokens-json",
  url: "https://ds.test/tokens.json",
  name: "Test system",
  tokens,
  rules: [],
  text: "",
  notes: [],
};

function use(
  category: TokenCategory,
  property: string,
  value: string,
  count: number,
  sample = ".card",
): StyleUse {
  return { category, property, value, raw: value, count, samples: [sample] };
}

function subject(uses: StyleUse[]): SubjectEvidence {
  return { kind: "page-static", url: "https://page.test/", uses, notes: [] };
}

function finding(severity: Finding["severity"]): Finding {
  return {
    rule_id: "color-token",
    path: "color @ .x",
    severity,
    message: "",
    original: "#c85100",
    disposition: "report",
    rationale: "",
    source: "enforcer",
    count: 1,
  };
}

describe("enforce", () => {
  it("passes a subject that uses only token values", () => {
    const result = enforce(
      system,
      subject([
        use("color", "color", "#1a1430", 60),
        use("color", "background-color", "#c75000", 30),
        use("font-family", "font-family", "poppins", 4),
        use("radius", "border-radius", "8", 2),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(verdictFor(result.score, result.findings, Object.keys(result.checked).length)).toBe(
      "pass",
    );
  });

  it("matches a token colour at any alpha", () => {
    const result = enforce(system, subject([use("color", "color", "#1a143080", 3)]));
    expect(result.findings).toEqual([]);
    expect(result.checked.color).toEqual({ total: 3, matched: 3 });
  });

  it("treats an observed token value as a member", () => {
    const result = enforce(system, subject([use("color", "color", "#edeae8", 4)]));
    expect(result.findings).toEqual([]);
  });

  it("suggests a named token, not an observed one, for a near miss", () => {
    const result = enforce(
      system,
      subject([use("color", "color", "#1a1430", 95), use("color", "color", "#f5f0ea", 5)]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].disposition).toBe("coerce");
    expect(result.findings[0].replacement).toBe("--white (#ffffff)");
  });

  it("makes an error of a colour used on half the colour uses, with a coerce to --orange", () => {
    const result = enforce(
      system,
      subject([use("color", "color", "#1a1430", 50), use("color", "color", "#c85100", 50)]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe("error");
    expect(result.findings[0].disposition).toBe("coerce");
    expect(result.findings[0].replacement).toBe("--orange (#c75000)");
    expect(result.score).toBe(50);
    expect(verdictFor(result.score, result.findings, 1)).toBe("fail");
  });

  it("reports a colour used on 1% of uses as a warning with no replacement", () => {
    const result = enforce(
      system,
      subject([use("color", "color", "#1a1430", 99), use("color", "color", "#00ff00", 1)]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe("warning");
    expect(result.findings[0].disposition).toBe("report");
    expect(result.findings[0].replacement).toBeUndefined();
  });

  it("reports an unknown font family", () => {
    const result = enforce(
      system,
      subject([use("font-family", "font-family", "poppins", 3), use("font-family", "font-family", "arial", 1)]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].rule_id).toBe("font-family-token");
    expect(result.findings[0].disposition).toBe("report");
  });

  it("warns about a generic fallback family with its own message", () => {
    const result = enforce(
      system,
      subject([use("font-family", "font-family", "sans-serif", 1)]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe("warning");
    expect(result.findings[0].message).toBe(
      "font-family falls back to the generic family sans-serif; the design system's fonts did not load or were not set.",
    );
  });

  it("ignores a radius of 0", () => {
    const result = enforce(
      system,
      subject([use("radius", "border-radius", "0", 5), use("radius", "border-radius", "8", 5)]),
    );
    expect(result.findings).toEqual([]);
    expect(result.checked.radius).toEqual({ total: 5, matched: 5 });
  });

  it("coerces a radius of 9 to the 8 token", () => {
    const result = enforce(system, subject([use("radius", "border-radius", "9", 1)]));
    expect(result.findings[0].disposition).toBe("coerce");
    expect(result.findings[0].replacement).toBe("--radius-md (8px)");
  });

  it("reports a radius of 40 with no replacement", () => {
    const result = enforce(system, subject([use("radius", "border-radius", "40", 1)]));
    expect(result.findings[0].disposition).toBe("report");
    expect(result.findings[0].replacement).toBeUndefined();
  });

  it("notes a category the system has no tokens for, and does not check it", () => {
    const result = enforce(system, subject([use("font-size", "font-size", "16", 4)]));
    expect(result.findings).toEqual([]);
    expect(result.notes).toContain(
      "The design system has no font size tokens, so font size was not checked.",
    );
    expect(result.checked["font-size"]).toBeUndefined();
  });

  it("sorts errors first, then by count, and caps the list at 60", () => {
    const many: StyleUse[] = [use("color", "color", "#1a1430", 1000), use("color", "color", "#c85100", 80)];
    for (let i = 0; i < 70; i++) {
      many.push(use("color", "color", `#${(0x100000 + i).toString(16)}`, 1));
    }
    const sorted = enforce(system, subject(many.slice(0, 2)));
    expect(sorted.findings[0].original).toBe("#c85100");

    const capped = enforce(system, subject(many));
    expect(capped.findings).toHaveLength(60);
    expect(capped.notes).toContain("11 more findings were left out.");
    expect(capped.findings[0].original).toBe("#c85100");
  });

  it("orders warnings by count before rule and original text", () => {
    const result = enforce(
      system,
      subject([
        use("color", "color", "#1a1430", 100),
        use("color", "color", "#00ff00", 2),
        use("color", "color", "#100000", 1),
      ]),
    );
    expect(result.findings.map((f) => f.original)).toEqual(["#00ff00", "#100000"]);
  });
});

describe("verdictFor", () => {
  it("passes a high score with no errors", () => {
    expect(verdictFor(95, [], 2)).toBe("pass");
  });

  it("warns on a high score with an error", () => {
    expect(verdictFor(95, [finding("error")], 2)).toBe("warn");
  });

  it("fails a low score", () => {
    expect(verdictFor(59, [], 2)).toBe("fail");
  });

  it("warns when nothing was checked", () => {
    expect(verdictFor(0, [], 0)).toBe("warn");
  });
});

describe("nearestToken", () => {
  it("picks the lexically first name on a tie", () => {
    const candidates: DesignToken[] = [
      { name: "--b", category: "radius", value: "8", raw: "8px" },
      { name: "--a", category: "radius", value: "12", raw: "12px" },
    ];
    expect(nearestToken("radius", "10", candidates)?.token.name).toBe("--a");
  });

  it("returns null for a font family", () => {
    expect(nearestToken("font-family", "arial", tokens)).toBeNull();
  });

  it("skips a token whose value is malformed", () => {
    const candidates: DesignToken[] = [
      { name: "a-bad", category: "color", value: "#abc", raw: "#abc" },
      { name: "z-good", category: "color", value: "#ff0001", raw: "#ff0001" },
    ];
    expect(nearestToken("color", "#ff0000", candidates)?.token.name).toBe("z-good");
  });

  it("falls back to observed tokens when no named token exists", () => {
    const observedOnly: DesignToken[] = [
      { name: "--obs", category: "color", value: "#edeae8", raw: "#edeae8", observed: true },
    ];
    expect(nearestToken("color", "#edeae9", observedOnly)?.token.name).toBe("--obs");
  });
});

describe("enforce edge cases", () => {
  it("ignores a use whose count is Infinity or NaN", () => {
    const result = enforce(
      system,
      subject([
        use("color", "color", "#1a1430", 10),
        use("color", "color", "#c85100", Infinity),
        use("color", "color", "#00ff00", NaN),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.checked.color).toEqual({ total: 10, matched: 10 });
    expect(result.score).toBe(100);
  });

  it("makes exactly 5 of 100 an error", () => {
    const result = enforce(
      system,
      subject([use("color", "color", "#1a1430", 95), use("color", "color", "#00ff00", 5)]),
    );
    expect(result.findings[0].severity).toBe("error");
  });

  it("makes 4 of 100 a warning", () => {
    const result = enforce(
      system,
      subject([use("color", "color", "#1a1430", 96), use("color", "color", "#00ff00", 4)]),
    );
    expect(result.findings[0].severity).toBe("warning");
  });

  it("gives the exact cap note", () => {
    const many: StyleUse[] = [];
    for (let i = 0; i < 70; i++) {
      many.push(use("color", "color", `#${(0x100000 + i).toString(16)}`, 1));
    }
    const result = enforce(system, subject(many));
    expect(result.notes).toEqual(["10 more findings were left out."]);
  });

  it("gives the exact nothing-compared note for an empty subject", () => {
    const result = enforce(system, subject([]));
    expect(result.score).toBe(0);
    expect(result.notes).toEqual([
      "Nothing could be compared: the design system and the subject share no kind of style value.",
    ]);
  });
});

describe("verdictFor boundaries", () => {
  it("warns at exactly 60 and fails at 59", () => {
    expect(verdictFor(60, [], 2)).toBe("warn");
    expect(verdictFor(59, [], 2)).toBe("fail");
  });

  it("passes at exactly 90 with no errors and warns at 89", () => {
    expect(verdictFor(90, [], 2)).toBe("pass");
    expect(verdictFor(89, [], 2)).toBe("warn");
  });
});
