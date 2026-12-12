import { describe, expect, it } from "vitest";
import { DESIGN_CHECK_ERRORS, DESIGN_CHECK_ERROR_TEMPLATES } from "../core/web/design-check-errors";

// The design check throws English sentences. The page shows a sentence as a stored label only when it is in
// DESIGN_CHECK_ERRORS (or matches a template). This test reads the check's source so the list cannot drift.
const SOURCES: Record<string, string> = {
  ...import.meta.glob<string>("../core/design-check/*.ts", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob<string>("../core/routes/design-check.ts", { query: "?raw", import: "default", eager: true }),
};
const files = Object.keys(SOURCES);

function constants(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of source.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*(?::\s*string)?\s*=\s*"((?:[^"\\]|\\.)*)"\s*;/g)) found.set(match[1], match[2]);
  return found;
}

/** Every message the source can pass to DesignCheckError, directly or through refuse(). */
function messages(file: string): { where: string; text: string }[] {
  const source = SOURCES[file];
  const named = constants(source);
  const out: { where: string; text: string }[] = [];
  const call = /(?:new\s+DesignCheckError|\brefuse)\(\s*("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|[A-Za-z_]\w*)/g;
  for (const match of source.matchAll(call)) {
    const arg = match[1];
    // refuse(message) and its own DesignCheckError(message) forward the argument of every refuse("...") call.
    if (arg === "message" && /function refuse\(message/.test(source)) continue;
    const where = `${file.replace("../core/", "")}: ${arg}`;
    if (arg.startsWith('"')) out.push({ where, text: JSON.parse(arg) as string });
    else if (arg.startsWith("`")) out.push({ where, text: arg.slice(1, -1).replace(/\$\{[^}]*\}/g, "{{value0}}") });
    else if (named.has(arg)) out.push({ where, text: named.get(arg)! });
    else out.push({ where: `${where} (not a literal or a constant: add it to this test)`, text: "" });
  }
  return out;
}

describe("design check error labels", () => {
  const all = files.flatMap(messages);

  it("finds the refusals in the source", () => {
    expect(all.length).toBeGreaterThan(25);
  });

  it("lists every sentence the check can throw", () => {
    const known = new Set([...DESIGN_CHECK_ERRORS, ...DESIGN_CHECK_ERROR_TEMPLATES]);
    const missing = all.filter(({ text }) => !known.has(text)).map(({ where, text }) => `${where} => ${JSON.stringify(text)}`);
    expect(missing).toEqual([]);
  });

  it("lists no sentence that the check no longer throws", () => {
    const thrown = new Set(all.map(({ text }) => text));
    const stale = [...DESIGN_CHECK_ERRORS, ...DESIGN_CHECK_ERROR_TEMPLATES].filter((text) => !thrown.has(text));
    expect(stale).toEqual([]);
  });
});
