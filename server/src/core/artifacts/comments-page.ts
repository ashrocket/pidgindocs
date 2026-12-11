import { COMMENTS_CHANNEL, PIN_SVG } from "./comments-bridge";
import { faviconDataUri } from "./render";

/**
 * The comments page of a team artifact, /a/:id/comments. The artifact fills the page in its sandbox,
 * with the comment pins drawn inside it by ./comments-bridge. This first-party page adds what the
 * sandbox cannot: the comment cards beside each pin, the list of every comment, and the calls to
 * the comments API.
 */
export interface CommentsPageInput {
  title: string;
  favicon: string;
  language: string;
  scriptNonce: string;
  bridgeNonce: string;
  /** The framed artifact's URL, with its version and the bridge nonce. */
  frameSrc: string;
  /** The comments API, /api/comments under this deployment's base path. */
  apiUrl: string;
  artifactId: string;
  /** Null when the artifact belongs to no team, so it cannot take comments. */
  teamId: string | null;
  canPost: boolean;
  /** documentBar(...) and documentBarStyle() output, already HTML. */
  barHtml: string;
  barStyle: string;
  /** Interface labels, already in the page language. */
  labels: Record<string, string>;
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const PAGE_STYLE = `html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; overflow: hidden; background: #f6f9f9; color: #1d3a39;
  font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
#review { position: relative; flex: 1 1 auto; min-height: 0; display: flex; }
#artifact-frame { flex: 1 1 auto; min-width: 0; border: 0; display: block; background: #fff; }
#comments { flex: 0 0 360px; display: flex; flex-direction: column; min-height: 0; border-left: 1px solid #d5e2e1; background: #f6f9f9; }
#comments[hidden] { display: none; }
#comments > header { display: flex; align-items: center; gap: 8px; padding: 10px 8px 4px 16px; }
#comments h2 { margin: 0; font-size: 15px; flex: 1 1 auto; }
#comment-scroll { flex: 1 1 auto; overflow-y: auto; padding: 0 16px 16px; }
#toolbar { position: absolute; right: 16px; bottom: 16px; display: flex; gap: 8px; z-index: 2; }
#comments:not([hidden]) ~ #toolbar { right: 376px; }
#toolbar button { box-shadow: 0 2px 8px rgba(0,0,0,.18); }
#place-hint { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); z-index: 2; margin: 0; padding: 8px 14px; border-radius: 16px;
  background: #1d3a39; color: #fff; font-size: 13px; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
#place-hint[hidden] { display: none; }
#card { position: fixed; z-index: 3; width: 320px; max-height: min(460px, calc(100vh - 80px)); overflow-y: auto; box-sizing: border-box;
  background: #fff; border: 1px solid #c4d6d4; border-radius: 12px; padding: 12px; box-shadow: 0 8px 28px rgba(15,40,40,.22); }
#card[hidden] { display: none; }
#card .close { position: absolute; top: 4px; right: 4px; }
.note, .hint, .empty { color: #56716f; font-size: 13px; margin: 6px 0; }
form { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 0; }
#comment-scroll > form { margin-bottom: 14px; }
textarea { font: inherit; min-height: 64px; resize: vertical; padding: 8px 10px; border: 1px solid #c4d6d4; border-radius: 8px; background: #fff; color: inherit; }
.row { display: flex; gap: 8px; justify-content: flex-end; }
button { font: inherit; font-weight: 600; min-height: 32px; padding: 0 14px; border-radius: 16px; cursor: pointer; border: 1px solid #1f5554; background: #fff; color: #1f5554;
  display: inline-flex; align-items: center; gap: 6px; }
button.primary { background: #1f5554; color: #fff; }
button.primary svg path:first-child { fill: #fff; }
button.link { border: 0; background: none; padding: 0 6px; min-height: 28px; }
button[aria-pressed="true"] { background: #1f5554; color: #fff; }
button#place-comment[aria-pressed="true"] { background: #e0a800; border-color: #e0a800; color: #1d3a39; }
button:disabled { opacity: .6; cursor: default; }
button svg { width: 16px; height: 16px; }
button:focus-visible, textarea:focus-visible, #artifact-frame:focus-visible { outline: 2px solid #1f5554; outline-offset: 2px; }
.quote { margin: 0 0 8px; padding: 4px 10px; border-left: 3px solid #e0a800; background: #fff6d6; color: #3d3a2a; white-space: pre-wrap;
  overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
.spot { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #56716f; margin: 0 0 6px; }
.spot svg { width: 14px; height: 14px; }
.thread { background: #fff; border: 1px solid #d5e2e1; border-radius: 10px; padding: 12px; margin: 0 0 10px; cursor: pointer; }
#card .thread { border: 0; padding: 0; margin: 0; cursor: default; }
.thread.active { border-color: #1f5554; box-shadow: 0 0 0 1px #1f5554; }
.comment + .comment { margin-top: 10px; padding-top: 10px; border-top: 1px solid #e6eeed; }
.comment.reply { margin-left: 14px; }
.meta { font-size: 12px; color: #56716f; padding-right: 24px; }
.meta strong { color: #1d3a39; font-weight: 600; }
.body { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.actions { display: flex; gap: 4px; margin-top: 8px; }
.missing { font-size: 12px; color: #8a5a00; margin: 0 0 6px; }
details { margin-top: 6px; }
summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
.status { min-height: 18px; font-size: 13px; color: #8a2b2b; margin: 0; }
@media (max-width: 760px) {
  #comments { position: absolute; inset: 0 0 0 auto; width: min(360px, 100%); z-index: 2; }
  #comments:not([hidden]) ~ #toolbar { right: 16px; }
  #card { left: 8px !important; right: 8px; width: auto; }
}`;

/**
 * The host script. It writes every comment with textContent, never as HTML.
 * It is embedded in a script element, so it must never contain a backtick,
 * a dollar-brace sequence or a closing script tag.
 */
const HOST_SCRIPT = String.raw`(function () {
  'use strict';
  var config = JSON.parse(document.getElementById('comments-config').textContent);
  var labels = config.labels;
  var frame = document.getElementById('artifact-frame');
  var list = document.getElementById('comment-list');
  var panel = document.getElementById('comments');
  var card = document.getElementById('card');
  var status = document.getElementById('comment-status');
  var placeButton = document.getElementById('place-comment');
  var listButton = document.getElementById('show-comments');
  var hint = document.getElementById('place-hint');
  var comments = [];
  var missing = {};
  var frameReady = false;
  // What the card shows: {kind: 'draft', anchor} or {kind: 'thread', id}.
  var shown = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function pinIcon() {
    var span = el('span');
    span.innerHTML = config.pin;
    return span.firstChild;
  }

  function post(type, fields) {
    var message = fields || {};
    message.channel = config.channel;
    message.nonce = config.nonce;
    message.type = type;
    // The frame's origin is opaque, so '*' is the only target a host can name. No message carries a comment's text.
    if (frame.contentWindow) frame.contentWindow.postMessage(message, '*');
  }

  function api(url, options) {
    options = options || {};
    return fetch(url, {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: options.body ? JSON.stringify(options.body) : undefined
    }).then(function (response) {
      return response.json().then(function (result) {
        if (!response.ok || !result.ok) throw new Error(result.error || labels.loadFailed);
        return result.data;
      });
    });
  }

  function when(value) {
    var date = new Date(String(value).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'));
    return isNaN(date.getTime()) ? '' : date.toLocaleString(config.language, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function point(comment) {
    try { return comment.anchor_point ? JSON.parse(comment.anchor_point) : null; } catch (e) { return null; }
  }

  function commentNode(comment, isReply) {
    var node = el('div', 'comment' + (isReply ? ' reply' : ''));
    var meta = el('div', 'meta');
    meta.appendChild(el('strong', '', comment.author_name || labels.teamMember));
    meta.appendChild(document.createTextNode(' · ' + when(comment.created_at)));
    node.appendChild(meta);
    node.appendChild(el('p', 'body', comment.body));
    return node;
  }

  function replyForm(top) {
    var form = el('form');
    var text = el('textarea');
    text.maxLength = 8000;
    text.required = true;
    text.placeholder = labels.replyPlaceholder;
    text.setAttribute('aria-label', labels.reply);
    var row = el('div', 'row');
    var send = el('button', 'primary', labels.reply);
    row.appendChild(send);
    form.appendChild(text);
    form.appendChild(row);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      save(send, text, { parent_id: top.id, body: text.value });
    });
    return form;
  }

  // One thread. Open (in the card, or in the list for a thread with no pin) it takes replies;
  // closed in the list, a click opens it at its pin.
  function threadNode(top, open) {
    var thread = el('article', 'thread' + (open ? ' open' : ''));
    if (!open && shown && shown.kind === 'thread' && shown.id === top.id) thread.classList.add('active');
    if (top.anchor_quote) thread.appendChild(el('div', 'quote', top.anchor_quote));
    else if (point(top) && !open) {
      var spot = el('p', 'spot');
      spot.appendChild(pinIcon());
      spot.appendChild(document.createTextNode(labels.pinned));
      thread.appendChild(spot);
    }
    if (missing[top.id]) thread.appendChild(el('p', 'missing', labels.passageMissing));
    thread.appendChild(commentNode(top, false));
    comments.forEach(function (reply) { if (reply.parent_id === top.id) thread.appendChild(commentNode(reply, true)); });
    if (top.status === 'resolved' && top.resolved_by_name) {
      thread.appendChild(el('p', 'meta', labels.resolvedBy.replace('{name}', top.resolved_by_name)));
    }
    if (!open) {
      thread.id = 'thread-' + top.id;
      thread.addEventListener('click', function () { openThread(top.id); });
      return thread;
    }
    if (!config.canPost) return thread;
    var actions = el('div', 'actions');
    var toggle = el('button', 'link', top.status === 'resolved' ? labels.reopen : labels.resolve);
    toggle.type = 'button';
    toggle.addEventListener('click', function () {
      toggle.disabled = true;
      api(config.apiUrl + '/' + encodeURIComponent(top.id) + '/status', {
        method: 'POST', body: { status: top.status === 'resolved' ? 'open' : 'resolved' }
      }).then(function () {
        if (top.status !== 'resolved') closeCard();
        return load();
      }).catch(function (error) { setStatus(error.message); toggle.disabled = false; });
    });
    actions.appendChild(toggle);
    thread.appendChild(actions);
    if (top.status !== 'resolved') thread.appendChild(replyForm(top));
    return thread;
  }

  function tops() { return comments.filter(function (c) { return !c.parent_id; }); }
  function find(id) { for (var i = 0; i < comments.length; i++) if (comments[i].id === id) return comments[i]; return null; }
  function pinned(top) { return top.status !== 'resolved' && !!(top.anchor_quote || point(top)) && !missing[top.id]; }

  function renderList() {
    var all = tops();
    var open = all.filter(function (c) { return c.status !== 'resolved'; });
    var resolved = all.filter(function (c) { return c.status === 'resolved'; });
    listButton.lastChild.textContent = open.length ? labels.comments + ' (' + open.length + ')' : labels.comments;
    list.textContent = '';
    if (!all.length) list.appendChild(el('p', 'empty', labels.empty));
    var row = function (top) {
      var inList = shown && shown.kind === 'thread' && shown.id === top.id && !pinned(top);
      var node = threadNode(top, inList);
      if (inList) { node.id = 'thread-' + top.id; node.classList.add('active'); }
      return node;
    };
    open.forEach(function (top) { list.appendChild(row(top)); });
    if (resolved.length) {
      var details = el('details');
      details.appendChild(el('summary', '', labels.resolved + ' (' + resolved.length + ')'));
      resolved.forEach(function (top) { details.appendChild(row(top)); });
      if (shown && shown.kind === 'thread' && resolved.some(function (top) { return top.id === shown.id; })) details.open = true;
      list.appendChild(details);
    }
  }

  function render() {
    renderList();
    if (shown && shown.kind === 'thread') {
      var top = find(shown.id);
      if (top && pinned(top)) fillCard(threadNode(top, true)); else card.hidden = true;
    }
    sendAnchors();
  }

  function sendAnchors() {
    if (!frameReady) return;
    post('anchors', { anchors: tops().filter(function (c) { return c.status !== 'resolved' && (c.anchor_quote || point(c)); })
      .map(function (c) {
        return c.anchor_quote ? { id: c.id, quote: c.anchor_quote, prefix: c.anchor_prefix || '', suffix: c.anchor_suffix || '' }
          : { id: c.id, point: point(c) };
      }) });
  }

  function setStatus(text) {
    status.textContent = text || '';
    if (text && panel.hidden) togglePanel(true);
  }

  // The card sits beside the pin, inside the window; rect is the pin's box inside the frame.
  function placeCard(rect) {
    if (!rect) { card.style.visibility = 'hidden'; return; }
    card.style.visibility = '';
    var box = frame.getBoundingClientRect();
    var width = card.offsetWidth, height = card.offsetHeight;
    var left = box.left + rect.right + 10, top = box.top + rect.top - 8;
    if (left + width > box.right - 8) left = box.left + rect.left - width - 10;
    left = Math.max(8, left);
    top = Math.max(box.top + 8, Math.min(top, window.innerHeight - height - 8));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function fillCard(content) {
    card.textContent = '';
    var close = el('button', 'link close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', labels.close);
    close.addEventListener('click', closeCard);
    card.appendChild(close);
    card.appendChild(content);
    card.hidden = false;
  }

  function closeCard() {
    if (shown && shown.kind === 'draft') post('clear');
    shown = null;
    card.hidden = true;
    post('focus', { id: null });
    renderList();
  }

  function openDraft(anchor, rect) {
    shown = { kind: 'draft', anchor: anchor };
    renderList();
    var form = el('form');
    if (anchor.quote) form.appendChild(el('div', 'quote', anchor.quote));
    var text = el('textarea');
    text.maxLength = 8000;
    text.required = true;
    text.placeholder = labels.placeholder;
    text.setAttribute('aria-label', labels.comment);
    var row = el('div', 'row');
    var cancel = el('button', '', labels.cancel);
    cancel.type = 'button';
    cancel.addEventListener('click', closeCard);
    var send = el('button', 'primary', labels.comment);
    row.appendChild(cancel);
    row.appendChild(send);
    form.appendChild(text);
    form.appendChild(row);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      save(send, text, { body: text.value, anchor: anchor });
    });
    fillCard(form);
    placeCard(rect);
    text.focus();
  }

  // Open a thread: in its card at its pin, or in the list when it has no pin on the page.
  function openThread(id) {
    var top = find(id);
    if (!top) return;
    if (shown && shown.kind === 'draft') post('clear');
    shown = { kind: 'thread', id: id };
    renderList();
    if (!pinned(top)) {
      card.hidden = true;
      post('focus', { id: null });
      togglePanel(true);
      var row = document.getElementById('thread-' + id);
      if (row) row.scrollIntoView({ block: 'nearest' });
      return;
    }
    fillCard(threadNode(top, true));
    card.style.visibility = 'hidden';
    // The frame scrolls to the pin and answers with where it is.
    post('focus', { id: id });
  }

  function load() {
    var params = new URLSearchParams({ team_id: config.teamId, resource_type: 'artifact', resource_id: config.artifactId });
    return api(config.apiUrl + '?' + params.toString()).then(function (data) {
      comments = data.comments;
      setStatus('');
      render();
    }).catch(function (error) { setStatus(error.message || labels.loadFailed); });
  }

  function save(button, input, fields) {
    if (button.disabled) return;
    button.disabled = true;
    input.readOnly = true;
    var body = { team_id: config.teamId, resource_type: 'artifact', resource_id: config.artifactId, body: fields.body };
    if (fields.parent_id) body.parent_id = fields.parent_id;
    if (fields.anchor) body.anchor = fields.anchor;
    api(config.apiUrl, { method: 'POST', body: body }).then(function (data) {
      input.value = '';
      if (fields.parent_id) return load();
      if (shown && shown.kind === 'draft') post('clear');
      shown = null;
      card.hidden = true;
      return load().then(function () { if (fields.anchor) openThread(data.comment.id); });
    }).catch(function (error) { setStatus(error.message || labels.saveFailed); })
      .then(function () { button.disabled = false; input.readOnly = false; });
  }

  function setPlacing(on) {
    if (!placeButton) return;
    placeButton.setAttribute('aria-pressed', on ? 'true' : 'false');
    hint.hidden = !on;
    post('mode', { on: on });
  }

  function togglePanel(open) {
    panel.hidden = !open;
    listButton.setAttribute('aria-pressed', open ? 'true' : 'false');
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (event.source !== frame.contentWindow || !data || data.channel !== config.channel || data.nonce !== config.nonce) return;
    if (data.type === 'ready') { frameReady = true; sendAnchors(); }
    else if (data.type === 'place' && data.anchor && config.canPost) {
      setPlacing(false);
      var anchor = data.anchor.quote
        ? { quote: String(data.anchor.quote).slice(0, 1000), prefix: String(data.anchor.prefix || ''), suffix: String(data.anchor.suffix || '') }
        : { point: data.anchor.point };
      openDraft(anchor, data.rect);
    } else if (data.type === 'open' && typeof data.id === 'string') {
      openThread(data.id);
    } else if (data.type === 'track' && shown) {
      if ((shown.kind === 'draft' && data.id === 'draft') || (shown.kind === 'thread' && data.id === shown.id)) placeCard(data.rect);
    } else if (data.type === 'missing' && Array.isArray(data.ids)) {
      missing = {};
      data.ids.forEach(function (id) { missing[id] = true; });
      renderList();
    } else if (data.type === 'escape') {
      setPlacing(false);
      if (shown) closeCard();
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if (placeButton && placeButton.getAttribute('aria-pressed') === 'true') setPlacing(false);
    else if (shown) closeCard();
  });

  if (placeButton) placeButton.addEventListener('click', function () {
    var on = placeButton.getAttribute('aria-pressed') !== 'true';
    if (on && shown) closeCard();
    setPlacing(on);
  });
  listButton.addEventListener('click', function () { togglePanel(panel.hidden); });
  document.getElementById('hide-comments').addEventListener('click', function () { togglePanel(false); });

  var form = document.getElementById('new-comment');
  if (form) form.addEventListener('submit', function (event) {
    event.preventDefault();
    save(form.querySelector('button.primary'), form.querySelector('textarea'), { body: form.querySelector('textarea').value });
  });

  frame.src = config.frameSrc;
  if (config.teamId) load(); else renderList();
})();`;

function pageConfig(input: CommentsPageInput): string {
  const config = {
    channel: COMMENTS_CHANNEL,
    nonce: input.bridgeNonce,
    frameSrc: input.frameSrc,
    apiUrl: input.apiUrl,
    artifactId: input.artifactId,
    teamId: input.teamId,
    canPost: input.canPost,
    language: input.language,
    labels: input.labels,
    pin: PIN_SVG,
  };
  // A literal "<" in the JSON could close the config element, so it is escaped.
  return JSON.stringify(config).replace(/</g, "\\u003c");
}

export function artifactCommentsPage(input: CommentsPageInput): string {
  const title = escapeHtml(input.title);
  const l = (key: string) => escapeHtml(input.labels[key] ?? key);
  const composer = !input.teamId
    ? `<p class="note">${l("noTeam")}</p>`
    : !input.canPost
      ? `<p class="note">${l("readOnly")}</p>`
      : `<p class="hint">${l("hint")}</p>
<form id="new-comment">
<textarea maxlength="8000" required aria-label="${l("wholePage")}" placeholder="${l("wholePage")}"></textarea>
<div class="row"><button class="primary">${l("comment")}</button></div>
</form>`;
  const place = input.teamId && input.canPost
    ? `<button type="button" class="primary" id="place-comment" aria-pressed="false">${PIN_SVG}<span>${l("comment")}</span></button>`
    : "";
  return `<!doctype html>
<html lang="${escapeHtml(input.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<link rel="icon" href="${faviconDataUri(input.favicon)}">
${input.barStyle}
<style>${PAGE_STYLE}</style>
</head>
<body>
${input.barHtml}
<div id="review">
<iframe id="artifact-frame" title="${title}" sandbox="allow-scripts allow-downloads" allow="autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>
<p id="place-hint" role="status" hidden>${l("placeHint")}</p>
<aside id="comments" aria-label="${l("comments")}" hidden>
<header><h2>${l("comments")}</h2><button type="button" class="link" id="hide-comments" aria-label="${l("close")}">×</button></header>
<div id="comment-scroll">
${composer}
<p class="status" id="comment-status" role="status"></p>
<div id="comment-list"></div>
</div>
</aside>
<div id="toolbar">${place}<button type="button" id="show-comments" aria-pressed="false" aria-controls="comments"><span>${l("comments")}</span></button></div>
</div>
<div id="card" role="dialog" aria-label="${l("comment")}" hidden></div>
<script type="application/json" id="comments-config">${pageConfig(input)}</script>
<script nonce="${escapeHtml(input.scriptNonce)}">${HOST_SCRIPT}</script>
</body>
</html>`;
}
