import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import coreWorker from "../core/app";
import { sha256Hex } from "../core/auth-utils";
import { installContentPolicy } from "../core/content-policy";
import { installEditionHooks } from "../core/edition-hooks";
import type { Env } from "../core/types";

const env = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));
afterEach(() => {
  installContentPolicy({ restrictedTeams: async () => false });
  installEditionHooks({ accessControlsUrl: () => null });
});

async function owner(): Promise<{ id: string; key: string }> {
  const id = crypto.randomUUID();
  const key = `governed-key-${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(id, `governed-${id}@example.test`),
    env.DB.prepare("INSERT INTO api_keys(key_hash,key_prefix,user_id,label) VALUES (?,?,?,?)").bind(await sha256Hex(key), key.slice(0, 8), id, "governed"),
  ]);
  return { id, key };
}

async function privateDocument(ownerId: string): Promise<{ teamId: string; docId: string }> {
  const teamId = crypto.randomUUID();
  const docId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,?,?)").bind(teamId, teamId, `Team ${teamId.slice(0, 4)}`, ownerId),
    env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')").bind(teamId, ownerId),
    env.DB.prepare(`INSERT INTO messages(id,type,title,body,doc_key,instance_model,instance_session_id,instance_project,instance_source,user_id,team_id,doc_kind,sharing,created_at)
      VALUES (?,'document','Governed','body',?,'m','s','p','test',?,?,'decision_memo','private','2026-01-01 00:00:00')`)
      .bind(docId, `key-${docId}`, ownerId, teamId),
  ]);
  return { teamId, docId };
}

async function publish(key: string, docId: string, teamId: string): Promise<Response> {
  return coreWorker.fetch(new Request("https://example.test/api/sharing", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ resource_type: "document", resource_id: docId, sharing: "shared", team_id: teamId }),
  }), env, ctx);
}

describe("POST /api/sharing refusal for governed teams", () => {
  it("includes access_controls_url when the edition provides one", async () => {
    const user = await owner();
    const { teamId, docId } = await privateDocument(user.id);
    installContentPolicy({ restrictedTeams: async () => true });
    installEditionHooks({ accessControlsUrl: () => "https://edition.example.test/access" });

    const response = await publish(user.key, docId, teamId);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      ok: false,
      error: "Use Access controls to manage document roles.",
      access_controls_url: "https://edition.example.test/access",
    });
  });

  it("omits access_controls_url with the default hook", async () => {
    const user = await owner();
    const { teamId, docId } = await privateDocument(user.id);
    installContentPolicy({ restrictedTeams: async () => true });

    const response = await publish(user.key, docId, teamId);
    expect(response.status).toBe(403);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toEqual({ ok: false, error: "Use Access controls to manage document roles." });
    expect("access_controls_url" in body).toBe(false);
  });
});
