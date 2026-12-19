import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../core/types";
import { handleCreateComment, handleListComments, handleSetCommentStatus } from "../core/routes/workspace";
import { handleArtifactCommentsPage, handleServeArtifact } from "../core/routes/artifacts";
import { handleMcp } from "../core/routes/mcp";
import { __clearApiKeyCache } from "../core/middleware";

const env = { ...bindings, API_KEY: "comments-test-key", OWNER_EMAIL: "owner@example.test", WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

async function fixture() {
  const prefix = crypto.randomUUID().replace(/-/g, "");
  const owner = `${prefix}owner`, member = `${prefix}member`, viewer = `${prefix}viewer`, outsider = `${prefix}outsider`;
  const team = `${prefix}team`, channel = `${prefix}channel`, artifact = crypto.randomUUID(), personal = crypto.randomUUID();
  for (const id of [owner, member, viewer, outsider]) {
    const email = `${id}@example.test`;
    await env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(id, email).run();
    await env.SESSIONS.put(`session:${id}`, email);
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,'Team',?)").bind(team, team, owner),
    env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner'),(?,?,'member'),(?,?,'viewer')").bind(team, owner, team, member, team, viewer),
    env.DB.prepare("INSERT INTO projects(id,team_id,slug,name,created_by_user_id) VALUES (?,?,'project','Project',?)").bind(channel, team, owner),
    env.DB.prepare("INSERT INTO artifacts(id,user_id,title,favicon,team_id,project_id,role,sharing) VALUES (?,?,'Plan','📄',?,?,'page','shared')").bind(artifact, owner, team, channel),
    env.DB.prepare("INSERT INTO artifacts(id,user_id,title,favicon,role) VALUES (?,?,'Mine','📄','page')").bind(personal, owner),
    env.DB.prepare("INSERT INTO artifact_versions(artifact_id,version,r2_key,size) VALUES (?,1,?,10),(?,1,?,10)").bind(artifact, `t/${artifact}`, personal, `t/${personal}`),
  ]);
  await env.DOCS.put(`t/${artifact}`, "<html><body><h1>Plan</h1><p>The launch moves to May.</p></body></html>");
  await env.DOCS.put(`t/${personal}`, "<p>Personal page</p>");
  const req = (user: string, path: string, body?: unknown) => new Request(`https://example.test${path}`, {
    method: body ? "POST" : "GET", headers: { Authorization: `Session ${user}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const create = (user: string, fields: Record<string, unknown>) => handleCreateComment(req(user, "/api/comments",
    { team_id: team, resource_type: "artifact", resource_id: artifact, ...fields }), env);
  const list = async (user: string) => (await (await handleListComments(req(user,
    `/api/comments?team_id=${team}&resource_type=artifact&resource_id=${artifact}`), env)).json() as any).data.comments;
  return { owner, member, viewer, outsider, team, artifact, personal, req, create, list };
}

describe("artifact page comments", () => {
  it("anchors a comment to a passage and keeps replies one level deep", async () => {
    const f = await fixture();
    const top = await f.create(f.member, { body: "Is May firm?", anchor: { quote: "moves to May", prefix: "The launch ", suffix: "." } });
    expect(top.status).toBe(201);
    const comment = (await top.json() as any).data.comment;
    expect(comment).toMatchObject({ anchor_quote: "moves to May", anchor_prefix: "The launch ", anchor_suffix: ".", status: "open" });

    const reply = (await (await f.create(f.owner, { body: "Yes.", parent_id: comment.id, anchor: { quote: "ignored" } })).json() as any).data.comment;
    expect(reply.parent_id).toBe(comment.id);
    expect(reply.anchor_quote).toBeNull();
    // A reply to a reply is refused.
    expect((await f.create(f.member, { body: "Nested", parent_id: reply.id })).status).toBe(403);
    // A blank quote means the whole page.
    const whole = (await (await f.create(f.member, { body: "Looks good", anchor: { quote: "   " } })).json() as any).data.comment;
    expect(whole.anchor_quote).toBeNull();
    // A pin on a spot keeps its element path and position; a malformed one falls back to the whole page.
    const spot = { path: "1/0", x: 0.5, y: 0.25, px: 0.4, py: 0.123456 };
    const pinned = (await (await f.create(f.member, { body: "Here", anchor: { point: spot } })).json() as any).data.comment;
    expect(JSON.parse(pinned.anchor_point)).toEqual({ ...spot, py: 0.1235 });
    const bad = (await (await f.create(f.member, { body: "Bad", anchor: { point: { path: "x", x: 2, y: 0, px: 0, py: 0 } } })).json() as any).data.comment;
    expect(bad.anchor_point).toBeNull();

    expect((await f.list(f.viewer)).map((c: any) => c.id).sort()).toEqual([comment.id, reply.id, whole.id, pinned.id, bad.id].sort());
    expect((await handleListComments(f.req(f.outsider, `/api/comments?team_id=${f.team}&resource_type=artifact&resource_id=${f.artifact}`), env)).status).toBe(404);
  });

  it("resolves and reopens a thread, for writers only", async () => {
    const f = await fixture();
    const comment = (await (await f.create(f.member, { body: "Fix the date" })).json() as any).data.comment;
    const reply = (await (await f.create(f.owner, { body: "Done", parent_id: comment.id })).json() as any).data.comment;
    const status = (user: string, id: string, value: unknown) => handleSetCommentStatus(f.req(user, `/api/comments/${id}/status`, { status: value }), env, id);

    expect((await status(f.viewer, comment.id, "resolved")).status).toBe(404);
    expect((await status(f.outsider, comment.id, "resolved")).status).toBe(404);
    expect((await status(f.owner, reply.id, "resolved")).status).toBe(404);
    expect((await status(f.owner, comment.id, "done")).status).toBe(400);

    const resolved = await status(f.owner, comment.id, "resolved");
    expect(resolved.status).toBe(200);
    expect((await resolved.json() as any).data.comment).toMatchObject({ status: "resolved", resolved_by_user_id: f.owner, resolved_by_name: `${f.owner}@example.test` });
    const reopened = (await (await status(f.member, comment.id, "open")).json() as any).data.comment;
    expect(reopened).toMatchObject({ status: "open", resolved_by_user_id: null, resolved_at: null });
  });

  it("lets agents anchor, reply and resolve over MCP", async () => {
    const f = await fixture();
    const call = async (id: number, name: string, args: Record<string, unknown>) => {
      // The deployment key acts as the owner.
      __clearApiKeyCache();
      const response = await handleMcp(new Request("https://example.test/mcp", {
        method: "POST", headers: { Authorization: "Bearer comments-test-key" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
      }), { ...env, OWNER_EMAIL: `${f.owner}@example.test` } as Env);
      return (await response.json() as any).result;
    };
    const created = await call(1, "pidgin_create_comment", { team_id: f.team, resource_type: "artifact", resource_id: f.artifact,
      body: "Agent note", anchor: { quote: "The launch" } });
    const id = created.structuredContent.comment.id;
    expect(created.structuredContent.comment.anchor_quote).toBe("The launch");
    const resolved = await call(2, "pidgin_resolve_comment", { comment_id: id, status: "resolved" });
    expect(resolved.structuredContent.comment.status).toBe("resolved");
    expect((await call(3, "pidgin_resolve_comment", { comment_id: id, status: "later" })).isError).toBe(true);
  });

  it("serves the comments page and the framed artifact with its bridge", async () => {
    const f = await fixture();
    const page = await handleArtifactCommentsPage(f.req(f.member, `/a/${f.artifact}/comments`), env, f.artifact);
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain("frame-src https://example.test/a/");
    const html = await page.text();
    expect(html).toContain('id="new-comment"');
    const config = JSON.parse(/<script type="application\/json" id="comments-config">([^<]*)<\/script>/.exec(html)![1]);
    expect(config).toMatchObject({ teamId: f.team, artifactId: f.artifact, canPost: true });
    const nonce = new URL(config.frameSrc).searchParams.get("comments")!;

    const framed = await handleServeArtifact(new Request(config.frameSrc, { headers: { Cookie: "" } }), env, f.artifact);
    // A frame request without a session is refused like any other read of a team artifact.
    expect(framed.status).toBe(401);
    const signedFrame = await handleServeArtifact(f.req(f.member, new URL(config.frameSrc).pathname + new URL(config.frameSrc).search), env, f.artifact);
    expect(signedFrame.status).toBe(200);
    expect(signedFrame.headers.get("Content-Security-Policy")).toContain("frame-ancestors https://example.test");
    const frameHtml = await signedFrame.text();
    expect(frameHtml).toContain("artifact-comments");
    expect(frameHtml).toContain(nonce);
    expect(frameHtml).toContain("artifact-comment-layer");

    // A viewer reads the page without a composer; a personal artifact has no team to comment in.
    expect(await (await handleArtifactCommentsPage(f.req(f.viewer, `/a/${f.artifact}/comments`), env, f.artifact)).text()).not.toContain('id="new-comment"');
    const personal = await (await handleArtifactCommentsPage(f.req(f.owner, `/a/${f.personal}/comments`), env, f.personal)).text();
    expect(personal).toContain("Publish this artifact to a team");
    expect((await handleArtifactCommentsPage(f.req(f.outsider, `/a/${f.artifact}/comments`), env, f.artifact)).status).toBe(404);
  });
});
