import { brand } from "./brand.js";
import { capturePage, saveCall } from "./save.js";
import { workspaceBase, workspaceHosts, workspaceName } from "./workspace.js";

const $ = (id) => document.getElementById(id);
const text = (key) => chrome.i18n.getMessage(key);

let base = "";
let page = null;
let projects = [];

/** Asks the background script to do something. It throws what the background script threw. */
async function ask(action, details = {}) {
  const { value, error } = await chrome.runtime.sendMessage({ action, ...details });
  if (!error) return value;
  if (error.code === "signed_out") showConnect();
  throw new Error(error.message);
}
const call = (tool, args = {}) => ask("call", { tool, args });

function notify(message, { bad = false, link = null } = {}) {
  const notice = $("notice");
  notice.replaceChildren(message);
  if (link) notice.append(" ", element("a", { href: link, target: "_blank", rel: "noreferrer", textContent: text("open") }));
  notice.classList.toggle("bad", bad);
  notice.hidden = !message;
}

const element = (tag, properties) => Object.assign(document.createElement(tag), properties);

/** Runs a form or button action once at a time and shows what went wrong. */
async function run(button, action) {
  button.disabled = true;
  notify("");
  try {
    await action();
  } catch (error) {
    notify(error.message, { bad: true });
  } finally {
    button.disabled = false;
  }
}

function onSubmit(form, action) {
  $(form).addEventListener("submit", (event) => {
    event.preventDefault();
    run(event.submitter, action);
  });
}

// ---- Connecting ----

function showConnect() {
  $("workspace").hidden = true;
  $("connect").hidden = false;
  $("address").value = brand.defaultAddress;
  $("address").focus();
}

onSubmit("connect-form", async () => {
  const wanted = workspaceBase($("address").value, brand.domain);
  if (!wanted) throw new Error(text("badAddress"));
  // Ask first: browsers only show the permission prompt right after a click.
  const allowed = chrome.permissions.request({ origins: workspaceHosts(wanted, brand) });
  await chrome.storage.session.set({ wanted });
  if (!(await allowed)) {
    await chrome.storage.session.remove("wanted");
    throw new Error(text("needsPermission"));
  }
  try {
    await ask("signIn");
  } catch (error) {
    console.error(error);
    throw new Error(text("cannotReach"));
  }
});

$("disconnect").addEventListener("click", (event) => run(event.target, async () => {
  await ask("disconnect");
  showConnect();
}));

// ---- Tabs ----

const tabs = [...document.querySelectorAll("[role=tab]")];

function openTab(name) {
  for (const tab of tabs) {
    const selected = tab.id === `tab-${name}`;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  if (name === "inbox") loadInbox().catch((error) => notify(error.message, { bad: true }));
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener("click", () => {
    notify("");
    openTab(tab.getAttribute("aria-controls"));
  });
  tab.addEventListener("keydown", ({ key }) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[key];
    if (!step) return;
    const next = tabs[(index + step + tabs.length) % tabs.length];
    next.focus();
    next.click();
  });
}

// ---- Save ----

async function loadPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https?:/.test(tab?.url ?? "")) return;
  page = { title: tab.title || tab.url, url: tab.url, page: "", selection: "" };
  try {
    page = await capturePage(tab.id);
  } catch (error) {
    // PDF files and the browser's own store pages: their address can still be saved.
    console.info("This page cannot be read", error);
  }
}

function fillSaveForm() {
  $("save-form").querySelector("button").disabled = !page;
  if (!page) return notify(text("noPage"));
  $("title").value = page.title;
  const kinds = $("save-form").elements.kind;
  for (const kind of kinds) kind.disabled = kind.value !== "link" && !page[kind.value];
  kinds.value = ["selection", "page", "link"].find((kind) => kind === "link" || page[kind]);
}

async function loadProjects() {
  const [{ teams }, listed] = await Promise.all([call("list_teams"), call("list_projects")]);
  projects = listed.projects.filter((project) => !project.archived_at);
  for (const team of teams) {
    const options = projects.filter((project) => project.team_id === team.id)
      .map((project) => element("option", { value: project.id, textContent: project.name }));
    if (!options.length) continue;
    const group = element("optgroup", { label: team.name });
    group.append(...options);
    $("project").append(group);
  }
}

onSubmit("save-form", async () => {
  const kind = $("save-form").elements.kind.value;
  const project = projects.find(({ id }) => id === $("project").value);
  const { tool, args } = saveCall({
    kind, title: $("title").value.trim(), url: page.url, note: $("note").value.trim(), text: page[kind],
    project: project && { id: project.id, teamId: project.team_id },
  });
  const saved = await call(tool, args);
  notify(text("saved"), { link: saved.document ? documentUrl(saved.document.id) : messageUrl(saved.message.id) });
});

// ---- Inbox and search ----

const messageUrl = (id) => `${base}/messages/${encodeURIComponent(id)}`;
const documentUrl = (id) => `${base}/docs/${encodeURIComponent(id)}`;

/** The server's times are UTC, some without saying so. */
function timeText(value) {
  const time = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return time.toLocaleString(chrome.i18n.getUILanguage(), { dateStyle: "medium", timeStyle: "short" });
}

function showItems(list, items, emptyText) {
  $(list).replaceChildren(...items.map(({ href, title, excerpt, time, unread, asks, onOpen }) => {
    const link = element("a", { href, target: "_blank", rel: "noreferrer", className: unread ? "unread" : "" });
    link.append(element("strong", { textContent: title }));
    if (asks) link.append(element("span", { className: "asks", textContent: text("asks") }));
    if (excerpt) link.append(element("span", { className: "excerpt", textContent: excerpt }));
    link.append(element("span", { textContent: timeText(time) }));
    if (onOpen) link.addEventListener("click", onOpen);
    const item = element("li", {});
    item.append(link);
    return item;
  }));
  if (!items.length) $(list).append(element("li", { className: "empty", textContent: emptyText }));
}

async function loadInbox() {
  const { messages } = await call("list_messages", { limit: 20 });
  showItems("messages", messages.map((message) => ({
    href: messageUrl(message.id), title: message.title, excerpt: message.body, time: message.created_at,
    unread: !message.read, asks: message.type === "question" && !message.reply,
    onOpen: () => { if (!message.read) call("mark_read", { id: message.id }).catch(console.error); },
  })), text("inboxEmpty"));
}

onSubmit("search-form", async () => {
  const { documents } = await call("search_documents", { query: $("query").value.trim(), limit: 10 });
  showItems("documents", documents.map((found) => ({
    href: documentUrl(found.id), title: found.title, excerpt: found.summary_1line, time: found.created_at,
  })), text("searchEmpty"));
});

// ---- Start ----

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = brand.name;
$("product").textContent = brand.name;
$("address-hint").textContent = `${text("example")} ${brand.exampleAddress}`;
for (const node of document.querySelectorAll("[data-text]")) node.textContent = text(node.dataset.text);
for (const node of document.querySelectorAll("[data-label]")) node.ariaLabel = node.placeholder = text(node.dataset.label);

const { connection } = await chrome.storage.local.get("connection");
const signInResult = new URLSearchParams(location.search).get("signin");
if (connection) {
  base = connection.base;
  $("workspace-link").textContent = workspaceName(base);
  $("workspace-link").href = `${base}/`;
  $("workspace").hidden = false;
  openTab(signInResult ? "inbox" : "save");
  if (signInResult) notify(text("connected"));
  else {
    await loadPage();
    fillSaveForm();
  }
  await loadProjects().catch((error) => notify(error.message, { bad: true }));
} else {
  showConnect();
  if (signInResult) notify(text(signInResult === "denied" ? "signInDenied" : "signInFailed"), { bad: true });
}
