import { appPath } from "../base-path";
import type { ShellConfig, ShellLink } from "./app-shell";
import { pageShell } from "./app-shell";
import { themeVars as theme } from "./theme";

export type SettingsTab = "general" | "agents" | "delivery" | "usage";

/** The tabs every edition has. An edition with an account page puts General first (ShellConfig.settings). */
export const coreSettingsTabs = (base: string): ShellLink[] => [
  { key: "agents", label: "Agents", href: appPath(base, "/setup") },
  { key: "delivery", label: "Delivery", href: appPath(base, "/setup/delivery") },
  { key: "usage", label: "Usage", href: appPath(base, "/stats") },
];

const esc = (value: string): string => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const PANEL_CSS = `
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:${theme.sand};color:${theme.ink};font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.settings-panel{display:grid;grid-template:auto 1fr auto/200px minmax(0,1fr);max-width:980px;min-height:min(640px,calc(100vh - 140px));margin:32px auto;background:${theme.paper};border:1px solid ${theme.line};border-radius:18px;box-shadow:0 18px 50px rgba(20,45,83,.12);overflow:clip}
.settings-head{grid-column:1/-1;padding:22px 26px 18px;border-bottom:1px solid ${theme.borderLight}}
.settings-panel h1{margin:0;font-size:22px;line-height:1.3;letter-spacing:-.02em}
.settings-head p{margin:4px 0 0;color:${theme.muted};font-size:14px}
.settings-tabs{display:flex;flex-direction:column;gap:4px;padding:18px 14px;border-right:1px solid ${theme.borderLight}}
.settings-tabs a{display:flex;align-items:center;min-height:44px;padding:0 14px;border-radius:10px;color:${theme.muted};font-weight:550;text-decoration:none}
.settings-tabs a:hover{background:${theme.surface}}
.settings-tabs a[aria-current=page]{background:${theme.sand};color:${theme.ink};font-weight:650}
.settings-content{min-width:0;padding:24px 26px 32px}
.settings-foot{grid-column:1/-1;display:flex;justify-content:flex-end;padding:14px 26px;border-top:1px solid ${theme.borderLight}}
.settings-content a{color:${theme.primary}}
.settings-panel :focus-visible{outline:3px solid ${theme.focus};outline-offset:2px}
.settings-content h2{margin:0;font-size:16px;line-height:1.4}
.settings-content h3{margin:18px 0 8px;font-size:15px}.card>h3:first-child{margin-top:0}
.settings-back{display:inline-flex;align-items:center;min-height:44px;text-decoration:none}.settings-back+h2{margin-bottom:12px;font-size:20px}
.settings-content form:not(.gen-form){margin:10px 0}
.settings-content p{margin:6px 0;color:${theme.muted}}
.card{margin:0 0 20px;padding:18px 20px;background:${theme.surface};border:1px solid ${theme.line};border-radius:14px;overflow-wrap:anywhere;scroll-margin-top:24px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.settings-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;min-height:52px;padding:8px 0;border-top:1px solid ${theme.borderLight}}
.card>h2+.settings-row{border-top:0}
.settings-row .row-main{flex:1;min-width:14ch}
.settings-row small{display:block;color:${theme.dim};font-size:13px}
a.settings-row{color:${theme.ink};text-decoration:none;font-weight:550}
a.settings-row:after{content:"›";color:${theme.dim};font-size:20px}
a.settings-row:hover{color:${theme.primary}}
.badge{display:inline-flex;align-items:center;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:650;white-space:nowrap;background:${theme.badgeMessageBg};color:${theme.badgeMessageText}}
.badge.connected,.badge.primary{background:${theme.badgeAnsweredBg};color:${theme.badgeAnsweredText}}
.badge.next{background:${theme.badgeQuestionBg};color:${theme.badgeQuestionText}}
.badge.unavailable{background:${theme.badgeStatusBg};color:${theme.badgeStatusText}}
.hint,.dim{color:${theme.muted};font-size:13px}
.next-tip{padding:10px 12px;border-radius:10px;background:${theme.noticeBg};color:${theme.notice}!important;font-size:13px}
.flash{margin:0 0 18px;padding:12px 14px;border-radius:10px}
.flash.success{background:${theme.badgeAnsweredBg};color:${theme.badgeAnsweredText}}
.flash.error,.error{color:${theme.error}}.flash.error{background:${theme.errorBg}}
.settings-panel button,.settings-done{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:9px 18px;border:1px solid ${theme.primary};border-radius:10px;background:${theme.primary};color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.settings-panel button:hover,.settings-done:hover{background:${theme.primaryDeep}}
.settings-panel button:disabled{opacity:.55;cursor:default}
.settings-panel button.secondary{background:${theme.paper};color:${theme.primary};border-color:${theme.line}}
.settings-panel button.btn-danger-quiet{background:transparent;color:${theme.error};border-color:${theme.line}}
.settings-panel button.btn-danger-quiet:hover{background:${theme.errorBg}}
.settings-content label{display:block;margin:0 0 5px;font-size:14px;font-weight:600}
.settings-content :is(input,select,textarea):not([type=checkbox]){display:block;width:100%;min-height:44px;margin:0 0 14px;padding:9px 12px;border:1px solid ${theme.line};border-radius:10px;background:${theme.paper};color:inherit;font:inherit}
.settings-content input[type=checkbox]{width:20px;height:20px;margin:0 8px 0 0;accent-color:${theme.primary};vertical-align:-4px}
.settings-content textarea{min-height:88px;resize:vertical}
.field-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));column-gap:16px}
.field{min-width:0}.span-2,.field-grid>.hint{grid-column:1/-1}
.dest{margin:14px 0;padding:14px;border:1px solid ${theme.line};border-radius:10px;min-inline-size:0}.dest legend{padding:0 6px;font-weight:650}
.setup-drawer>summary,.setup-styles>summary{min-height:44px;align-content:center;color:${theme.primary};font-weight:600;cursor:pointer}
.setup-styles{margin:0 0 20px}
.card-foot{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}.card-foot button{margin-left:auto}
.gen-form{display:flex;align-items:flex-end;flex-wrap:wrap;gap:12px;margin-top:14px}.gen-form .field{flex:1 1 200px}.settings-content .gen-form input{margin:0}
.new-key{margin:14px 0;padding:14px;border-radius:10px;background:${theme.badgeAnsweredBg}}.new-key-row{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
#newkey{flex:1 1 200px;min-width:0;padding:8px;border-radius:6px;background:${theme.paper};font-size:13px;overflow-wrap:anywhere}
.table-wrap{overflow-x:auto;margin:12px 0}.table-wrap table{width:100%;border-collapse:collapse;font-size:14px;overflow-wrap:normal}
.table-wrap :is(th,td){padding:9px 8px;border-top:1px solid ${theme.borderLight};text-align:left}.table-wrap thead th{border:0;color:${theme.muted};font-size:13px;font-weight:600}
.table-wrap td.date{white-space:nowrap}.table-wrap td.action,.table-wrap .number{text-align:right}
.mono{font-family:ui-monospace,Menlo,monospace;font-size:13px}
progress{display:block;width:100%;height:6px;margin-top:6px;accent-color:${theme.primary}}
@media(max-width:760px){.settings-panel{grid-template:auto auto 1fr auto/minmax(0,1fr);min-height:0;margin:0;border:0;border-radius:0;box-shadow:none}.settings-head{padding:18px 16px 14px}.settings-tabs{flex-direction:row;overflow-x:auto;padding:8px 12px;border-right:0;border-bottom:1px solid ${theme.borderLight}}.settings-tabs a{flex:none;padding:0 12px}.settings-content{padding:18px 16px 28px}.settings-foot{padding:14px 16px}.card{padding:16px}}
@media(forced-colors:active){.settings-tabs a[aria-current=page]{border:1px solid CanvasText}}
`;

export interface SettingsPanelInput {
  base: string;
  tab: SettingsTab;
  /** Plain text for the document title. */
  title: string;
  shell?: ShellConfig;
  /** The language the content is written in. English when it is left out. */
  lang?: string;
  /** Finished HTML for the right side of the panel. */
  content: string;
  /** Page rules after the panel's own. */
  css?: string;
  /** Finished script tags, placed at the end of the body. */
  scripts?: string;
}

/** The one settings panel: name on top, tabs on the left, grouped rows on the right, Done at the bottom. */
export function settingsPanel(input: SettingsPanelInput): string {
  const { base, tab } = input;
  const shell = pageShell(input.shell, { base, activeMenu: "settings" });
  const tabs = (input.shell?.settings ?? coreSettingsTabs(base))
    .map(link => `<a href="${esc(link.href)}"${link.key === tab ? ' aria-current="page"' : ""}>${esc(link.label)}</a>`).join("");
  return `<!DOCTYPE html>
<html ${input.lang ? `lang="${esc(input.lang)}"` : `lang="en"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(input.title)}</title><style>${PANEL_CSS}${input.css ?? ""}${shell.css}</style></head>
<body>${shell.header}<main class="settings-panel"><header class="settings-head"><h1>Settings</h1><p>Your account, your agents and where work is delivered.</p></header>
<nav class="settings-tabs" aria-label="Settings sections">${tabs}</nav>
<div class="settings-content">${input.content}</div>
<footer class="settings-foot"><a class="settings-done" href="${appPath(base, "/workspace")}">Done</a></footer></main>
${input.scripts ?? ""}</body></html>`;
}

/** One link row inside a settings card. */
export function settingsLink(href: string, label: string, hint = ""): string {
  return `<a class="settings-row" href="${esc(href)}"><span class="row-main">${label}${hint ? `<small>${hint}</small>` : ""}</span></a>`;
}
