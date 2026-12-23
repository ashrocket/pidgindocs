import { questionReply, QUESTION_REPLY_CSS, QUESTION_REPLY_JS } from "./question-reply";
import { resourceSharingControl, resourceSharingScript, resourceSharingStyles, type GovernedAccess } from "./resource-sharing";
import { oauthConnectionsPanel, OAUTH_CONNECTIONS_JS, OAUTH_CONNECTIONS_CSS } from "./oauth-connections";
import type { CommuteBriefingListItem } from "../commute/store";
import type { SetupStatus } from "../setup/status";
import type { Env } from "../types";
import { linkSegments } from "../short-links";
import { appPath, clientBase, routePath } from "../base-path";
import { editionProductName } from "../edition-hooks";
import { productText, contentAttribute, editionSlug } from "../wire-names";
import { compileDesignSystem } from "../documents/design-system";
import { BUILTIN_DESIGN_SYSTEMS } from "../documents/styles";
import { navButton, navStar } from "./nav-shell";
import { appShellCss, appShellHeader } from "./app-shell";
import type { ShellConfig } from "./app-shell";
import { settingsPanel } from "./settings-panel";
import { themeVars as theme } from "./theme";
import { pageHeaders } from "../page-csp";
import { AUDIO_REPLY_CSS, audioReplyScript } from "../assignments/web";
import { COMMUTE_SCRIPT_MODEL, COMMUTE_SPEECH_MODEL } from "../ai/tiers";

export interface TeamUpdateItem {
  id: string;
  kind: string;
  event_type: string | null;
  title: string;
  body: string | null;
  link: string | null;
  created_at: string;
  read: boolean;
}

// The badge for each kind of update; the title and body are names and text from the team.
const TEAM_UPDATE_BADGES: Record<string, string> = {
  "member.joined": "Joined",
  "question.replied": "Reply",
  "handoff.posted": "Handoff",
};

function teamUpdatesSection(items: TeamUpdateItem[], base: string): string {
  if (!items.length) return "";
  const unread = items.filter((item) => !item.read).length;
  const rows = items.map((item) => {
    const badge = item.kind === "system" ? "Reminder" : TEAM_UPDATE_BADGES[item.event_type ?? ""] ?? "Team";
    // Links are made by the server and always stay on this site.
    const link = item.link && item.link.startsWith("/") && !item.link.startsWith("//") && !item.link.startsWith("/\\") ? appPath(base, item.link) : null;
    const title = `<span ${contentAttribute()}>${esc(item.title)}</span>`;
    return `<li class="${item.read ? "" : "unread"}" data-update-id="${esc(item.id)}">
      <span class="badge status">${badge}</span>
      <div class="team-update-text">
        ${link ? `<a href="${esc(link)}" data-on-click="markUpdate" data-update-action="read">${title}</a>` : `<strong>${title}</strong>`}
        ${item.body ? `<div class="body-preview"><span ${contentAttribute()}>${esc(item.body.slice(0, 200))}</span></div>` : ""}
      </div>
      <span class="dim ts" data-ts="${esc(item.created_at)}">${esc(item.created_at)}</span>
      <span style="white-space:nowrap">
        ${item.read ? "" : `<button type="button" class="update-btn update-read" data-on-click="markUpdate" data-update-action="read">Mark read</button>`}
        <button type="button" class="update-btn" data-on-click="markUpdate" data-update-action="dismiss">Dismiss</button>
      </span>
    </li>`;
  }).join("");
  return `<section class="team-updates" aria-labelledby="team-updates-heading">
  <h2 id="team-updates-heading" tabindex="-1"><span>Team updates</span><span class="unread-badge"${unread ? "" : " hidden"}>${unread}</span></h2>
  <ul>${rows}</ul>
</section>`;
}

// These two pages pad the body, so the header reaches back out to the window edges.
const INSET_SHELL_CSS = "body{padding:0 1rem 2rem}.app-shell{margin:0 -1rem 1.5rem}";

export function inboxPage(messages: any[], filters: { typeFilter?: string; unreadOnly?: boolean; offset?: number; hasMore?: boolean; instanceCount?: number; pendingCount?: number; projectFilter?: string; repliedFilter?: string; sourceFilter?: string; teamUpdates?: TeamUpdateItem[]; base?: string; shell?: ShellConfig } = {}): Response {
  const { typeFilter = "", unreadOnly = false, offset = 0, hasMore = false, instanceCount, pendingCount, projectFilter = "", repliedFilter = "", sourceFilter = "", teamUpdates = [], base = "", shell } = filters;
  const nonce = crypto.randomUUID();
  const unreadCount = messages.filter((m: any) => !m.read).length;
  // In the script below, the unread-count block stays after keyNav on purpose. scripts/extract-web-labels.mjs
  // numbers each ${...} in this template by position, and the stored label for keyNav's outline colour carries that number.
  const rows = messages
    .map(
      (m: any) => {
        const isUnread = !m.read;
        const isUrgent = m.priority === "urgent";
        const rawBody = m.body ? m.body.replace(/<[^>]*>/g, "") : "";
        const bodySnippet = rawBody ? esc(rawBody.slice(0, 120)) : "";
        const hasMore = rawBody.length > 120;
        const visualCount = Number(m.visual_count || 0);
        const replySection = m.type === "question" ? questionReply(m) : "";
        return `<tr class="${[isUnread ? "unread" : "", isUrgent ? "urgent" : ""].filter(Boolean).join(" ")}" id="row-${m.id}">
          <td><span class="badge ${m.type}${m.type === "question" && m.reply ? " answered" : ""}">${m.type === "question" && m.reply ? "answered" : m.type}</span></td>
          <td>
            ${m.type === "document"
              ? `<a href="${appPath(base, `/${m.interactive ? "idoc" : "docs"}/${m.link_segment ?? m.id}`)}" data-dnav-title="${esc(m.title)}">${isUrgent ? '<span class="priority-dot"></span>' : ""}<span ${contentAttribute()}>${esc(m.title)}</span></a>`
              : `<strong><a href="${appPath(base, `/messages/${m.link_segment ?? m.id}`)}" data-dnav-title="${esc(m.title)}">${isUrgent ? '<span class="priority-dot"></span>' : ""}<span ${contentAttribute()}>${esc(m.title)}</span></a></strong>`}
            ${visualCount > 0 ? `<span class="visual-count">${visualCount} visual${visualCount === 1 ? "" : "s"}</span>` : ""}
            ${bodySnippet ? `<div class="body-preview" id="preview-${m.id}"><span ${contentAttribute()}>${bodySnippet}</span>${hasMore ? `<span class="more-link" data-on-click="expand" data-id="${esc(m.id)}">… <span style="color:${theme.accent};cursor:pointer">more</span></span>` : ""}</div>
            ${hasMore ? `<div class="body-full" id="full-${m.id}" style="display:none"><span ${contentAttribute()}>${esc(rawBody)}</span></div>` : ""}` : ""}
            ${m.source_url ? `<div class="source-link"><a href="${esc(m.source_url)}" target="_blank" rel="noopener">↗ ${esc(m.source_url.replace(/^https?:\/\//, "").slice(0, 60))}</a></div>` : ""}
            ${replySection}
          </td>
          <td class="dim">${esc(m.instance_project)}</td>
          <td class="dim" title="${esc(m.instance_source || "")} · ${esc(m.instance_session_id || "")}">${esc(m.instance_model)}</td>
          <td class="dim ts" data-ts="${setupDate(m.created_at).toISOString()}" title="${setupDate(m.created_at).toLocaleString()}">${setupDate(m.created_at).toLocaleString()}</td>
          <td style="white-space:nowrap">
            ${!isUnread ? `<button class="unread-btn" data-on-click="unread" data-id="${esc(m.id)}" title="Mark unread">●</button>` : ""}
            <button class="pri-btn" data-on-click="priority" data-id="${esc(m.id)}" data-priority="${esc(m.priority)}" title="${isUrgent ? "Downgrade to normal" : "Upgrade to urgent"}">${isUrgent ? "↓" : "↑"}</button>
            <button class="del-btn" data-on-click="remove" data-id="${esc(m.id)}" title="Delete">✕</button>
          </td>
        </tr>`;
      }
    )
    .join("");

  return new Response(
    `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${editionProductName()} - Inbox</title>
<style>
  body{font-family:Inter,-apple-system,sans-serif;background:${theme.sand};color:${theme.ink};margin:0;padding:2rem}
  #inbox-status{order:3;flex-basis:100%;margin:0}
  .header{display:flex;justify-content:space-between;align-items:center;max-width:900px;margin:0 auto 2rem;gap:1rem;flex-wrap:wrap}
  h1{font-size:1.5rem;color:${theme.ink};margin:0}
  a{color:${theme.primary};text-decoration:none}a:hover{text-decoration:underline}
  table{width:100%;max-width:900px;margin:0 auto;border-collapse:collapse;font-size:.88rem}
  th{text-align:left;padding:.5rem .75rem;background:${theme.ink};color:${theme.sand};font-size:.75rem;
    text-transform:uppercase;letter-spacing:.04em;position:sticky;top:0;z-index:5}
  th:first-child{border-radius:6px 0 0 0}th:last-child{border-radius:0 6px 0 0}
  td{padding:.55rem .75rem;border-bottom:1px solid ${theme.line}}
  .dim{color:${theme.dim}}
  .badge{display:inline-block;padding:.1rem .4rem;border-radius:3px;font-size:.72rem;
    font-weight:600;text-transform:uppercase}
  .badge.message{background:${theme.badgeMessageBg};color:${theme.badgeMessageText}}
  .badge.question{background:${theme.badgeQuestionBg};color:${theme.badgeQuestionText}}
  .badge.document{background:${theme.badgeDocumentBg};color:${theme.muted}}
  .badge.status{background:${theme.badgeStatusBg};color:${theme.badgeStatusText}}
  .badge.answered{background:${theme.badgeAnsweredBg};color:${theme.badgeAnsweredText}}
  .empty{text-align:center;color:${theme.dim};padding:3rem;font-size:.95rem}
  .body-preview{color:${theme.dim};font-size:.82rem;margin-top:.25rem;line-height:1.4}
  .visual-count{display:inline-block;margin-left:.45rem;padding:.08rem .4rem;border-radius:999px;background:${theme.badgeStatusBg};color:${theme.badgeStatusText};font-size:.68rem;font-weight:650;vertical-align:middle}
  .source-link{font-size:.78rem;margin-top:.25rem}
  .source-link a{color:${theme.badgeStatusText};text-decoration:none}
  .source-link a:hover{text-decoration:underline}
  .body-full{color:${theme.ink};font-size:.88rem;margin-top:.35rem;line-height:1.6;
    white-space:pre-wrap;word-break:break-word;background:rgba(43,31,24,.04);
    padding:.5rem .7rem;border-radius:6px;border-left:2px solid rgba(43,31,24,.12)}
  ${QUESTION_REPLY_CSS}
  .reply-form{display:flex;gap:.4rem;margin-top:.5rem;align-items:center}
  .reply-input{flex:1;padding:.4rem .6rem;border:1px solid ${theme.line};border-radius:5px;font-size:.82rem;background:${theme.paper}}
  .reply-btn{padding:.4rem .8rem;background:${theme.primary};color:${theme.paper};border:none;border-radius:5px;
    font-size:.78rem;font-weight:600;cursor:pointer;white-space:nowrap}
  .reply-btn:hover{background:${theme.primaryDeep}}
  .reply-btn:disabled{opacity:.6;cursor:wait}
  .reply-done{margin-top:.4rem;font-size:.82rem;color:${theme.badgeAnsweredText};background:${theme.badgeAnsweredBg};padding:.35rem .6rem;border-radius:5px}
  .reply-label{font-weight:600}
  tr.unread td{background:${theme.paper}}
  tr.unread{border-left:3px solid ${theme.accent}}
  tr.urgent td{background:#FFF8F5}
  tr.urgent{border-left:3px solid ${theme.accent}}
  tr.unread.urgent td{background:#FFF5F0}
  .priority-dot{display:inline-block;width:7px;height:7px;border-radius:50%;
    background:${theme.accent};margin-right:.35rem;vertical-align:middle}
  .unread-badge[hidden]{display:none!important}
  .unread-badge{display:inline-block;background:${theme.accent};color:#fff;border-radius:999px;
    font-size:.72rem;font-weight:700;padding:.1rem .5rem;vertical-align:middle;margin-left:.45rem}
  .mark-read-btn{padding:.35rem .75rem;background:transparent;border:1px solid ${theme.accent};
    color:${theme.accent};border-radius:5px;font-size:.78rem;font-weight:600;cursor:pointer}
  .mark-read-btn:hover{background:${theme.accent};color:#fff}
  .filter-bar{display:flex;gap:.6rem;align-items:center;max-width:900px;margin:0 auto 1rem;flex-wrap:wrap}
  .filter-bar input[type=search]{padding:.35rem .65rem;border:1px solid ${theme.borderLight};border-radius:5px;
    font-size:.82rem;background:#fff;color:${theme.ink};min-width:160px;outline:none}
  .filter-bar select,.filter-bar button{padding:.35rem .65rem;border:1px solid ${theme.borderLight};border-radius:5px;
    font-size:.82rem;background:#fff;color:${theme.ink};cursor:pointer}
  .filter-bar button{background:${theme.ink};color:#fff;border-color:${theme.ink}}
  .filter-bar button:hover{background:${theme.primaryDeep}}
  .filter-pill{display:inline-flex;align-items:center;gap:.35rem;padding:.2rem .6rem;
    border-radius:999px;background:${theme.badgeQuestionBg};color:${theme.accent};font-size:.78rem;font-weight:600}
  .del-btn,.unread-btn,.pri-btn{background:none;border:none;cursor:pointer;font-size:.85rem;
    padding:.1rem .35rem;border-radius:3px;opacity:0}
  .del-btn{color:${theme.dim}}
  .unread-btn{color:${theme.dim};font-size:.65rem}
  .pri-btn{color:${theme.dim};font-size:.8rem}
  tr:hover .del-btn,tr:hover .unread-btn,tr:hover .pri-btn{opacity:1}
  tr.key-active{outline:2px solid ${theme.accent}}
  .del-btn:hover{background:${theme.badgeQuestionBg};color:${theme.accent}}
  .unread-btn:hover{background:${theme.badgeStatusBg};color:${theme.badgeStatusText}}
  .pri-btn:hover{background:${theme.badgeQuestionBg};color:${theme.badgeQuestionText}}
  .new-banner{display:none;position:sticky;top:0;z-index:10;background:${theme.accent};color:#fff;
    text-align:center;padding:.5rem;font-size:.85rem;font-weight:600;cursor:pointer}
  .new-banner.show{display:block}
  .new-banner:hover{background:${theme.primaryDeep}}
  .team-updates{max-width:900px;margin:0 auto 1.5rem}
  .team-updates h2{font-size:1.05rem;margin:0 0 .5rem}
  .team-updates ul{list-style:none;margin:0;padding:0;border-top:1px solid ${theme.line}}
  .team-updates li{display:flex;gap:.75rem;align-items:flex-start;padding:.55rem .75rem;border-bottom:1px solid ${theme.line};font-size:.88rem}
  .team-updates li.unread{background:${theme.paper};border-left:3px solid ${theme.accent}}
  .team-update-text{flex:1;min-width:0}
  .update-btn{background:none;border:1px solid ${theme.borderLight};border-radius:5px;padding:.2rem .5rem;font-size:.75rem;cursor:pointer;color:${theme.ink}}
  .update-btn:hover{background:${theme.badgeStatusBg}}
${shell ? appShellCss(shell.brand) + INSET_SHELL_CSS : ""}</style></head><body>
${shell ? appShellHeader({ ...shell, base, active: "inbox" }) : ""}<div class="new-banner" id="new-banner" data-on-click="reload">New messages — click to refresh</div>
  <div class="header">
  <p id="inbox-status" role="status" tabindex="-1"></p>
  <h1>${shell ? "Inbox" : editionProductName()}${messages.length > 0 && unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : ""}</h1>
  <div style="display:flex;gap:.75rem;align-items:center;flex-wrap:wrap">
    ${unreadCount > 0 ? `<button class="mark-read-btn" data-on-click="markAllRead">Mark all messages read</button>` : ""}
    ${shell ? "" : `<a href="${appPath(base, "/workspace")}">Workspace</a>
    <a href="${appPath(base, "/toc")}">Documents</a>
    <a href="${appPath(base, "/audio")}">Audio</a>
    <a href="${appPath(base, "/registry")}">Instances${instanceCount != null && instanceCount > 0 ? ` <span style="background:${theme.badgeAnsweredText};color:#fff;border-radius:9px;padding:.05rem .4rem;font-size:.72rem;font-weight:700">${instanceCount}</span>` : ""}</a>
    <a href="${appPath(base, "/stats")}">Stats</a>
    <a href="${appPath(base, "/profile")}">Profile</a>
    <a href="${appPath(base, "/setup")}">Setup</a>
    <a href="${appPath(base, "/auth/logout")}">Logout</a>
    ${navButton()}`}
  </div>
</div>
<div class="filter-bar" style="margin-bottom:.25rem">
  <input type="search" id="inbox-search" placeholder="Search messages…" data-on-input="search" style="flex:1;min-width:180px">
</div>
<form class="filter-bar" method="GET" action="${appPath(base, "/inbox")}">
  <select name="type" data-on-change="submitForm">
    <option value="" ${!typeFilter ? "selected" : ""}>All types</option>
    <option value="message" ${typeFilter === "message" ? "selected" : ""}>Messages</option>
    <option value="question" ${typeFilter === "question" ? "selected" : ""}>Questions</option>
    <option value="status" ${typeFilter === "status" ? "selected" : ""}>Status</option>
    <option value="document" ${typeFilter === "document" ? "selected" : ""}>Documents</option>
  </select>
  <input type="text" name="project" placeholder="Project…" value="${esc(projectFilter)}" style="width:120px;padding:.35rem .6rem;border:1px solid ${theme.borderLight};border-radius:5px;font-size:.82rem" data-on-change="submitForm">
  <input type="text" name="source" placeholder="Source…" value="${esc(sourceFilter)}" style="width:100px;padding:.35rem .6rem;border:1px solid ${theme.borderLight};border-radius:5px;font-size:.82rem" data-on-change="submitForm">
  <label style="display:flex;align-items:center;gap:.3rem;font-size:.82rem;cursor:pointer">
    <input type="checkbox" name="unread" value="true" ${unreadOnly ? "checked" : ""} data-on-change="submitForm"> Unread only
  </label>
  <a href="${appPath(base, "/inbox?type=question&replied=false")}" style="font-size:.78rem;padding:.35rem .6rem;border-radius:5px;background:${theme.badgeQuestionBg};color:${theme.badgeQuestionText};font-weight:600;text-decoration:none">Pending questions${pendingCount != null && pendingCount > 0 ? ` <span style="background:${theme.badgeQuestionText};color:#fff;border-radius:9px;padding:.05rem .4rem;font-size:.7rem;font-weight:700">${pendingCount}</span>` : ""}</a>
  ${typeFilter || unreadOnly || projectFilter || repliedFilter || sourceFilter ? `<a href="${appPath(base, "/inbox")}" style="font-size:.78rem;color:${theme.accent}">Clear filters</a>` : ""}
</form>
${offset === 0 ? teamUpdatesSection(teamUpdates, base) : ""}
${
  messages.length === 0 && offset === 0
    ? '<div class="empty">No messages yet. Your Claude sessions will post here.</div>'
    : messages.length === 0
      ? '<div class="empty">No messages match the current filters.</div>'
      : `<table>
          <thead><tr><th>Type</th><th>Title</th><th>Project</th><th>Model</th><th>Time</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`
}
${(() => {
  const params = new URLSearchParams();
  if (typeFilter) params.set("type", typeFilter);
  if (projectFilter) params.set("project", projectFilter);
  if (unreadOnly) params.set("unread", "true");
  if (repliedFilter) params.set("replied", repliedFilter);
  const pageUrl = appPath(base, "/inbox" + (params.toString() ? "?" + params.toString() : ""));
  const prevOffset = Math.max(0, offset - 50);
  const nextOffset = offset + 50;
  if (!hasMore && offset === 0) return "";
  return `<div style="display:flex;gap:.75rem;justify-content:center;padding:1rem;max-width:900px;margin:0 auto">
    ${offset > 0 ? `<a href="${pageUrl}${pageUrl.includes("?") ? "&" : "?"}offset=${prevOffset}" style="color:${theme.accent};text-decoration:none;font-size:.88rem">← Newer</a>` : ""}
    ${offset > 0 ? `<span style="font-size:.82rem;color:${theme.dim}">Page ${Math.floor(offset / 50) + 1}</span>` : ""}
    ${hasMore ? `<a href="${pageUrl}${pageUrl.includes("?") ? "&" : "?"}offset=${nextOffset}" style="color:${theme.accent};text-decoration:none;font-size:.88rem">Older →</a>` : ""}
  </div>`;
})()}
<script nonce="${nonce}">
${clientBase(base)}
${QUESTION_REPLY_JS}
document.addEventListener('app:reply-saved',function(event){
  var detail=event.detail,message=detail&&detail.message;
  if(!message||typeof message.reply!=='string')return;
  var row=document.getElementById('row-'+detail.id);if(!row)return;
  var badge=row.querySelector('.badge.question');
  if(badge){badge.classList.add('answered');badge.textContent='answered';}
  if(typeof message.read==='boolean')row.classList.toggle('unread',!message.read);
});
function inboxStatus(message){var el=document.getElementById("inbox-status");if(el)el.textContent=message;}
function filterRows(query) {
  var q = query.toLowerCase().trim();
  var rows = document.querySelectorAll('tbody tr');
  var visible = 0;
  rows.forEach(function(row) {
    var text = row.textContent.toLowerCase();
    var show = !q || text.includes(q);
    row.style.display = show ? '' : 'none';
    if (show) visible++;
  });
}
function expandBody(messageId) {
  var preview = document.getElementById('preview-' + messageId);
  var full = document.getElementById('full-' + messageId);
  if (preview) preview.style.display = 'none';
  if (full) full.style.display = 'block';
  var row = document.getElementById('row-' + messageId);
  if (row && row.classList.contains('unread')) {
    row.classList.remove('unread');
    fetch(APP_BASE + '/api/messages/' + messageId, { method: 'PATCH', credentials: 'same-origin' }).catch(function(){});
  }
}
async function markUnread(messageId, btn) {
  btn.disabled = true;
  try {
    var res = await fetch(APP_BASE + '/api/messages/' + messageId, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ read: false })
    });
    if (res.ok) {
      var row = document.getElementById('row-' + messageId);
      if (row) { row.classList.add('unread'); btn.remove(); }
    } else { btn.disabled = false; }
  } catch (e) { btn.disabled = false; }
}
async function togglePriority(messageId, currentPriority, btn) {
  var newPriority = currentPriority === 'urgent' ? 'normal' : 'urgent';
  btn.disabled = true;
  try {
    var res = await fetch(APP_BASE + '/api/messages/' + messageId + '/priority', {
      method: 'PATCH', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: newPriority }),
    });
    if (res.ok) {
      var row = document.getElementById('row-' + messageId);
      if (row) {
        if (newPriority === 'urgent') { row.classList.add('urgent'); btn.textContent = '↓'; btn.title = 'Downgrade to normal'; }
        else { row.classList.remove('urgent'); btn.textContent = '↑'; btn.title = 'Upgrade to urgent'; }
        btn.dataset.priority = newPriority;
      }
    }
  } catch (e) {}
  btn.disabled = false;
}
async function deleteMessage(messageId, btn) {
  btn.disabled = true;
  try {
    var res = await fetch(APP_BASE + '/api/messages/' + messageId, { method: 'DELETE', credentials: 'same-origin' });
    if (res.ok) {
      var row = document.getElementById('row-' + messageId);
      if (row) row.remove();
    } else { btn.disabled = false; }
  } catch (e) { btn.disabled = false; }
}
async function markUpdate(control, action) {
  var row = control.closest('li');
  if (!row) return;
  var button = control.matches('button') ? control : null;
  var wasFocused=button&&document.activeElement===button;
  if (button) button.disabled = true;
  try {
    // keepalive: following the update's link must not cancel marking it read.
    var res = await fetch(APP_BASE+'/api/inbox/' + encodeURIComponent(row.dataset.updateId) + '/' + action, { method: 'POST', credentials: 'same-origin', keepalive: true });
    if (!res.ok) { if (button) button.disabled = false; inboxStatus('Couldn’t update the team notification. Try again.'); return; }
    var restoreFocus=wasFocused&&(document.activeElement===button||document.activeElement===document.body);
    var neighbor=row.nextElementSibling||row.previousElementSibling;
    var target=action==='dismiss'?neighbor?.querySelector('a,button'):row.querySelector('.update-btn:not(.update-read)');
    if (action === 'dismiss') row.remove();
    else {row.classList.remove('unread');var read=row.querySelector('.update-read');if(read)read.remove();}
    var count=document.querySelectorAll('.team-updates li.unread').length;
    var badge=document.querySelector('#team-updates-heading .unread-badge');if(badge){badge.textContent=String(count);badge.hidden=count===0;}
    if(restoreFocus)(target||document.getElementById('team-updates-heading')).focus();
    inboxStatus(action==='dismiss'?'Team update dismissed.':'Team update marked read.');
  } catch (e) { if (button) button.disabled = false; inboxStatus('Couldn’t update the team notification. Try again.'); }
}
async function markAllRead() {
  var btn = document.querySelector('.mark-read-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Marking...'; }
  try {
    var res = await fetch(APP_BASE + '/api/messages/read-all', { method: 'PATCH', credentials: 'same-origin' });
    if (res.ok) { location.reload(); }
    else if (btn) { btn.disabled = false; btn.textContent = 'Mark all messages read'; }
  } catch (e) { if (btn) { btn.disabled = false; btn.textContent = 'Mark all messages read'; } }
}
(function stampRelTimes() {
  function relTime(iso) {
    var delta = (Date.now() - new Date(iso).getTime()) / 1000;
    if (delta < 60) return 'just now';
    if (delta < 3600) return Math.floor(delta / 60) + 'm ago';
    if (delta < 86400) return Math.floor(delta / 3600) + 'h ago';
    if (delta < 86400 * 7) return Math.floor(delta / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString();
  }
  document.querySelectorAll('td.ts').forEach(function(td) {
    td.textContent = relTime(td.dataset.ts);
  });
  setInterval(function() {
    document.querySelectorAll('td.ts').forEach(function(td) {
      td.textContent = relTime(td.dataset.ts);
    });
  }, 60000);
})();
(function keyNav() {
  var rows = [];
  var cur = -1;
  function getRows() { return Array.from(document.querySelectorAll('tbody tr[id^="row-"]')); }
  function highlight(idx) {
    rows = getRows();
    if (cur >= 0 && rows[cur]) rows[cur].classList.remove('key-active');
    cur = Math.max(0, Math.min(idx, rows.length - 1));
    if (rows[cur]) {
      rows[cur].classList.add('key-active');
      rows[cur].scrollIntoView({ block: 'nearest' });
    }
  }
  function rowId(row) { return row.id.replace('row-', ''); }
  document.addEventListener('keydown', function(e) {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    rows = getRows();
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); highlight(cur < 0 ? 0 : cur + 1); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); highlight(cur <= 0 ? 0 : cur - 1); }
    else if ((e.key === 'Enter' || e.key === 'o') && cur >= 0 && rows[cur]) {
      var id = rowId(rows[cur]);
      var more = document.getElementById('preview-' + id);
      if (more) expandBody(id);
    } else if (e.key === 'r' && cur >= 0 && rows[cur]) {
      var id = rowId(rows[cur]);
      var inp = document.getElementById('reply-input-' + id);
      if (inp) { inp.focus(); e.preventDefault(); }
    } else if (e.key === 'd' && cur >= 0 && rows[cur]) {
      var btn = rows[cur].querySelector('.del-btn');
      if (btn) { deleteMessage(rowId(rows[cur]), btn); }
    } else if (e.key === 'p' && cur >= 0 && rows[cur]) {
      var priBtnEl = rows[cur].querySelector('.pri-btn');
      if (priBtnEl) { priBtnEl.click(); }
    } else if (e.key === '?') {
      alert('Keyboard shortcuts: j/k=navigate, Enter=expand, r=reply, d=delete, p=toggle priority');
    }
  });
})();
(function startPolling() {
  var previousUnread = null;
  function poll() {
    fetch(APP_BASE + '/api/messages?limit=1', { credentials: 'same-origin' })
      .then(function(r) {
        if(!r.ok)return;var c = parseInt(r.headers.get('X-Unread-Count') || '0', 10);
        if(previousUnread!==null&&c!==previousUnread)document.getElementById('new-banner').classList.add('show');previousUnread=c;
      })
      .catch(function(){});
  }
  poll();
  setInterval(poll, 30000);
})();
(function wireHandlers() {
  var clicks = {
    markUpdate: function(el) { markUpdate(el, el.dataset.updateAction); },
    expand: function(el) { expandBody(el.dataset.id); },
    unread: function(el) { markUnread(el.dataset.id, el); },
    priority: function(el) { togglePriority(el.dataset.id, el.dataset.priority, el); },
    remove: function(el) { deleteMessage(el.dataset.id, el); },
    reload: function() { location.reload(); },
    markAllRead: function() { markAllRead(); }
  };
  var keys = {};
  var inputs = { search: function(el) { filterRows(el.value); } };
  var changes = { submitForm: function(el) { if (el.form) el.form.submit(); } };
  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-click]') : null;
    if (el && clicks[el.dataset.onClick]) clicks[el.dataset.onClick](el, e);
  });
  document.addEventListener('keydown', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-keydown]') : null;
    if (el && keys[el.dataset.onKeydown]) keys[el.dataset.onKeydown](el, e);
  });
  document.addEventListener('input', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-input]') : null;
    if (el && inputs[el.dataset.onInput]) inputs[el.dataset.onInput](el, e);
  });
  document.addEventListener('change', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-change]') : null;
    if (el && changes[el.dataset.onChange]) changes[el.dataset.onChange](el, e);
  });
})();
</script>
</body></html>`,
    { headers: pageHeaders(nonce) }
  );
}

export function tocPage(docs: any[], teams: Array<{ id: string; name: string }> = [], base = "", shell?: ShellConfig, access?: GovernedAccess): Response {
  const nonce = crypto.randomUUID();
  const rows = docs
    .map(
      (d: any) =>
        `<div class="doc-card" data-id="${esc(d.id)}" data-dnav-host data-dnav-title="${esc(d.title)}">
          <div class="doc-header">
            <span class="badge ${d.public || d.sharing === "shared" ? "public" : "private"}">${d.public ? "Public" : d.sharing === "shared" ? "Shared" : "Private"}</span>
            <span class="doc-title" ${contentAttribute()}>${esc(d.title)}</span>
            ${navStar({ kind: "doc", id: String(d.id), title: String(d.title) }, true)}
          </div>
          <div class="doc-meta">
            ${esc(d.instance_project)} &middot; ${esc(d.instance_model)} &middot; <span class="ts" data-ts="${d.created_at + "Z"}" title="${new Date(d.created_at + "Z").toLocaleString()}">${new Date(d.created_at + "Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</span>
          </div>
          <div class="doc-actions">
            <a href="${appPath(base, `/${d.interactive ? "idoc" : "docs"}/${esc(d.id)}`)}" class="btn btn-view" data-dnav-title="${esc(d.title)}">View</a>
            <button class="share-link" data-doc-id="${esc(d.id)}" data-on-click="share">↗ share</button>
            ${resourceSharingControl("document", String(d.id), d.sharing, d.team_id, teams, access)}
          </div>
          <div class="link-output" id="link-${esc(d.id)}" style="display:none">
            <input type="text" readonly class="link-field">
            <button class="share-link" data-on-click="copy">copy</button>
            <span class="link-expiry"></span>
          </div>
        </div>`
    )
    .join("");

  return new Response(
    `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${editionProductName()} - Documents</title>
<style>
  ${resourceSharingStyles}
  body{font-family:Inter,-apple-system,sans-serif;background:${theme.sand};color:${theme.ink};margin:0;padding:2rem}
  .header{display:flex;justify-content:space-between;align-items:center;max-width:700px;margin:0 auto 2rem;gap:1rem;flex-wrap:wrap}
  h1{font-size:1.5rem;color:${theme.ink};margin:0}
  .header-links a{color:${theme.primary};text-decoration:none;margin-left:1.2rem;font-size:.88rem}
  .header-links a:hover{text-decoration:underline}
  .doc-card{background:${theme.paper};border-radius:10px;padding:1.2rem 1.5rem;margin:0 auto 1rem;max-width:700px;
    box-shadow:0 1px 8px rgba(43,31,24,.06)}
  .doc-header{display:flex;align-items:center;gap:.6rem;margin-bottom:.35rem}
  .doc-title{font-weight:600;font-size:.95rem;color:${theme.ink}}
  .doc-meta{color:${theme.dim};font-size:.78rem;margin-bottom:.75rem}
  .badge{display:inline-block;padding:.1rem .45rem;border-radius:3px;font-size:.68rem;
    font-weight:600;text-transform:uppercase;letter-spacing:.03em}
  .badge.public{background:${theme.badgeAnsweredBg};color:${theme.badgeAnsweredText}}
  .badge.private{background:${theme.badgeDocumentBg};color:${theme.muted}}
  .doc-actions{display:flex;gap:.5rem;flex-wrap:wrap}
  .btn{padding:.4rem .9rem;border-radius:5px;font-size:.8rem;font-weight:600;cursor:pointer;
    border:none;text-decoration:none;display:inline-block}
  .btn-view{background:${theme.ink};color:${theme.paper}}
  .btn-view:hover{background:${theme.primaryDeep}}
  .share-link{background:none;border:none;color:${theme.dim};cursor:pointer;padding:0;font-size:.75rem;
    font-family:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:3px}
  .share-link:hover{color:${theme.primary}}
  .share-link:disabled{opacity:.55;cursor:wait}
  .link-output{margin-top:.5rem;display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
  .link-field{flex:1;min-width:160px;padding:.3rem .5rem;border:1px solid ${theme.line};border-radius:4px;
    font-size:.72rem;font-family:monospace;color:${theme.ink};background:${theme.paper}}
  .link-expiry{font-size:.68rem;color:${theme.dim}}
  .empty{text-align:center;color:${theme.dim};padding:3rem;font-size:.95rem}
  .toast{position:fixed;bottom:2rem;left:50%;transform:translateX(-50%);background:${theme.ink};
    color:${theme.sand};padding:.6rem 1.2rem;border-radius:6px;font-size:.82rem;opacity:0;
    transition:opacity .3s;pointer-events:none}
  .toast.show{opacity:1}
${shell ? appShellCss(shell.brand) + INSET_SHELL_CSS : ""}</style></head><body>
${shell ? appShellHeader({ ...shell, base, active: "library" }) : ""}<div class="header">
  <h1>Documents</h1>
  ${shell ? "" : `<div class="header-links"><a href="${appPath(base, "/inbox")}">Inbox</a><a href="${appPath(base, "/workspace")}">Workspace</a><a href="${appPath(base, "/audio")}">Audio</a><a href="${appPath(base, "/profile")}">Profile</a><a href="${appPath(base, "/setup")}">Setup</a><a href="${appPath(base, "/auth/logout")}">Logout</a>${navButton()}</div>`}
</div>
${
  docs.length === 0
    ? '<div class="empty">No documents yet.</div>'
    : rows
}
<div class="toast" id="toast">Copied!</div>
${resourceSharingScript.replace("<script>", `<script nonce="${nonce}">`)}
<script nonce="${nonce}">
${clientBase(base)}
async function generateLink(btn) {
  var docId = btn.dataset.docId;
  if (!docId) return;
  btn.disabled = true;
  btn.textContent = '…';
  try {
    var res = await fetch(APP_BASE + '/api/docs/' + encodeURIComponent(docId) + '/share', { method: 'POST', credentials: 'same-origin' });
    var data = await res.json();
    if (!data.ok) {
      btn.textContent = '↗ share';
      btn.disabled = false;
      return;
    }
    var output = document.getElementById('link-' + docId);
    output.style.display = 'flex';
    output.querySelector('.link-field').value = data.data.url;
    output.querySelector('.link-expiry').textContent = 'exp. ' + new Date(data.data.expires_at).toLocaleTimeString();
    btn.textContent = '↺ refresh';
    btn.disabled = false;
  } catch (e) {
    btn.textContent = '↗ share';
    btn.disabled = false;
  }
}
function copyLink(btn) {
  var field = btn.parentElement.querySelector('.link-field');
  navigator.clipboard.writeText(field.value);
  var toast = document.getElementById('toast');
  toast.classList.add('show');
  setTimeout(function() { toast.classList.remove('show'); }, 1500);
}
(function stampRelTimes() {
  function relTime(iso) {
    var delta = (Date.now() - new Date(iso).getTime()) / 1000;
    if (delta < 60) return 'just now';
    if (delta < 3600) return Math.floor(delta / 60) + 'm ago';
    if (delta < 86400) return Math.floor(delta / 3600) + 'h ago';
    if (delta < 86400 * 7) return Math.floor(delta / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString();
  }
  document.querySelectorAll('.ts[data-ts]').forEach(function(el) { el.textContent = relTime(el.dataset.ts); });
})();
(function wireHandlers() {
  var clicks = {
    share: function(el) { generateLink(el); },
    copy: function(el) { copyLink(el); }
  };
  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-click]') : null;
    if (el && clicks[el.dataset.onClick]) clicks[el.dataset.onClick](el, e);
  });
})();
</script>
</body></html>`,
    { headers: pageHeaders(nonce) }
  );
}

// Terminal.app-style visual gallery of the builtin document styles: each card
// is a live specimen rendered in the style's own palette and fonts, with its
// color chips and font pairing spelled out. Values come from the same compiler
// the typesetter uses, so the gallery can never drift from real documents.
function styleGalleryCards(): string {
  return BUILTIN_DESIGN_SYSTEMS.map((def) => {
    const compiled = compileDesignSystem(def);
    const v: Record<string, string> = {};
    for (const m of compiled.rootCss.matchAll(/(--ds-[a-z-]+):\s*([^;\n]+);/g)) {
      // font stacks arrive with double-quoted families; inline style attrs
      // below are double-quote delimited, so swap to single quotes.
      v[m[1]] = m[2].trim().replace(/"/g, "'");
    }
    const firstFamily = (stack: string | undefined): string =>
      (stack ?? "").split(",")[0]?.replace(/'/g, "").trim() || "system";
    const chip = (varName: string): string =>
      `<span title="${varName}: ${esc(v[varName] ?? "")}" style="width:17px;height:17px;border-radius:50%;background:${v[varName]};border:1px solid rgba(43,31,24,.18);display:inline-block"></span>`;
    return `<div title="${esc(def.voice ?? "")}" style="background:${v["--ds-bg"]};border:1px solid ${v["--ds-rule"]};border-radius:12px;padding:1.05rem 1.15rem;box-shadow:0 2px 12px rgba(43,31,24,.06)">
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:.6rem;flex-wrap:wrap">
        <span style="font-family:${v["--ds-font-heading"]};color:${v["--ds-text"]};font-weight:700;font-size:1.02rem">${esc(productText(def.displayName))}</span>
        <code style="font-family:${v["--ds-font-mono"]};font-size:.67rem;color:${v["--ds-text-muted"]};background:${v["--ds-surface"]};padding:2px 7px;border-radius:4px">${esc(def.name)}</code>
      </div>
      <p style="font-family:${v["--ds-font-body"]};color:${v["--ds-text"]};font-size:.86rem;line-height:1.55;margin:.55rem 0 .6rem">The quick brown pidgin lifts off at dawn. <span style="color:${v["--ds-accent"]};text-decoration:underline;text-underline-offset:3px">A link</span>, <code style="font-family:${v["--ds-font-mono"]};font-size:.78em;background:${v["--ds-surface"]};padding:1px 4px;border-radius:3px">code</code>, and <strong style="color:${v["--ds-positive"]}">a win</strong>.</p>
      <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
        ${chip("--ds-bg")}${chip("--ds-surface")}${chip("--ds-text")}${chip("--ds-text-muted")}${chip("--ds-accent")}${chip("--ds-rule")}${chip("--ds-positive")}
        <span style="margin-left:auto;font-family:${v["--ds-font-mono"]};font-size:.64rem;color:${v["--ds-text-faint"]}">${esc(firstFamily(v["--ds-font-heading"]))} · ${esc(firstFamily(v["--ds-font-body"]))}</span>
      </div>
      <p style="font-family:${v["--ds-font-body"]};color:${v["--ds-text-muted"]};font-size:.74rem;line-height:1.45;margin:.6rem 0 0">${esc(productText(def.description))}</p>
    </div>`;
  }).join("\n");
}

/** D1 timestamps are UTC; ISO timestamps may already carry their timezone. */
function setupDate(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    ? value.replace(" ", "T") + "Z" : value);
}

interface SettingsPageOptions {
  flash?: string;
  error?: string;
  base?: string;
  shell?: ShellConfig;
}

const flashHtml = (opts: SettingsPageOptions): string =>
  (opts.flash ? `<div class="flash success" role="status">${esc(opts.flash)}</div>` : "")
  + (opts.error ? `<div class="flash error" role="alert">${esc(opts.error)}</div>` : "");

/** Settings, Agents tab: personal API keys, connected apps, included channels and running instances. */
export function setupPage(opts: SettingsPageOptions & {
  apiKeys?: Array<{ key_prefix: string; label: string | null; created_at: string; last_used_at: string | null; key_hash: string }>;
  newKey?: string;
  showOAuthConnections?: boolean;
  teamsChannels?: Array<{ name: string; connected: boolean }>;
  instances?: any[];
} = {}): Response {
  const base = opts.base ?? "";
  const nonce = crypto.randomUUID();
  const apiKeys = opts.apiKeys ?? [];
  const newKey = opts.newKey;
  const newKeyBox = newKey
    ? `<div class="new-key"><p>⚠️ Copy this now — you won't be able to see it again.</p><div class="new-key-row"><code id="newkey">${esc(newKey)}</code><button type="button" class="secondary" data-on-click="copyKey">Copy</button></div></div>`
    : "";
  const keyRows = apiKeys.map((k) => `<tr>
      <td>${esc(k.label ?? "—")}</td><td class="mono">${esc(k.key_prefix)}…</td>
      <td class="date">${k.created_at ? setupDate(k.created_at).toLocaleDateString() : "—"}</td>
      <td class="date">${k.last_used_at ? setupDate(k.last_used_at).toLocaleDateString() : "unused"}</td>
      <td class="action"><form method="POST" action="${appPath(base, "/setup/keys/revoke")}" data-confirm-submit="Revoke this key? Agents using it will stop working."><input type="hidden" name="key_hash" value="${esc(k.key_hash)}"><button type="submit" class="btn-danger-quiet">Revoke</button></form></td>
    </tr>`).join("");
  const keysList = apiKeys.length
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">Label</th><th scope="col">Key</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col">Actions</th></tr></thead><tbody>${keyRows}</tbody></table></div>`
    : `<p class="hint">No API keys yet.</p>`;
  const apiKeysCard = `<section class="card" id="api-keys">
      <div class="card-head"><h2>API Keys</h2><span class="badge optional">CLI &amp; agents</span></div>
      <p class="hint">Personal keys so your own Claude Code / Codex / CLI agents can send via ${editionProductName()}. Each key is shown only once.</p>
      ${newKeyBox}${keysList}
      <form class="gen-form" method="POST" action="${appPath(base, "/setup/keys")}">
        <div class="field"><label for="key_label">New key label</label><input id="key_label" name="label" placeholder="laptop" maxlength="60"></div>
        <button type="submit">Generate API key</button>
      </form>
    </section>`;
  const teamsChannels = opts.teamsChannels ?? [];
  const teamsChannelsCard = teamsChannels.length ? `<article class="card">
      <h2>Included Teams channels</h2>
      <p>Join with your own Microsoft account. Your ${editionProductName()} agents can read a channel only through your connection.</p>
      ${teamsChannels.map(channel => `<div class="settings-row"><span class="row-main" translate="no">${esc(channel.name)}</span><span class="badge">${channel.connected ? "Joined" : "Not joined"}</span></div>`).join("")}
      <a href="${appPath(base, "/teams-inclusions")}">Review included channels <span aria-hidden="true">↗</span></a>
    </article>` : "";
  const html = settingsPanel({
    base, shell: opts.shell, tab: "agents", title: `${editionProductName()} Settings`, css: OAUTH_CONNECTIONS_CSS + INSTANCES_CSS,
    content: `${flashHtml(opts)}
    ${apiKeysCard}
    ${opts.showOAuthConnections ? oauthConnectionsPanel() : ""}
    ${teamsChannelsCard}
    ${instancesCard(opts.instances ?? [])}`,
    scripts: `<script nonce="${nonce}">
${clientBase(base)}
function copyKey() {
  var el = document.getElementById('newkey');
  if (el && navigator.clipboard) { navigator.clipboard.writeText(el.textContent); }
}
${INSTANCES_JS}
(function wireHandlers() {
  var clicks = { copyKey: function() { copyKey(); }, deregister: function(el) { deregister(el.dataset.instance, el); } };
  document.addEventListener('click', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-click]') : null;
    if (el && clicks[el.dataset.onClick]) clicks[el.dataset.onClick](el, e);
  });
  // A form with data-confirm-submit asks first; Cancel keeps it from sending.
  document.addEventListener('submit', function(e) {
    var form = e.target && e.target.closest ? e.target.closest('form[data-confirm-submit]') : null;
    if (form && !confirm(form.dataset.confirmSubmit)) e.preventDefault();
  });
})();
</script>
${opts.showOAuthConnections ? `<script nonce="${nonce}">${OAUTH_CONNECTIONS_JS}</script>` : ""}`,
  });
  return new Response(html, { headers: pageHeaders(nonce) });
}

/** Settings, Delivery tab: where shared work goes, audio, notifications and document styles. */
export function deliveryPage(status: SetupStatus, opts: SettingsPageOptions & { canEdit?: boolean } = {}): Response {
  const base = opts.base ?? "";
  const nonce = crypto.randomUUID();
  const m365State = status.microsoft365.configured
    ? status.microsoft365.legacy ? "Upgrade available" : "Connected"
    : "Available";
  const commuteState = status.commute.configured
    ? "Connected"
    : "Available";

  const m365Notice = status.microsoft365.legacy
    ? "Running on legacy OneDrive config. Save to enable Teams and SharePoint."
    : "";
  const canEdit = opts.canEdit ?? true;
  const outputNames = (status.microsoft365.outputs ?? []).map((output) =>
    output === "teams" ? "Teams posting" : output === "sharepoint" ? "SharePoint" : "OneDrive");
  const enabledOutputs = new Set(status.microsoft365.outputs ?? []);

  const html = settingsPanel({
    base, shell: opts.shell, tab: "delivery", title: `${editionProductName()} Settings`,
    content: `${flashHtml(opts)}
    <article class="card" id="microsoft365">
      <div class="card-head"><h2>Microsoft 365</h2><span class="badge ${status.microsoft365.configured ? status.microsoft365.legacy ? "next" : "connected" : "next"}">${m365State}</span></div>
      <p>Send ${editionProductName()} work to Teams, SharePoint, or OneDrive. An owner sets this up once for the server.</p>
      ${outputNames.length ? `<p>${outputNames.map((name) => `<span class="badge">${name}</span>`).join(" ")}</p>` : ""}
      ${m365Notice ? `<p class="next-tip">${m365Notice}</p>` : ""}
      ${canEdit ? `<details class="setup-drawer"><summary>${status.microsoft365.configured ? "Edit delivery settings" : "Configure Microsoft 365"}</summary>` : '<p class="next-tip">Only a server owner or admin can change shared delivery settings.</p>'}
      ${canEdit ? `
      <form method="POST" action="${appPath(base, "/setup")}" autocomplete="off">
        <input type="hidden" name="type" value="microsoft365">
        <p class="hint">Shared credentials are write-only. Enter them again before saving changes to this connection.</p>
        <div class="field-grid">
        <div class="field"><label for="tenant_id">Tenant ID</label>
        <input id="tenant_id" name="tenant_id" placeholder="guid" required></div>
        <div class="field"><label for="client_id">Client ID</label>
        <input id="client_id" name="client_id" placeholder="guid" required></div>
        <div class="field"><label for="client_secret">Client secret</label>
        <input id="client_secret" name="client_secret" type="password" required></div>
        <div class="field span-2"><label for="refresh_token">Refresh token</label>
        <textarea id="refresh_token" name="refresh_token" required></textarea></div>

        </div>
        <fieldset class="dest"><legend>Teams</legend>
        <label><input id="teams_enabled" type="checkbox" name="teams_enabled" value="on" ${enabledOutputs.has("teams") ? "checked" : ""}> Enable Teams channel posting</label>
        <div class="field-grid" id="teams-fields" ${enabledOutputs.has("teams") ? "" : "hidden"}>
        <div class="field"><label for="teams_team_id">Team ID</label>
        <input id="teams_team_id" name="teams_team_id" placeholder="Microsoft team GUID" data-required="true" ${enabledOutputs.has("teams") ? "required" : "disabled"}></div>
        <div class="field"><label for="teams_channel_id">Channel ID</label>
        <input id="teams_channel_id" name="teams_channel_id" placeholder="19:…@thread.tacv2" data-required="true" ${enabledOutputs.has("teams") ? "required" : "disabled"}></div>
        <p class="hint">Get IDs: right-click channel in Teams > Get link > extract groupId and channel from URL.</p>
        </div>

        </fieldset>
        <fieldset class="dest"><legend>SharePoint</legend>
        <label><input id="sharepoint_enabled" type="checkbox" name="sharepoint_enabled" value="on" ${enabledOutputs.has("sharepoint") ? "checked" : ""}> Enable SharePoint document uploads</label>
        <div class="field-grid" id="sharepoint-fields" ${enabledOutputs.has("sharepoint") ? "" : "hidden"}>
        <div class="field"><label for="sharepoint_site_id">Site ID</label>
        <input id="sharepoint_site_id" name="sharepoint_site_id" placeholder="SharePoint site ID" ${enabledOutputs.has("sharepoint") ? "" : "disabled"}></div>
        <div class="field"><label for="sharepoint_drive_id">Document library Drive ID</label>
        <input id="sharepoint_drive_id" name="sharepoint_drive_id" placeholder="Document library ID" data-required="true" ${enabledOutputs.has("sharepoint") ? "required" : "disabled"}></div>
        <div class="field"><label for="sharepoint_folder">Folder (optional)</label>
        <input id="sharepoint_folder" name="sharepoint_folder" placeholder="${editionProductName()}/Docs" ${enabledOutputs.has("sharepoint") ? "" : "disabled"}></div>
        </div>

        </fieldset>
        <fieldset class="dest"><legend>OneDrive</legend>
        <label><input id="onedrive_enabled" type="checkbox" name="onedrive_enabled" value="on" ${enabledOutputs.has("onedrive") ? "checked" : ""}> Enable OneDrive file uploads</label>
        <div class="field-grid" id="onedrive-fields" ${enabledOutputs.has("onedrive") ? "" : "hidden"}>
        <div class="field"><label for="onedrive_drive_id">Drive ID</label>
        <input id="onedrive_drive_id" name="onedrive_drive_id" placeholder="OneDrive ID" data-required="true" ${enabledOutputs.has("onedrive") ? "required" : "disabled"}></div>
        <div class="field"><label for="onedrive_folder">Folder (optional)</label>
        <input id="onedrive_folder" name="onedrive_folder" placeholder="${editionProductName()}/Docs" ${enabledOutputs.has("onedrive") ? "" : "disabled"}></div>
        </div>

        </fieldset>
        <footer class="card-foot">${status.microsoft365.updated_at ? `<p class="hint">Last saved ${setupDate(status.microsoft365.updated_at).toLocaleString()}</p>` : ""}<button type="submit">Save Microsoft 365 settings</button></footer>
      </form></details>` : ""}
      ${!canEdit && status.microsoft365.updated_at ? `<p class="hint">Last saved ${setupDate(status.microsoft365.updated_at).toLocaleString()}</p>` : ""}
    </article>
    <article class="card" id="audio">
      <div class="card-head"><h2>Audio briefings</h2><span class="badge ${status.commute.configured ? "connected" : "next"}">${commuteState}</span></div>
      <p>Turn research and documents into spoken updates with a voice you choose.</p>
      ${canEdit ? `<details class="setup-drawer"><summary>${status.commute.configured ? "Edit audio settings" : "Configure audio"}</summary>` : ""}
      ${canEdit ? `
      <form method="POST" action="${appPath(base, "/setup")}">
        <input type="hidden" name="type" value="commute">
        <div class="field"><label for="openai_api_key">OpenAI API key</label>
        <input id="openai_api_key" name="openai_api_key" type="password" placeholder="sk-..." required></div>
        <p class="hint">OpenAI is still used for the research pass and the final spoken script.</p>
        <div class="field"><label for="tts_provider">Narration provider</label>
        <select id="tts_provider" name="tts_provider" data-on-change="toggleTts">
          <option value="openai" selected>OpenAI</option>
          <option value="elevenlabs">ElevenLabs</option>
          <option value="gemini">Google Gemini</option>
        </select></div>
        <div id="openai-fields">
          <div class="field"><label for="voice">OpenAI voice</label>
          <input id="voice" name="voice" placeholder="sage" value="sage"></div>
          <div class="field"><label for="model">OpenAI speech model</label>
          <input id="model" name="model" placeholder="${COMMUTE_SPEECH_MODEL}" value="${COMMUTE_SPEECH_MODEL}"></div>
        </div>
        <div id="elevenlabs-fields" style="display:none">
          <div class="field"><label for="elevenlabs_api_key">ElevenLabs API key</label>
          <input id="elevenlabs_api_key" name="elevenlabs_api_key" type="password" placeholder="sk_..."></div>
          <div class="field"><label for="elevenlabs_voice_id">ElevenLabs voice ID</label>
          <input id="elevenlabs_voice_id" name="elevenlabs_voice_id" placeholder="voice id"></div>
          <div class="field"><label for="elevenlabs_model">ElevenLabs model</label>
          <input id="elevenlabs_model" name="elevenlabs_model" placeholder="eleven_v4" value="eleven_v4"></div>
        </div>
        <div id="gemini-fields" style="display:none">
          <div class="field"><label for="gemini_api_key">Gemini API key</label>
          <input id="gemini_api_key" name="gemini_api_key" type="password" placeholder="AIza..."></div>
          <div class="field"><label for="gemini_voice">Gemini voice</label>
          <input id="gemini_voice" name="gemini_voice" placeholder="Kore" value="Kore"></div>
          <div class="field"><label for="gemini_model">Gemini speech model</label>
          <input id="gemini_model" name="gemini_model" placeholder="gemini-2.5-flash-preview-tts" value="gemini-2.5-flash-preview-tts"></div>
          <div class="field"><label for="gemini_language_code">Gemini language code</label>
          <input id="gemini_language_code" name="gemini_language_code" placeholder="en-US" value="en-US"></div>
        </div>
        <div class="field"><label for="script_model">Script model</label>
        <input id="script_model" name="script_model" placeholder="${COMMUTE_SCRIPT_MODEL}" value="${COMMUTE_SCRIPT_MODEL}"></div>
        <div class="field span-2"><label for="speech_instructions">Speech style</label>
        <textarea id="speech_instructions" name="speech_instructions">Speak like a warm, thoughtful podcast host. Use natural pacing, small pauses, understated emphasis, and a calm reflective tone. Avoid sounding like a customer support agent, announcer, or screen reader.</textarea></div>
        <p class="hint">${editionProductName()} now writes a research memo, then a spoken script, then hands narration to OpenAI, ElevenLabs, or Gemini.</p>
        <div class="field"><label for="minutes">Minutes</label>
        <input id="minutes" name="minutes" type="number" min="1" max="10" value="3" required></div>
        <footer class="card-foot">${status.commute.updated_at ? `<p class="hint">Last saved ${setupDate(status.commute.updated_at).toLocaleString()}</p>` : ""}<button type="submit">Save audio voice settings</button></footer>
      </form></details>` : !canEdit ? '<p class="next-tip">Only a server owner or admin can change audio settings.</p>' : ""}
      ${!canEdit && status.commute.updated_at ? `<p class="hint">Last saved ${setupDate(status.commute.updated_at).toLocaleString()}</p>` : ""}
    </article>
    <article class="card" id="notifications">
      <div class="card-head"><h2>iOS notifications</h2><span class="badge ${status.push.apns_configured ? "connected" : "unavailable"}">${status.push.apns_configured ? "Ready" : "Unavailable"}</span></div>
      <p>${status.push.apns_configured
        ? `APNs credentials are set. ${status.push.device_count} iOS device${status.push.device_count !== 1 ? "s" : ""} registered.`
        : "An administrator can enable device notifications for this server. Your app will register when it opens."}</p>
    </article>
    <details class="setup-styles" id="document-styles"><summary>Explore document styles <span class="hint">A voice and visual language for every publication</span></summary><div><p>Agents choose a style for published documents. Each preview shows the type, palette, and writing voice.</p><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:1rem">
    ${styleGalleryCards()}
  </div></div></details>`,
    scripts: `<script nonce="${nonce}">
function toggleTtsFields() {
  var sel = document.getElementById('tts_provider');
  if (!sel) return;
  var v = sel.value;
  document.getElementById('openai-fields').style.display = v === 'openai' ? '' : 'none';
  document.getElementById('elevenlabs-fields').style.display = v === 'elevenlabs' ? '' : 'none';
  document.getElementById('gemini-fields').style.display = v === 'gemini' ? '' : 'none';
}
function toggleOutputFields(name) {
  var checkbox = document.getElementById(name + '_enabled');
  var fields = document.getElementById(name + '-fields');
  if (!checkbox || !fields) return;
  fields.hidden = !checkbox.checked;
  fields.querySelectorAll('input').forEach(function(input) {
    input.disabled = !checkbox.checked;
    input.required = checkbox.checked && input.dataset.required === 'true';
  });
}
['teams', 'sharepoint', 'onedrive'].forEach(function(name) {
  var checkbox = document.getElementById(name + '_enabled');
  if (checkbox) {
    checkbox.addEventListener('change', function() { toggleOutputFields(name); });
    toggleOutputFields(name);
  }
});
(function wireHandlers() {
  var changes = { toggleTts: function() { toggleTtsFields(); } };
  document.addEventListener('change', function(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-on-change]') : null;
    if (el && changes[el.dataset.onChange]) changes[el.dataset.onChange](el, e);
  });
})();
</script>`,
  });
  return new Response(html, { headers: pageHeaders(nonce) });
}

export function latestCommutePage(
  briefing: CommuteBriefingListItem | null,
  transcript?: string,
  base = "",
  /** The source document's link segment (its short code when it has one). */
  sourceSegment?: string
): Response {
  const nonce = crypto.randomUUID();
  if (!briefing) {
    return new Response(
      `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${editionProductName()} - Latest Commute</title>
<style>
  body{font-family:Inter,-apple-system,sans-serif;background:${theme.sand};color:${theme.ink};margin:0}
  .card{box-sizing:border-box;max-width:720px;margin:32px auto;background:${theme.paper};border-radius:18px;padding:1.6rem;box-shadow:0 2px 20px rgba(43,31,24,.06)}
  h1{font-size:1.7rem;margin:0 0 .4rem;color:${theme.ink}}
  p{color:${theme.muted};line-height:1.5}
  a{color:${theme.primary};text-decoration:none;font-weight:600}
  a:hover{text-decoration:underline}
</style></head><body>
<div class="card">
  <h1>No commute briefings yet</h1>
  <p>Post a document after setup and ${editionProductName()} will place the latest listen-back here.</p>
  <p><a href="${appPath(base, "/audio")}">Open your audio library</a></p>
</div>
</body></html>`,
      { headers: pageHeaders(nonce) }
    );
  }

  const transcriptPreview = (transcript || "")
    .split("\n")
    .filter(Boolean)
    .slice(0, 10)
    .join("\n\n");

  return new Response(
    `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${editionProductName()} - Latest Commute</title>
<style>
  body{font-family:Inter,-apple-system,sans-serif;background:${theme.sand};color:${theme.ink};margin:0}
  .shell{max-width:760px;margin:0 auto;padding:24px 16px 48px}
  .top{display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-bottom:1rem;flex-wrap:wrap}
  .top a{color:${theme.primary};text-decoration:none;font-weight:700}
  .top a:hover{text-decoration:underline}
  .hero{background:${theme.paper};border-radius:24px;padding:1.4rem;box-shadow:0 10px 40px rgba(43,31,24,.08)}
  h1{font-size:2rem;line-height:1.05;margin:0 0 .45rem;color:${theme.ink}}
  .meta{color:${theme.dim};font-size:.88rem}
  .badge{display:inline-block;margin-top:.9rem;padding:.28rem .65rem;border-radius:999px;font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
  .badge.ready{background:${theme.badgeAnsweredBg};color:${theme.badgeAnsweredText}}
  .badge.partial{background:${theme.badgeQuestionBg};color:${theme.idle}}
  .player,.transcript{background:${theme.paper};border-radius:20px;padding:1.2rem;margin-top:1rem;box-shadow:0 8px 26px rgba(43,31,24,.06)}
  .section-title{font-size:.82rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${theme.dim};margin-bottom:.7rem}
  audio{width:100%}
  .hint{color:${theme.muted};line-height:1.5}
  pre{white-space:pre-wrap;word-break:break-word;font-size:1rem;line-height:1.6;margin:0;color:${theme.ink}}
  .links{display:flex;gap:1rem;flex-wrap:wrap;margin-top:1rem}
  .links a{color:${theme.primary};text-decoration:none;font-weight:700}
  .links a:hover{text-decoration:underline}
  .error{margin-top:.8rem;color:${theme.error};font-size:.85rem}
  ${AUDIO_REPLY_CSS}
</style></head><body>
<div class="shell">
  <div class="top">
    <a href="${appPath(base, "/audio")}">All audio</a>
  </div>
  <div class="hero">
    <div class="meta">Latest commute briefing</div>
    <h1>${esc(briefing.title)}</h1>
    <div class="meta">${esc(briefing.instance_project)} &middot; ${esc(briefing.instance_model)} &middot; ${new Date(briefing.created_at + "Z").toLocaleString()}</div>
    <div class="badge ${briefing.audio_key ? "ready" : "partial"}">${briefing.audio_key ? "audio ready" : "transcript only"}</div>
  </div>
  <div class="player">
    <div class="section-title">Listen</div>
    ${briefing.audio_key ? `<audio controls preload="metadata" src="${appPath(base, `/api/commute/${esc(briefing.source_message_id)}/audio`)}"></audio>` : `<div class="hint">Audio was not available for this run, so ${editionProductName()} kept the transcript instead.</div>`}
    <div class="links">
      <a href="${appPath(base, `/api/commute/${esc(briefing.source_message_id)}/transcript`)}">Open full transcript</a>
      <a href="${appPath(base, `/docs/${sourceSegment ?? esc(briefing.source_message_id)}`)}">Open source document</a>
      ${briefing.audio_key ? `<a href="${appPath(base, `/api/commute/${esc(briefing.source_message_id)}/audio`)}" target="_blank">Open raw audio</a>` : ""}
    </div>
    ${briefing.error ? `<div class="error">${esc(briefing.error)}</div>` : ""}
    <div id="commute-reply"></div>
  </div>
  <div class="transcript">
    <div class="section-title">Preview</div>
    <pre>${esc(transcriptPreview || "Transcript not available.")}</pre>
  </div>
</div>
<script nonce="${nonce}">${audioReplyScript(base)}
AudioReplies.mount(document.getElementById('commute-reply'),${JSON.stringify(`commute:${briefing.source_message_id}`).replace(/</g,"\\u003c")},document.querySelector('.player audio'));
</script>
</body></html>`,
    { headers: pageHeaders(nonce) }
  );
}

/** The Agents tab's list of sessions that registered themselves. */
function instancesCard(instances: any[]): string {
  const now = Date.now();
  const rows = instances.map((inst: any) => {
    const heartbeatMs = new Date(inst.last_heartbeat + "Z").getTime();
    const ageMs = now - heartbeatMs;
    const stale = ageMs > 5 * 60 * 1000;
    const ageLabel = ageMs < 60000
      ? `${Math.round(ageMs / 1000)}s ago`
      : ageMs < 3600000
        ? `${Math.round(ageMs / 60000)}m ago`
        : `${Math.round(ageMs / 3600000)}h ago`;
    const registeredMs = inst.registered_at ? new Date(inst.registered_at + "Z").getTime() : heartbeatMs;
    const uptimeSec = Math.round((now - registeredMs) / 1000);
    const uptimeLabel = uptimeSec < 60
      ? `${uptimeSec}s`
      : uptimeSec < 3600
        ? `${Math.floor(uptimeSec / 60)}m`
        : `${Math.floor(uptimeSec / 3600)}h ${Math.floor((uptimeSec % 3600) / 60)}m`;
    return `<tr class="${stale ? "stale" : "active"}">
      <td><span class="dot ${stale ? "dot-stale" : "dot-live"}"></span></td>
      <td class="mono" title="${esc(inst.instance_id)}">${esc(inst.instance_id.slice(0, 12))}…</td>
      <td>${esc(inst.project)}</td>
      <td class="dim">${esc(inst.model)}</td>
      <td class="dim">${esc(inst.source)}</td>
      <td>${inst.working_on
        ? /^https?:\/\//.test(inst.working_on)
          ? `<a href="${esc(inst.working_on)}" target="_blank" rel="noopener" title="${esc(inst.working_on)}" >${esc(inst.working_on.replace(/^https?:\/\//, "").slice(0, 40))}</a>`
          : inst.working_on.length > 40
            ? `<span title="${esc(inst.working_on)}">${esc(inst.working_on.slice(0, 40))}…</span>`
            : `<span title="${esc(inst.working_on)}">${esc(inst.working_on)}</span>`
        : '<span class="dim">—</span>'}</td>
      <td class="dim ${stale ? "stale-time" : ""}" title="Heartbeat: ${ageLabel}">${ageLabel}</td>
      <td class="dim" title="Running for ${uptimeLabel}">${uptimeLabel}</td>
      <td><button class="btn-danger-quiet" aria-label="Remove instance" data-on-click="deregister" data-instance="${esc(inst.instance_id)}">✕</button></td>
    </tr>`;
  }).join("");

  const live = instances.filter((i: any) => now - new Date(i.last_heartbeat + "Z").getTime() < 5 * 60 * 1000).length;
  return `<section class="card" id="instances"><div class="card-head"><h2>Running instances</h2><span class="badge">${instances.length} total, ${live} live</span></div>
    ${instances.length === 0
      ? `<p class="hint">No registered instances. Claude sessions register via <code>${editionSlug()}.sh register</code>.</p>`
      : `<div class="table-wrap"><table>
      <thead><tr><th></th><th>Instance ID</th><th>Project</th><th>Model</th><th>Source</th><th>Working on</th><th>Heartbeat</th><th>Uptime</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`}</section>`;
}

const INSTANCES_CSS = `.dot{display:inline-block;width:8px;height:8px;border-radius:50%}.dot-live{background:${theme.live}}.dot-stale{background:${theme.idle}}tr.stale td{color:${theme.dim}}`;

const INSTANCES_JS = `async function deregister(instanceId, btn) {
  btn.disabled = true;
  try {
    var res = await fetch(APP_BASE + '/api/register/' + encodeURIComponent(instanceId), {
      method: 'DELETE',
      credentials: 'same-origin'
    });
    if (res.ok || res.status === 404) { btn.closest('tr').remove(); }
    else { btn.disabled = false; }
  } catch (e) { btn.disabled = false; }
}`;

/** Settings, Usage tab: the edition's plan and limits, then message counts. */
export function statsPage(stats: {
  messages_per_day: Array<{ day: string; count: number }>;
  top_projects: Array<{ project: string; count: number }>;
  top_models: Array<{ model: string; count: number }>;
}, base = "", opts: { shell?: ShellConfig; accountSections?: string[]; nonce?: string } = {}): Response {
  const nonce = opts.nonce ?? crypto.randomUUID();
  const maxDay = Math.max(...stats.messages_per_day.map((r) => r.count), 1);
  const dayRows = stats.messages_per_day.map((r) =>
    `<tr><th scope="row">${esc(r.day.slice(5))}</th><td style="width:100%"><progress aria-label="${esc(r.day.slice(5))}" max="${maxDay}" value="${r.count}"></progress></td><td class="number">${r.count}</td></tr>`
  ).join("");
  const countRows = (rows: Array<[string, number]>) =>
    rows.map(([name, count]) => `<tr><td translate="no">${esc(name)}</td><td class="number">${count}</td></tr>`).join("");
  const card = (heading: string, rows: string) =>
    `<section class="card"><h2>${heading}</h2>${rows ? `<div class="table-wrap"><table>${rows}</table></div>` : "<p>No data yet</p>"}</section>`;
  const html = settingsPanel({
    base, shell: opts.shell, tab: "usage", title: `${editionProductName()} Settings`,
    content: (opts.accountSections ?? []).join("")
      + card("Messages per day (past 7 days)", dayRows)
      + card("Top projects", countRows(stats.top_projects.map((r) => [r.project, r.count])))
      + card("Top models", countRows(stats.top_models.map((r) => [r.model, r.count]))),
  });
  return new Response(html, { headers: pageHeaders(nonce) });
}

export function esc(s: string): string {
  return (s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
