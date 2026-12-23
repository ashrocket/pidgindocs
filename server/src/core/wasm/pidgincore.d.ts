/* tslint:disable */
/* eslint-disable */

export function categoryForProperty(property: string): string | undefined;

/**
 * Euclidean distance in sRGB between the base colours of two hex values (0 to 441.67).
 * NaN when a value is not a normalised colour.
 */
export function colorDistance(a: string, b: string): number;

export function customProperties(declarations: any): any;

export function enforce(system: any, subject: any): any;

/**
 * Every colour in a CSS value, in order, normalised. Fully transparent colours are dropped.
 * Anything inside url() is skipped, and named colours count only outside parentheses, so
 * url(red.png) yields nothing.
 */
export function extractColors(value: string): string[];

/**
 * The first family in a font-family list: unquoted, lower case, white space collapsed.
 */
export function firstFontFamily(raw: string): string | undefined;

/**
 * The targets of the @import statements in stylesheet text, as written.
 */
export function importTargets(css: string): string[];

/**
 * True for the CSS generic family keywords and the system UI font aliases.
 */
export function isGenericFontFamily(name: string): boolean;

export function mergeUses(uses: any): any;

export function nearestToken(category: any, value: string, tokens: any): any;

/**
 * The normalised form of a colour, or None when it is not a colour or is fully transparent.
 */
export function normalizeColor(raw: string): string | undefined;

/**
 * A font weight as a number string: "normal" is 400, "bold" is 700, integers 1 to 1000 pass through.
 */
export function normalizeFontWeight(raw: string): string | undefined;

/**
 * The normalised values of one raw value for a category id. An empty list means nothing to compare.
 */
export function normalizeForCategory(category: string, raw: string): string[];

/**
 * A length as a plain pixel number string, rounded to three decimals ("16", "12.5").
 */
export function normalizeLength(raw: string): string | undefined;

export function parseColor(raw: string): any;

export function parseCss(text: string): any;

export function parseFontShorthand(raw: string): any;

/**
 * Pixels for one length ("16px", "1rem", "1em", "0"). None for anything else, including negatives.
 */
export function parseLengthPx(raw: string): number | undefined;

/**
 * Replaces the var() references in each value.
 */
export function resolveVars(values: string[], vars: any): string[];

/**
 * `places` holds the sample text of each declaration, or undefined to use its selector.
 */
export function usesFromCss(declarations: any, vars: any, places?: string[] | null): any;

/**
 * The verdict for a score, the findings and how many categories were checked.
 */
export function verdictFor(score: number, findings: any, checked_categories: number): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly categoryForProperty: (a: number, b: number) => [number, number];
    readonly colorDistance: (a: number, b: number, c: number, d: number) => number;
    readonly customProperties: (a: any) => [number, number, number];
    readonly enforce: (a: any, b: any) => [number, number, number];
    readonly extractColors: (a: number, b: number) => [number, number];
    readonly firstFontFamily: (a: number, b: number) => [number, number];
    readonly importTargets: (a: number, b: number) => [number, number];
    readonly isGenericFontFamily: (a: number, b: number) => number;
    readonly mergeUses: (a: any) => [number, number, number];
    readonly nearestToken: (a: any, b: number, c: number, d: any) => [number, number, number];
    readonly normalizeColor: (a: number, b: number) => [number, number];
    readonly normalizeFontWeight: (a: number, b: number) => [number, number];
    readonly normalizeForCategory: (a: number, b: number, c: number, d: number) => [number, number];
    readonly normalizeLength: (a: number, b: number) => [number, number];
    readonly parseColor: (a: number, b: number) => [number, number, number];
    readonly parseCss: (a: number, b: number) => [number, number, number];
    readonly parseFontShorthand: (a: number, b: number) => [number, number, number];
    readonly parseLengthPx: (a: number, b: number) => [number, number];
    readonly resolveVars: (a: number, b: number, c: any) => [number, number, number, number];
    readonly usesFromCss: (a: any, b: any, c: number, d: number) => [number, number, number];
    readonly verdictFor: (a: number, b: any, c: number) => [number, number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
