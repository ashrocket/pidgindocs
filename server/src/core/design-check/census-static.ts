// Style uses from CSS source and from the added lines of template files (JSX, HTML and the like),
// written in Rust: server/rust/src/design_check/census.rs and source_lines.rs.

import * as rust from "../wasm";
import type { CssDeclaration } from "./css-parse";
import type { StyleUse } from "./types";

/** A stylesheet to count. */
export interface StyleFile {
  text: string;
  /** Samples are "path:line" when there is a path, and selectors when there is none. */
  path?: string;
  /** The line in the file of each line in `text`, when they differ. */
  lines?: number[];
}

/** The style values that stylesheets declare, one use per normalised value. The files share their custom properties. */
export const usesFromFiles = (files: StyleFile[]): StyleUse[] => rust.usesFromFiles(files);

/** The same count for declarations that are already parsed. */
export const usesFromCss = (
  decls: CssDeclaration[],
  vars: Map<string, string>,
  sample?: (d: CssDeclaration) => string,
): StyleUse[] => rust.usesFromCss(decls, vars, sample && decls.map(sample));

/** Style values in the added lines of a non-CSS source file, as "file:line" samples. */
export const usesFromSourceLines = (file: string, lines: { line: number; text: string }[]): StyleUse[] =>
  rust.usesFromSourceLines(file, lines);

/** Joins lists of uses: same category, property and value become one. Capped at 600. */
export const mergeUses = (lists: StyleUse[][]): StyleUse[] => rust.mergeUses(lists.flat());
