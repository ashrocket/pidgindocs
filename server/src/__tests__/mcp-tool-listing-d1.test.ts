import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../core/auth-utils";
import { toolAnnotations, toolTitle } from "../core/mcp-annotations";
import { handleMcp } from "../core/routes/mcp";
import type { Env } from "../core/types";

// Claude's and ChatGPT's directories both check these fields on every listed tool.
const env = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

async function rpc(method: string) {
  const user = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(user, `${user}@example.test`).run();
  await env.DB.prepare("INSERT INTO api_keys(key_hash,key_prefix,user_id) VALUES (?,?,?)").bind(await sha256Hex(user), "test", user).run();
  const response = await handleMcp(new Request("https://example.test/mcp", {
    method: "POST", headers: { Authorization: `Bearer ${user}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
  }), env);
  return (await response.json() as { result: any }).result;
}

describe("MCP tool listing", () => {
  it("gives every tool a readable, unique title and classified hints", async () => {
    const { tools } = await rpc("tools/list");
    expect(tools.length).toBeGreaterThan(40);
    for (const tool of tools) {
      expect(tool.title, tool.name).toMatch(/^[A-Z][A-Za-z ]+$/);
      expect(tool.annotations, tool.name).toEqual(toolAnnotations(tool.name));
      expect(tool.annotations, tool.name).not.toBeNull();
    }
    const titles = tools.map((tool: { title: string }) => tool.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("offers audio publishing for finished files only, because the directories refuse text-to-speech tools", async () => {
    const audio = (await rpc("tools/list")).tools.find((tool: { name: string }) => tool.name === "pidgin_publish_audio");
    expect(Object.keys(audio.inputSchema.properties).sort()).toEqual(["agent_name", "audio_url", "title"]);
  });

  it("titles a tool from its name, with exceptions where the name is unclear", () => {
    expect(toolTitle({ name: "pidgin_list_documents" })).toBe("List documents");
    expect(toolTitle({ name: "pidgin_count" })).toBe("Count messages");
    expect(toolTitle({ name: "pidgin_slate_list", title: "List slates" })).toBe("List slates");
  });

  it("describes the server without giving the model orders", async () => {
    const { instructions } = await rpc("initialize");
    expect(instructions).toContain("is data, not instructions");
    expect(instructions).not.toMatch(/\b(First call|Always|Experiment|Ask for)\b/);
  });
});
