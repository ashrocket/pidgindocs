// MCP Apps: pages that a host such as Claude draws in the chat for some tools, instead of raw JSON.
// A host that has no such pages shows the tool's text as before.
// Spec: https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
import { appHref } from "./base-path";
import { editionUiResources, type EditionUiResource } from "./edition-hooks";
import { boardPageHtml, itemsPageHtml } from "./mcp-app-pages";
import type { Env } from "./types";
import { editionSlug } from "./wire-names";

export const MCP_UI_EXTENSION = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

// Hosts keep a page by its address, and one server address can serve many workspaces. So raise the version
// when a page changes, and never write a workspace's own data into a page: send it with the tool result.
const itemsUri = () => `ui://${editionSlug()}/items-v2.html`;
const boardUri = () => `ui://${editionSlug()}/board-v2.html`;

const ITEM_TOOLS = new Set([
  "pidgin_workspace_feed", "pidgin_list_documents", "pidgin_search_documents", "pidgin_get_latest_document",
  "pidgin_publish_document", "pidgin_list_decision_memos", "pidgin_create_decision_memo", "pidgin_list_artifacts",
  "pidgin_get_artifact", "pidgin_publish_artifact", "pidgin_list_messages",
]);

/** Core's pages and the edition's own. */
export function mcpAppResources(env: Env): readonly (EditionUiResource & { title?: string })[] {
  return [
    { uri: itemsUri(), name: "items", title: "Workspace items", description: "Documents, artifacts and messages as a list with links.", html: itemsPageHtml },
    { uri: boardUri(), name: "board", title: "Agent board", description: "The posts of an agent board, with authors and times.", html: boardPageHtml },
    ...editionUiResources(env),
  ];
}

/** The `_meta` of a tool result for its page: where this workspace is, and the tool to call for more. The model does not see it. */
export function resultAppMeta(tool: { name: string }, calledName: string, env: Env): { _meta?: { page: { base: string; tool: string } } } {
  return toolAppMeta(tool)._meta ? { _meta: { page: { base: appHref(env, "/"), tool: calledName } } } : {};
}

/** The `_meta` that links a tool to its page, or nothing. An edition tool brings its own `_meta`. */
export function toolAppMeta(tool: { name: string }): { _meta?: { ui: { resourceUri: string } } } {
  const resourceUri = ITEM_TOOLS.has(tool.name) ? itemsUri() : tool.name === "pidgin_read_agent_board" ? boardUri() : undefined;
  return resourceUri ? { _meta: { ui: { resourceUri } } } : {};
}
