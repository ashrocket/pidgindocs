import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { applyDocumentAudience, artifactDefaultStatements, installDocumentAudienceHook, type ArtifactAudienceInput } from "../core/document-audience";
import { installContentPolicy } from "../core/content-policy";
import { publishArtifact } from "../core/artifacts/store";
import type { Env } from "../core/types";

const env = { ...bindings, WORKER_URL: "https://example.test", ENTRA_ONLY: "false" } as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

const governed = new Set<string>();
const restricted = async (_env: Env, teamIds: readonly (string | null | undefined)[]) =>
  teamIds.some((id) => !!id && governed.has(id));

let statements: Mock;
let artifactStatements: Mock;

function installHook(withArtifacts = true) {
  statements = vi.fn(async () => []);
  artifactStatements = vi.fn(async (_env: Env, input: ArtifactAudienceInput) => [
    env.DB.prepare("UPDATE artifacts SET sharing='shared' WHERE id=? AND team_id=? AND sharing='private'").bind(input.artifactId, input.teamId),
  ]);
  installDocumentAudienceHook({
    options: async () => [],
    statements,
    ...(withArtifacts ? { artifactStatements } : {}),
  });
}

beforeEach(() => {
  installContentPolicy({ documentDefaultsEnabled: true, restrictedTeams: restricted });
  installHook();
});

afterEach(() => {
  governed.clear();
});

async function fixture(opts: { governed: boolean; audience: "team" | "role" | "private" | null; pages?: number; docs?: number }) {
  const userId = crypto.randomUUID();
  const teamId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(userId, `${userId}@example.test`),
    env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,?,?)").bind(teamId, teamId, `Team ${teamId.slice(0, 4)}`, userId),
    env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')").bind(teamId, userId),
  ]);
  if (opts.governed) governed.add(teamId);
  if (opts.audience) {
    // role_id is required for a role audience and must be null otherwise (table CHECK).
    await env.DB.prepare("INSERT INTO document_audience_preferences(team_id,user_id,audience,role_id,revision) VALUES (?,?,?,?,1)")
      .bind(teamId, userId, opts.audience, opts.audience === "role" ? "role-test" : null).run();
  }
  const pageIds = Array.from({ length: opts.pages ?? 0 }, () => crypto.randomUUID());
  const docIds = Array.from({ length: opts.docs ?? 0 }, () => crypto.randomUUID());
  // D1 rejects an empty batch, so skip it when there are no rows.
  const rows = [
    ...pageIds.map((id) => env.DB.prepare("INSERT INTO artifacts(id,user_id,title,favicon,team_id,role,sharing) VALUES (?,?,'Page','📄',?,'page','private')").bind(id, userId, teamId)),
    ...docIds.map((id) => env.DB.prepare(`INSERT INTO messages(id,type,title,body,doc_key,instance_model,instance_session_id,instance_project,instance_source,user_id,team_id,doc_kind,sharing,created_at)
      VALUES (?,'document','Doc','body',?,'m','s','p','test',?,?,'decision_memo','private','2026-01-01 00:00:00')`).bind(id, `key-${id}`, userId, teamId)),
  ];
  if (rows.length) await env.DB.batch(rows);
  return { userId, teamId, pageIds, docIds };
}

describe("artifactDefaultStatements", () => {
  it("calls the hook for a governed team with a team preference", async () => {
    const f = await fixture({ governed: true, audience: "team" });
    const pageId = crypto.randomUUID();
    const result = await artifactDefaultStatements(env, { artifactId: pageId, teamId: f.teamId, userId: f.userId });
    expect(artifactStatements).toHaveBeenCalledTimes(1);
    expect(artifactStatements.mock.calls[0][2]).toMatchObject({ audience: "team" });
    expect(result).toHaveLength(1);
  });

  it("calls the hook for a role preference", async () => {
    const f = await fixture({ governed: true, audience: "role" });
    await artifactDefaultStatements(env, { artifactId: crypto.randomUUID(), teamId: f.teamId, userId: f.userId });
    expect(artifactStatements).toHaveBeenCalledTimes(1);
  });

  it("does not call the hook for a private preference", async () => {
    const f = await fixture({ governed: true, audience: "private" });
    const result = await artifactDefaultStatements(env, { artifactId: crypto.randomUUID(), teamId: f.teamId, userId: f.userId });
    expect(result).toEqual([]);
    expect(artifactStatements).not.toHaveBeenCalled();
  });

  it("does not call the hook for a team that is not governed", async () => {
    const f = await fixture({ governed: false, audience: "team" });
    const result = await artifactDefaultStatements(env, { artifactId: crypto.randomUUID(), teamId: f.teamId, userId: f.userId });
    expect(result).toEqual([]);
    expect(artifactStatements).not.toHaveBeenCalled();
  });

  it("returns nothing when the installed hook has no artifactStatements", async () => {
    installHook(false);
    const f = await fixture({ governed: true, audience: "team" });
    const result = await artifactDefaultStatements(env, { artifactId: crypto.randomUUID(), teamId: f.teamId, userId: f.userId });
    expect(result).toEqual([]);
  });
});

describe("applyDocumentAudience artifact pass", () => {
  it("moves from documents to a: cursors and finishes with null", async () => {
    const f = await fixture({ governed: true, audience: "team", pages: 3, docs: 2 });
    const first = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1 });
    expect(first).toMatchObject({ applied: 0, skipped: 2, next_cursor: "a:" });
    expect(statements).toHaveBeenCalledTimes(2);

    const second = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1, cursor: "a:" });
    expect(second).toMatchObject({ applied: 3, skipped: 0, next_cursor: null });
    // An a: cursor skips documents entirely.
    expect(statements).toHaveBeenCalledTimes(2);
    const shared = await env.DB.prepare("SELECT COUNT(*) AS n FROM artifacts WHERE team_id=? AND sharing='shared'").bind(f.teamId).first<{ n: number }>();
    expect(shared?.n).toBe(3);
  });

  it("pages artifacts 50 at a time in id order", async () => {
    const f = await fixture({ governed: true, audience: "team", pages: 51 });
    const sorted = (await env.DB.prepare("SELECT id FROM artifacts WHERE team_id=? ORDER BY id").bind(f.teamId).all<{ id: string }>()).results.map((r) => r.id);
    const first = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1, cursor: "a:" });
    expect(first).toMatchObject({ applied: 50, skipped: 0, next_cursor: `a:${sorted[49]}` });
    const second = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1, cursor: `a:${sorted[49]}` });
    expect(second).toMatchObject({ applied: 1, skipped: 0, next_cursor: null });
  });

  it("returns null without an artifact pass for a non-governed team", async () => {
    const f = await fixture({ governed: false, audience: "team", pages: 2, docs: 1 });
    const page = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1 });
    expect(page.next_cursor).toBeNull();
    expect(artifactStatements).not.toHaveBeenCalled();
  });

  it("returns null without an artifact pass when the hook has no artifactStatements", async () => {
    installHook(false);
    const f = await fixture({ governed: true, audience: "team", pages: 2, docs: 1 });
    const page = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1 });
    expect(page.next_cursor).toBeNull();
  });
});

describe("cursor prefixes", () => {
  async function docsWithSlugs(userId: string, teamId: string, slugs: string[]) {
    await env.DB.batch(slugs.map((slug) => env.DB.prepare(`INSERT INTO messages(id,type,title,body,doc_key,doc_slug,instance_model,instance_session_id,instance_project,instance_source,user_id,team_id,doc_kind,sharing,created_at)
      VALUES (?,'document','Doc','body',?,?,'m','s','p','test',?,?,'decision_memo','private','2026-01-01 00:00:00')`)
      .bind(crypto.randomUUID(), `key-${slug}`, slug, userId, teamId)));
  }

  it("treats a document slug that begins with a: as a document", async () => {
    const f = await fixture({ governed: true, audience: "team" });
    // Slugs sort so that "a:weird" is the 50th key, the last one a 50-row page returns.
    const slugs = [...Array.from({ length: 49 }, (_, i) => `a0-${String(i).padStart(2, "0")}`), "a:weird", "b-00"];
    await docsWithSlugs(f.userId, f.teamId, slugs);
    const first = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1 });
    expect(first.next_cursor).toBe("d:a:weird");
    expect(statements).toHaveBeenCalledTimes(50);

    const second = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1, cursor: first.next_cursor ?? undefined });
    expect(second).toMatchObject({ skipped: 1, next_cursor: "a:" });
    expect(statements).toHaveBeenCalledTimes(51);
    expect(artifactStatements).not.toHaveBeenCalled();
  });

  it("still reads a bare legacy document cursor", async () => {
    const f = await fixture({ governed: true, audience: "team", docs: 0 });
    await docsWithSlugs(f.userId, f.teamId, ["legacy-a", "legacy-b"]);
    const page = await applyDocumentAudience(env, { teamId: f.teamId, userId: f.userId, expectedRevision: 1, cursor: "legacy-a" });
    expect(page).toMatchObject({ skipped: 1, next_cursor: "a:" });
    expect(statements).toHaveBeenCalledTimes(1);
  });
});

describe("page creation in a governed team", () => {
  const publish = (userId: string, teamId: string, extra: { sharing?: "private" | "shared" } = {}) =>
    publishArtifact(env, { userId, teamId, title: "Team page", favicon: "📄", html: "<p>Team</p>", ...extra });

  it("applies the saved audience once when sharing is not explicit", async () => {
    const f = await fixture({ governed: true, audience: "team" });
    const { artifact } = await publish(f.userId, f.teamId);
    expect(artifactStatements).toHaveBeenCalledTimes(1);
    expect(artifactStatements.mock.calls[0][1]).toMatchObject({ artifactId: artifact.id, teamId: f.teamId });
    const row = await env.DB.prepare("SELECT sharing FROM artifacts WHERE id=?").bind(artifact.id).first<{ sharing: string }>();
    expect(row?.sharing).toBe("shared");
  });

  it("does not apply the saved audience to a new widget", async () => {
    const f = await fixture({ governed: true, audience: "team" });
    await publishArtifact(env, { userId: f.userId, teamId: f.teamId, title: "Widget", favicon: "📄", html: "<p>Widget</p>", role: "widget" });
    expect(artifactStatements).not.toHaveBeenCalled();
  });

  it("does not apply a default when the caller passed explicit sharing", async () => {
    const f = await fixture({ governed: true, audience: "team" });
    await publish(f.userId, f.teamId, { sharing: "private" });
    expect(artifactStatements).not.toHaveBeenCalled();
  });
});
