import { describe, expect, it } from "vitest";
import { schemaErrors, withoutNulls } from "../core/mcp-input";

const schema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 2, maxLength: 4, pattern: "^[a-z]+$" },
    count: { type: "integer", minimum: 1, maximum: 3 },
    style: { type: ["string", "null"] },
    tags: { type: "array", minItems: 1, maxItems: 2, items: { type: "string" } },
    block: { oneOf: [
      { type: "object", properties: { type: { type: "string", const: "text" }, text: { type: "string" } }, required: ["type", "text"], additionalProperties: false },
      { type: "object", properties: { type: { type: "string", const: "link" }, url: { type: "string" } }, required: ["type", "url"], additionalProperties: false },
    ] },
  },
  required: ["name"],
  additionalProperties: false,
};

describe("tool argument checks", () => {
  it("accepts arguments that fit", () => {
    expect(schemaErrors(schema, { name: "abc", count: 2, style: null, tags: ["x"], block: { type: "link", url: "u" } })).toEqual([]);
  });

  it.each([
    [{}, "name is required"],
    [{ name: "a" }, "name must have at least 2 characters"],
    [{ name: "abcde" }, "name must have at most 4 characters"],
    [{ name: "ABC" }, "name must match ^[a-z]+$"],
    [{ name: 5 }, "name must be string"],
    [{ name: "abc", count: 1.5 }, "count must be integer"],
    [{ name: "abc", count: 4 }, "count must be at most 3"],
    [{ name: "abc", tags: [] }, "tags must have at least 1 item(s)"],
    [{ name: "abc", tags: [1] }, "tags[0] must be string"],
    [{ name: "abc", other: 1 }, "other is not a known argument"],
    [{ name: "abc", block: { type: "link" } }, "block.url is required"],
    [{ name: "abc", block: { type: "image" } }, "block does not match any allowed form"],
  ])("explains %j", (args, problem) => {
    expect(schemaErrors(schema, args)).toEqual([problem]);
  });

  it("does not take inherited names for arguments", () => {
    expect(schemaErrors(schema, { name: "abc", constructor: 1 })).toEqual(["constructor is not a known argument"]);
  });

  it("drops a null for an argument left out, and keeps one that means something", () => {
    expect(withoutNulls(schema, { name: "abc", count: null, style: null, other: null })).toEqual({ name: "abc", style: null, other: null });
  });
});
