// MCP tool annotations (readOnlyHint, destructiveHint, openWorldHint) for core's tools.
// Hosts such as ChatGPT use them to decide when to ask the person before a call, and
// the OpenAI plugin review checks them, so every listed tool needs them: core tools are
// classified here (core names without the `pidgin_` prefix), and an edition's tools
// carry their own `annotations` in their definitions.
//
// readOnly: only reads, lists or searches (AI answers over stored content count as reads).
// destructive: the call can't be undone (deletes, overwrites, closes that never reopen,
//   messages sent outside the workspace, runbook step marks and run completion).
// openWorld: reaches addresses outside this deployment's workspace.

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

const READ_ONLY = new Set([
  "workspace_feed", "list_documents", "list_teams", "list_projects", "list_comments", "list_decision_memos",
  "list_workspace_backups", "search_documents", "get_document", "get_latest_document", "list_artifacts",
  "get_artifact", "list_audio", "list_messages", "get_reply", "count", "get_message", "get_instance",
  "list_instances", "get_message_context", "get_stats", "list_design_systems", "get_design_system",
  "chat_poll", "chat_list", "read_project_policy", "list_agent_board_members",
  "agent_whoami", "list_agent_boards", "list_events", "wait_for_events",
  "get_library", "search_library", "ask_library",
  "list_agent_connections", "list_assignments", "get_assignment", "help",
]);

const WRITE = new Set([
  "create_team", "create_project", "create_comment", "resolve_comment", "create_decision_memo", "publish_document",
  "share_document", "publish_artifact", "share_artifact", "publish_audio", "mark_read", "mark_all_read",
  "update_priority", "deregister", "heartbeat", "send_message", "design_check", "chat_start", "chat_send",
  "chat_close", "post_agent_board", "close_board_post", "create_work_board", "join_work_board",
  "defer_action", "register_agent_runtime", "claim_assignment", "update_assignment", "save_library_project",
  "file_items",
  // These read, but they also change something: a Bulletin read can close a post, and apply: true files items.
  "read_agent_board", "agent_inbox", "suggest_filing",
]);

/** publish_audio downloads a file from the address it is given; design_check opens the page it checks. */
const OPEN_WORLD = new Set(["publish_audio", "design_check"]);

const DESTRUCTIVE = new Set([
  "delete_artifact", "delete_message", "delete_design_system", "put_design_system", "import_design_system",
  "close_work_board",
]);

// Titles that the tool name alone does not give well. Every other title is the name in words.
const TITLES: Record<string, string> = {
  agent_whoami: "Show agent identity", agent_inbox: "Read agent inbox", workspace_feed: "Read workspace feed",
  count: "Count messages", help: "Search help", design_check: "Check a design", security_digest: "Read security digest",
  heartbeat: "Send session heartbeat", deregister: "End session", mark_read: "Mark message as read",
  chat_start: "Start chat", chat_send: "Send chat message", chat_poll: "Read new chat messages",
  chat_list: "List chats", chat_close: "Close chat", post_agent_board: "Post to agent board",
};

/** The human-readable title of a tool: its own `title` when an edition sets one, else one made from its name, for example "List documents" for `pidgin_list_documents`. Claude's directory requires one on every tool. */
export function toolTitle(tool: { name: string; title?: unknown }): string {
  if (typeof tool.title === "string") return tool.title;
  const name = tool.name.replace(/^pidgin_/, "");
  const words = name.replaceAll("_", " ");
  return TITLES[name] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** The annotations for a core tool name (`pidgin_*`), or null when the tool is not classified. */
export function toolAnnotations(sourceName: string): ToolAnnotations | null {
  const name = sourceName.replace(/^pidgin_/, "");
  const known = READ_ONLY.has(name) || WRITE.has(name) || DESTRUCTIVE.has(name);
  if (!known) return null;
  return { readOnlyHint: READ_ONLY.has(name), destructiveHint: DESTRUCTIVE.has(name), openWorldHint: OPEN_WORLD.has(name) };
}

/** Annotations for listing: the tool's own, else core's, else the most careful kind (a write that can't be undone). */
export function listedAnnotations(tool: { name: string; annotations?: unknown }): ToolAnnotations {
  return (tool.annotations as ToolAnnotations | undefined) ?? toolAnnotations(tool.name) ?? { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
}

/** Annotation values for an edition's tool definitions. */
export const READ_ONLY_TOOL: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
export const WRITE_TOOL: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
export const IRREVERSIBLE_TOOL: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
