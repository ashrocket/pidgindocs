/**
 * The script added to an artifact shown on its comments page (/a/:id/comments). It puts the
 * comment pins in the document itself, as Claude artifacts do.
 *
 * The artifact runs in a sandbox with an opaque origin, so it cannot call the API, and the comments
 * page cannot reach into its DOM. This script draws the pins, highlights and the selection button
 * inside the page; the page shows the comment cards and talks to the API. They speak with
 * postMessage on one channel:
 *
 *   page -> artifact  anchors {anchors: [{id, quote, prefix, suffix, point}]}  pins to draw
 *                     focus {id}       scroll to that pin and mark it (null: none)
 *                     mode {on}        while on, the next click drops a new pin there
 *                     clear            remove the new pin that was not saved
 *   artifact -> page  ready            the page may send anchors
 *                     place {anchor, rect}  the reader dropped a pin or commented on a selection
 *                     open {id, rect}  the reader clicked a pin
 *                     track {id, rect} a shown pin moved (scroll or resize); rect is null when off screen
 *                     missing {ids}    passages that are no longer in the page
 *                     escape           the reader pressed Escape
 *
 * A passage is a W3C TextQuoteSelector over the page's text nodes; a spot is the clicked element's
 * child-index path from the body and the spot within it, with the spot on the whole page as a
 * fallback. Highlights use the CSS Custom Highlight API. Every element this script adds sits in one
 * layer after the body, so the authored body's own structure is never changed. No message carries
 * a comment's text; the nonce only tells each side who is speaking.
 */
export const COMMENTS_CHANNEL = "artifact-comments";

/** Characters of context kept on each side of a quote. */
export const ANCHOR_CONTEXT = 32;

/** The comment pin: a folded-paper triangle whose bottom-left corner marks the spot. */
export const PIN_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">' +
  '<path d="M2 22 22 2v20z" fill="#1f5554"/><path d="M2 22 22 2 12.5 13z" fill="#5fa9a5"/></svg>';

// Embedded in a script element: never a backtick, a dollar-brace sequence or a closing script tag.
const BRIDGE_SCRIPT = String.raw`(function () {
  'use strict';
  var config = JSON.parse(document.currentScript.getAttribute('data-config'));
  var CONTEXT = config.context;
  var anchors = [];
  var placed = [];
  var placing = false;
  var draft = null;
  var activeId = null;
  var supportsHighlights = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';

  var style = document.createElement('style');
  style.textContent =
    '::highlight(artifact-comment){background-color:rgba(255,196,0,.32)}' +
    '::highlight(artifact-comment-active){background-color:rgba(255,160,0,.62)}' +
    'html.artifact-comment-placing,html.artifact-comment-placing *{cursor:crosshair!important}' +
    '#artifact-comment-layer{position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646}' +
    '#artifact-comment-layer button{all:initial;position:absolute;cursor:pointer;box-sizing:border-box}' +
    '#artifact-comment-layer .pin{width:24px;height:24px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35));transition:transform .12s;transform-origin:0 100%}' +
    '#artifact-comment-layer .pin svg{display:block}' +
    '#artifact-comment-layer .pin:hover,#artifact-comment-layer .pin.active{transform:scale(1.25)}' +
    '#artifact-comment-layer .pin:focus-visible{outline:2px solid #1f5554;outline-offset:2px}' +
    '#artifact-comment-layer .pin.draft{opacity:.85}' +
    '#artifact-comment-layer .select{font:600 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#fff;' +
    'background:#1f5554;border-radius:14px;padding:7px 12px 7px 30px;box-shadow:0 2px 6px rgba(0,0,0,.25);white-space:nowrap}' +
    '#artifact-comment-layer .select svg{position:absolute;left:8px;top:5px;width:16px;height:16px}' +
    '#artifact-comment-layer .select svg path:first-child{fill:#fff}' +
    '#artifact-comment-layer [hidden]{display:none}' +
    '@media print{#artifact-comment-layer{display:none}}';
  (document.head || document.documentElement).appendChild(style);

  var layer = document.createElement('div');
  layer.id = 'artifact-comment-layer';
  document.documentElement.appendChild(layer);

  var selectButton = document.createElement('button');
  selectButton.type = 'button';
  selectButton.className = 'select';
  selectButton.innerHTML = config.pin;
  selectButton.appendChild(document.createTextNode(config.labels.comment));
  selectButton.hidden = true;
  layer.appendChild(selectButton);

  function send(type, fields) {
    var message = fields || {};
    message.channel = config.channel;
    message.nonce = config.nonce;
    message.type = type;
    window.parent.postMessage(message, config.parentOrigin);
  }

  function own(node) { return !!node && (node === layer || layer.contains(node)); }

  // The page's text as one string, with each text node's start offset. Script and style text is not page text.
  function snapshot() {
    var skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        for (var up = node.parentNode; up && up !== document.body; up = up.parentNode) {
          if (skip[up.nodeName]) return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [], starts = [], text = '', node;
    while ((node = walker.nextNode())) { nodes.push(node); starts.push(text.length); text += node.data; }
    return { nodes: nodes, starts: starts, text: text };
  }

  function offsetOf(snap, container, offset) {
    if (container.nodeType === 3) {
      var index = snap.nodes.indexOf(container);
      return index < 0 ? -1 : snap.starts[index] + offset;
    }
    var point = document.createRange();
    point.setStart(container, offset);
    for (var i = 0; i < snap.nodes.length; i++) {
      if (point.comparePoint(snap.nodes[i], 0) >= 0) return snap.starts[i];
    }
    return snap.text.length;
  }

  function pointAt(snap, position, isEnd) {
    for (var i = 0; i < snap.nodes.length; i++) {
      var start = snap.starts[i], end = start + snap.nodes[i].data.length;
      if (isEnd ? position > start && position <= end : position >= start && position < end) return [snap.nodes[i], position - start];
    }
    return null;
  }

  // Where a quote is now: with its context first, then the quote alone.
  function locate(snap, anchor) {
    var prefix = anchor.prefix || '', suffix = anchor.suffix || '';
    var tries = [[prefix + anchor.quote + suffix, prefix.length], [prefix + anchor.quote, prefix.length], [anchor.quote + suffix, 0], [anchor.quote, 0]];
    for (var i = 0; i < tries.length; i++) {
      var at = snap.text.indexOf(tries[i][0]);
      if (at < 0) continue;
      var start = pointAt(snap, at + tries[i][1], false), end = pointAt(snap, at + tries[i][1] + anchor.quote.length, true);
      if (!start || !end) return null;
      var range = document.createRange();
      range.setStart(start[0], start[1]);
      range.setEnd(end[0], end[1]);
      return range;
    }
    return null;
  }

  // The element's child-index path from the body, or null when it is not inside the body.
  function pathOf(element) {
    var parts = [], node = element;
    for (; node && node !== document.body; node = node.parentElement) {
      if (!node.parentElement) return null;
      parts.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    }
    return node === document.body ? parts.join('/') : null;
  }

  function elementAt(path) {
    var node = document.body;
    if (path) {
      var parts = path.split('/');
      for (var i = 0; i < parts.length && node; i++) node = node.children[+parts[i]];
    }
    return node || null;
  }

  function pageSize() {
    var root = document.documentElement;
    return { width: Math.max(root.scrollWidth, 1), height: Math.max(root.scrollHeight, 1) };
  }

  // The spot, in document coordinates, where a pin's tip sits.
  function spotOf(item) {
    if (item.range) {
      var rects = item.range.getClientRects();
      var last = rects.length ? rects[rects.length - 1] : item.range.getBoundingClientRect();
      return { left: last.right + window.scrollX, top: last.top + window.scrollY + 4 };
    }
    var point = item.point, element = elementAt(point.path);
    if (element && element.getClientRects().length) {
      var box = element.getBoundingClientRect();
      return { left: box.left + window.scrollX + box.width * point.x, top: box.top + window.scrollY + box.height * point.y };
    }
    var size = pageSize();
    return { left: size.width * point.px, top: size.height * point.py };
  }

  function rectOf(element) {
    var box = element.getBoundingClientRect();
    if (box.bottom < 0 || box.top > window.innerHeight || box.right < 0 || box.left > window.innerWidth) return null;
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  }

  function makePin(id, label) {
    var pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'pin';
    pin.innerHTML = config.pin;
    pin.setAttribute('aria-label', label);
    pin.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (id) send('open', { id: id, rect: rectOf(pin) });
    });
    layer.appendChild(pin);
    return pin;
  }

  function position(item) {
    var spot = spotOf(item);
    item.pin.style.left = spot.left + 'px';
    item.pin.style.top = (spot.top - 24) + 'px';
  }

  function layout() {
    placed.forEach(position);
    if (draft) position(draft);
  }

  function draw() {
    placed.forEach(function (item) { layer.removeChild(item.pin); });
    placed = [];
    var snap = snapshot(), missing = [];
    anchors.forEach(function (anchor) {
      var item = { id: anchor.id };
      if (anchor.quote) {
        item.range = locate(snap, anchor);
        if (!item.range) { missing.push(anchor.id); return; }
      } else if (anchor.point) {
        item.point = anchor.point;
      } else return;
      item.pin = makePin(anchor.id, config.labels.open);
      if (anchor.id === activeId) item.pin.classList.add('active');
      position(item);
      placed.push(item);
    });
    if (supportsHighlights) {
      var all = new Highlight();
      placed.forEach(function (item) { if (item.range) all.add(item.range); });
      CSS.highlights.set('artifact-comment', all);
    }
    send('missing', { ids: missing });
  }

  function find(id) {
    for (var i = 0; i < placed.length; i++) if (placed[i].id === id) return placed[i];
    return null;
  }

  function focus(id) {
    activeId = id;
    placed.forEach(function (item) { item.pin.classList.toggle('active', item.id === id); });
    if (supportsHighlights) CSS.highlights.delete('artifact-comment-active');
    var item = id && find(id);
    if (!item) return;
    if (item.range && supportsHighlights) CSS.highlights.set('artifact-comment-active', new Highlight(item.range));
    if (!rectOf(item.pin)) item.pin.scrollIntoView({ block: 'center', inline: 'nearest' });
    send('track', { id: id, rect: rectOf(item.pin) });
  }

  function clearDraft() {
    if (draft) layer.removeChild(draft.pin);
    draft = null;
  }

  function setPlacing(on) {
    placing = on;
    document.documentElement.classList.toggle('artifact-comment-placing', on);
  }

  function place(anchor, item) {
    clearDraft();
    focus(null);
    item.pin = makePin(null, config.labels.comment);
    item.pin.classList.add('draft', 'active');
    draft = item;
    position(item);
    send('place', { anchor: anchor, rect: rectOf(item.pin) });
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.channel !== config.channel || data.nonce !== config.nonce) return;
    if (data.type === 'anchors' && Array.isArray(data.anchors)) {
      anchors = data.anchors.filter(function (a) { return a && typeof a.id === 'string'; });
      draw();
    } else if (data.type === 'focus') {
      focus(typeof data.id === 'string' ? data.id : null);
    } else if (data.type === 'mode') {
      setPlacing(data.on === true);
    } else if (data.type === 'clear') {
      clearDraft();
    }
  });

  // In comment mode the next click drops a pin there, and the page's own handlers never see it.
  document.addEventListener('click', function (event) {
    if (!placing || own(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    setPlacing(false);
    var target = event.target.nodeType === 1 ? event.target : event.target.parentElement;
    var path = target && pathOf(target);
    if (path === null || path === undefined) { target = document.body; path = ''; }
    var box = target.getBoundingClientRect(), size = pageSize();
    var clamp = function (value) { return Math.min(1, Math.max(0, value)); };
    var point = {
      path: path,
      x: clamp(box.width ? (event.clientX - box.left) / box.width : 0),
      y: clamp(box.height ? (event.clientY - box.top) / box.height : 0),
      px: clamp((event.clientX + window.scrollX) / size.width),
      py: clamp((event.clientY + window.scrollY) / size.height)
    };
    place({ point: point }, { point: point });
  }, true);

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { setPlacing(false); send('escape'); }
  });

  // A selection shows a Comment button at its end; pressing it pins a comment to the passage.
  var selection = null, waiting = 0;
  selectButton.addEventListener('mousedown', function (event) { event.preventDefault(); });
  selectButton.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    selectButton.hidden = true;
    if (!selection) return;
    var chosen = selection;
    selection = null;
    place(chosen.anchor, { range: chosen.range });
    var current = document.getSelection();
    if (current) current.removeAllRanges();
  });
  document.addEventListener('selectionchange', function () {
    clearTimeout(waiting);
    waiting = setTimeout(function () {
      var current = document.getSelection();
      if (!config.canPost || !current || current.isCollapsed || !current.rangeCount || own(current.anchorNode)) {
        selectButton.hidden = true;
        selection = null;
        return;
      }
      var range = current.getRangeAt(0).cloneRange(), snap = snapshot();
      var start = offsetOf(snap, range.startContainer, range.startOffset);
      var end = offsetOf(snap, range.endContainer, range.endOffset);
      var quote = start >= 0 && end > start ? snap.text.slice(start, end) : '';
      if (!quote.trim()) { selectButton.hidden = true; selection = null; return; }
      selection = { range: range, anchor: {
        quote: quote.slice(0, 1000),
        prefix: snap.text.slice(Math.max(0, start - CONTEXT), start),
        suffix: snap.text.slice(end, end + CONTEXT)
      } };
      var rects = range.getClientRects();
      var last = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
      selectButton.style.left = (last.right + window.scrollX + 6) + 'px';
      selectButton.style.top = (last.bottom + window.scrollY + 6) + 'px';
      selectButton.hidden = false;
    }, 200);
  });

  var queued = false;
  function moved() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      if (draft) send('track', { id: 'draft', rect: rectOf(draft.pin) });
      var active = activeId && find(activeId);
      if (active) send('track', { id: activeId, rect: rectOf(active.pin) });
    });
  }
  window.addEventListener('scroll', moved, true);
  window.addEventListener('resize', function () { layout(); moved(); });
  window.addEventListener('load', draw);
  if (typeof ResizeObserver === 'function') new ResizeObserver(function () { layout(); moved(); }).observe(document.body);

  send('ready');
})();`;

/** The bridge as a script element. It runs under the artifact's own CSP, which allows inline scripts. */
export function commentsBridgeBlock(input: {
  nonce: string;
  parentOrigin: string;
  canPost: boolean;
  labels: { comment: string; open: string };
}): string {
  const config = JSON.stringify({
    channel: COMMENTS_CHANNEL, nonce: input.nonce, parentOrigin: input.parentOrigin, context: ANCHOR_CONTEXT,
    canPost: input.canPost, labels: input.labels, pin: PIN_SVG,
  }).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<script data-config="${config}">${BRIDGE_SCRIPT}</script>`;
}

/** A nonce from the request, or null: 16 to 64 characters of letters, digits and dashes. */
export function commentsNonce(value: string | null): string | null {
  return value && /^[A-Za-z0-9-]{16,64}$/.test(value) ? value : null;
}
