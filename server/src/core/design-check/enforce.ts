// The deterministic enforcer. ADSF token membership: a style value passes only when it equals a
// design system token of the same category. There is no tolerance; a near miss is reported, and
// coerced to its nearest token when one is close enough.

import { baseHex, colorDistance } from "./color";
import { isGenericFontFamily } from "./values";
import type {
  DesignSystemProfile,
  DesignToken,
  Finding,
  Severity,
  StyleUse,
  SubjectEvidence,
  TokenCategory,
  Verdict,
} from "./types";

/** What the enforcer found, with the score (0..100) and the categories it compared. */
export interface EnforceResult {
  findings: Finding[];
  /** Integer 0..100: the mean share of matched uses across the checked categories. */
  score: number;
  checked: Partial<Record<TokenCategory, { total: number; matched: number }>>;
  notes: string[];
}

const CATEGORY_ORDER: TokenCategory[] = [
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "radius",
  "space",
];

const LABELS: Record<TokenCategory, string> = {
  color: "colour",
  "font-family": "font family",
  "font-size": "font size",
  "font-weight": "font weight",
  radius: "corner radius",
  space: "spacing",
  shadow: "shadow",
  other: "other",
};

/** The largest distance at which a near token is offered as a replacement. */
const NEAR_LIMIT: Partial<Record<TokenCategory, number>> = {
  color: 32,
  "font-size": 2,
  radius: 2,
  space: 2,
  "font-weight": 100,
};

/** Categories where a bare "0" is not a style decision and is ignored. */
const ZERO_IGNORED = new Set<TokenCategory>(["font-size", "font-weight", "radius", "space"]);
const NUMERIC = new Set<TokenCategory>(["font-size", "font-weight", "radius", "space"]);
const MAX_FINDINGS = 60;
/** A use at or above this share of its category is an error rather than a warning. */
const ERROR_SHARE = 0.05;
const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * The token of a category nearest to a value, with its distance. Observed tokens are used only
 * when no named token exists. A tie goes to the name that sorts first.
 */
export function nearestToken(
  category: TokenCategory,
  value: string,
  tokens: DesignToken[],
): { token: DesignToken; distance: number } | null {
  const sameCategory = tokens.filter((t) => t.category === category);
  const visible = sameCategory.filter((t) => t.observed !== true);
  const candidates = visible.length > 0 ? visible : sameCategory;
  let best: { token: DesignToken; distance: number } | null = null;
  for (const token of candidates) {
    const distance = distanceFor(category, value, token.value);
    if (distance === null || !Number.isFinite(distance)) continue;
    const better =
      best === null ||
      distance < best.distance ||
      (distance === best.distance && token.name < best.token.name);
    if (better) best = { token, distance };
  }
  return best;
}

/** Checks a subject's style uses against the design system's tokens. */
export function enforce(system: DesignSystemProfile, subject: SubjectEvidence): EnforceResult {
  const findings: Finding[] = [];
  const notes: string[] = [];
  const checked: EnforceResult["checked"] = {};
  const shares: number[] = [];
  for (const category of CATEGORY_ORDER) {
    const uses = usesFor(subject, category);
    if (uses.length === 0) continue;
    const tokens = system.tokens.filter((t) => t.category === category);
    const label = LABELS[category];
    if (tokens.length === 0) {
      notes.push(`The design system has no ${label} tokens, so ${label} was not checked.`);
      continue;
    }
    const check = checkCategory(category, uses, tokens, label);
    if (!Number.isFinite(check.total) || check.total <= 0) continue;
    checked[category] = { total: check.total, matched: check.matched };
    shares.push(check.matched / check.total);
    findings.push(...check.findings);
  }
  const sorted = [...findings].sort(compareFindings);
  if (sorted.length > MAX_FINDINGS) {
    notes.push(`${sorted.length - MAX_FINDINGS} more findings were left out.`);
  }
  if (shares.length === 0) {
    notes.push(
      "Nothing could be compared: the design system and the subject share no kind of style value.",
    );
  }
  const mean = shares.length === 0 ? 0 : shares.reduce((a, b) => a + b, 0) / shares.length;
  return {
    findings: sorted.slice(0, MAX_FINDINGS),
    score: Number.isFinite(mean) ? Math.min(100, Math.max(0, Math.round(mean * 100))) : 0,
    checked,
    notes,
  };
}

/** The verdict for a score, the findings and how many categories were checked. */
export function verdictFor(score: number, findings: Finding[], checkedCategories: number): Verdict {
  if (checkedCategories === 0) return "warn";
  if (score < 60) return "fail";
  if (score >= 90 && !findings.some((f) => f.severity === "error")) return "pass";
  return "warn";
}

interface CategoryCheck {
  total: number;
  matched: number;
  findings: Finding[];
}

/** The uses of a category that the subject has and that can be compared. */
function usesFor(subject: SubjectEvidence, category: TokenCategory): StyleUse[] {
  return subject.uses.filter(
    (u) =>
      u.category === category &&
      Number.isFinite(u.count) &&
      u.count > 0 &&
      !(ZERO_IGNORED.has(category) && u.value === "0"),
  );
}

function checkCategory(
  category: TokenCategory,
  uses: StyleUse[],
  tokens: DesignToken[],
  label: string,
): CategoryCheck {
  const total = uses.reduce((sum, u) => sum + u.count, 0);
  let matched = 0;
  const findings: Finding[] = [];
  for (const use of uses) {
    if (isMember(category, use, tokens)) {
      matched += use.count;
    } else {
      findings.push(findingFor(category, use, total, label, tokens));
    }
  }
  return { total, matched, findings };
}

/** A colour matches on its base hex, at any alpha; other values must be equal. */
function isMember(category: TokenCategory, use: StyleUse, tokens: DesignToken[]): boolean {
  return tokens.some((t) =>
    category === "color"
      ? baseHex(use.value) === baseHex(t.value)
      : use.value === t.value,
  );
}

function findingFor(
  category: TokenCategory,
  use: StyleUse,
  total: number,
  label: string,
  tokens: DesignToken[],
): Finding {
  const base: Omit<Finding, "message" | "disposition" | "replacement"> = {
    rule_id: `${category}-token`,
    path: `${use.property} @ ${use.samples[0] ?? "unknown place"}`,
    severity: use.count / total >= ERROR_SHARE ? "error" : "warning",
    original: use.raw,
    count: use.count,
    source: "enforcer",
    rationale: `Every ${label} must be a design system token (ADSF token membership).`,
  };
  if (category === "font-family" && isGenericFontFamily(use.value)) {
    return {
      ...base,
      severity: "warning",
      disposition: "report",
      message: `${use.property} falls back to the generic family ${use.value}; the design system's fonts did not load or were not set.`,
    };
  }
  const near = nearestToken(category, use.value, tokens);
  if (near && near.distance <= (NEAR_LIMIT[category] ?? 0)) {
    const replacement = `${near.token.name} (${near.token.raw})`;
    return {
      ...base,
      disposition: "coerce",
      replacement,
      message: `${use.property} uses ${use.value}, which is not in the design system. The nearest token is ${replacement}.`,
    };
  }
  return {
    ...base,
    disposition: "report",
    message: `${use.property} uses ${use.value}, which is not in the design system.`,
  };
}

/** The distance between two values of a category, or null when the category has no distance. */
function distanceFor(category: TokenCategory, a: string, b: string): number | null {
  if (category === "color") return colorDistance(baseHex(a), baseHex(b));
  if (!NUMERIC.has(category)) return null;
  const d = Math.abs(parseFloat(a) - parseFloat(b));
  return Number.isNaN(d) ? null : d;
}

/** Errors first, then the largest count, then rule and original text. */
function compareFindings(a: Finding, b: Finding): number {
  const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (severity !== 0) return severity;
  const count = (b.count ?? 0) - (a.count ?? 0);
  if (count !== 0) return count;
  return compareText(a.rule_id, b.rule_id) || compareText(a.original, b.original);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
