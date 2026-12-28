import type { Env } from '../types';
import { assertTenantWritable, editionAccountActiveSql, editionWorkspaceSignInOnly } from '../edition-hooks';
import { emailWrapper, escapeHtml, sendEmail } from '../email';
import { checkRateLimit } from '../ratelimit';
import { artifactUrl, type ArtifactRow } from './store';
import { invitationCatalogs, type InvitationLanguage } from './invitation-i18n';

const HOUR = 3_600_000;
const WEEK = 604_800_000;
const COOLDOWN = 60_000;
export const invitationProofFields = ['invite', 'expires', 'nonce', 'token'] as const;
type Proof = Record<typeof invitationProofFields[number], string>;
interface Invitation {
  id: string;
  artifact_id: string;
  sender_user_id: string;
  recipient_email: string;
  language: InvitationLanguage;
  created_at_ms: number;
  renew_until_ms: number;
  last_attempt_at_ms: number;
  title: string;
}
export interface VerifiedInvitation { invitation: Invitation; proof: Proof; expiresAt: number }
export class ArtifactInvitationError extends Error {
  constructor(readonly code: 'invalidEmail' | 'unavailable' | 'tooMany' | 'deliveryFailed', readonly status: number) {
    super(code);
  }
}

async function key(env: Env) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.DOC_SHARE_SECRET ?? env.API_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
function signingData(id: string, proof: Omit<Proof, 'token'>) {
  // This domain cannot be replayed as a legacy artifact token, embed token, or document token.
  return new TextEncoder().encode(`artifact-invitation:${id}:${proof.invite}:${proof.expires}:${proof.nonce}`);
}
async function newLink(env: Env, invitation: Invitation, issuedAt = Date.now()) {
  const expiresAt = issuedAt + HOUR;
  const fields = { invite: invitation.id, expires: String(expiresAt), nonce: crypto.randomUUID() };
  const signature = await crypto.subtle.sign('HMAC', await key(env), signingData(invitation.artifact_id, fields));
  const token = [...new Uint8Array(signature)].map(b => b.toString(16).padStart(2, '0')).join('');
  return { url: `${artifactUrl(env, invitation.artifact_id)}?${new URLSearchParams({ ...fields, token })}`, expiresAt };
}
async function deliver(env: Env, invitation: Invitation, url: string) {
  const c = invitationCatalogs[invitation.language] ?? invitationCatalogs.en;
  const title = invitation.title.replace(/[\r\n]/g, ' ');
  try {
    await sendEmail(env, {
      to: invitation.recipient_email, subject: c.emailSubject,
      text: `${c.emailIntro}\n${title}\n${url}\n\n${c.emailLifetime}\n${c.emailRenewal}`,
      html: emailWrapper(`<div style="padding:0 40px 32px"><p>${escapeHtml(c.emailIntro)}</p>
        <h1 style="font-size:24px">${escapeHtml(title)}</h1><p><a href="${escapeHtml(url)}">${escapeHtml(c.emailOpen)}</a></p>
        <p>${escapeHtml(c.emailLifetime)}</p><p>${escapeHtml(c.emailRenewal)}</p></div>`, { lang: invitation.language }),
    });
  } catch {
    // Never echo provider errors, addresses, or signed links into an anonymous response or log.
    throw new ArtifactInvitationError('deliveryFailed', 503);
  }
}

export async function createArtifactInvitation(env: Env, artifact: ArtifactRow, userId: string,
  email: unknown, language: InvitationLanguage) {
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email.trim())) {
    throw new ArtifactInvitationError('invalidEmail', 400);
  }
  if (artifact.user_id !== userId || artifact.team_id || artifact.visibility !== 'private' || editionWorkspaceSignInOnly(env)) {
    throw new ArtifactInvitationError('unavailable', 409);
  }
  await assertTenantWritable(env);
  if (!await checkRateLimit(env, `artifact-invite:${userId}`, 20, 3600)) throw new ArtifactInvitationError('tooMany', 429);
  const now = Date.now();
  const invitation: Invitation = { id: crypto.randomUUID(), artifact_id: artifact.id, sender_user_id: userId,
    recipient_email: email.trim(), language, created_at_ms: now, renew_until_ms: now + WEEK,
    last_attempt_at_ms: now, title: artifact.title };
  await env.DB.prepare(`INSERT INTO artifact_share_invitations
    (id,artifact_id,sender_user_id,recipient_email,language,created_at_ms,renew_until_ms,last_attempt_at_ms)
    VALUES (?,?,?,?,?,?,?,?)`).bind(invitation.id, artifact.id, userId, invitation.recipient_email, language, now, now + WEEK, now).run();
  const link = await newLink(env, invitation);
  try { await deliver(env, invitation, link.url); }
  catch (error) {
    // A provider may have accepted before its response was lost. Revoke this failed initial attempt.
    await env.DB.prepare('DELETE FROM artifact_share_invitations WHERE id=?').bind(invitation.id).run();
    throw error;
  }
  return { url: link.url, expires_at: Math.floor(link.expiresAt / 1000),
    renew_until: Math.floor(invitation.renew_until_ms / 1000), invitation_id: invitation.id, emailed: true };
}

/** Verify provenance independently of expiry. This proof may only authorize a resend, never an expired read. */
export async function verifyArtifactInvitation(env: Env, artifactId: string, values: URLSearchParams): Promise<VerifiedInvitation | null> {
  if (editionWorkspaceSignInOnly(env)) return null;
  const proof = Object.fromEntries(invitationProofFields.map(k => [k, values.get(k) ?? ''])) as Proof;
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const expiresAt = Number(proof.expires);
  if (!uuid.test(proof.invite) || !uuid.test(proof.nonce) || !/^\d{1,16}$/.test(proof.expires)
    || !Number.isSafeInteger(expiresAt) || !/^[a-f0-9]{64}$/.test(proof.token)) return null;
  const signature = Uint8Array.from(proof.token.match(/../g)!, b => parseInt(b, 16));
  if (!await crypto.subtle.verify('HMAC', await key(env), signature, signingData(artifactId, proof))) return null;
  const invitation = await env.DB.prepare(`SELECT i.*, a.title FROM artifact_share_invitations i
    JOIN artifacts a ON a.id=i.artifact_id JOIN users u ON u.id=i.sender_user_id
    WHERE i.id=? AND i.artifact_id=? AND a.user_id=i.sender_user_id
      AND a.team_id IS NULL AND a.visibility='private' AND u.status='active' AND ${editionAccountActiveSql('u')}`)
    .bind(proof.invite, artifactId).first<Invitation>();
  return invitation ? { invitation, proof, expiresAt } : null;
}

export type RenewalState = 'sent' | 'ended' | 'cooldown' | 'failed' | 'active';
export async function renewArtifactInvitation(env: Env, verified: VerifiedInvitation): Promise<RenewalState> {
  let now = Date.now();
  const { invitation, expiresAt } = verified;
  if (now >= invitation.renew_until_ms) return 'ended';
  if (now < expiresAt) return 'active';
  await assertTenantWritable(env);
  now = Date.now();
  if (now >= invitation.renew_until_ms) return 'ended';
  // Conditional D1 update is the per-invitation send claim. Concurrent clicks cannot both send.
  // A failure keeps the cooldown, including an uncertain provider response.
  const claimed = await env.DB.prepare(`UPDATE artifact_share_invitations SET last_attempt_at_ms=?
    WHERE id=? AND renew_until_ms>? AND last_attempt_at_ms<=? RETURNING id`)
    .bind(now, invitation.id, now, now - COOLDOWN).first();
  const issuedAt = Date.now();
  if (issuedAt >= invitation.renew_until_ms) return 'ended';
  if (!claimed) return 'cooldown';
  const link = await newLink(env, invitation, issuedAt);
  if (Date.now() >= invitation.renew_until_ms) return 'ended';
  try { await deliver(env, invitation, link.url); return 'sent'; }
  catch (error) { if (error instanceof ArtifactInvitationError) return 'failed'; throw error; }
}
