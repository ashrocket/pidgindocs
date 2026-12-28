// Checks tool arguments against the tool's own inputSchema, for every tool in one place. It knows the
// JSON Schema keywords that our tools use; mcp-input.test.ts fails when a tool uses another one.

type Schema = Record<string, unknown>;

/** Keywords that this file enforces, and those that only describe. */
export const CHECKED_KEYWORDS = new Set([
  "type", "enum", "const", "properties", "required", "additionalProperties", "items", "oneOf",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "minItems", "maxItems",
]);
export const DESCRIPTIVE_KEYWORDS = new Set(["title", "description", "default", "format"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function hasType(value: unknown, type: string): boolean {
  switch (type) {
    case "object": return isObject(value);
    case "array": return Array.isArray(value);
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "null": return value === null;
    default: return typeof value === type;
  }
}

/** What is wrong with `value`, as sentences that name the argument; empty when it fits the schema. */
export function schemaErrors(schema: Schema, value: unknown, path = ""): string[] {
  const at = path || "arguments";
  if (schema.oneOf) return oneOfErrors(schema.oneOf as Schema[], value, at);

  const types = schema.type === undefined ? [] : [schema.type].flat() as string[];
  if (types.length && !types.some((type) => hasType(value, type))) return [`${at} must be ${types.join(" or ")}`];
  if ("const" in schema && value !== schema.const) return [`${at} must be ${JSON.stringify(schema.const)}`];
  if (schema.enum && !(schema.enum as unknown[]).includes(value)) return [`${at} must be one of: ${(schema.enum as unknown[]).join(", ")}`];

  const errors: string[] = [];
  const limit = (keyword: string, broken: (bound: number) => boolean, text: (bound: number) => string) => {
    const bound = schema[keyword];
    if (typeof bound === "number" && broken(bound)) errors.push(`${at} ${text(bound)}`);
  };
  if (typeof value === "string") {
    const length = [...value].length;
    limit("minLength", (min) => length < min, (min) => (min === 1 ? "must not be empty" : `must have at least ${min} characters`));
    limit("maxLength", (max) => length > max, (max) => `must have at most ${max} characters`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${at} must match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    limit("minimum", (min) => value < min, (min) => `must be at least ${min}`);
    limit("maximum", (max) => value > max, (max) => `must be at most ${max}`);
  }
  if (Array.isArray(value)) {
    limit("minItems", (min) => value.length < min, (min) => `must have at least ${min} item(s)`);
    limit("maxItems", (max) => value.length > max, (max) => `must have at most ${max} items`);
    if (schema.items) value.forEach((item, index) => errors.push(...schemaErrors(schema.items as Schema, item, `${at}[${index}]`)));
  }
  if (isObject(value)) errors.push(...objectErrors(schema, value, path));
  return errors;
}

function objectErrors(schema: Schema, value: Record<string, unknown>, path: string): string[] {
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  const inside = (key: string) => (path ? `${path}.${key}` : key);
  const errors = ((schema.required ?? []) as string[]).filter((key) => value[key] === undefined).map((key) => `${inside(key)} is required`);
  for (const [key, item] of Object.entries(value)) {
    if (Object.hasOwn(properties, key)) {
      if (item !== undefined) errors.push(...schemaErrors(properties[key], item, inside(key)));
    } else if (schema.additionalProperties === false) {
      errors.push(`${inside(key)} is not a known argument`);
    }
  }
  return errors;
}

/** Reports the closest alternative, so the caller learns what to change. */
function oneOfErrors(options: Schema[], value: unknown, at: string): string[] {
  const results = options.map((option) => schemaErrors(option, value, at));
  const matches = results.filter((errors) => errors.length === 0).length;
  if (matches === 1) return [];
  if (matches > 1) return [`${at} matches more than one allowed form`];
  const discriminated = options.findIndex((option) => isObject(value) && (option.properties as Record<string, Schema> | undefined)?.type?.const === value.type);
  return discriminated >= 0 ? results[discriminated] : [`${at} does not match any allowed form`];
}

/**
 * Arguments without the optional ones sent as null: some clients fill every argument they leave out with
 * null. A null stays where the schema allows it.
 */
export function withoutNulls(schema: Schema, args: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  return Object.fromEntries(Object.entries(args).filter(([key, value]) =>
    value !== null || !Object.hasOwn(properties, key) || [properties[key].type].flat().includes("null")));
}
