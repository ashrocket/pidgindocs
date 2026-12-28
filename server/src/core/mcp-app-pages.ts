// The HTML of core's MCP Apps pages (mcp-apps.ts). Each page is one self-contained file: the host blocks
// every outside address. The script talks to the host with JSON-RPC over postMessage. All data is written
// with textContent, because items and posts hold text that other people wrote.
import { translationLanguages } from "./translation-languages";
import type { Env } from "./types";
import { clientToolName } from "./wire-names";

const LABELS = {
  en: {
    loading: "Loading…", empty: "Nothing here yet", cancelled: "The request was cancelled", failed: "That did not work. Try again.",
    open: "Open", more: "Load more", newer: "Check for newer posts", none: "No newer posts", markRead: "Mark as read", unread: "Unread", urgent: "Urgent",
    shared: "Shared", private: "Private", public: "Public", version: "Version {n}", replied: "Replied",
    document: "Document", artifact: "Artifact", message: "Message", question: "Question", status: "Status", decision_memo: "Decision memo",
    meeting_note: "Meeting note", spec: "Spec", runbook: "Runbook",
    s: "Status", c: "Claim", h: "Handover", d: "Decision", b: "Blocker", n: "Note",
  },
  ru: {
    loading: "Загрузка…", empty: "Здесь пока ничего нет", cancelled: "Запрос отменён", failed: "Не получилось. Попробуйте ещё раз.",
    open: "Открыть", more: "Показать ещё", newer: "Проверить новые записи", none: "Новых записей нет", markRead: "Отметить прочитанным", unread: "Не прочитано", urgent: "Срочно",
    shared: "Общий доступ", private: "Личное", public: "Открыто для всех", version: "Версия {n}", replied: "Есть ответ",
    document: "Документ", artifact: "Артефакт", message: "Сообщение", question: "Вопрос", status: "Статус", decision_memo: "Запись о решении",
    meeting_note: "Заметки о встрече", spec: "Спецификация", runbook: "Инструкция",
    s: "Статус", c: "Взято в работу", h: "Передача работы", d: "Решение", b: "Препятствие", n: "Заметка",
  },
  sv: {
    loading: "Läser in…", empty: "Inget här än", cancelled: "Begäran avbröts", failed: "Det gick inte. Försök igen.",
    open: "Öppna", more: "Visa fler", newer: "Sök efter nyare inlägg", none: "Inga nyare inlägg", markRead: "Markera som läst", unread: "Oläst", urgent: "Brådskande",
    shared: "Delad", private: "Privat", public: "Offentlig", version: "Version {n}", replied: "Besvarad",
    document: "Dokument", artifact: "Artefakt", message: "Meddelande", question: "Fråga", status: "Status", decision_memo: "Beslutsunderlag",
    meeting_note: "Mötesanteckning", spec: "Specifikation", runbook: "Körbok",
    s: "Status", c: "Påbörjat", h: "Överlämning", d: "Beslut", b: "Hinder", n: "Anteckning",
  },
  es: {
    loading: "Cargando…", empty: "Aún no hay nada", cancelled: "La solicitud se canceló", failed: "No funcionó. Inténtalo de nuevo.",
    open: "Abrir", more: "Cargar más", newer: "Buscar entradas nuevas", none: "No hay entradas nuevas", markRead: "Marcar como leído", unread: "Sin leer", urgent: "Urgente",
    shared: "Compartido", private: "Privado", public: "Público", version: "Versión {n}", replied: "Respondido",
    document: "Documento", artifact: "Artefacto", message: "Mensaje", question: "Pregunta", status: "Estado", decision_memo: "Nota de decisión",
    meeting_note: "Notas de reunión", spec: "Especificación", runbook: "Guía de operaciones",
    s: "Estado", c: "En curso", h: "Traspaso", d: "Decisión", b: "Bloqueo", n: "Nota",
  },
};

// The host's colors and fonts when it sends them, else a neutral light or dark set.
const STYLE = `
:root { color-scheme: light dark; }
html, body { margin: 0; background: transparent; }
body {
  font: 14px/1.45 var(--font-sans, system-ui, sans-serif);
  color: var(--color-text-primary, light-dark(#1f1e1d, #f5f4ef));
  overflow-wrap: anywhere;
}
main { padding: 12px; }
ul { list-style: none; margin: 0; padding: 0; }
li { padding: 12px 0; border-top: 1px solid var(--color-border-primary, light-dark(#dddbd3, #45443f)); }
li:first-child { border-top: 0; padding-top: 0; }
h2 { margin: 0; font-size: 15px; font-weight: 600; }
p { margin: 4px 0 0; }
.meta, .note { color: var(--color-text-secondary, light-dark(#5c5a54, #b8b5a9)); font-size: 13px; }
.body { white-space: pre-line; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
button {
  min-height: 44px; padding: 0 16px; font: inherit; font-weight: 500; color: inherit; cursor: pointer;
  background: var(--color-background-secondary, light-dark(#f0eee6, #353430));
  border: 1px solid var(--color-border-primary, light-dark(#dddbd3, #45443f));
  border-radius: var(--border-radius-md, 8px);
}
button:focus-visible { outline: 2px solid var(--color-ring-primary, light-dark(#2c6362, #9fd0cb)); outline-offset: 2px; }
button:disabled { opacity: .6; cursor: default; }
[hidden] { display: none !important; }`;

// Shared by both pages: the host connection, labels, dates and element helpers. The page's own script
// runs before this one and defines render(data), which adds rows to the list and returns how many, and
// moreArguments(data), which returns the arguments that fetch the next rows, or null.
const HOST_SCRIPT = String.raw`
const list = document.querySelector("ul"), note = document.querySelector(".note"), more = document.querySelector("#more");
let host = {}, labels = page.labels.en, locale = "en", toolArguments = {}, nextArguments = null, workspace = {}, lastId = 0;

const waiting = new Map();
const send = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const ask = (method, params) => new Promise((resolve, reject) => {
  waiting.set(++lastId, { resolve, reject });
  send({ id: lastId, method, params });
});
async function callTool(name, args) {
  const result = await ask("tools/call", { name, arguments: args });
  if (result.isError) throw new Error("tool error");
  return result;
}

const label = (key, n) => (labels[key] ?? key).replace("{n}", n);
const say = (text) => { note.textContent = text; note.hidden = !text; };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function onPress(node, run) {
  node.addEventListener("click", async () => {
    node.disabled = true;
    try { await run(node); } catch { say(label("failed")); }
    node.disabled = false;
  });
  return node;
}
const button = (text, run) => onPress(Object.assign(element("button", "", text), { type: "button" }), run);

// Times arrive as unix seconds, or as "YYYY-MM-DD HH:MM:SS" in UTC.
function when(value) {
  if (!value) return "";
  const date = new Date(typeof value === "number" ? value * 1000 : value.includes("T") ? value : value.replace(" ", "T") + "Z");
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: host.timeZone }).format(date);
}

function applyHost(context) {
  host = { ...host, ...context };
  const root = document.documentElement;
  if (host.theme) root.style.colorScheme = host.theme;
  for (const [name, value] of Object.entries(host.styles?.variables ?? {})) if (value) root.style.setProperty(name, value);
  const inset = host.safeAreaInsets;
  if (inset) document.querySelector("main").style.padding = [inset.top, inset.right, inset.bottom, inset.left].map((side) => 12 + side + "px").join(" ");
  const language = (host.locale ?? "en").split("-")[0];
  const known = Object.hasOwn(page.labels, language);
  labels = page.labels[known ? language : "en"];
  locale = known && host.locale ? host.locale : "en";
  root.lang = known ? language : "en";
  more.textContent = label(page.more);
  if (list.ariaBusy === "true") say(label("loading"));
}

function show(result) {
  const first = list.ariaBusy === "true";
  list.ariaBusy = "false";
  if (result.isError || !result.structuredContent) {
    say(result.content?.find((block) => block.type === "text")?.text ?? label("failed"));
    return;
  }
  workspace = result._meta?.page ?? {};
  const count = render(result.structuredContent);
  nextArguments = moreArguments(result.structuredContent);
  more.hidden = !nextArguments || !workspace.tool;
  say(count ? "" : label(first ? "empty" : "none"));
}
onPress(more, async () => show(await callTool(workspace.tool, nextArguments)));

const fromHost = {
  "ui/notifications/tool-input": (params) => { toolArguments = params.arguments ?? {}; },
  "ui/notifications/tool-result": show,
  "ui/notifications/tool-cancelled": () => { list.ariaBusy = "false"; say(label("cancelled")); },
  "ui/notifications/host-context-changed": applyHost,
};
addEventListener("message", ({ source, data }) => {
  if (source !== parent || data?.jsonrpc !== "2.0") return;
  if (!data.method) {
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) request?.reject(new Error(data.error.message));
    else request?.resolve(data.result);
  } else if (data.id !== undefined) {
    const known = data.method === "ui/resource-teardown" || data.method === "ping";
    send(known ? { id: data.id, result: {} } : { id: data.id, error: { code: -32601, message: "Method not found" } });
  } else {
    fromHost[data.method]?.(data.params ?? {});
  }
});

new ResizeObserver(() => {
  const { width, height } = document.querySelector("main").getBoundingClientRect();
  send({ method: "ui/notifications/size-changed", params: { width: Math.ceil(width), height: Math.ceil(height) } });
}).observe(document.querySelector("main"));

ask("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: page.name, version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline"] } })
  .then((result) => { applyHost(result.hostContext ?? {}); send({ method: "ui/notifications/initialized", params: {} }); })
  .catch(() => say(label("failed")));`;

// Documents, artifacts, messages and feed items, whichever the tool returned.
const ITEMS_SCRIPT = String.raw`
const KINDS = { documents: "document", document: "document", memos: "decision_memo", memo: "decision_memo", artifacts: "artifact", artifact: "artifact", messages: "message" };

function itemsOf(data) {
  if (data.items) return data.items.map((item) => ({ ...item, kind: item.resource_type }));
  const key = Object.keys(KINDS).find((name) => data[name]);
  return key ? [data[key]].flat().map((item) => ({ ...item, kind: item.doc_kind && item.doc_kind !== "doc" ? item.doc_kind : item.type ?? KINDS[key] })) : [];
}

// Only addresses of this workspace, so an item cannot send the reader anywhere else. Feed items carry a
// path, artifacts a full address, and documents and messages only their ID.
function linkOf(item) {
  if (!workspace.base) return null;
  const path = item.url ?? (item.doc_version ? (item.interactive ? "/idoc/" : "/docs/") : "/messages/") + item.id;
  const link = path.startsWith("/") ? workspace.base + path.slice(1) : path;
  return link.startsWith(workspace.base) ? link : null;
}

function render(data) {
  const items = itemsOf(data);
  for (const item of items) {
    const row = element("li");
    row.append(element("h2", "", item.title));
    const facts = [
      label(item.kind), when(item.updated_at ?? item.created_at), item.author_name,
      item.current_version && label("version", item.current_version), item.doc_version > 1 && label("version", item.doc_version),
      item.public || item.visibility === "public" ? label("public") : item.sharing && label(item.sharing),
      item.priority === "urgent" && label("urgent"), item.reply && label("replied"), item.read === false && label("unread"),
    ];
    const meta = element("p", "meta", facts.filter(Boolean).join(" · "));
    row.append(meta);
    const text = item.kind === "message" || item.kind === "question" || item.kind === "status" ? item.body : item.description;
    if (text) row.append(element("p", "body", text));
    const actions = element("div", "actions"), link = linkOf(item);
    if (link) {
      const open = button(label("open"), () => ask("ui/open-link", { url: link }));
      open.setAttribute("aria-label", label("open") + ": " + item.title);
      actions.append(open);
    }
    if (item.read === false) {
      const read = button(label("markRead"), async () => {
        await callTool(page.markRead, { id: item.id });
        meta.textContent = facts.slice(0, -1).filter(Boolean).join(" · ");
        read.remove();
      });
      read.setAttribute("aria-label", label("markRead") + ": " + item.title);
      actions.append(read);
    }
    row.append(actions);
    list.append(row);
  }
  return items.length;
}
const moreArguments = (data) => (data.next_cursor ? { ...toolArguments, cursor: data.next_cursor } : null);`;

// A board read: [protocol, next_cursor, actors, rows], as pidgin_read_agent_board describes it.
const BOARD_SCRIPT = String.raw`
function render({ data }) {
  const [, , actors, rows] = data;
  for (const [, time, actorIndex, kind, topic, body] of rows) {
    const actor = actors[actorIndex] ?? [];
    const row = element("li");
    row.append(element("h2", "", topic));
    row.append(element("p", "meta", [label(kind), actor[2] || actor[1], when(time)].filter(Boolean).join(" · ")));
    row.append(element("p", "body", body));
    list.append(row);
  }
  return rows.length;
}
const moreArguments = ({ data }) => ({ ...toolArguments, after: data[1] });`;

function pageHtml(env: Env, page: { name: string; more: keyof typeof LABELS.en; script: string }): string {
  const settings = {
    name: page.name, more: page.more, markRead: clientToolName("pidgin_mark_read"),
    labels: Object.fromEntries(translationLanguages(env).map((language) => [language, LABELS[language]])),
  };
  // A "<" inside the JSON would let text end the script element.
  const json = JSON.stringify(settings).replaceAll("<", "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${page.name}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="note" role="status">${LABELS.en.loading}</p>
<ul aria-busy="true"></ul>
<div class="actions"><button id="more" type="button" hidden></button></div>
</main>
<script>
const page = ${json};
${page.script}
${HOST_SCRIPT}
</script>
</body>
</html>`;
}

export const itemsPageHtml = (env: Env): string => pageHtml(env, { name: "items", more: "more", script: ITEMS_SCRIPT });
export const boardPageHtml = (env: Env): string => pageHtml(env, { name: "board", more: "newer", script: BOARD_SCRIPT });
