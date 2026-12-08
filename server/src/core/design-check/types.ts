// Design check: does a page, pull request or repository follow a design system?
// The check runs inside this deployment's own Worker. The token rules follow the Agent Design System
// Format (ADSF, https://github.com/ashrocket/agent-design-system, Apache-2.0): tokens with a category
// and a value, findings with a rule id, a severity and a disposition.

export type TokenCategory =
  | "color"
  | "font-family"
  | "font-size"
  | "font-weight"
  | "space"
  | "radius"
  | "shadow"
  | "other";

export interface DesignToken {
  /** Token path or custom property name, for example "color.action.primary" or "--orange". */
  name: string;
  category: TokenCategory;
  /**
   * Normalised value. Colours: "#rrggbb" or "#rrggbbaa", lower case. Lengths: pixels as a plain
   * number string ("16"). Font families: the first family, lower case, no quotes. Font weights: a
   * number string ("700").
   */
  value: string;
  /** The value as the source wrote it. */
  raw: string;
  description?: string;
  /**
   * True for a value the design system's own stylesheet uses but does not name as a token. It
   * counts as a member, but a named token is preferred when the report suggests a replacement.
   */
  observed?: boolean;
}

export type DesignSystemKind = "adsf" | "css" | "tokens-json";

export interface DesignSystemProfile {
  kind: DesignSystemKind;
  /** The URL the caller gave. */
  url: string;
  name: string;
  tokens: DesignToken[];
  /** Plain-language rules from the design system's text. Each is at most 300 characters. */
  rules: string[];
  /** Visible text of the design system page, cut to a fixed length, for the judge. */
  text: string;
  /** What was read, what was skipped and which caps were hit. */
  notes: string[];
}

export type SubjectKind = "page-rendered" | "page-static" | "github-pr" | "github-repo";

export interface StyleUse {
  category: TokenCategory;
  /** CSS property, for example "color", "background-color" or "font-family". */
  property: string;
  /** Normalised value, with the same rules as DesignToken.value. */
  value: string;
  raw: string;
  /** Elements on a rendered page, or declarations in CSS source. */
  count: number;
  /** At most three places: a selector, a tag with a text snippet, or "file:line". */
  samples: string[];
}

export interface SubjectEvidence {
  kind: SubjectKind;
  /** The URL the caller gave. */
  url: string;
  title?: string;
  uses: StyleUse[];
  notes: string[];
}

export type Severity = "info" | "warning" | "error";
/** ADSF dispositions. "coerce" means a near token exists and "replacement" names it. */
export type Disposition = "report" | "coerce" | "reject" | "ignore";

export interface Finding {
  /** "color-token", "font-family-token" and so on for the enforcer; "judge-<slug>" for the judge. */
  rule_id: string;
  /** Property and place, for example "background-color @ .hero". */
  path: string;
  severity: Severity;
  message: string;
  original: string;
  disposition: Disposition;
  /** The nearest token: "<name> (<value>)". */
  replacement?: string;
  rationale: string;
  source: "enforcer" | "judge";
  count?: number;
}

export type Verdict = "pass" | "warn" | "fail";

export interface JudgeStatus {
  ran: boolean;
  model?: string;
  /** Why the judge did not run or why its answer was not used. */
  reason?: string;
}

export interface DesignCheckReport {
  format: "design-check-report";
  version: "1";
  verdict: Verdict;
  /** 0 to 100. The mean, over the checked categories, of the share of style uses (by count) that match a token. */
  score: number;
  summary: string;
  designSystem: { url: string; name: string; kind: DesignSystemKind; tokens: number; rules: number };
  subject: { url: string; kind: SubjectKind; title?: string };
  counts: Record<Severity, number>;
  findings: Finding[];
  judge: JudgeStatus;
  notes: string[];
  durationMs: number;
}

export interface DesignCheckInput {
  /** A design system page, a CSS or JSON token file, or a GitHub repository URL. */
  designSystem: string;
  /** A page URL, a GitHub pull request URL or a GitHub repository URL. */
  subject: string;
}

/** A refusal the caller can show as it is. "status" is the HTTP status for the API. */
export class DesignCheckError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly code: string = "invalid_request",
  ) {
    super(message);
    this.name = "DesignCheckError";
  }
}
