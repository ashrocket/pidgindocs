// Holds the connection and makes every server call. The popup and the menus ask it through messages, so two
// calls never use the same single-use refresh token.
import { brand } from "./brand.js";
import { callTool } from "./mcp.js";
import { finishSignIn, OAuthError, refreshConnection, revokeConnection, startSignIn } from "./oauth.js";
import { capturePage, saveCall } from "./save.js";

const text = (key) => chrome.i18n.getMessage(key);
const loadConnection = async () => (await chrome.storage.local.get("connection")).connection ?? null;

// ---- Signing in ----

let starting = null;

/** Opens the sign-in tab for the workspace that the popup stored as `wanted`. */
function signIn() {
  starting ??= openSignIn().finally(() => { starting = null; });
  return starting;
}

async function openSignIn() {
  const { wanted } = await chrome.storage.session.get("wanted");
  if (!wanted) return;
  await chrome.storage.session.remove("wanted");
  const { page, pending } = await startSignIn(wanted, `${brand.name} browser extension`);
  const tab = await chrome.tabs.create({ url: page });
  await chrome.storage.session.set({ pending: { ...pending, tabId: tab.id } });
}

/** The sign-in tab is back at the server's /mcp address with a code. */
async function completeSignIn(tabId, url) {
  const { pending } = await chrome.storage.session.get("pending");
  if (!pending || pending.tabId !== tabId || !url.startsWith(`${pending.mcp}?`)) return;
  await chrome.storage.session.remove("pending");
  let result = "connected";
  try {
    await chrome.storage.local.set({ connection: await finishSignIn(pending, url) });
  } catch (error) {
    console.error("Sign-in failed", error);
    result = error.code === "access_denied" ? "denied" : "failed";
  }
  await chrome.tabs.update(tabId, { url: chrome.runtime.getURL(`popup.html?signin=${result}`) });
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) return completeSignIn(tabId, change.url);
});
// The browser's permission prompt can close the popup before it can ask for the sign-in itself.
chrome.permissions.onAdded.addListener(() => signIn());

async function disconnect() {
  const connection = await loadConnection();
  await chrome.storage.local.clear();
  if (connection) await revokeConnection(connection).catch((error) => console.error("Could not revoke", error));
}

// ---- Calling tools ----

let refreshing = null;

function refresh(connection) {
  refreshing ??= (async () => {
    try {
      const fresh = await refreshConnection(connection);
      await chrome.storage.local.set({ connection: fresh });
      return fresh;
    } catch (error) {
      if (!["invalid_grant", "invalid_client"].includes(error.code)) throw error;
      await chrome.storage.local.clear();
      throw new OAuthError("signed_out", text("signedOut"));
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function call(tool, args) {
  let connection = await loadConnection();
  if (!connection) throw new OAuthError("signed_out", text("signedOut"));
  const name = brand.toolPrefix + tool;
  if (connection.expiresAt < Date.now() + 60_000) connection = await refresh(connection);
  try {
    return await callTool(connection, name, args);
  } catch (error) {
    if (error.status !== 401) throw error;
    return await callTool(await refresh(connection), name, args);
  }
}

// ---- Messages from the popup ----

const actions = {
  signIn,
  disconnect,
  call: ({ tool, args }) => call(tool, args),
};

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  (async () => {
    try {
      respond({ value: await actions[message.action](message) });
    } catch (error) {
      respond({ error: { code: error.code ?? null, message: error.message } });
    }
  })();
  return true;
});

// ---- Right-click menus (Safari on iPhone and iPad has none) ----

chrome.runtime.onInstalled.addListener(() => {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    for (const [kind, context] of [["page", "page"], ["selection", "selection"], ["link", "link"]]) {
      chrome.contextMenus.create({ id: kind, title: text(`menu_${kind}`), contexts: [context] });
    }
  });
});

chrome.contextMenus?.onClicked.addListener(async (info, tab) => {
  try {
    await showBadge(tab.id, "…");
    const kind = info.menuItemId;
    const page = kind === "link"
      ? { title: info.selectionText || info.linkUrl, url: info.linkUrl }
      : await capturePage(tab.id);
    const { tool, args } = saveCall({ kind, ...page, text: page[kind] });
    await call(tool, args);
    await showBadge(tab.id, "✓");
  } catch (error) {
    console.error("Save failed", error);
    await showBadge(tab.id, "!", `${text("saveFailed")} ${error.message}`);
  }
});

/** The browser clears a tab's badge and title when the tab opens another page. */
async function showBadge(tabId, badge, title = brand.name) {
  await chrome.action.setBadgeText({ tabId, text: badge });
  await chrome.action.setTitle({ tabId, title });
}
