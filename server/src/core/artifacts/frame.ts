import { appPath } from "../base-path";
import { BRIDGE_CHANNEL, BRIDGE_VERSION } from "./attributes";
import { faviconDataUri } from "./render";

export interface ArtifactFrameInput {
  /** URL path prefix of this deployment: basePath(env). */
  base: string;
  /** The origin of the request, for example https://example.test. */
  origin: string;
  artifactId: string;
  version: number;
  title: string;
  /** The artifact's emoji favicon. */
  favicon: string;
  language: string;
  /** Nonce of the page's own script (CSP). */
  scriptNonce: string;
  /** Nonce that every bridge message carries. */
  bridgeNonce: string;
  /** Query parameters to pass through to the framed artifact, for example token and expires. */
  query?: Record<string, string>;
  /** documentBar(...) output, already HTML. */
  barHtml: string;
  /** documentBarStyle() output, already HTML. */
  barStyle: string;
  preferences: { defaults: Record<string, boolean>; frameNames: string[] };
  /** The edition's slug: the localStorage key prefix. */
  storagePrefix: string;
}

export const FRAME_SANDBOX = "allow-scripts allow-downloads";

const FRAME_STYLE = `html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; overflow: hidden; background: #f6f9f9; }
#artifact-frame { flex: 1 1 auto; min-height: 0; width: 100%; border: 0; display: block; background: #fff; }
#media-bar { flex: 0 0 auto; display: flex; align-items: center; gap: 14px; min-height: 44px; padding: 6px max(16px, env(safe-area-inset-right)) calc(6px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); font: 13px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1d3a39; background: #f6f9f9; border-top: 1px solid #d5e2e1; }
#media-bar[hidden] { display: none; }
#media-status { flex: 1 1 auto; min-width: 0; color: #405a59; }
#media-toggle { font: inherit; font-weight: 600; min-width: 72px; min-height: 32px; padding: 0 14px; color: #fff; background: #1f5554; border: 0; border-radius: 16px; cursor: pointer; }
#media-bar label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; cursor: pointer; }
#media-toggle:focus-visible, #media-bar label:focus-within, #artifact-frame:focus-visible { outline: 2px solid #1f5554; outline-offset: 2px; }`;

/**
 * The host script. Its comments explain the checks that matter for trust.
 * It is embedded in a script element, so it must never contain a backtick,
 * a dollar-brace sequence or a closing script tag.
 */
const HOST_SCRIPT = String.raw`(function () {
  'use strict';
  var config = JSON.parse(document.getElementById('artifact-frame-config').textContent);
  var frame = document.getElementById('artifact-frame');
  var bar = document.getElementById('media-bar');
  var toggle = document.getElementById('media-toggle');
  var status = document.getElementById('media-status');
  var box = document.getElementById('autoplay-disabled');
  var labels = config.labels;
  var hasOwn = Object.prototype.hasOwnProperty;
  var prefs = {};
  var signedIn = false;
  var ready = false;
  // The server's answer about the viewer's preferences has arrived, failed or timed out.
  var loaded = false;
  // Counts the viewer's own changes to the box, so a late answer cannot undo one.
  var viewerEdits = 0;
  var state = { playables: 0, playing: false, blocked: false, section: null };

  for (var defaultName in config.defaults) {
    if (hasOwn.call(config.defaults, defaultName)) prefs[defaultName] = config.defaults[defaultName];
  }

  function merge(base, extra) {
    var out = {};
    var key;
    for (key in base) if (hasOwn.call(base, key)) out[key] = base[key];
    for (key in extra) if (hasOwn.call(extra, key)) out[key] = extra[key];
    return out;
  }

  function isInt(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }

  function isName(value) {
    return typeof value === 'string' && value.length >= 1 && value.length <= 64;
  }

  function readLocal() {
    try {
      for (var name in config.defaults) {
        if (!hasOwn.call(config.defaults, name)) continue;
        var raw = localStorage.getItem(config.storagePrefix + '.' + name);
        if (raw === 'true') prefs[name] = true;
        else if (raw === 'false') prefs[name] = false;
      }
    } catch (e) {}
  }

  function saveLocal() {
    try {
      for (var name in config.defaults) {
        if (!hasOwn.call(config.defaults, name)) continue;
        localStorage.setItem(config.storagePrefix + '.' + name, String(prefs[name] === true));
      }
    } catch (e) {}
  }

  function framePrefs() {
    var out = {};
    for (var i = 0; i < config.frameNames.length; i++) {
      var key = config.frameNames[i];
      if (hasOwn.call(prefs, key)) out[key] = prefs[key];
    }
    return out;
  }

  // The frame's origin is opaque, so '*' is the only target a host can name.
  // No message carries a secret; the nonce only tells the frame who is speaking.
  function post(type, fields) {
    try {
      frame.contentWindow.postMessage(merge({ channel: config.channel, v: config.v, nonce: config.nonce, type: type }, fields), '*');
    } catch (e) {}
  }

  function accepted(event) {
    var data = event.data;
    if (!frame.contentWindow || event.source !== frame.contentWindow) return null;
    if (event.origin !== 'null') return null;
    if (data === null || typeof data !== 'object') return null;
    if (data.channel !== config.channel || data.v !== config.v || data.nonce !== config.nonce) return null;
    if (typeof data.type !== 'string') return null;
    try {
      if (JSON.stringify(data).length > 16384) return null;
    } catch (e) {
      return null;
    }
    return data;
  }

  function onMediaState(data) {
    var section = data.section;
    var sectionOk = section === null || (typeof section === 'object' && isInt(section.index) &&
      isInt(section.count) && section.index >= 0 && section.index < section.count && section.count <= 1000);
    if (!isInt(data.playables) || data.playables < 0 || data.playables > 1000) return;
    if (typeof data.playing !== 'boolean' || typeof data.blocked !== 'boolean' || !sectionOk) return;
    state.playables = data.playables;
    state.playing = data.playing;
    state.blocked = data.blocked;
    state.section = section === null ? null : { index: section.index, count: section.count };
    render();
  }

  function onCallbackRequest(data) {
    if (!isName(data.id) || !isName(data.name)) return;
    if (data.kind !== 'code' && data.kind !== 'model' && data.kind !== 'agent') return;
    post('callback.result', { id: data.id, ok: false, error: 'not_enabled' });
  }

  window.addEventListener('message', function (event) {
    var data = accepted(event);
    if (!data) return;
    if (data.type === 'hello') {
      ready = true;
      // Init carries the stored preference, so it waits for the server's answer.
      if (loaded) post('init', { prefs: framePrefs(), callbacks: {} });
      else post('wait', {});
    } else if (data.type === 'media.state') {
      onMediaState(data);
    } else if (data.type === 'callback.request') {
      onCallbackRequest(data);
    } else if (data.type === 'open-link') {
      openLink(data);
    }
  });

  // The frame may not open windows, so the shell opens a link for it, in a new tab with no opener.
  function openLink(data) {
    var href = data.href;
    if (typeof href !== 'string' || href.length > 2048) return;
    var url;
    try { url = new URL(href); } catch (e) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return;
    try { window.open(url.href, '_blank', 'noopener,noreferrer'); } catch (e) {}
  }

  function render() {
    bar.hidden = state.playables === 0;
    toggle.textContent = state.playing ? labels.pause : labels.play;
    toggle.setAttribute('aria-pressed', String(state.playing));
    if (state.blocked) {
      status.textContent = labels.blocked;
    } else if (state.section) {
      status.textContent = labels.section.replace('{index}', String(state.section.index + 1))
        .replace('{count}', String(state.section.count));
    } else {
      status.textContent = '';
    }
    box.checked = prefs['autoplay.disabled'] === true;
  }

  toggle.addEventListener('click', function () {
    post('media.command', { action: state.playing ? 'pause' : 'play' });
  });

  box.addEventListener('change', function () {
    viewerEdits++;
    prefs['autoplay.disabled'] = box.checked;
    saveLocal();
    if (ready) post('prefs', { prefs: framePrefs() });
    if (signedIn) {
      try {
        fetch(config.prefsUrl, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferences: { 'autoplay.disabled': box.checked } })
        }).then(null, function () {});
      } catch (e) {}
    }
  });

  // Releases the first init. It runs once: when the server answers, fails or runs past the timeout.
  function settle() {
    if (loaded) return;
    loaded = true;
    render();
    if (ready) post('init', { prefs: framePrefs(), callbacks: {} });
  }

  function loadServer() {
    try {
      var editsAtStart = viewerEdits;
      fetch(config.prefsUrl, { credentials: 'same-origin' })
        .then(function (response) { return response.json(); })
        .then(function (body) {
          if (!body || !body.ok || !body.data) { settle(); return; }
          signedIn = body.data.signed_in === true;
          // An answer that arrives after the viewer changed the setting is older than the viewer's choice.
          if (signedIn && viewerEdits === editsAtStart) {
            var values = body.data.preferences || {};
            for (var name in config.defaults) {
              if (hasOwn.call(config.defaults, name) && typeof values[name] === 'boolean') prefs[name] = values[name];
            }
            saveLocal();
          }
          if (loaded) {
            render();
            if (ready) post('prefs', { prefs: framePrefs() });
          } else {
            settle();
          }
        })
        .then(null, function () { settle(); });
      setTimeout(settle, 4000);
    } catch (e) {
      settle();
    }
  }

  window.addEventListener('storage', function (event) {
    var prefix = config.storagePrefix + '.';
    if (typeof event.key !== 'string' || event.key.indexOf(prefix) !== 0) return;
    var name = event.key.slice(prefix.length);
    if (!hasOwn.call(config.defaults, name)) return;
    if (event.newValue !== 'true' && event.newValue !== 'false') return;
    var value = event.newValue === 'true';
    if (prefs[name] === value) return;
    prefs[name] = value;
    render();
    if (ready) post('prefs', { prefs: framePrefs() });
  });

  readLocal();
  loadServer();
  render();
  frame.src = config.src + (location.hash || '');
})();`;

/** The bridge host: the body of the frame page's one script. */
export function artifactFrameHostScript(): string {
  return HOST_SCRIPT;
}

/** Escapes a value for HTML text and attribute positions. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function artifactFrameCsp(scriptNonce: string, origin: string, base: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${scriptNonce}'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'self'",
    `frame-src ${origin}${base}/a/`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

function frameConfig(input: ArtifactFrameInput): string {
  const params = new URLSearchParams({
    ...(input.query ?? {}),
    frame: input.bridgeNonce,
    v: String(input.version),
  });
  const config = {
    channel: BRIDGE_CHANNEL,
    v: BRIDGE_VERSION,
    nonce: input.bridgeNonce,
    src: input.origin + appPath(input.base, "/a/" + encodeURIComponent(input.artifactId)) + "?" + params.toString(),
    prefsUrl: appPath(input.base, "/api/viewer/preferences"),
    storagePrefix: input.storagePrefix,
    defaults: input.preferences.defaults,
    frameNames: input.preferences.frameNames,
    labels: {
      play: "Play",
      pause: "Pause",
      blocked: "Sound is waiting. Press Play, or click the page.",
      section: "Section {index} of {count}",
    },
  };
  // A literal "<" in the JSON could close the config element, so it is escaped.
  return JSON.stringify(config).replace(/</g, "\\u003c");
}

export function artifactFramePage(input: ArtifactFrameInput): string {
  const title = escapeHtml(input.title);
  return `<!doctype html>
<html lang="${escapeHtml(input.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<link rel="icon" href="${faviconDataUri(input.favicon)}">
${input.barStyle}
<style>${FRAME_STYLE}</style>
</head>
<body>
${input.barHtml}
<iframe id="artifact-frame" title="${title}" sandbox="${FRAME_SANDBOX}" allow="autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>
<div id="media-bar" role="group" aria-label="Playback" hidden>
<button type="button" id="media-toggle" aria-pressed="false">Play</button>
<span id="media-status" aria-live="polite"></span>
<label for="autoplay-disabled"><input type="checkbox" id="autoplay-disabled"> Disable autoplay</label>
</div>
<script type="application/json" id="artifact-frame-config">${frameConfig(input)}</script>
<script nonce="${escapeHtml(input.scriptNonce)}">${artifactFrameHostScript()}</script>
</body>
</html>`;
}
