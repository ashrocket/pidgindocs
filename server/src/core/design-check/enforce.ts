// The design check's deterministic enforcer, written in Rust:
// server/rust/src/design_check/enforce.rs.

import * as rust from "../wasm";
import type { DesignSystemProfile, DesignToken, Finding, SubjectEvidence, TokenCategory, Verdict } from "./types";

/** What the enforcer found, with the score (0..100) and the categories it compared. */
export interface EnforceResult {
  findings: Finding[];
  /** Integer 0..100: the mean share of matched uses across the checked categories. */
  score: number;
  checked: Partial<Record<TokenCategory, { total: number; matched: number }>>;
  notes: string[];
}

/** Checks a subject's style uses against the design system's tokens. */
export const enforce = (system: DesignSystemProfile, subject: SubjectEvidence): EnforceResult =>
  rust.enforce(system, subject);

/** The token of a category nearest to a value, with its distance. Named tokens win over observed ones. */
export const nearestToken = (
  category: TokenCategory,
  value: string,
  tokens: DesignToken[],
): { token: DesignToken; distance: number } | null => rust.nearestToken(category, value, tokens);

/** The verdict for a score, the findings and how many categories were checked. */
export const verdictFor = (score: number, findings: Finding[], checkedCategories: number): Verdict =>
  rust.verdictFor(score, findings, checkedCategories) as Verdict;
