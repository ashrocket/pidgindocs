import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../core/auth-utils";
import { handleMcp } from "../core/routes/mcp";
import type { Env } from "../core/types";

// The transport rules of MCP 2026-07-28 and of the two handshake versions before it.
const env = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const KEY = crypto.randomUUID();
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(KEY, `${KEY}@example.test`).run();
  await env.DB.prepare("INSERT INTO api_keys(key_hash,key_prefix,user_id) VALUES (?,'test',?)").bind(await sha256Hex(KEY), KEY).run();
});

type Json = Record<string, any>;
const VERSION = "2026-07-28";
const META = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {} };

async function post(body: unknown, headers: Record<string, string> = {}, method = "POST") {
  const response = await handleMcp(new Request("https://example.test/mcp", {
    method, headers: { Authorization: `Bearer ${KEY}`, ...headers }, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  }), env);
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: (text.startsWith("{") ? JSON.parse(text) : null) as Json };
}
const legacy = (method: string, params: Json = {}, headers = {}) => post({ jsonrpc: "2.0", id: 1, method, params }, headers);
const modern = (method: string, params: Json = {}, headers: Record<string, string> = {}) => post(
  { jsonrpc: "2.0", id: 1, method, params: { _meta: META, ...params } },
  { "MCP-Protocol-Version": VERSION, "Mcp-Method": method, ...(params.name ?? params.uri ? { "Mcp-Name": params.name ?? params.uri } : {}), ...headers },
);
const toolNamed = async (ending: string) => (await legacy("tools/list")).json.result.tools.map((tool: Json) => tool.name).find((name: string) => name.endsWith(ending)) as string;

describe("MCP 2026-07-28", () => {
  it("describes itself without a handshake", async () => {
    const { status, json } = await modern("server/discover");
    expect(status).toBe(200);
    expect(json.result).toMatchObject({
      resultType: "complete", supportedVersions: [VERSION, "2025-11-25", "2025-06-18"], cacheScope: "private",
      capabilities: { tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/ui": {} } },
      _meta: { "io.modelcontextprotocol/serverInfo": { version: expect.any(String), name: expect.any(String) } },
    });
    expect(json.result.ttlMs).toBeGreaterThanOrEqual(0);
  });

  it("marks lists as cacheable and every result as complete", async () => {
    for (const method of ["tools/list", "resources/list", "resources/templates/list"]) {
      expect((await modern(method)).json.result, method).toMatchObject({ resultType: "complete", cacheScope: "private", ttlMs: expect.any(Number) });
    }
    const call = (await modern("tools/call", { name: await toolNamed("_count") })).json.result;
    expect(call).toMatchObject({ resultType: "complete", isError: false });
    expect(call).not.toHaveProperty("ttlMs");
  });

  it("requires the version and capabilities in every request", async () => {
    const headers = { "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/list" };
    for (const _meta of [undefined, {}, { "io.modelcontextprotocol/protocolVersion": VERSION }]) {
      const { status, json } = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta } }, headers);
      expect([status, json.error.code]).toEqual([400, -32602]);
    }
  });

  it("refuses headers that are missing or differ from the body", async () => {
    const name = await toolNamed("_count");
    const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { _meta: META, name } };
    const good = { "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name };
    expect((await post(body, good)).status).toBe(200);
    expect((await post(body, { ...good, "Mcp-Name": `=?base64?${btoa(name)}?=` })).status).toBe(200);
    for (const [header, value] of [["MCP-Protocol-Version", "2025-11-25"], ["Mcp-Method", "tools/list"], ["Mcp-Name", "other"], ["Mcp-Name", "=?base64?%%?="]]) {
      const { status, json } = await post(body, { ...good, [header]: value });
      expect([status, json.error.code], `${header}: ${value}`).toEqual([400, -32020]);
    }
    for (const header of Object.keys(good)) {
      const { status, json } = await post(body, Object.fromEntries(Object.entries(good).filter(([key]) => key !== header)));
      expect([status, json.error.code], header).toEqual([400, -32020]);
    }
  });

  it("reports a header mismatch before an unsupported version in the body", async () => {
    const _meta = { ...META, "io.modelcontextprotocol/protocolVersion": "2030-01-01" };
    const { status, json } = await modern("server/discover", { _meta });
    expect([status, json.error.code]).toEqual([400, -32020]);
  });

  it("names the versions it supports when asked for another", async () => {
    const _meta = { ...META, "io.modelcontextprotocol/protocolVersion": "2030-01-01" };
    const { status, json } = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta } }, { "MCP-Protocol-Version": "2030-01-01", "Mcp-Method": "tools/list" });
    expect(status).toBe(400);
    expect(json.error).toMatchObject({ code: -32022, data: { requested: "2030-01-01", supported: expect.arrayContaining([VERSION]) } });
  });

  // One server address can serve many workspaces, and a host keeps a page by its ui:// address.
  it("sends the workspace address with a tool result and never in a page", async () => {
    for (const { uri } of (await modern("resources/list")).json.result.resources) {
      expect((await modern("resources/read", { uri })).json.result.contents[0].text, uri).not.toContain("example.test");
    }
    const name = await toolNamed("_list_artifacts");
    expect((await modern("tools/call", { name })).json.result._meta.page).toEqual({ base: "https://example.test/", tool: name });
    expect((await modern("tools/call", { name: await toolNamed("_count") })).json.result._meta).not.toHaveProperty("page");
  });

  it("answers 404 for methods that the version does not have", async () => {
    for (const method of ["ping", "initialize", "no/such"]) {
      const { status, json } = await modern(method);
      expect([status, json.error.code], method).toEqual([404, -32601]);
    }
  });

  it("reports a missing resource as invalid params", async () => {
    const { json } = await modern("resources/read", { uri: "ui://nope" });
    expect(json.error).toMatchObject({ code: -32602, data: { uri: "ui://nope" } });
  });
});

describe("MCP with an initialize handshake", () => {
  it("agrees on the version the client asks for, else offers the newest", async () => {
    for (const [asked, answered] of [["2025-06-18", "2025-06-18"], ["2025-11-25", "2025-11-25"], ["2024-11-05", "2025-11-25"], [undefined, "2025-11-25"]]) {
      expect((await legacy("initialize", { protocolVersion: asked })).json.result.protocolVersion).toBe(answered);
    }
  });

  it("keeps the older result shape and error codes", async () => {
    const { json } = await legacy("tools/list", {}, { "MCP-Protocol-Version": "2025-06-18" });
    expect(Object.keys(json.result)).toEqual(["tools"]);
    expect((await legacy("ping")).json.result).toEqual({});
    expect((await legacy("resources/read", { uri: "ui://nope" })).json.error.code).toBe(-32002);
    expect((await legacy("server/discover")).json.error.code).toBe(-32601);
  });

  it("refuses a version header it does not support", async () => {
    const { status, json } = await legacy("tools/list", {}, { "MCP-Protocol-Version": "1999-01-01" });
    expect([status, json.error.code]).toEqual([400, -32022]);
  });
});

describe("MCP messages", () => {
  it("accepts notifications without an answer", async () => {
    for (const method of ["notifications/initialized", "notifications/cancelled"]) {
      const { status, json } = await post({ jsonrpc: "2.0", method });
      expect([status, json]).toEqual([202, null]);
    }
  });

  it("refuses broken messages", async () => {
    for (const [body, code] of [["{", -32700], [[], -32600], [{ jsonrpc: "1.0", id: 1, method: "ping" }, -32600], [{ jsonrpc: "2.0", id: null, method: "ping" }, -32600], [{ jsonrpc: "2.0", id: 1 }, -32600], [{ jsonrpc: "2.0", id: 1, method: "ping", params: [] }, -32602]] as const) {
      const { status, json } = await post(body);
      expect([status, json.error.code], JSON.stringify(body)).toEqual([400, code]);
    }
  });

  it("has no stream and no session", async () => {
    for (const method of ["GET", "DELETE"]) {
      const { status, headers } = await post(null, {}, method);
      expect([status, headers.get("Allow")]).toEqual([405, "POST"]);
    }
  });

  it("refuses browser pages on other sites", async () => {
    expect((await legacy("ping", {}, { Origin: "https://evil.test" })).status).toBe(403);
    expect((await legacy("ping", {}, { Origin: "null" })).status).toBe(403);
    expect((await legacy("ping", {}, { Origin: "https://example.test" })).status).toBe(200);
    // Installed browser extensions are apps, not websites.
    expect((await legacy("ping", {}, { Origin: "chrome-extension://abcdefghijklmnop" })).status).toBe(200);
    expect((await legacy("ping", {}, { Origin: "safari-web-extension://0F3A-1" })).status).toBe(200);
    expect((await legacy("ping", {}, { Origin: "https://chrome-extension.evil.test" })).status).toBe(403);
  });
});

describe("MCP tool calls", () => {
  it("reports an unknown tool as a protocol error and bad arguments as a tool error", async () => {
    expect((await legacy("tools/call", { name: "nope" })).json.error).toEqual({ code: -32602, message: "Unknown tool: nope" });
    const name = await toolNamed("_list_messages");
    const { result } = (await legacy("tools/call", { name, arguments: { limit: 500, wrong: 1, type: "letter" } })).json;
    expect(result.isError).toBe(true);
    expect(result.structuredContent.problems).toEqual(["limit must be at most 25", "wrong is not a known argument", "type must be one of: message, question, status"]);
    expect((await legacy("tools/call", { name, arguments: { type: null } })).json.result.isError).toBe(false);
  });

  it("repeats structured results as JSON text", async () => {
    const { result } = (await legacy("tools/call", { name: await toolNamed("_count") })).json;
    expect(JSON.parse(result.content.at(-1).text)).toEqual(result.structuredContent);
  });

  it("answers in JSON-RPC when a tool breaks, without the cause", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, DB: { ...env.DB, prepare: (sql: string) => { if (sql.includes("FROM messages")) throw new Error("secret detail"); return env.DB.prepare(sql); } } } as unknown as Env;
    const response = await handleMcp(new Request("https://example.test/mcp", {
      method: "POST", headers: { Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: await toolNamed("_count"), arguments: {} } }),
    }), broken);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ id: 7, result: { isError: true, structuredContent: { error: "internal_error" } } });
    expect(text).not.toContain("secret detail");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("says which name is taken", async () => {
    const name = await toolNamed("_create_project"), slug = crypto.randomUUID().slice(0, 8);
    const team = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,'Team',?)").bind(team, team, KEY).run();
    await env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')").bind(team, KEY).run();
    const create = () => legacy("tools/call", { name, arguments: { team_id: team, name: "Plans", slug } });
    expect((await create()).json.result.isError).toBe(false);
    expect((await create()).json.result).toMatchObject({ isError: true, structuredContent: { error: "slug_taken" } });
  });
});
