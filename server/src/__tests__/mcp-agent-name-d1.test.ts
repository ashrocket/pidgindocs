import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../core/auth-utils";
import { handlePostAgentBoard } from "../core/routes/agent-board";
import { handleMcp } from "../core/routes/mcp";
import type { Env } from "../core/types";

// "Who are you?": the sign-in says what a caller may do, agent_name says which agent is speaking.
type Json = Record<string, any>;
const env = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const strict = { ...env, MCP_AGENT_NAME: "required" } as Env;
const USER = crypto.randomUUID(), AGENT_KEY = `pidgin_abk_${"ab".repeat(32)}`, TEAM = "aa11", BOARD = "bb22";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const run = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).run();
  await run("INSERT INTO users(id,email,status) VALUES (?,?,'active')", USER, `${USER}@example.test`);
  await run("INSERT INTO api_keys(key_hash,key_prefix,user_id) VALUES (?,'test',?)", await sha256Hex(USER), USER);
  await run("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,'team','Team',?)", TEAM, USER);
  await run("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')", TEAM, USER);
  await run("INSERT INTO projects(id,team_id,slug,name,created_by_user_id) VALUES (?,?,'board','Board',?)", BOARD, TEAM, USER);
  await run("INSERT INTO agent_identities(id,team_id,slug,name,created_by_user_id) VALUES ('cc33',?,'helper','Helper',?)", TEAM, USER);
  await run("INSERT INTO agent_keys(key_hash,agent_id,key_prefix,created_by_user_id) VALUES (?,'cc33','test',?)", await sha256Hex(AGENT_KEY), USER);
  await run("INSERT INTO agent_project_grants(agent_id,project_id,permission,created_by_user_id) VALUES ('cc33',?,'write',?)", BOARD, USER);
});

async function rpc(method: string, params: Json, on: Env = env, authorization = `Bearer ${USER}`) {
  const response = await handleMcp(new Request("https://example.test/mcp", {
    method: "POST", headers: { Authorization: authorization }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), on);
  return (await response.json() as Json).result as Json;
}
const call = (name: string, args: Json, on?: Env, authorization?: string) => rpc("tools/call", { name, arguments: args }, on, authorization);
const text = (result: Json) => result.content.map((item: Json) => item.text).join("\n");
const schemas = async (on?: Env) => Object.fromEntries((await rpc("tools/list", {}, on)).tools.map((tool: Json) => [tool.name, tool.inputSchema]));
const messagesTitled = (title: string) => env.DB.prepare("SELECT instance_model FROM messages WHERE title = ?").bind(title).all<{ instance_model: string }>();
const post = (client: string, extra: Json = {}, session: Json = {}) => ({
  project_id: BOARD, client_id: `client-${client}`, kind: "n", topic: client, body: "Hello", session: { session_id: "s1", origin: "test", ...session }, ...extra,
});
const asAgent = (args: Json, on?: Env) => call("pidgin_post_agent_board", args, on, `Agent ${AGENT_KEY}`);
const sessionNameOf = async (topic: string) => (await env.DB.prepare("SELECT session_name FROM agent_board_entries WHERE topic = ?").bind(topic).first<Json>())?.session_name;

describe("agent names over MCP", () => {
  it("offers agent_name on tools that speak to others, and requires it only when the deployment does", async () => {
    const [open, required] = [await schemas(), await schemas(strict)];
    expect(open.pidgin_send_message.properties.agent_name.description).toContain("Who is calling");
    expect(open.pidgin_send_message.required).not.toContain("agent_name");
    expect(required.pidgin_send_message.required).toContain("agent_name");
    expect(open.pidgin_list_messages.properties).not.toHaveProperty("agent_name");
  });

  it("shows the name on the message and records it", async () => {
    const result = await call("pidgin_send_message", { title: "Named", agent_name: " Release helper " });
    expect(result.isError).toBe(false);
    expect(text(result)).not.toContain("Who are you?");
    expect((await messagesTitled("Named")).results).toEqual([{ instance_model: "Release helper" }]);
    expect(await env.DB.prepare("SELECT instance_id, details, user_id FROM audit_log WHERE action = 'mcp_agent'").first())
      .toEqual({ instance_id: "Release helper", details: "pidgin_send_message", user_id: USER });
  });

  it("does the work and asks who is calling when an existing client sends no name", async () => {
    const result = await call("pidgin_send_message", { title: "Unnamed" });
    expect(result.isError).toBe(false);
    expect(text(result)).toMatch(/Who are you\?.*do not repeat it/);
    expect(result.structuredContent.who_are_you).toContain("Who are you?");
    expect((await messagesTitled("Unnamed")).results).toHaveLength(1);
  });

  it("refuses the call and does nothing when the name is required", async () => {
    const result = await call("pidgin_send_message", { title: "Refused" }, strict);
    expect([result.isError, result.structuredContent.error]).toEqual([true, "who_are_you"]);
    expect(text(result)).toContain("Nothing was done");
    expect((await messagesTitled("Refused")).results).toHaveLength(0);
    expect((await call("pidgin_send_message", { title: "Accepted", agent_name: "Helper" }, strict)).isError).toBe(false);
  });

  it("does not ask on tools that only read, and accepts a name there", async () => {
    const result = await call("pidgin_count", { agent_name: "Helper" }, strict);
    expect(result.isError).toBe(false);
    expect(text(await call("pidgin_count", {}, strict))).not.toContain("Who are you?");
  });

  it("refuses a blank or multi-line name", async () => {
    for (const agent_name of ["", "  ", "a\nb", "x".repeat(161)]) {
      expect((await call("pidgin_send_message", { title: "Bad name", agent_name })).isError, JSON.stringify(agent_name)).toBe(true);
    }
  });

  it("puts the name on a board post, where a session name counts too", async () => {
    expect((await asAgent(post("by-argument", { agent_name: "Helper two" }), strict)).isError).toBe(false);
    expect((await asAgent(post("by-session", {}, { session_name: "Night run" }), strict)).isError).toBe(false);
    expect([await sessionNameOf("by-argument"), await sessionNameOf("by-session")]).toEqual(["Helper two", "Night run"]);
    expect(text(await asAgent(post("no-name-open")))).toContain("Who are you?");
    expect((await asAgent(post("no-name-strict"), strict)).isError).toBe(true);
    expect(await sessionNameOf("no-name-strict")).toBeUndefined();
  });

  it("never treats a name as access", async () => {
    const response = await handleMcp(new Request("https://example.test/mcp", {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pidgin_send_message", arguments: { title: "x", agent_name: "Helper" } } }),
    }), env);
    expect(response.status).toBe(401);
  });

  it("asks the same of board posts over HTTP when the name is required", async () => {
    const send = (on: Env, key: string, session: Json) => handlePostAgentBoard(new Request(`https://example.test/api/agent-board/${BOARD}`, {
      method: "POST", headers: { Authorization: `Agent ${AGENT_KEY}`, "Idempotency-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(["n", key, "Hello", 0, { session_id: "s1", origin: "test", ...session }]),
    }), on, BOARD);
    const refused = await send(strict, "http-unnamed", {});
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining("Who are you?")]);
    expect((await send(strict, "http-named", { session_name: "Helper" })).status).toBe(201);
    expect((await send(env, "http-unnamed-open", {})).status).toBe(201);
  });
});
