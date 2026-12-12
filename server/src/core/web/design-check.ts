import { appPath, clientBase } from "../base-path";
import { editionProductName } from "../edition-hooks";
import { pageHeaders } from "../page-csp";
import { DESIGN_CHECK_ERRORS, DESIGN_CHECK_ERROR_TEMPLATES } from "./design-check-errors";
import { navButton } from "./nav-shell";
import { paletteCss } from "./theme";

export interface DesignCheckPageOptions {
  /** The deployment's URL path prefix from basePath(env): "" or "/name". */
  base?: string;
  /** The design system the deployment checks against when the field is left as it is. */
  defaultDesignSystem?: string;
  /** True when pages are rendered in a browser; false when they are read as HTML and CSS. */
  browser?: boolean;
}

const esc = (value: unknown): string =>
  String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const DESIGN_CHECK_CSS = `
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,-apple-system,sans-serif;color:var(--c-ink);background:var(--c-sand);margin:0}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}
a{color:var(--c-accent)}
h1{font-size:1.5rem;letter-spacing:-.03em;margin:.5rem 0}
h2{font-size:1.2rem;margin:0 0 .5rem}
h3{font-size:1rem;margin:1.25rem 0 .4rem}
.dc-nav{display:flex;flex-wrap:wrap;gap:16px;align-items:center;max-width:760px;margin:0 auto;padding:12px 16px 0}
.dc-nav a{display:inline-flex;align-items:center;min-height:44px}
.dc-card{background:var(--c-paper);border:1px solid var(--c-line);border-radius:16px;padding:20px;margin:16px 0}
.dc-field{margin:0 0 16px}
.dc-field label{display:block;font-weight:600;margin-bottom:4px}
.dc-hint{color:var(--c-muted);font-size:.875rem;margin:0 0 6px}
.dc-field input{width:100%;min-height:44px;padding:8px 12px;font:inherit;color:var(--c-ink);background:var(--c-surface);border:1px solid var(--c-line);border-radius:12px}
.dc-run{min-height:44px;padding:8px 20px;font:inherit;font-weight:600;color:var(--c-paper);background:var(--c-primary);border:1px solid var(--c-primary);border-radius:12px;cursor:pointer}
.dc-run:hover:not(:disabled){background:var(--c-primary-deep)}
.dc-run:disabled{opacity:.7;cursor:progress}
:focus-visible{outline:3px solid var(--c-focus);outline-offset:2px}
.dc-mode{color:var(--c-muted);font-size:.875rem;margin:12px 0 0}
#dc-status{min-height:1.5em;margin:12px 0 0}
#dc-status.dc-error{color:var(--c-error)}
#dc-result[hidden],#dc-table-wrap[hidden],#dc-none[hidden],#dc-notes[hidden],#dc-ai-reason[hidden]{display:none}
#dc-result-heading{display:flex;align-items:center;gap:8px;outline-offset:4px}
.dc-symbol{display:inline-flex;align-items:center;justify-content:center;width:1.5em;height:1.5em;border-radius:50%;border:2px solid currentColor;font-size:.9em;line-height:1}
#dc-result.dc-pass #dc-result-heading{color:var(--c-badge-document-text)}
#dc-result.dc-warn #dc-result-heading{color:var(--c-attention)}
#dc-result.dc-fail #dc-result-heading{color:var(--c-error)}
#dc-summary,#dc-ai-reason,#dc-notes-list li,.dc-compared dd{overflow-wrap:anywhere}
.dc-compared{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0}
.dc-compared dt{font-weight:600}
.dc-compared dd{margin:0}
#dc-table-wrap{overflow-x:auto}
#dc-table-wrap.dc-more{box-shadow:inset -16px 0 12px -12px color-mix(in srgb,var(--c-ink) 40%,transparent)}
table{width:100%;border-collapse:collapse;font-size:.875rem;min-width:520px}
th,td{text-align:left;vertical-align:top;padding:8px;border-bottom:1px solid var(--c-border-light)}
th{background:var(--c-ink);color:var(--c-paper);font-size:.75rem;text-transform:uppercase;letter-spacing:.04em}
td.dc-sev{white-space:nowrap;font-weight:600}
.dc-sev-error{color:var(--c-error)}
.dc-sev-warning{color:var(--c-attention)}
.dc-sev-other,.dc-sev-info{color:var(--c-muted)}
.dc-sev small{display:block;font-weight:400;color:var(--c-muted)}
.dc-line,.dc-path{display:block;color:var(--c-muted);font-size:.8125rem}
td{overflow-wrap:anywhere}
`;

// Plain ES5-style code, with no backticks and no ${. Everything the API sends goes into the page with
// textContent and createElement; a link is made only for an https:// address.
const DESIGN_CHECK_JS = String.raw`
(function () {
  var form = document.getElementById("dc-form");
  if (!form) return;
  var systemInput = document.getElementById("dc-system");
  var subjectInput = document.getElementById("dc-subject");
  var button = document.getElementById("dc-run");
  var statusEl = document.getElementById("dc-status");
  var result = document.getElementById("dc-result");
  var heading = document.getElementById("dc-result-heading");
  var running = false;

  function el(tag, text, className) {
    var node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }
  function exact(tag, text, className) {
    var node = el(tag, text, className);
    node.setAttribute("translate", "no");
    return node;
  }
  function address(url) {
    var text = String(url == null ? "" : url);
    if (/^https:\/\//.test(text)) {
      var link = exact("a", text);
      link.href = text;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      return link;
    }
    return exact("span", text);
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  // On a narrow screen the findings table scrolls sideways. The class draws an edge shadow while columns are out of sight.
  var tableWrap = document.getElementById("dc-table-wrap");
  function markMore() { tableWrap.classList.toggle("dc-more", tableWrap.scrollWidth - tableWrap.clientWidth - tableWrap.scrollLeft > 1); }
  tableWrap.addEventListener("scroll", markMore, { passive: true });
  window.addEventListener("resize", markMore);
  // A refusal the page knows is a stored label and is translated; any other text is shown as it came.
  var known = document.getElementById("dc-known").dataset;
  var KNOWN_ERRORS = JSON.parse(known.errors);
  var KNOWN_PATTERNS = JSON.parse(known.patterns).map(function (template) {
    return new RegExp("^" + template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("{{value0}}", "\\d+") + "$");
  });
  function isKnownError(text) {
    return KNOWN_ERRORS.indexOf(text) >= 0 || KNOWN_PATTERNS.some(function (pattern) { return pattern.test(text); });
  }
  function fill(template, value) {
    return template.replace("{{value0}}", function () { return String(value); });
  }
  function say(text, isError, exactText) {
    clear(statusEl);
    statusEl.className = isError ? "dc-error" : "";
    if (exactText) statusEl.appendChild(exact("span", text));
    else statusEl.textContent = text;
  }

  var VERDICTS = { pass: ["✓", "Pass"], warn: ["!", "Needs attention"], fail: ["✕", "Fail"] };
  var SEVERITIES = { error: "Error", warning: "Warning", other: "Note" };
  var VERDICT_CLASS = { pass: "dc-pass", warn: "dc-warn", fail: "dc-fail" };
  var SEVERITY_CLASS = { error: "dc-sev-error", warning: "dc-sev-warning", other: "dc-sev-other" };
  var SOURCES = { judge: "AI review" };
  var READ_AS = {
    "page-rendered": "Rendered in a browser",
    "page-static": "Read as HTML and CSS",
    "github-pr": "Added lines of a pull request",
    "github-repo": "Style files of a repository"
  };

  function showReport(r) {
    var verdict = VERDICTS[r.verdict] || VERDICTS.warn;
    result.classList.remove("dc-pass", "dc-warn", "dc-fail");
    result.classList.add(VERDICT_CLASS[VERDICTS[r.verdict] ? r.verdict : "warn"]);
    document.getElementById("dc-symbol").textContent = verdict[0];
    document.getElementById("dc-verdict").textContent = verdict[1];
    document.getElementById("dc-score").textContent = fill("Score {{value0}} of 100", Number(r.score));
    document.getElementById("dc-summary").textContent = String(r.summary == null ? "" : r.summary);

    var ds = r.designSystem || {};
    var sj = r.subject || {};
    var sysCell = document.getElementById("dc-cmp-system");
    clear(sysCell);
    sysCell.appendChild(exact("span", ds.name || "", "dc-line"));
    sysCell.appendChild(address(ds.url));
    var subCell = document.getElementById("dc-cmp-subject");
    clear(subCell);
    if (sj.title) subCell.appendChild(exact("span", sj.title, "dc-line"));
    subCell.appendChild(address(sj.url));
    var readCell = document.getElementById("dc-cmp-read");
    readCell.textContent = READ_AS[sj.kind] || "";

    var body = document.getElementById("dc-findings-body");
    clear(body);
    var findings = Array.isArray(r.findings) ? r.findings : [];
    document.getElementById("dc-table-wrap").hidden = findings.length === 0;
    document.getElementById("dc-none").hidden = findings.length !== 0;
    findings.forEach(function (f) {
      var row = document.getElementById("dc-row").content.firstElementChild.cloneNode(true);
      var cells = row.children;
      var sev = cells[0];
      sev.classList.add(SEVERITY_CLASS[SEVERITIES[f.severity] ? f.severity : "other"]);
      sev.appendChild(document.createTextNode(SEVERITIES[f.severity] || SEVERITIES.other));
      if (SOURCES[f.source]) sev.appendChild(el("small", SOURCES[f.source]));
      cells[1].appendChild(exact("span", f.message));
      cells[1].appendChild(exact("span", f.path, "dc-path"));
      cells[2].textContent = f.count == null ? "" : String(f.count);
      cells[3].textContent = f.replacement || "";
      body.appendChild(row);
    });

    var judge = r.judge || {};
    var ai = document.getElementById("dc-ai");
    var reason = document.getElementById("dc-ai-reason");
    if (judge.ran) {
      ai.textContent = judge.model ? fill("Reviewed by {{value0}} on Workers AI.", judge.model) : "Reviewed on Workers AI.";
      reason.hidden = true;
    } else {
      ai.textContent = "The AI review did not run.";
      reason.textContent = String(judge.reason == null ? "" : judge.reason);
      reason.hidden = !judge.reason;
    }

    var notes = Array.isArray(r.notes) ? r.notes : [];
    var list = document.getElementById("dc-notes-list");
    clear(list);
    notes.forEach(function (n) { list.appendChild(exact("li", n)); });
    document.getElementById("dc-notes").hidden = notes.length === 0;

    result.hidden = false;
    markMore();
    heading.focus();
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (running) return;
    running = true;
    button.disabled = true;
    button.textContent = "Checking…";
    result.hidden = true;
    say("The check is running.", false);
    fetch(APP_BASE + "/api/design-check", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ design_system: systemInput.value.trim(), subject: subjectInput.value.trim() })
    }).then(function (response) {
      return response.json().then(function (body) { return { ok: response.ok, body: body }; }, function () { return { ok: false, body: null }; });
    }).then(function (answer) {
      var body = answer.body;
      if (answer.ok && body && body.ok && body.data) {
        say("", false);
        showReport(body.data);
      } else if (body && typeof body.error === "string") {
        say(body.error, true, !(body.code === "invalid_request" || body.code === "failed" || isKnownError(body.error)));
      } else {
        say("The design check failed.", true);
      }
    }).catch(function () {
      say("The design check failed.", true);
    }).then(function () {
      running = false;
      button.disabled = false;
      button.textContent = "Run the check";
    });
  });
})();
`;

/** The signed-in design check page. The caller adds the navigation shell with withNavShell. */
export function designCheckPage(options: DesignCheckPageOptions = {}): Response {
  const nonce = crypto.randomUUID();
  const base = options.base ?? "";
  const defaultSystem = options.defaultDesignSystem ?? "";
  const readsInBrowser = options.browser === true;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Design check · ${esc(editionProductName())}</title>
<style>${paletteCss()}${DESIGN_CHECK_CSS}</style></head><body>
<header class="dc-nav"><a href="${appPath(base, "/inbox")}">Inbox</a><a href="${appPath(base, "/workspace")}">Workspace</a><a href="${appPath(base, "/setup")}">Setup</a>${navButton()}</header>
<main>
<h1>Design check</h1>
<p>Check a page, a pull request or a repository against a design system.</p>
<form id="dc-form" class="dc-card">
<div class="dc-field"><label for="dc-system">Design system</label><p class="dc-hint" id="dc-system-hint">The address of a design system site, a CSS or JSON token file, or a GitHub repository. You can also give the name of a stored design system.</p><input type="text" id="dc-system" name="design_system" value="${esc(defaultSystem)}" autocomplete="off" spellcheck="false" aria-describedby="dc-system-hint"></div>
<div class="dc-field"><label for="dc-subject">What to check</label><p class="dc-hint" id="dc-subject-hint">The address of a page, a GitHub pull request or a GitHub repository.</p><input type="text" id="dc-subject" name="subject" required autocomplete="off" spellcheck="false" aria-describedby="dc-subject-hint"></div>
<button type="submit" id="dc-run" class="dc-run">Run the check</button>
<p class="dc-mode">${readsInBrowser ? "Pages are rendered in a browser." : "Pages are read as HTML and CSS, without a browser."}</p>
<p id="dc-status" role="status" aria-live="polite"></p>
</form>
<section id="dc-result" class="dc-card" hidden aria-labelledby="dc-result-heading">
<h2 id="dc-result-heading" tabindex="-1"><span class="dc-symbol" id="dc-symbol" aria-hidden="true"></span><span id="dc-verdict"></span></h2>
<p id="dc-score"></p>
<p id="dc-summary" translate="no"></p>
<h3>What was compared</h3>
<dl class="dc-compared"><dt>Design system</dt><dd id="dc-cmp-system"></dd><dt>What to check</dt><dd id="dc-cmp-subject"></dd><dt>How it was read</dt><dd id="dc-cmp-read"></dd></dl>
<h3 id="dc-findings-heading">Findings</h3>
<div id="dc-table-wrap" role="region" aria-labelledby="dc-findings-heading" tabindex="0" hidden><table><thead><tr><th scope="col">Severity</th><th scope="col">Finding</th><th scope="col">Uses</th><th scope="col">Nearest token</th></tr></thead><tbody id="dc-findings-body"></tbody></table></div>
<div id="dc-known" hidden data-errors="${esc(JSON.stringify(DESIGN_CHECK_ERRORS))}" data-patterns="${esc(JSON.stringify(DESIGN_CHECK_ERROR_TEMPLATES))}"></div>
<template id="dc-row"><tr><td class="dc-sev"></td><td></td><td translate="no"></td><td translate="no"></td></tr></template>
<p id="dc-none" hidden>No findings.</p>
<h3>AI review</h3>
<p id="dc-ai"></p>
<p id="dc-ai-reason" translate="no" hidden></p>
<div id="dc-notes" hidden><h3>Notes</h3><ul id="dc-notes-list"></ul></div>
</section>
</main>
<script nonce="${nonce}">${clientBase(base)}${DESIGN_CHECK_JS}</script>
</body></html>`;
  return new Response(html, { headers: { ...pageHeaders(nonce), "Cache-Control": "private, no-store" } });
}
