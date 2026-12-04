/** The script served at /a/assets/attributes.js. It runs inside the artifact's sandbox. */
export function attributesRuntimeScript(): string { return RUNTIME; }

// Browser JavaScript in a String.raw template: no backticks and no dollar-brace sequence may appear in it.
const RUNTIME = String.raw`(function () {
  var script = document.currentScript;
  if (!script) return;
  if (window.__artifactAttributes) return;
  window.__artifactAttributes = { version: 1 };

  var CH = 'artifact-bridge';
  var V = 1;
  var CALLBACK_ACTIONS = ['call', 'ask', 'notify'];
  var TRIGGERS = ['rendered', 'visible', 'hidden', 'clicked', 'scrolled-past', 'ended'];
  var ACTIONS = ['play', 'pause', 'toggle', 'call', 'ask', 'notify'];
  var CALLBACK_KIND = { call: 'code', ask: 'model', notify: 'agent' };

  // An empty prefix list would leave no attribute to write state to, so the core slug stands in.
  var prefixes = (script.dataset.prefixes || 'pidgin').split(/\s+/).filter(function (p) {
    return /^[a-z][a-z0-9]*$/.test(p);
  });
  if (prefixes.length === 0) prefixes = ['pidgin'];
  var bridgeNonce = script.dataset.bridgeNonce || '';
  var parentOrigin = script.dataset.parentOrigin || '';
  var bridged = bridgeNonce !== '' && parentOrigin !== '' && window.parent !== window;

  var prefs = { 'autoplay.disabled': false };
  var ready = false;
  var records = [];
  var groups = [];
  var bound = [];
  var watched = [];
  var blocked = false;
  var pending = null;
  var pendingByViewer = false;
  var lastPaused = null;
  var fallbackTimer = null;
  var lastReport = null;
  var pendingCalls = {};
  var callSeq = 0;
  var frameQueued = false;

  // Attribute helpers: every edition's prefix is read, the core one always.
  function attr(el, name) {
    for (var i = 0; i < prefixes.length; i++) {
      var v = el.getAttribute('data-' + prefixes[i] + '-' + name);
      if (v !== null) return v;
    }
    return null;
  }

  function sel(name) {
    return prefixes.map(function (p) { return '[data-' + p + '-' + name + ']'; }).join(',');
  }

  function setState(el, value) {
    el.setAttribute('data-' + prefixes[0] + '-state', value);
  }

  function isMedia(el) {
    return !!el && (el.tagName === 'AUDIO' || el.tagName === 'VIDEO');
  }

  function isPlaying(el) {
    return !el.paused && !el.ended;
  }

  function queryOrNull(selector) {
    if (!selector) return null;
    try { return document.querySelector(selector); } catch (err) { return null; }
  }

  function merge(a, b) {
    var out = {};
    [a, b].forEach(function (src) {
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
    });
    return out;
  }

  // Bridge: every message carries the channel, version and nonce the host checks.
  function post(type, fields) {
    if (!bridged) return;
    try {
      window.parent.postMessage(merge({ channel: CH, v: V, nonce: bridgeNonce, type: type }, fields), parentOrigin);
    } catch (err) { /* the host may have gone away; the page keeps working alone */ }
  }

  function allowed() {
    return ready && prefs['autoplay.disabled'] !== true;
  }

  function mergePrefs(p) {
    if (!p || typeof p !== 'object') return;
    for (var k in p) {
      if (Object.prototype.hasOwnProperty.call(p, k) && typeof p[k] === 'boolean') prefs[k] = p[k];
    }
  }

  // Rule group: playables. Records hold what the gate knows about each autoplay element.
  function recordFor(el) {
    for (var i = 0; i < records.length; i++) if (records[i].el === el) return records[i];
    return null;
  }

  function anyPlaying() {
    for (var i = 0; i < records.length; i++) if (isPlaying(records[i].el)) return true;
    return false;
  }

  function findAnchor(el) {
    var named = queryOrNull(attr(el, 'for'));
    if (named) return named;
    var section = el.closest(sel('section'));
    if (section) return section;
    var headings = document.querySelectorAll('h1,h2,h3,h4,h5,h6');
    var last = null;
    for (var i = 0; i < headings.length; i++) {
      if (headings[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) last = headings[i];
    }
    return last || el.parentElement || el;
  }

  function groupFor(el) {
    var root = el.closest(sel('scroller')) || document.documentElement;
    for (var i = 0; i < groups.length; i++) if (groups[i].root === root) return groups[i];
    var group = { root: root, records: [], current: null };
    groups.push(group);
    return group;
  }

  // Every media element the platform may start gets a record, so the gate and the one-at-a-time rule
  // cover it. 'bound' is an element with no autoplay of its own that a binding plays.
  function addRecord(el, bound) {
    var mode = bound ? 'bound' : (attr(el, 'autoplay') || '').trim().toLowerCase();
    if (mode !== 'visible' && mode !== 'scroll' && mode !== 'bound') mode = 'rendered';
    var rec = {
      el: el, mode: mode, anchor: null, group: null, want: false, done: false,
      auto: false, platformStart: false, platformStop: false, inView: false, starting: false
    };
    if (mode === 'scroll') {
      rec.anchor = findAnchor(el);
      rec.group = groupFor(el);
      rec.group.records.push(rec);
    }
    records.push(rec);
    listen(rec);
    return rec;
  }

  // Each listener tells a viewer's action apart from the platform's own play and pause calls.
  function listen(rec) {
    var el = rec.el;
    el.addEventListener('play', function () {
      if (rec.platformStart) {
        rec.platformStart = false;
      } else {
        rec.auto = false;
        displace(rec, true);
      }
      report();
    });
    el.addEventListener('pause', function () {
      if (rec.platformStop) rec.platformStop = false;
      else if (!el.ended) { rec.done = true; rec.auto = false; }
      report();
    });
    el.addEventListener('ended', function () {
      rec.done = true;
      rec.auto = false;
      fire('ended', el, false);
      sync();
      report();
    });
  }

  function addBound(el, list) {
    var entry = { el: el, bindings: list, inView: false, past: false };
    bound.push(entry);
    if (list.some(isWatching)) watched.push(entry);
  }

  function collect() {
    var media = document.querySelectorAll('audio, video');
    for (var i = 0; i < media.length; i++) {
      if (attr(media[i], 'autoplay') !== null) addRecord(media[i]);
    }
    var nodes = document.querySelectorAll(sel('on'));
    for (var j = 0; j < nodes.length; j++) {
      var list = parseBindings(attr(nodes[j], 'on') || '');
      if (list.length === 0) continue;
      if (isMedia(nodes[j]) && !recordFor(nodes[j])) addRecord(nodes[j], true);
      addBound(nodes[j], list);
    }
  }

  // Only one governed playable sounds at a time. A start by the viewer pauses every other one; a start
  // by the platform pauses only what the platform started. What is displaced stays paused until the
  // viewer plays it or its trigger re-arms it.
  function displace(rec, byViewer) {
    for (var i = 0; i < records.length; i++) {
      var other = records[i];
      if (other !== rec && isPlaying(other.el) && (byViewer || other.auto === true)) {
        stop(other);
        other.done = true;
        other.auto = false;
      }
    }
  }

  // Rule group: starting and stopping. Only sync() starts autoplay, and only start() calls play().
  function start(rec, byViewer) {
    // A play still in flight counts as started, so a second sync() cannot ask the same element again.
    if (isPlaying(rec.el) || rec.starting) return;
    displace(rec, byViewer);
    rec.auto = !byViewer;
    rec.platformStart = true;
    var p;
    try {
      p = rec.el.play();
    } catch (err) {
      rec.platformStart = false;
      rec.auto = false;
      return;
    }
    if (!p || typeof p.then !== 'function') return;
    rec.starting = true;
    p.then(function () {
      rec.starting = false;
      // Any play that succeeds means sound is no longer waiting, whichever path started it.
      pending = null;
      blocked = false;
      report();
    }, function (err) {
      rec.starting = false;
      rec.platformStart = false;
      rec.auto = false;
      if (err && err.name === 'NotAllowedError') {
        blocked = true;
        pending = rec;
        pendingByViewer = byViewer;
      }
      report();
    });
  }

  function stop(rec) {
    if (!isPlaying(rec.el)) return;
    rec.platformStop = true;
    rec.el.pause();
  }

  // Rule group: geometry. measure() sets what each trigger wants; it starts nothing itself.
  // The visible share of the element's area: the overlap on both axes over the whole area.
  function ratio(el) {
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && el.parentElement) r = el.parentElement.getBoundingClientRect();
    var area = r.width * r.height;
    if (!(area > 0)) return 0;
    var w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
    var h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / area;
  }

  function measureVisible(rec) {
    var inView = ratio(rec.el) >= 0.5;
    if (inView === rec.inView) return;
    rec.inView = inView;
    if (inView) {
      rec.want = true;
    } else {
      rec.want = false;
      rec.done = false;
      if (rec.auto) stop(rec);
    }
  }

  // A section is current once its anchor's top edge has passed 45% of the frame height.
  function measureScroller(group) {
    var line = window.innerHeight * 0.45;
    var current = null;
    for (var i = 0; i < group.records.length; i++) {
      var rec = group.records[i];
      if (rec.anchor && rec.anchor.getBoundingClientRect().top <= line) current = rec;
    }
    if (current === group.current) return;
    var old = group.current;
    if (old) {
      old.want = false;
      old.done = false;
      if (old.auto) stop(old);
    }
    group.current = current;
    if (current) {
      current.want = true;
      current.done = false;
    }
  }

  function measureBindings() {
    for (var i = 0; i < watched.length; i++) {
      var entry = watched[i];
      var inView = ratio(entry.el) >= 0.5;
      var past = entry.el.getBoundingClientRect().bottom < 0;
      if (inView !== entry.inView) {
        entry.inView = inView;
        fireEntry(entry, inView ? 'visible' : 'hidden', false);
      }
      if (past !== entry.past) {
        entry.past = past;
        if (past) fireEntry(entry, 'scrolled-past', false);
      }
    }
  }

  function measure() {
    for (var i = 0; i < records.length; i++) {
      if (records[i].mode === 'visible') measureVisible(records[i]);
    }
    for (var j = 0; j < groups.length; j++) measureScroller(groups[j]);
    measureBindings();
  }

  // Rule group: the gate. Nothing starts unless the page is ready, the viewer allows it, and nothing else runs.
  function firstWanted() {
    var order = ['scroll', 'visible', 'rendered', 'bound'];
    for (var m = 0; m < order.length; m++) {
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        if (rec.mode === order[m] && rec.want && !rec.done) return rec;
      }
    }
    return null;
  }

  function rank(rec) {
    return rec.mode === 'scroll' ? 3 : rec.mode === 'visible' ? 2 : 1;
  }

  function sync() {
    if (!allowed() || pending !== null) return;
    var candidate = firstWanted();
    if (!candidate || isPlaying(candidate.el)) return;
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (!isPlaying(rec.el)) continue;
      // Never interrupt what the viewer started, nor a platform-started playable of the same or a higher rank.
      if (rec.auto !== true || rank(rec) >= rank(candidate)) return;
    }
    start(candidate, false);
  }

  function applyPrefs() {
    if (allowed()) {
      measure();
      sync();
    } else {
      for (var i = 0; i < records.length; i++) {
        if (records[i].auto === true && isPlaying(records[i].el)) stop(records[i]);
      }
      if (pending && !pendingByViewer) {
        pending = null;
        blocked = false;
      }
    }
    report();
  }

  function schedule() {
    if (frameQueued) return;
    frameQueued = true;
    var run = function () {
      frameQueued = false;
      measure();
      sync();
      report();
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    else setTimeout(run, 50);
  }

  function becomeReady() {
    if (ready) return;
    ready = true;
    for (var i = 0; i < bound.length; i++) fireEntry(bound[i], 'rendered', false);
    for (var j = 0; j < records.length; j++) {
      if (records[j].mode === 'rendered') records[j].want = true;
    }
    measure();
    sync();
    report();
  }

  // Rule group: viewer controls. A viewer's pause is never undone by the platform.
  function viewerPause() {
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (isPlaying(rec.el)) {
        lastPaused = rec;
        rec.done = true;
        rec.auto = false;
        stop(rec);
      }
    }
    pending = null;
    blocked = false;
    report();
  }

  function viewerPlay() {
    var first = groups[0];
    // A refused autoplay the viewer did not ask for must not override the section they are reading.
    var target = (pendingByViewer && pending) || (first && first.current) || lastPaused || pending || records[0];
    if (!target) return;
    target.done = false;
    pending = null;
    start(target, true);
  }

  // Rule group: bindings. A binding is parsed once; a trigger fires the bindings that name it.
  function parseBindings(text) {
    var out = [];
    var parts = text.split(';');
    for (var i = 0; i < parts.length; i++) {
      var m = /^([a-z-]+)\s*:\s*([a-z]+)(?:\(([^)]*)\))?$/.exec(parts[i].trim());
      if (!m) continue;
      var b = { trigger: m[1], action: m[2], arg: (m[3] || '').trim() };
      if (TRIGGERS.indexOf(b.trigger) < 0 || ACTIONS.indexOf(b.action) < 0) continue;
      // Callbacks come only from a viewer's click, so no other trigger may carry one.
      if (CALLBACK_ACTIONS.indexOf(b.action) >= 0 && b.trigger !== 'clicked') continue;
      out.push(b);
    }
    return out;
  }

  function isWatching(b) {
    return b.trigger === 'visible' || b.trigger === 'hidden' || b.trigger === 'scrolled-past';
  }

  function entryFor(el) {
    for (var i = 0; i < bound.length; i++) if (bound[i].el === el) return bound[i];
    return null;
  }

  function fireEntry(entry, trigger, byViewer) {
    for (var i = 0; i < entry.bindings.length; i++) {
      if (entry.bindings[i].trigger === trigger) run(entry.bindings[i], entry.el, byViewer);
    }
  }

  function fire(trigger, el, byViewer) {
    var entry = entryFor(el);
    if (entry) fireEntry(entry, trigger, byViewer);
  }

  function run(b, el, byViewer) {
    if (CALLBACK_ACTIONS.indexOf(b.action) >= 0) {
      requestCallback(b, el);
      return;
    }
    var target = b.arg ? queryOrNull(b.arg) : el;
    if (!isMedia(target)) return;
    var rec = recordFor(target) || addRecord(target, true);
    var action = b.action;
    if (action === 'toggle') action = isPlaying(target) ? 'pause' : 'play';
    if (action === 'pause') {
      rec.done = true;
      rec.auto = false;
      stop(rec);
      return;
    }
    playRecord(rec, byViewer);
  }

  // A viewer's play skips the gate; any other play is autoplay and waits its turn.
  function playRecord(rec, byViewer) {
    rec.done = false;
    if (byViewer) {
      start(rec, true);
    } else {
      rec.want = true;
      sync();
    }
  }

  // Rule group: callbacks. The frame only asks by name; the shell makes the call.
  function readInputs(scope) {
    var out = {};
    var nodes = scope.querySelectorAll(sel('input'));
    for (var i = 0; i < nodes.length && i < 16; i++) {
      var node = nodes[i];
      var value = node.value != null ? node.value : (node.textContent || '');
      out[attr(node, 'input')] = String(value).slice(0, 4000);
    }
    return out;
  }

  function requestCallback(b, el) {
    callSeq += 1;
    var id = 'cb' + callSeq;
    var scope = el.closest(sel('scope')) || el;
    pendingCalls[id] = { el: el, target: queryOrNull(attr(el, 'target')) };
    setState(el, 'pending');
    if (!bridged) {
      finishCallback({ id: id, ok: false, error: 'no_bridge' });
      return;
    }
    post('callback.request', {
      id: id, kind: CALLBACK_KIND[b.action], name: b.arg, inputs: readInputs(scope)
    });
    setTimeout(function () { finishCallback({ id: id, ok: false, error: 'timeout' }); }, 30000);
  }

  function finishCallback(d) {
    if (!d || !Object.prototype.hasOwnProperty.call(pendingCalls, d.id)) return;
    var entry = pendingCalls[d.id];
    delete pendingCalls[d.id];
    var ok = d.ok === true;
    setState(entry.el, ok ? 'done' : 'error');
    if (entry.target) {
      entry.target.textContent = ok && d.output && typeof d.output.text === 'string' ? d.output.text : '';
      setState(entry.target, ok ? 'done' : 'error');
    }
  }

  // Rule group: gestures and links. A trusted gesture retries a refused sound.
  function onGesture(e) {
    if (!e.isTrusted || !pending) return;
    var r = pending;
    var v = pendingByViewer;
    pending = null;
    blocked = false;
    // A viewer's refused play is retried as it was. Refused autoplay goes back through the gate,
    // because the reader may have moved to another section since.
    if (v) start(r, true);
    else sync();
    report();
  }

  function onClick(e) {
    if (!e.isTrusted) return;
    var el = e.target && e.target.closest ? e.target.closest(sel('on')) : null;
    if (el) fire('clicked', el, true);
  }

  // The frame cannot open windows or move the host page's tab. A link to another document is handed to the
  // host, which opens it in a new tab. A fragment link, or a scheme the host would not open, is left alone.
  function onLinkClick(e) {
    if (!e.isTrusted || !e.target || !e.target.closest) return;
    var a = e.target.closest('a[href]');
    if (!a) return;
    var u;
    try { u = new URL(a.href, location.href); } catch (err) { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return;
    if (u.protocol !== 'mailto:' && u.href.split('#')[0] === location.href.split('#')[0]) return;
    e.preventDefault();
    if (u.href.length <= 2048) post('open-link', { href: u.href });
  }

  // Rule group: the bridge inbound. The host's checks are repeated here: source, channel, version and nonce.
  function onMessage(e) {
    var d = e.data;
    if (e.source !== window.parent || !d || typeof d !== 'object') return;
    if (d.channel !== CH || d.v !== V || d.nonce !== bridgeNonce) return;
    if (d.type === 'init') {
      mergePrefs(d.prefs);
      becomeReady();
      applyPrefs();
    } else if (d.type === 'wait') {
      // The host is there and is loading the viewer's preferences, so the runtime waits longer before it falls back to the defaults.
      if (!ready) { clearTimeout(fallbackTimer); fallbackTimer = setTimeout(becomeReady, 5000); }
    } else if (d.type === 'prefs') {
      mergePrefs(d.prefs);
      applyPrefs();
    } else if (d.type === 'media.command') {
      if (d.action === 'pause') viewerPause();
      else if (d.action === 'play') viewerPlay();
    } else if (d.type === 'callback.result') {
      finishCallback(d);
    }
  }

  // Rule group: reporting. The host hears only when the state changes.
  function report() {
    var group = groups[0];
    var section = null;
    if (group && group.current) {
      section = { index: group.records.indexOf(group.current), count: group.records.length };
    }
    var msg = { playables: records.length, playing: anyPlaying(), blocked: blocked, section: section };
    var text = JSON.stringify(msg);
    if (text === lastReport) return;
    lastReport = text;
    post('media.state', msg);
  }

  function boot() {
    collect();
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    document.addEventListener('pointerdown', onGesture, true);
    // A touch grants activation on release, a mouse on press.
    document.addEventListener('pointerup', onGesture, true);
    document.addEventListener('touchend', onGesture, true);
    document.addEventListener('keydown', onGesture, true);
    document.addEventListener('click', onClick);
    if (bridged) {
      document.addEventListener('click', onLinkClick, true);
      window.addEventListener('message', onMessage);
      post('hello', { runtime: 1, features: ['autoplay', 'on'] });
      fallbackTimer = setTimeout(becomeReady, 1500);
    } else {
      becomeReady();
    }
  }

  if (document.readyState !== 'loading') boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();`;
