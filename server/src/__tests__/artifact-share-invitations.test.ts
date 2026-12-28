import { env as bindings } from 'cloudflare:workers';
import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../core/types';
import { coreRouter } from '../core/app';
import { handleResendArtifactInvitation, handleServeArtifact, handleShareArtifact } from '../core/routes/artifacts';
import { deleteArtifact, publishArtifact } from '../core/artifacts/store';
import { handleMcp } from '../core/routes/mcp';
import { installEditionHooks, TenantWriteRefused } from '../core/edition-hooks';
import { sendEmail } from '../core/email';

vi.mock('../core/email', async (original) => ({ ...await original<typeof import('../core/email')>(), sendEmail: vi.fn() }));

const dbEnv = bindings as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const start = Date.UTC(2026, 0, 1);
const hour = 3_600_000, week = 604_800_000;
let now: number;
beforeAll(() => applyD1Migrations(dbEnv.DB, dbEnv.TEST_MIGRATIONS));
beforeEach(() => {
  now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.mocked(sendEmail).mockReset().mockResolvedValue({});
});
afterEach(() => { vi.restoreAllMocks(); installEditionHooks({}); });

async function fixture() {
  const userId = crypto.randomUUID();
  const env = { ...dbEnv, WORKER_URL: 'https://example.test', ENTRA_ONLY: 'false',
    API_KEY: crypto.randomUUID(), DOC_SHARE_SECRET: 'test-share-secret',
    OWNER_EMAIL: `${userId}@example.test`, SELF_HOST: { originSource: 'request' } } as Env;
  await env.DB.prepare("INSERT INTO users(id,email,status) VALUES (?,?,'active')").bind(userId, env.OWNER_EMAIL).run();
  const { artifact } = await publishArtifact(env, { userId, title: 'Team map', favicon: '📄', html: '<p>Private map contents</p>' });
  return { env, userId, id: artifact.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function invite(f: Fixture, body: unknown = { recipient_email: 'colleague@example.test' }, authorized = true) {
  return handleShareArtifact(new Request(`https://example.test/api/artifacts/${f.id}/share`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: `Bearer ${f.env.API_KEY}` } : {}) },
    body: JSON.stringify(body),
  }), f.env, f.id);
}
const view = (f: Fixture, url: string) => handleServeArtifact(new Request(url), f.env, f.id);
function resend(f: Fixture, url: string, extra: Record<string, string> = {}, headers: Record<string, string> = {}) {
  const body = new URLSearchParams(new URL(url).searchParams);
  for (const [key, value] of Object.entries(extra)) body.set(key, value);
  return coreRouter.fetch(new Request(`https://example.test/a/${f.id}/share/resend`, {
    method: 'POST', body, headers: { Origin: 'https://example.test', ...headers },
  }), f.env, { waitUntil() {} } as unknown as ExecutionContext);
}
async function issued(f: Fixture) {
  const response = await invite(f);
  expect(response.status).toBe(200);
  const { data } = await response.json() as { data: { url: string; expires_at: number; renew_until: number; emailed: boolean } };
  expect(data.emailed).toBe(true);
  expect(sendEmail).toHaveBeenCalledTimes(1);
  return data;
}
function emailedUrl(index = -1) {
  return vi.mocked(sendEmail).mock.calls.at(index)![1].text!.match(/https:\/\/\S+/)![0];
}

describe('recipient-bound artifact invitations', () => {
  it('checks the edition write policy before creating or resending an invitation', async () => {
    const f = await fixture(), first = await issued(f);
    installEditionHooks({ assertWritable: async () => { throw new TenantWriteRefused('read only', 402, 'expired'); } });
    await expect(invite(f)).rejects.toThrow('read only');
    now += hour;
    await expect(handleResendArtifactInvitation(new Request(`https://example.test/a/${f.id}/share/resend`, {
      method: 'POST', body: new URLSearchParams(new URL(first.url).searchParams),
    }), f.env, f.id)).rejects.toThrow('read only');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const count = await f.env.DB.prepare('SELECT COUNT(*) AS n FROM artifact_share_invitations WHERE artifact_id=?').bind(f.id).first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it('expires each link at one hour and emails a fresh link without reviving the old one', async () => {
    const f = await fixture(), first = await issued(f);
    expect(first.expires_at).toBe((start + hour) / 1000);
    expect(first.renew_until).toBe((start + week) / 1000);
    expect(emailedUrl()).toBe(first.url);
    now = start + hour - 1;
    expect((await view(f, first.url)).status).toBe(200);
    now++;
    const expired = await view(f, first.url);
    expect(expired.status).toBe(410);
    const html = await expired.text();
    expect(html).toContain('Email me a new link');
    expect(html).not.toContain('Private map contents');
    expect(html).not.toContain('colleague@example.test');
    expect(sendEmail).toHaveBeenCalledTimes(1); // GET never sends mail, including scanners.
    const sent = await resend(f, first.url);
    expect(sent.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sendEmail).mock.calls[1][1].to).toBe('colleague@example.test');
    const next = emailedUrl();
    expect(next).not.toBe(first.url);
    expect(new URL(next).searchParams.get('expires')).toBe(String(start + 2 * hour));
    expect(await sent.text()).not.toContain(next); // only the email gets access.
    expect((await view(f, first.url)).status).toBe(410);
    const opened = await view(f, next);
    expect(opened.status).toBe(200);
    expect(opened.headers.get('Cache-Control')).toBe('private, no-store');
    now = start + 2 * hour;
    expect((await view(f, next)).status).toBe(410);
  });

  it('stops renewal exactly seven days after the original invitation, without sliding the window', async () => {
    const f = await fixture(), first = await issued(f);
    now = start + week - 1;
    expect((await resend(f, first.url)).status).toBe(200);
    const last = emailedUrl();
    expect(new URL(last).searchParams.get('expires')).toBe(String(start + week - 1 + hour));
    now++;
    const ended = await view(f, first.url);
    expect(ended.status).toBe(410);
    const html = await ended.text();
    expect(html).toContain('Ask the sender to invite you again.');
    expect(html).not.toContain('<form');
    expect((await resend(f, first.url)).status).toBe(410);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect((await view(f, last)).status).toBe(200); // a final send still has its full hour.
    now += hour;
    expect((await resend(f, last)).status).toBe(410);
    const fresh = await invite(f);
    expect(fresh.status).toBe(200); // the owner may issue a genuinely new invitation.
    const data = (await fresh.json() as { data: { renew_until: number } }).data;
    expect(data.renew_until).toBe((now + week) / 1000);
  });

  it.each(['policy', 'database'])('does not send if the %s await crosses the seven-day cutoff', async stage => {
    const f = await fixture(), first = await issued(f);
    now = start + week - 1;
    if (stage === 'policy') installEditionHooks({ assertWritable: async () => { now += 10; } });
    else {
      const db = f.env.DB;
      const proxy = <T extends object>(target: T, overrides: Record<string, unknown>): T => new Proxy(target, {
        get(object, property) {
          if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
          const value = Reflect.get(object, property);
          return typeof value === 'function' ? value.bind(object) : value;
        },
      });
      f.env = { ...f.env, DB: proxy(db, { prepare: (sql: string) => {
        const statement = db.prepare(sql);
        return !sql.startsWith('UPDATE artifact_share_invitations') ? statement : proxy(statement, {
          bind: (...values: unknown[]) => {
            const bound = statement.bind(...values);
            return proxy(bound, { first: async () => { const result = await bound.first(); now += 10; return result; } });
          },
        });
      } }) };
    }
    const result = await resend(f, first.url);
    expect(result.status).toBe(410);
    expect(await result.text()).toContain('Ask the sender to invite you again.');
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('cannot redirect mail, alter the expiry, or use the invitation for another artifact', async () => {
    const f = await fixture(), first = await issued(f);
    now += hour;
    expect((await resend(f, first.url, { recipient_email: 'attacker@example.test' })).status).toBe(400);
    const changed = new URL(first.url); changed.searchParams.set('expires', String(now + hour));
    expect((await view(f, changed.href)).status).not.toBe(200);
    expect((await resend(f, changed.href)).status).toBe(404);
    const other = await fixture();
    expect((await resend(other, first.url)).status).toBe(404);
    const stripped = new URL(first.url); stripped.searchParams.delete('invite');
    expect((await view(f, stripped.href)).status).not.toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('sends at most one email for concurrent resends and lets a later retry work', async () => {
    const f = await fixture(), first = await issued(f);
    now += hour;
    const responses = await Promise.all([resend(f, first.url), resend(f, first.url)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 429]);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    now += 60_000;
    expect((await resend(f, first.url)).status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(3);
  });

  it('reports mail failure and never extends access on a failed resend', async () => {
    const f = await fixture(), first = await issued(f);
    now += hour;
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('provider unavailable'));
    expect((await resend(f, first.url)).status).toBe(503);
    expect((await view(f, first.url)).status).toBe(410);
    expect((await resend(f, first.url)).status).toBe(429);
    now += 60_000;
    expect((await resend(f, first.url)).status).toBe(200);
    expect((await view(f, emailedUrl())).status).toBe(200);
  });

  it('rejects a resend while the link is valid and rejects cross-origin posts', async () => {
    const f = await fixture(), first = await issued(f);
    expect((await resend(f, first.url)).status).toBe(409);
    now += hour;
    expect((await resend(f, first.url, {}, { Origin: 'https://attacker.test' })).status).toBe(403);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('requires the owner and a valid email before sending an invitation', async () => {
    const f = await fixture();
    expect((await invite(f, {}, false)).status).toBe(401);
    expect((await invite(f, { recipient_email: 'a@example.test\r\nBcc:other@example.test' })).status).toBe(400);
    const other = await fixture();
    expect((await invite({ ...f, env: other.env })).status).toBe(404);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('leaves unaddressed share links compatible and does not invent a recipient for them', async () => {
    const f = await fixture(), response = await invite(f, {});
    expect(response.status).toBe(200);
    const url = (await response.json() as { data: { url: string } }).data.url;
    expect((await view(f, url)).status).toBe(200);
    now += hour + 1;
    expect((await view(f, url)).status).not.toBe(200);
    expect((await resend(f, url)).status).toBe(404);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('stops access and email if the sender is suspended or the artifact is deleted', async () => {
    const f = await fixture(), first = await issued(f);
    await f.env.DB.prepare("UPDATE users SET status='suspended' WHERE id=?").bind(f.userId).run();
    expect((await view(f, first.url)).status).not.toBe(200);
    now += hour;
    expect((await resend(f, first.url)).status).toBe(404);
    await deleteArtifact(f.env, f.id, f.userId);
    expect((await resend(f, first.url)).status).toBe(404);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('supports an explicitly addressed invitation through the agent MCP tool', async () => {
    const f = await fixture();
    const response = await handleMcp(new Request('https://example.test/mcp', { method: 'POST',
      headers: { Authorization: `Bearer ${f.env.API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'pidgin_share_artifact', arguments: { id: f.id, recipient_email: 'colleague@example.test' },
      } }),
    }), f.env);
    const rpc = await response.json() as { result: { isError?: boolean; structuredContent: { emailed: boolean; url: string } } };
    expect(rpc.result.isError).not.toBe(true);
    expect(rpc.result.structuredContent.emailed).toBe(true);
    expect((await view(f, rpc.result.structuredContent.url)).status).toBe(200);
    expect(vi.mocked(sendEmail).mock.calls[0][1].to).toBe('colleague@example.test');
  });

  it('does not create anonymous access for a team artifact or sign-in-only edition', async () => {
    const f = await fixture();
    const teamId = crypto.randomUUID();
    await f.env.DB.prepare("INSERT INTO teams(id,slug,name,owner_user_id) VALUES (?,?,'Test',?)").bind(teamId, teamId, f.userId).run();
    await f.env.DB.prepare("INSERT INTO team_memberships(team_id,user_id,role) VALUES (?,?,'owner')").bind(teamId, f.userId).run();
    await f.env.DB.prepare("UPDATE artifacts SET team_id=?, sharing='shared' WHERE id=?").bind(teamId, f.id).run();
    expect((await invite(f)).status).toBe(409);
    await f.env.DB.prepare('UPDATE artifacts SET team_id=NULL WHERE id=?').bind(f.id).run();
    installEditionHooks({ workspaceSignInOnly: () => true });
    expect((await invite(f)).status).not.toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('revokes an initial invitation whose email send fails', async () => {
    const f = await fixture();
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('provider failed'));
    expect((await invite(f)).status).toBe(503);
    const link = emailedUrl(); // provider may have received the link before reporting failure.
    expect((await view(f, link)).status).not.toBe(200);
    now += hour;
    expect((await resend(f, link)).status).toBe(404);
  });

  it.each([
    ['en', 'Email me a new link'], ['ru', 'Отправить новую ссылку'],
    ['sv', 'Skicka en ny länk'], ['es', 'Enviarme un enlace nuevo'],
  ])('renders the expired-link controls in %s', async (lang, label) => {
    const f = await fixture(), first = await issued(f);
    now += hour;
    const response = await view(f, `${first.url}&lang=${lang}`);
    expect(await response.text()).toContain(label);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  });
});
