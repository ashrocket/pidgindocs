// Colour parsing and normalisation for the design check, written in Rust:
// server/rust/src/design_check/color.rs.

import * as rust from "../wasm";

export { colorDistance, extractColors } from "../wasm";

/** An sRGB colour: r, g and b are integers 0..255; a is 0..1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parses one CSS colour value. Null when it is not a colour. */
export const parseColor = (raw: string): Rgba | null => rust.parseColor(raw);

/** The normalised form of a colour, or null when it is not a colour or is fully transparent. */
export const normalizeColor = (raw: string): string | null => rust.normalizeColor(raw) ?? null;

/** Formats a colour as "#rrggbb" in lower case. The alpha is ignored. */
export function toHex(c: Rgba): string {
  return "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Formats a colour as "#rrggbb" when it is opaque, otherwise as "#rrggbbaa". */
export function toHexAlpha(c: Rgba): string {
  const base = toHex(c);
  if (c.a >= 0.999) return base;
  return base + Math.round(c.a * 255).toString(16).padStart(2, "0");
}

/** The "#rrggbb" part of a normalised colour. */
export function baseHex(normalized: string): string {
  return normalized.slice(0, 7);
}
