/* tslint:disable */
/* eslint-disable */
/**
 * The `ReadableStreamType` enum.
 *
 * *This API requires the following crate features to be activated: `ReadableStreamType`*
 */

export type ReadableStreamType = "bytes";

export class ContainerStartupOptions {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get enableInternet(): boolean | undefined;
    set enableInternet(value: boolean | null | undefined);
    entrypoint: string[];
    env: Map<any, any>;
}

declare class IntoUnderlyingByteSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableByteStreamController): Promise<any>;
    start(controller: ReadableByteStreamController): void;
    readonly autoAllocateChunkSize: number;
    readonly type: ReadableStreamType;
}
export type { IntoUnderlyingByteSource };

declare class IntoUnderlyingSink {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    abort(reason: any): Promise<any>;
    close(): Promise<any>;
    write(chunk: any): Promise<any>;
}
export type { IntoUnderlyingSink };

declare class IntoUnderlyingSource {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cancel(): void;
    pull(controller: ReadableStreamDefaultController): Promise<any>;
}
export type { IntoUnderlyingSource };

/**
 * Configuration options for Cloudflare's minification features:
 * <https://www.cloudflare.com/website-optimization/>
 */
export class MinifyConfig {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    css: boolean;
    html: boolean;
    js: boolean;
}

export class R2Range {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get length(): number | undefined;
    set length(value: number | null | undefined);
    get offset(): number | undefined;
    set offset(value: number | null | undefined);
    get suffix(): number | undefined;
    set suffix(value: number | null | undefined);
}

declare function __wbg_reset_state(): void;

export function __worker_init_state(): any;

export function a2uiReplyText(message: any): string;

export function attributes(attrs: string): any;

export function categoryForProperty(property: string): string | undefined;

export function checkA2uiDataModel(data_model: any): void;

export function checkA2uiSurface(messages: any, at: string): any;

/**
 * Euclidean distance in sRGB between the base colours of two hex values (0 to 441.67).
 * NaN when a value is not a normalised colour.
 */
export function colorDistance(a: string, b: string): number;

export function customProperties(declarations: any): any;

export function defaultViewerPreferences(): any;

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
 * Names of the preferences that artifact frames may read.
 */
export function framePreferenceNames(): string[];

export function getViewerPreferences(db: any, user_id: string): Promise<any>;

export function htmlTags(html: string): any;

/**
 * The https URLs of @import statements in stylesheet text, resolved against `base_url`.
 * Returns at most `limit` distinct URLs.
 */
export function importUrls(css: string, base_url: string, limit: number): string[];

/**
 * True for the CSS generic family keywords and the system UI font aliases.
 */
export function isGenericFontFamily(name: string): boolean;

export function linksInHtml(html: string): any;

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

export function prepareA2uiAction(action: any, surface_id: string, events: any): any;

export function profileFromCss(source: any): any;

export function profileFromJson(json: any, url: string): any;

/**
 * Replaces the var() references in one value.
 */
export function resolveVars(value: string, vars: any): string;

/**
 * Plain-language rule sentences from a design system's text.
 */
export function rulesFromText(text: string): string[];

/**
 * Stores each preference in the patch and returns the viewer's preferences afterwards.
 */
export function setViewerPreferences(db: any, user_id: string, patch: any): Promise<any>;

export function stylesFromHtml(html: string, base_url: string): any;

export function tokensFromCss(declarations: any): any;

export function tokensFromCustomProperty(name: string, value: string, raw: string): any;

/**
 * `places` holds the sample text of each declaration, or undefined to use its selector.
 */
export function usesFromCss(declarations: any, vars: any, places?: string[] | null): any;

/**
 * Reads stylesheets that share their custom properties, and counts the values they declare.
 */
export function usesFromFiles(files: any): any;

export function usesFromSourceLines(file: string, lines: any): any;

export function validateViewerPreferencePatch(input: any): any;

/**
 * The verdict for a score, the findings and how many categories were checked.
 */
export function verdictFor(score: number, findings: any, checked_categories: number): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_containerstartupoptions_free: (a: number, b: number) => void;
    readonly __wbg_get_containerstartupoptions_enableInternet: (a: number) => number;
    readonly __wbg_get_containerstartupoptions_entrypoint: (a: number) => [number, number];
    readonly __wbg_get_containerstartupoptions_env: (a: number) => any;
    readonly __wbg_get_minifyconfig_css: (a: number) => number;
    readonly __wbg_get_minifyconfig_html: (a: number) => number;
    readonly __wbg_get_minifyconfig_js: (a: number) => number;
    readonly __wbg_get_r2range_length: (a: number) => [number, number];
    readonly __wbg_get_r2range_offset: (a: number) => [number, number];
    readonly __wbg_get_r2range_suffix: (a: number) => [number, number];
    readonly __wbg_intounderlyingbytesource_free: (a: number, b: number) => void;
    readonly __wbg_intounderlyingsink_free: (a: number, b: number) => void;
    readonly __wbg_intounderlyingsource_free: (a: number, b: number) => void;
    readonly __wbg_minifyconfig_free: (a: number, b: number) => void;
    readonly __wbg_r2range_free: (a: number, b: number) => void;
    readonly __wbg_set_containerstartupoptions_enableInternet: (a: number, b: number) => void;
    readonly __wbg_set_containerstartupoptions_entrypoint: (a: number, b: number, c: number) => void;
    readonly __wbg_set_containerstartupoptions_env: (a: number, b: any) => void;
    readonly __wbg_set_minifyconfig_css: (a: number, b: number) => void;
    readonly __wbg_set_minifyconfig_html: (a: number, b: number) => void;
    readonly __wbg_set_minifyconfig_js: (a: number, b: number) => void;
    readonly __wbg_set_r2range_length: (a: number, b: number, c: number) => void;
    readonly __wbg_set_r2range_offset: (a: number, b: number, c: number) => void;
    readonly __wbg_set_r2range_suffix: (a: number, b: number, c: number) => void;
    readonly __worker_init_state: () => any;
    readonly a2uiReplyText: (a: any) => [number, number];
    readonly attributes: (a: number, b: number) => [number, number, number];
    readonly categoryForProperty: (a: number, b: number) => [number, number];
    readonly checkA2uiDataModel: (a: any) => [number, number];
    readonly checkA2uiSurface: (a: any, b: number, c: number) => [number, number, number];
    readonly colorDistance: (a: number, b: number, c: number, d: number) => number;
    readonly customProperties: (a: any) => [number, number, number];
    readonly defaultViewerPreferences: () => [number, number, number];
    readonly enforce: (a: any, b: any) => [number, number, number];
    readonly extractColors: (a: number, b: number) => [number, number];
    readonly firstFontFamily: (a: number, b: number) => [number, number];
    readonly framePreferenceNames: () => [number, number];
    readonly getViewerPreferences: (a: any, b: number, c: number) => any;
    readonly htmlTags: (a: number, b: number) => [number, number, number];
    readonly importUrls: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly init: () => void;
    readonly intounderlyingbytesource_autoAllocateChunkSize: (a: number) => number;
    readonly intounderlyingbytesource_cancel: (a: number) => void;
    readonly intounderlyingbytesource_pull: (a: number, b: any) => any;
    readonly intounderlyingbytesource_start: (a: number, b: any) => void;
    readonly intounderlyingbytesource_type: (a: number) => number;
    readonly intounderlyingsink_abort: (a: number, b: any) => any;
    readonly intounderlyingsink_close: (a: number) => any;
    readonly intounderlyingsink_write: (a: number, b: any) => any;
    readonly intounderlyingsource_cancel: (a: number) => void;
    readonly intounderlyingsource_pull: (a: number, b: any) => any;
    readonly isGenericFontFamily: (a: number, b: number) => number;
    readonly linksInHtml: (a: number, b: number) => [number, number, number];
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
    readonly prepareA2uiAction: (a: any, b: number, c: number, d: any) => [number, number, number];
    readonly profileFromCss: (a: any) => [number, number, number];
    readonly profileFromJson: (a: any, b: number, c: number) => [number, number, number];
    readonly resolveVars: (a: number, b: number, c: any) => [number, number, number, number];
    readonly rulesFromText: (a: number, b: number) => [number, number];
    readonly setViewerPreferences: (a: any, b: number, c: number, d: any) => any;
    readonly stylesFromHtml: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly tokensFromCss: (a: any) => [number, number, number];
    readonly tokensFromCustomProperty: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly usesFromCss: (a: any, b: any, c: number, d: number) => [number, number, number];
    readonly usesFromFiles: (a: any) => [number, number, number];
    readonly usesFromSourceLines: (a: number, b: number, c: any) => [number, number, number];
    readonly validateViewerPreferencePatch: (a: any) => [number, number, number];
    readonly verdictFor: (a: number, b: any, c: number) => [number, number, number, number];
    readonly wasm_bindgen_5d7742697f8c3370___convert__closures_____invoke___js_sys_3e285aaee51f0cc___Function_fn_wasm_bindgen_5d7742697f8c3370___JsValue_____wasm_bindgen_5d7742697f8c3370___sys__Undefined___js_sys_3e285aaee51f0cc___Function_fn_wasm_bindgen_5d7742697f8c3370___JsValue_____wasm_bindgen_5d7742697f8c3370___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_5d7742697f8c3370___convert__closures_____invoke___wasm_bindgen_5d7742697f8c3370___JsValue__core_7d5f0a2ba6a62c33___result__Result_____wasm_bindgen_5d7742697f8c3370___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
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
