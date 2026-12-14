import type { Env } from '../types';
import { basePath } from '../base-path';
import { escapeHtml } from '../email';
import { theme } from '../web/theme';
import { invitationCatalogs, invitationLanguage } from './invitation-i18n';
import { invitationProofFields, type RenewalState, type VerifiedInvitation } from './invitations';

export function artifactInvitationPage(request: Request, env: Env, id: string,
  verified: VerifiedInvitation, state: RenewalState | 'expired') {
  const language = invitationLanguage(request, env), c = invitationCatalogs[language];
  const status = { expired: 410, ended: 410, sent: 200, cooldown: 429, failed: 503, active: 409 }[state];
  const title = c[`${state}Title`], body = c[`${state}Body`];
  const canResend = ['expired', 'failed', 'cooldown'].includes(state);
  const action = `${basePath(env)}/a/${id}/share/resend?lang=${language}`;
  // Native form submission deliberately requires a click; GETs and mail scanners do not send email.
  const form = canResend ? `<form method="post" action="${escapeHtml(action)}">${invitationProofFields.map(name =>
    `<input type="hidden" name="${name}" value="${escapeHtml(verified.proof[name])}">`).join('')}
    <button type="submit">${escapeHtml(c.resend)}</button></form>` : '';
  return new Response(`<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;padding:24px;background:${theme.sand};color:${theme.ink};font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:100%;max-width:480px;background:${theme.paper};border:1px solid ${theme.line};border-radius:16px;padding:clamp(24px,6vw,40px)}
h1{font-size:clamp(26px,5vw,32px);line-height:1.2;letter-spacing:-.02em;margin:0 0 18px;text-wrap:balance}p{margin:0;color:${theme.muted}}form{margin-top:28px}
button{width:100%;min-height:48px;padding:12px 18px;border:0;border-radius:10px;background:${theme.primary};color:${theme.paper};font:inherit;font-weight:600;cursor:pointer}
button:hover{background:${theme.primaryDeep}}button:focus-visible{outline:3px solid ${theme.ink};outline-offset:4px}::selection{background:${theme.line};color:${theme.ink}}
</style></head><body><main><h1>${escapeHtml(title)}</h1><p role="status">${escapeHtml(body)}</p>${form}</main></body></html>`, {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...(['cooldown', 'failed'].includes(state) ? { 'Retry-After': '60' } : {}),
    },
  });
}
