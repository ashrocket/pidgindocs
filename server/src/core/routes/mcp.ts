import { updateMessagePriority } from "../messages/priority";
import { loadA2uiResponse } from "../a2ui/store";
import { ArtifactInvitationError, createArtifactInvitation } from "../artifacts/invitations";
import { invitationCatalogs } from "../artifacts/invitation-i18n";
import { ASSIGNMENT_TOOLS, callAssignmentTool } from "../assignments/mcp";
import { LIBRARY_TOOLS, callLibraryTool } from "../library";
import { listedAnnotations, toolTitle } from "../mcp-annotations";
import { MCP_APP_MIME_TYPE, MCP_UI_EXTENSION, mcpAppResources, resultAppMeta, toolAppMeta } from "../mcp-apps";
import { schemaErrors, withoutNulls } from "../mcp-input";
import { negotiateLegacyVersion, originRefusal, readMcpRequest, RpcCode, rpcError, rpcResult, serverInfo, SUPPORTED_PROTOCOL_VERSIONS, type McpRequest } from "../mcp-protocol";
import { toolCallWait } from "../mcp-rate-limit";
import { editionCallWorkspaceTool, editionLibraryEnabled, editionWorkspaceTools, MentionRejected, ProjectNameRejected, UsageRefused, editionPublicSite, editionWorkspaceSignInOnly } from "../edition-hooks";
import { editionMcpWriteRefusal, editionProductIdentity, editionProductName, editionSingleWorkspaceRefusal, editionTeamCreationError, editionWireFormat } from "../edition-hooks";
import { clientToolName, clientToolSchema, clientToolText, sourceToolName } from "../wire-names";
import { chatOpenedText, describedSchema, mcpInstructions } from "../mcp-text";
import { setResourceSharing } from "../workspace";
import type { Env, MessageBlockInput } from "../types";
import { type Sharing, canReadResource, messageReadSql, applyTeamMessageState, loadTeamMessageForState, setTeamMessageState } from "../workspace-access";
import { resolveApiKeyUser } from "../middleware";
import { reportText } from "../design-check/report";
import { runDesignCheck } from "../design-check/run";
import { DesignCheckError } from "../design-check/types";
import {
  DocumentConflictError,
  DocumentVersionError,
  getDocumentContent,
  getLatestDocument,
  listDocuments,
  normalizeMaxChars,
  publishDocument,
  publishDocumentVersion,
  PublishInputError,
  searchDocuments,
  type DocumentMode,
} from "../documents";
import { buildShareDocData } from "./docs";
import {
  ArtifactConflictError,
  ArtifactInputError,
  artifactLink,
  deleteArtifact,
  getArtifactById,
  listArtifactVersions,
  listArtifacts,
  publishArtifact,
  serializeArtifact,
  serializeArtifactVersion,
  signArtifactToken,
} from "../artifacts/store";
import { oauthUnauthorized, resolveOAuthUser } from "./oauth";
import { sendPushNotification } from "../push/apns";
import {
  deleteDesignSystem,
  getDesignSystem,
  isReservedDesignSystemName,
  isValidDesignSystemName,
  listDesignSystems,
  putDesignSystem,
} from "../design-systems";
import { validateDesignSystem } from "../documents/design-system";
import { checkRateLimit } from "../ratelimit";
import {
  buildDecisionMemoMarkdown,
  canReadWorkspace,
  canWriteWorkspace,
  createComment,
  setCommentStatus,
  createProject,
  createTeam,
  getProjectById,
  getWorkspaceMembership,
  listComments,
  listProjects,
  listTeams,
  listWorkspaceFeed,
} from "../workspace";
import { listWorkspaceBackups } from "../workspace-backup";
import {
  closeConversation,
  createConversation,
  getConversation,
  insertChatMessage,
  listConversations,
  listMessagesAfter,
  stampConversationPoll,
  touchConversation,
} from "../chat/store";
import { fanOutChatMessage } from "../chat/fanout";
import { createMessage, createOrFoldStatus, MessageBlockInputError, type CreateMessageInput, type CreateMessageResult } from "../messages/store";
import { deleteMessageForUser } from "./messages";
import { resolveAgentCredential } from "../agent-board";
import { AudioInputError, storeAudioFromUrl } from "../audio/service";
import { AudioCursorError, listAudioItems } from "../audio/store";
import { agentBoardTools, AGENT_ONLY_BOARD_TOOLS, callAgentBoardTool, HELP_TOOL_NAME } from "./mcp-agent-board";
import { callEventTool, eventToolsFor, isEventTool } from "../events/mcp-tools";
import { appHref } from "../base-path";
import { agentNameRequired, asksForName, calledBy, NAME_REFUSAL, recordAgentName, withAgentName, withNameReminder } from "../mcp-agent-name";
import { linkSegment, linkSegments, resolveItemArgs, segmentKey } from "../short-links";

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const VALID_WORKSPACE_RESOURCE_TYPES = new Set(["message", "artifact", "document", "decision_memo"]);

const TOOLS: McpTool[] = [
  {
    name: "pidgin_workspace_feed",
    description: "Read a team's shared posts, documents, and artifacts in one chronological feed. Membership is checked live. Projects are __PRODUCT__ channels. Use the returned cursor for older activity.",
    inputSchema: { type: "object", properties: {
      team_id: { type: "string", minLength: 1 }, project_id: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 100 }, cursor: { type: "string" },
    }, required: ["team_id"], additionalProperties: false },
  },
  {
    name: "pidgin_list_documents",
    description:
      "List __PRODUCT__ documents as compact metadata, newest first. Content is not included.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
        cursor: { type: "string" },
        library_project: { type: "string" },
        library_tag: { type: "string" },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        doc_kind: { type: "string", enum: ["doc", "decision_memo", "meeting_note", "spec", "runbook"] },
        since: { type: "string", format: "date-time" },
        public: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_teams",
    description:
      "List the teams the authenticated user belongs to, with the team IDs that other tools take as team_id.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_projects",
    description:
      "List projects visible to the authenticated user, optionally filtered to one team.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_create_team",
    description:
      "Create a new workspace team for the authenticated user and make them the owner.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        slug: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_create_project",
    description:
      "Create a new project inside a team the authenticated user can administer.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", minLength: 1 },
        name: { type: "string", minLength: 1 },
        slug: { type: "string" },
        description: { type: "string" },
        short_name: { type: "string", description: "Optional short name for /prj/<name>/: up to 6 letters or digits. Defaults to the project's initials." },
      },
      required: ["team_id", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_comments",
    description:
      "List shared comments for a team, optionally narrowed to a specific resource. A comment with a parent_id is a reply. A top-level comment carries status (open or resolved) and, when it is about a passage, anchor_quote with anchor_prefix and anchor_suffix.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", minLength: 1 },
        resource_type: { type: "string", enum: ["message", "artifact", "document", "decision_memo"] },
        resource_id: { type: "string" },
      },
      required: ["team_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_create_comment",
    description:
      "Create a shared comment on a message, artifact, document, or decision memo inside a team. To reply, pass parent_id: the id of a top-level comment (replies are one level deep). To comment on a passage of an artifact, pass anchor.quote: the exact text as it appears in the page, with up to 32 characters before it (anchor.prefix) and after it (anchor.suffix) when the text appears more than once.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", minLength: 1 },
        project_id: { type: "string" },
        resource_type: { type: "string", enum: ["message", "artifact", "document", "decision_memo"] },
        resource_id: { type: "string", minLength: 1 },
        parent_id: { type: "string", description: "A top-level comment to reply to." },
        body: { type: "string", minLength: 1 },
        anchor: {
          type: "object",
          description: "The passage a top-level comment is about. Leave it out for the whole page.",
          properties: {
            quote: { type: "string", minLength: 1, maxLength: 1000 },
            prefix: { type: "string", maxLength: 64 },
            suffix: { type: "string", maxLength: 64 },
          },
          required: ["quote"],
          additionalProperties: false,
        },
      },
      required: ["team_id", "resource_type", "resource_id", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_resolve_comment",
    description:
      "Resolve a comment thread when its point is addressed, or reopen it. Pass the id of the top-level comment.",
    inputSchema: {
      type: "object",
      properties: {
        comment_id: { type: "string", minLength: 1 },
        status: { type: "string", enum: ["resolved", "open"] },
      },
      required: ["comment_id", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_decision_memos",
    description:
      "List decision memos for a team, optionally filtered to a project. A decision memo records why a decision was made.",
    inputSchema: {
      type: "object",
      properties: {
        team_id: { type: "string", minLength: 1 },
        project_id: { type: "string" },
      },
      required: ["team_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_create_decision_memo",
    description:
      "Create a decision memo as a first-class document in a team and project. Returns the published memo metadata.",
    inputSchema: {
      type: "object",
      properties: {
        sharing: { type: "string", enum: ["private", "shared"], description: "Default private; shared explicitly publishes this memo to the team." },
        team_id: { type: "string", minLength: 1 },
        project_id: { type: "string" },
        project: { type: "string" },
        title: { type: "string", minLength: 1 },
        status: { type: "string" },
        decision: { type: "string", minLength: 1 },
        context: { type: "string" },
        options: { type: "string" },
        consequences: { type: "string" },
        owners: { type: "string" },
        public: { type: "boolean", default: false },
      },
      required: ["team_id", "title", "decision"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_workspace_backups",
    description:
      "List recent workspace backup snapshots. Owners and admins only.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_search_documents",
    description:
      "Search __PRODUCT__ documents using compact metadata and stored summary text. Returns snippets only.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
        cursor: { type: "string" },
        library_project: { type: "string" },
        library_tag: { type: "string" },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        doc_kind: { type: "string", enum: ["doc", "decision_memo", "meeting_note", "spec", "runbook"] },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_document",
    description:
      "Retrieve a __PRODUCT__ document in bounded modes: metadata, summary, excerpt, sections, full plain text, or markdown returns the stored source markdown — the cheapest full-fidelity read for documents published from markdown.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        mode: {
          type: "string",
          enum: ["metadata", "summary", "excerpt", "sections", "full", "markdown"],
          default: "summary",
        },
        section_hint: { type: "string" },
        max_chars: { type: "integer", minimum: 200, maximum: 20000, default: 2000 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_publish_document",
    description:
      "Publish a document to __PRODUCT__. Prefer markdown — the server typesets it with a document style (design system), and ```mermaid fences render as diagrams. The styles are listed by pidgin_list_design_systems; each has a suggested writing voice. Raw html bypasses typesetting and cannot use design_system/enhance/instructions. To edit a document, publish a new version: pass doc_id (any version's id) and base_version (its doc_version from pidgin_get_document). The new version gets a new id and URL, keeps the document's team, channel, visibility and kind, and becomes the latest; older versions stay readable. Only the author of the latest version or a team owner/admin can publish one; enhance is not available for a new version.",
    inputSchema: {
      type: "object",
      properties: {
        sharing: { type: "string", enum: ["private", "shared"], description: "New documents use the saved team audience, or remain private when no default is set. Set shared to grant team read access. Governed teams use the All role and its guest policy; the receipt includes read_access while stored sharing remains private. Editing still requires edit permission and preserves the existing audience." },
        title: { type: "string", minLength: 1 },
        markdown: { type: "string", minLength: 1, description: "Markdown source. Mutually exclusive with html." },
        html: { type: "string", minLength: 1, description: "Raw HTML, stored as-is. Mutually exclusive with markdown." },
        body: { type: "string" },
        // No schema defaults on fields a new version inherits: a client that
        // fills defaults in would otherwise ask to change them.
        public: { type: "boolean", description: "New document: defaults to false. A new version keeps the document's visibility; omit it." },
        priority: { type: "string", enum: ["normal", "urgent"], description: "Defaults to normal; a new version keeps the latest version's priority when omitted." },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        doc_kind: {
          type: "string", enum: ["doc", "decision_memo", "meeting_note", "spec", "runbook"],
          description: "New document: defaults to doc. A new version keeps the document's kind; omit it.",
        },
        design_system: {
          type: "string",
          description:
            "Document style name (default pidgin-editorial). List the stack with pidgin_list_design_systems — each style pairs a palette with a suggested writing voice. Requires markdown.",
        },
        enhance: {
          type: "string",
          enum: ["none", "polish", "enrich", "research"],
          default: "none",
          description: "Server-side enhancement level. Runs async; the enhanced page is published as version 2. Requires markdown.",
        },
        instructions: { type: "string", description: "Optional guidance for enhancement (audience, length, tone)." },
        interactive: {
          type: "boolean",
          description:
            "Defaults to false; a new version keeps the document's setting. Serve as an interactive document at /idoc/:id — scripts execute under a strict no-network CSP (inline JS/CSS only, data:/blob: assets, no fetch/forms), without the copy-protection wrapper. Page must be self-contained. Requires html.",
        },
        doc_id: { type: "string", minLength: 1, description: "Publish a new version of this existing document (the id of any of its versions) instead of a new document." },
        base_version: { type: "integer", minimum: 1, description: "With doc_id: the doc_version you last saw. A mismatch means someone published a newer version meanwhile → conflict error unless force." },
        force: { type: "boolean", default: false, description: "With doc_id: publish despite a base_version conflict (only after reconciling with the newer version)." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_share_document",
    description:
      "Generate a __PRODUCT__ share link for an existing document as an authenticated workspace URL. Legacy personal documents may use a one-hour link.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_latest_document",
    description:
      "Return the metadata of the newest document that matches the filters.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        doc_kind: { type: "string", enum: ["doc", "decision_memo", "meeting_note", "spec", "runbook"] },
        public: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_publish_artifact",
    description:
      "Publish an HTML or Markdown page as a __PRODUCT__ artifact — a live, versioned, self-contained web page at a stable URL. Write BODY CONTENT only: the server wraps it in a doctype/head/body skeleton with a CSS reset, light/dark theme handling, your emoji favicon, and native mermaid rendering (```mermaid fences in markdown, <pre class=\"mermaid\"> in HTML). Pages default to the configured house style; __PRODUCT__ layouts use __HOUSE_COLORS__, exposed as --ds-* CSS variables (bg, surface, text, text-muted, text-faint, accent, rule, positive, font-body, font-heading, font-mono) your CSS can use; pass design_system to restyle with a named style instead. Strict CSP: no external hosts — inline all CSS/JS, embed images as data: URIs. Republishing with the same artifact_id (or same source_path) updates the SAME URL as a new immutable version (last 20 kept). Keep the favicon stable across redeploys. Artifacts are private by default.",
    inputSchema: {
      type: "object",
      properties: {
        sharing: { type: "string", enum: ["private", "shared"], description: "New resources default to private. Set shared to publish to current team members; edits preserve the existing audience." },
        title: { type: "string", description: "Display title. For html, a <title> tag in the content wins over this." },
        markdown: { type: "string", minLength: 1, description: "Markdown source. Mutually exclusive with html." },
        html: { type: "string", minLength: 1, description: "HTML body content (or a complete document). Mutually exclusive with markdown." },
        description: { type: "string", description: "One-sentence gallery-card subtitle." },
        favicon: { type: "string", description: "1-2 emoji browser-tab icon. Required when creating; keep it stable across redeploys." },
        label: { type: "string", maxLength: 60, description: "Short human-readable name for this version, shown in the version picker." },
        artifact_id: { type: "string", description: "Existing artifact id to update in place. Omit for new artifacts (or rely on source_path matching)." },
        source_path: { type: "string", description: "The source file path you rendered this from — republishing the same path updates the same artifact." },
        base_version: { type: "integer", description: "The version you last saw. A mismatch means another session published meanwhile → conflict error unless force." },
        force: { type: "boolean", default: false, description: "Overwrite despite a base_version conflict (only after reconciling)." },
        visibility: { type: "string", enum: ["private", "public"], description: "Default private. Public pages are viewable by anyone with the URL." },
        role: { type: "string", enum: ["page", "widget"], default: "page", description: "Pages appear in the default gallery. Widgets are quiet children intended for composed messages." },
        design_system: { type: ["string", "null"], description: "Style the page with a design system from pidgin_list_design_systems: the server injects that style's palette + fonts as --ds-* variable overrides beneath your CSS. Best for markdown or lightly-styled html. Omitted = keep the artifact's current style (house default for new artifacts); pass \"\" (or null) to clear back to the house style." },
        notify: { type: "boolean", description: "Omitted: notify only on first publish. False: always quiet, including first publish. True: always notify." },
        session_id: { type: "string", description: "Publishing session id (improves source_path identity matching)." },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_artifacts",
    description:
      "List __PRODUCT__ artifacts (title, URL, version, updated time), newest first. The id is what pidgin_publish_artifact takes as artifact_id to update a page in place.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, default: 25 },
        cursor: { type: "string" },
        library_project: { type: "string" },
        library_tag: { type: "string" },
        q: { type: "string", description: "Search title and description." },
        scope: { type: "string", enum: ["mine", "shared", "all"], default: "mine" },
        role: { type: "string", enum: ["page", "widget", "all"], default: "page" },
        team_id: { type: "string" },
        project_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_artifact",
    description: "Get one artifact's metadata plus its version history (labels, sizes, timestamps).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_share_artifact",
    description:
      "Get a shareable link for an artifact. Public artifacts return their page URL; private ones return a one-hour signed link. With recipient_email, email a private personal artifact invitation to that address: each link expires in one hour, and an expired link can request a fresh email to the same recipient for seven days from the original invitation. Resends never extend that deadline. Only supply recipient_email when the user has authorized sending the invitation. Visibility is set when the artifact is published.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        recipient_email: { type: "string", maxLength: 254, description: "Send an email invitation to this recipient (private personal artifacts only). Omit to generate a link without sending email or enabling resend." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_publish_audio",
    description:
      "Add a finished audio file to the user's __PRODUCT__ Audio library. `audio_url` is an https link to an MP3, M4A or WAV file (up to 100 MB), which the server fetches and stores. This tool does not generate speech. To upload a local file, use the HTTP API (see /__SLUG__-audio).",
    inputSchema: {
      type: "object",
      properties: {
        audio_url: { type: "string", description: "https URL of an MP3, M4A or WAV file (up to 100 MB)." },
        title: { type: "string", maxLength: 300, description: "Display title." },
      },
      required: ["audio_url"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_audio",
    description:
      "List audio in the user's __PRODUCT__ Audio library, newest first: uploads, document narrations and commute briefings (id, title, kind, status, duration, web_url).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, default: 25 },
        cursor: { type: "string", description: "next_cursor from a previous call." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_delete_artifact",
    description: "Delete an artifact permanently — all versions, storage, and stored pages. Cannot be undone.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_messages",
    description:
      "List recent messages, questions, and status updates posted to __PRODUCT__. Filters cover type, read state, replies, sender and time; replied=false with type=question gives the unanswered questions.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["message", "question", "status"] },
        q: { type: "string", description: "Full-text search across message title and body (case-insensitive LIKE)" },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        scope: { type: "string", enum: ["all", "personal", "shared"], default: "all" },
        source: { type: "string", description: "Filter by instance_source (e.g. 'mcp', 'claude-code', 'cli')" },
        session_id: { type: "string", description: "Filter by instance_session_id — get messages from a specific Claude session." },
        replied: { type: "boolean", description: "true=only replied messages, false=only unreplied (unanswered questions)" },
        since: { type: "string", description: "ISO timestamp — only return messages created after this time." },
        before: { type: "string", description: "ISO timestamp — only return messages created before this time." },
        priority: { type: "string", enum: ["normal", "urgent"], description: "Filter by message priority." },
        model: { type: "string", description: "Filter by the model the sender used." },
        sort: { type: "string", enum: ["newest", "oldest"], default: "newest", description: "Sort order. 'oldest' is useful for replaying message history in order." },
        unread_only: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_reply",
    description:
      "Read the reply to a question sent with pidgin_send_message. Returns replied=false until a reply is posted. When the person answered through an A2UI form, a2ui_action holds the A2UI v1.0 action message (and a2ui_data_model the form values, if the surface set sendDataModel). replied_via says which credential posted the reply: 'app_session' is the __PRODUCT__ app, the only value that shows a signed-in person replied; 'web_cookie' means the request carried the web inbox cookie, which a page on the __PRODUCT__ site can also cause, so it is not proof a person replied; 'api_key' is anything holding an API key, which may be an agent; null is unknown (replied before this was recorded).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_count",
    description:
      "Get message counts: total, unread, and unanswered questions. Returns numbers only.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_delete_message",
    description:
      "Permanently delete a __PRODUCT__ message by ID. This cannot be undone. For a document this deletes that one version; deleting the latest version makes the previous one the latest again.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_mark_read",
    description:
      "Mark a __PRODUCT__ message as read (or unread). Only the user's own read state changes.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        read: { type: "boolean", default: true },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_mark_all_read",
    description:
      "Mark all unread __PRODUCT__ messages as read in one call. Covers personal messages, not team ones. Returns how many messages were updated.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_message",
    description:
      "Fetch a single __PRODUCT__ message by ID. Returns full body, reply state, source_url, and metadata.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_instance",
    description:
      "Fetch a single registered instance by instance_id. Returns model, project, working_on, status (live or stale), and timestamps.",
    inputSchema: {
      type: "object",
      properties: {
        instance_id: { type: "string", minLength: 1 },
      },
      required: ["instance_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_instances",
    description:
      "List the user's registered agent sessions with their status (live or stale), model, project, and what they are working on.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["live", "stale", "all"], default: "all" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_message_context",
    description:
      "Fetch a __PRODUCT__ message with its sender's instance details (model, project, working_on, live/stale status) in a single call.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_get_stats",
    description:
      "Get usage statistics: messages per day for the past 7 days, top projects, and top models by message count.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_update_priority",
    description:
      "Change the priority of an existing __PRODUCT__ message to 'urgent' or 'normal'.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        priority: { type: "string", enum: ["normal", "urgent"] },
      },
      required: ["id", "priority"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_deregister",
    description:
      "Remove a registered agent session, for example when it ends. Removing one that is already gone changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        instance_id: { type: "string", minLength: 1 },
      },
      required: ["instance_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_heartbeat",
    description:
      "Update the heartbeat timestamp for a registered instance, optionally updating what it is working on. A session without a heartbeat for five minutes shows as stale. No message is sent.",
    inputSchema: {
      type: "object",
      properties: {
        instance_id: { type: "string", minLength: 1 },
        working_on: { type: "string", description: "Short description of current task. Pass empty string to clear." },
      },
      required: ["instance_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_send_message",
    description:
      "Post a message, question, or status update to __PRODUCT__. A question (type='question') can be answered; pidgin_get_reply returns the answer. Ordered blocks mix Markdown and published artifacts (role='widget' keeps them out of the gallery) in one message and one notification. Each artifact block needs a plain-language summary for fallback and accessibility. A question can carry a form in an 'a2ui' block: A2UI v1.0 messages (createSurface, then updateComponents and updateDataModel) for one surface using the basic catalog's Text, Row, Column, List, Card, Divider, Button, TextField, CheckBox, ChoicePicker, DateTimeInput and Slider. The page draws it natively; when the person presses a button with an event action, pidgin_get_reply returns the A2UI action message as a2ui_action (and a2ui_data_model when createSurface.sendDataModel is true).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        body: { type: "string" },
        type: { type: "string", enum: ["message", "question", "status"], default: "message" },
        priority: { type: "string", enum: ["normal", "urgent"], default: "normal" },
        project: { type: "string" },
        team_id: { type: "string" },
        project_id: { type: "string" },
        doc_kind: { type: "string", description: "Kind label stored with the message. Defaults to doc." },
        source_url: { type: "string", format: "uri" },
        instance_id: { type: "string", description: "If provided, updates working_on for this registered instance atomically. A status with an instance_id also folds into that session's open status item." },
        final: { type: "boolean", description: "For type='status' with instance_id: fold this update into the open status item, then close it so the next status starts a new one." },
        working_on: { type: "string", description: "Short description of what this instance is currently doing. Requires instance_id." },
        blocks: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          description: "Ordered Markdown, artifact and A2UI form blocks. When version is omitted, the current artifact version is resolved and pinned at send time.",
          items: {
            oneOf: [
              {
                type: "object",
                properties: {
                  type: { type: "string", const: "markdown" },
                  markdown: { type: "string", minLength: 1 },
                },
                required: ["type", "markdown"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  type: { type: "string", const: "artifact" },
                  artifact_id: { type: "string", minLength: 1 },
                  version: { type: "integer", minimum: 1 },
                  label: { type: "string", maxLength: 240 },
                  producer: { type: "string", maxLength: 240 },
                  producer_action: { type: "string", maxLength: 240 },
                  summary: { type: "string", minLength: 1, maxLength: 2000 },
                  collapsed: { type: "boolean", default: false },
                },
                required: ["type", "artifact_id", "summary"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: {
                  type: { type: "string", const: "a2ui" },
                  messages: {
                    type: "array",
                    minItems: 1,
                    maxItems: 20,
                    description: "A2UI v1.0 messages for one surface, each with \"version\": \"1.0\". The first is createSurface; a component with id \"root\" is required.",
                    items: { type: "object" },
                  },
                  summary: { type: "string", minLength: 1, maxLength: 2000, description: "What the form asks, for clients that cannot draw it." },
                },
                required: ["type", "messages", "summary"],
                additionalProperties: false,
              },
            ],
          },
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_list_design_systems",
    description:
      "List the document style stack: builtin styles (each pairing a palette, typography, page effects, and a narrative `voice` to write in) plus your own design systems. A style name can be passed to pidgin_publish_document.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "pidgin_get_design_system",
    description:
      "Fetch one design system in full: W3C DTCG token JSON plus its optional component-CSS partial.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1 } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_design_check",
    description:
      "Check a web page, a GitHub pull request or a GitHub repository against a design system. The check runs inside this deployment: first a token-membership check (ADSF: every colour and font must be a design system token), then a Workers AI review of the design system's written rules. Returns a verdict (pass, warn or fail), a score from 0 to 100, and findings with the nearest token for each off-system value. A page is rendered in a headless browser when the deployment has one; otherwise its HTML and CSS are read.",
    inputSchema: { type: "object", properties: {
      subject: { type: "string", description: "What to check: an https page address, a GitHub pull request address (https://github.com/owner/repo/pull/123) or a GitHub repository address. Private repositories need the deployment's GitHub token." },
      design_system: { type: "string", description: "The design system: an https address (a design system site, a CSS file, an ADSF or DTCG token JSON file, or a GitHub repository), or the name of a stored design system from pidgin_list_design_systems. Leave it out to use the deployment's default." },
    }, required: ["subject"], additionalProperties: false },
  },
  {
    name: "pidgin_put_design_system",
    description:
      "Create a design system, or replace the one with that name. tokens is a W3C DTCG document; required paths: color.background, color.text, font.body, font.heading. Optional css partial may style article elements via the --ds-* variables.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,63}$" },
        display_name: { type: "string" },
        description: { type: "string" },
        tokens: { type: "object" },
        css: { type: "string" },
      },
      required: ["name", "tokens"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_delete_design_system",
    description: "Delete one of your design systems. Built-ins cannot be deleted.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1 } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_import_design_system",
    description:
      "Import a design system from raw material (a claude-design prompt, brand guide, or pasted CSS). The import runs in the background, and the user is notified when it is ready. An existing system with that name is replaced.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,63}$" },
        material: { type: "string", minLength: 1 },
      },
      required: ["name", "material"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_chat_start",
    description:
      "Open a two-way conversation with the owner and send the first message. They can reply from the iOS app or Google Chat, and pidgin_chat_poll returns the replies.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, description: "Short conversation topic." },
        body: { type: "string", minLength: 1, description: "The first message (markdown)." },
        project: { type: "string", description: "Project the conversation is about." },
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_chat_send",
    description:
      "Send a follow-up message into an open conversation created with pidgin_chat_start.",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: { type: "string", minLength: 1 },
        body: { type: "string", minLength: 1, description: "Message body (markdown)." },
      },
      required: ["conversation_id", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_chat_poll",
    description:
      "Return the owner's replies in a conversation after a cursor. The returned cursor is the `after` value for the next call.",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: { type: "string", minLength: 1 },
        after: {
          type: "number",
          description: "Return messages with seq greater than this. Omit or 0 for all.",
          default: 0,
        },
      },
      required: ["conversation_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_chat_close",
    description:
      "Close a conversation, optionally with a final summary message. A closed conversation takes no more messages.",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: { type: "string", minLength: 1 },
        summary: { type: "string", description: "Optional farewell/summary message." },
      },
      required: ["conversation_id"],
      additionalProperties: false,
    },
  },
  {
    name: "pidgin_chat_list",
    description: "List your conversations (open by default).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "closed", "all"], default: "open" },
      },
      additionalProperties: false,
    },
  },
];

/** A required string argument, or null when it is missing or blank. The caller words the error. */
function requireString(args: Record<string, unknown>, key: string): string | null {
  return optionalString(args, key) ?? null;
}

/** A comment anchor from tool arguments, or null when there is none. */
function anchorArgument(value: unknown): { quote: string; prefix: string | null; suffix: string | null } | null {
  if (!value || typeof value !== "object") return null;
  const anchor = value as Record<string, unknown>;
  if (typeof anchor.quote !== "string") return null;
  const text = (field: unknown) => (typeof field === "string" ? field : null);
  return { quote: anchor.quote, prefix: text(anchor.prefix), suffix: text(anchor.suffix) };
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalNumber(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalBoolean(params: Record<string, unknown>, key: string): boolean | undefined {
  const value = params[key];
  return typeof value === "boolean" ? value : undefined;
}

/** A short summary for people, then the data as JSON for clients that read only text. */
function toolResult(summary: string, structuredContent: unknown, isError = false): Record<string, unknown> {
  if (structuredContent === undefined) return { content: [{ type: "text", text: summary }], isError };
  return {
    content: [{ type: "text", text: summary }, { type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError,
  };
}

// pidgin_get_reply's text for a posted reply, by messages.replied_via (see
// CallerCredential in middleware.ts). Only app_session, and the reserved
// web_session that nothing writes yet, says a person replied.
function replySender(repliedVia: string | null): string {
  switch (repliedVia) {
    case "app_session":
      return `Replied in the ${editionProductName()} app`;
    case "web_session":
      return "Replied in the web inbox";
    case "web_cookie":
      return "Reply posted with the web inbox cookie (not proof a person sent it)";
    case "api_key":
      return "Reply posted with an API key (may be an agent)";
    default:
      return "Reply received (sender not recorded)";
  }
}

/** The host of the request that reached this deployment, so a design check never fetches it. */
function ownHostList(requestUrl: string | undefined): string[] {
  if (!requestUrl) return [];
  try {
    return [new URL(requestUrl).hostname];
  } catch {
    return [];
  }
}

async function callTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  requestUrl: string | undefined,
  // Required: handleMcp 401s before reaching here when the caller is
  // unauthenticated, so a resolved user id is always present. Every
  // message/instance query below is scoped to it — including the owner, who is
  // scoped to their own user_id just like any other tenant.
  userId: string,
  ctx?: ExecutionContext
): Promise<Record<string, unknown>> {
  // Chat fan-out (APNs + external channels) is best-effort and must not delay
  // the tool response — the message row is already durable in D1.
  const deferFanOut = async (fanout: Promise<unknown>): Promise<void> => {
    const settled = fanout.catch((err) => console.error("chat fan-out failed", err));
    if (ctx) {
      ctx.waitUntil(settled);
    } else {
      await settled;
    }
  };
  switch (name) {
    case "pidgin_workspace_feed": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) return toolResult("A team_id is required.", { error: "team_id required" }, true);
      const membership = await getWorkspaceMembership(env, teamId, userId);
      if (!canReadWorkspace(membership?.role)) return toolResult("Team not found.", { error: "forbidden" }, true);
      const feed = await listWorkspaceFeed(env, { userId, teamId,
        projectId: optionalString(args, "project_id"), cursor: optionalString(args, "cursor"), limit: optionalNumber(args, "limit"),
      });
      return toolResult(`Returned ${feed.items.length} shared item(s).`, feed);
    }

    case "pidgin_list_documents": {
      const page = await listDocuments(env, {
        limit: optionalNumber(args, "limit"),
        cursor: optionalString(args, "cursor"),
        libraryProject: optionalString(args, "library_project"),
        libraryTag: optionalString(args, "library_tag"),
        project: optionalString(args, "project"),
        teamId: optionalString(args, "team_id"),
        projectId: optionalString(args, "project_id"),
        docKind: optionalString(args, "doc_kind"),
        since: optionalString(args, "since"),
        public: optionalBoolean(args, "public"),
        userId,
      });

      return toolResult(
        `Returned ${page.items.length} document metadata record(s).`,
        {
          documents: page.items,
          next_cursor: page.nextCursor,
          has_more: page.hasMore,
        }
      );
    }

    case "pidgin_list_teams": {
      const teams = await listTeams(env, userId);
      return toolResult(`Returned ${teams.length} team(s).`, { teams });
    }

    case "pidgin_list_projects": {
      const teamId = optionalString(args, "team_id");
      if (teamId) {
        const membership = await getWorkspaceMembership(env, teamId, userId);
        if (!canReadWorkspace(membership?.role ?? null)) {
          return toolResult("Forbidden.", { error: "forbidden" }, true);
        }
      }
      const projects = await listProjects(env, { userId, teamId });
      return toolResult(`Returned ${projects.length} project(s).`, { projects });
    }

    case "pidgin_create_team": {
      const paidOnly = editionTeamCreationError(env);
      if (paidOnly) return toolResult(paidOnly, { error: "paid_setup_required", setup_url: appHref(env, "/signup") }, true);
      const single = editionSingleWorkspaceRefusal(env);
      if (single) return toolResult(single + ".", { error: "single_workspace" }, true);
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid team name.", { error: '"name" must be a non-empty string' }, true);
      }
      try {
        const team = await createTeam(env, {
          name,
          slug: optionalString(args, "slug") || undefined,
          ownerUserId: userId,
        });
        return toolResult(`Created team "${team.name}".`, { team });
      } catch (error) {
        if (String(error).includes("UNIQUE constraint failed: teams.slug")) return toolResult("That team slug is taken. Send another slug.", { error: "slug_taken" }, true);
        throw error;
      }
    }

    case "pidgin_create_project": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) {
        return toolResult("Invalid team id.", { error: '"team_id" must be a non-empty string' }, true);
      }
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid project name.", { error: '"name" must be a non-empty string' }, true);
      }
      let project;
      try {
        project = await createProject(env, {
          teamId,
          userId,
          name,
          slug: optionalString(args, "slug") || undefined,
          description: optionalString(args, "description"),
          shortName: optionalString(args, "short_name") || undefined,
        });
      } catch (error) {
        if (error instanceof ProjectNameRejected) return toolResult("Invalid short name.", { error: error.message }, true);
        if (String(error).includes("UNIQUE constraint failed: projects.")) return toolResult("This team already has a project with that slug. Send another slug.", { error: "slug_taken" }, true);
        throw error;
      }
      if (!project) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      return toolResult(`Created project "${project.name}".`, { project });
    }

    case "pidgin_list_comments": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) {
        return toolResult("Invalid team id.", { error: '"team_id" must be a non-empty string' }, true);
      }
      const membership = await getWorkspaceMembership(env, teamId, userId);
      if (!canReadWorkspace(membership?.role ?? null)) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      const resourceType = optionalString(args, "resource_type") as
        | "message"
        | "artifact"
        | "document"
        | "decision_memo"
        | undefined;
      const comments = await listComments(env, {
        userId,
        teamId,
        resourceType,
        resourceId: optionalString(args, "resource_id"),
      });
      return toolResult(`Returned ${comments.length} comment(s).`, { comments });
    }

    case "pidgin_create_comment": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) {
        return toolResult("Invalid team id.", { error: '"team_id" must be a non-empty string' }, true);
      }
      const resourceType = requireString(args, "resource_type");
      if (resourceType === null) {
        return toolResult(
          "Invalid resource type.",
          { error: '"resource_type" must be one of message, artifact, document, decision_memo' },
          true
        );
      }
      if (!VALID_WORKSPACE_RESOURCE_TYPES.has(resourceType)) {
        return toolResult(
          "Invalid resource type.",
          { error: '"resource_type" must be one of message, artifact, document, decision_memo' },
          true
        );
      }
      const resourceId = requireString(args, "resource_id");
      if (resourceId === null) {
        return toolResult("Invalid resource id.", { error: '"resource_id" must be a non-empty string' }, true);
      }
      const body = requireString(args, "body");
      if (body === null) {
        return toolResult("Invalid comment body.", { error: '"body" must be a non-empty string' }, true);
      }
      const membership = await getWorkspaceMembership(env, teamId, userId);
      if (!canWriteWorkspace(membership?.role ?? null)) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      let comment;
      try {
        comment = await createComment(env, {
          userId,
          teamId,
          projectId: optionalString(args, "project_id") || null,
          resourceType: resourceType as "message" | "artifact" | "document" | "decision_memo",
          resourceId,
          body,
          parentId: optionalString(args, "parent_id") || null,
          anchor: anchorArgument(args.anchor),
        });
      } catch (error) {
        if (error instanceof MentionRejected) return toolResult(error.message, { error: error.message }, true);
        throw error;
      }
      if (!comment) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      return toolResult(`Created comment ${comment.id}.`, { comment });
    }

    case "pidgin_resolve_comment": {
      const commentId = requireString(args, "comment_id");
      if (commentId === null) {
        return toolResult("Invalid comment id.", { error: '"comment_id" must be a non-empty string' }, true);
      }
      const status = args.status;
      if (status !== "resolved" && status !== "open") {
        return toolResult("Invalid status.", { error: '"status" must be "resolved" or "open"' }, true);
      }
      const comment = await setCommentStatus(env, { userId, commentId, status });
      if (!comment) return toolResult("Comment not found.", { error: "not found" }, true);
      return toolResult(`${status === "resolved" ? "Resolved" : "Reopened"} comment ${comment.id}.`, { comment });
    }

    case "pidgin_list_decision_memos": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) {
        return toolResult("Invalid team id.", { error: '"team_id" must be a non-empty string' }, true);
      }
      const membership = await getWorkspaceMembership(env, teamId, userId);
      if (!canReadWorkspace(membership?.role ?? null)) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      const documents = await listDocuments(env, {
        teamId,
        projectId: optionalString(args, "project_id"),
        docKind: "decision_memo",
        limit: 25,
        userId,
      });
      return toolResult(`Returned ${documents.items.length} memo(s).`, { memos: documents.items });
    }

    case "pidgin_create_decision_memo": {
      const teamId = requireString(args, "team_id");
      if (teamId === null) {
        return toolResult("Invalid team id.", { error: '"team_id" must be a non-empty string' }, true);
      }
      const title = requireString(args, "title");
      if (title === null) {
        return toolResult("Invalid title.", { error: '"title" must be a non-empty string' }, true);
      }
      const decision = requireString(args, "decision");
      if (decision === null) {
        return toolResult("Invalid decision.", { error: '"decision" must be a non-empty string' }, true);
      }
      const membership = await getWorkspaceMembership(env, teamId, userId);
      if (!canWriteWorkspace(membership?.role ?? null)) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      const projectId = optionalString(args, "project_id");
      if (projectId) {
        const project = await getProjectById(env, projectId);
        if (!project || project.team_id !== teamId) {
          return toolResult("Forbidden.", { error: "forbidden" }, true);
        }
      }
      const markdown = buildDecisionMemoMarkdown({
        title,
        status: optionalString(args, "status"),
        decision,
        context: optionalString(args, "context") || null,
        options: optionalString(args, "options") || null,
        consequences: optionalString(args, "consequences") || null,
        owners: optionalString(args, "owners") || null,
      });
      const memo = await publishDocument(env, {
        title,
        markdown,
        public: optionalBoolean(args, "public") ?? false,
        userId,
        teamId,
        projectId: projectId || undefined,
        project: optionalString(args, "project") || "workspace",
        docKind: "decision_memo",
        sharing: optionalString(args, "sharing") as Sharing | undefined,
      });
      return toolResult(`Created decision memo "${memo.title}".`, { memo });
    }

    case "pidgin_list_workspace_backups": {
      if (editionPublicSite(env)) {
        return toolResult("Team backups are not available yet.", { error: "not_available" }, true);
      }
      const teams = await listTeams(env, userId);
      if (!teams.some((team) => team.role === "owner" || team.role === "admin")) {
        return toolResult("Forbidden.", { error: "forbidden" }, true);
      }
      const backups = await listWorkspaceBackups(env, 20);
      return toolResult(`Returned ${backups.length} backup snapshot(s).`, { backups });
    }

    case "pidgin_search_documents": {
      const query = requireString(args, "query");
      if (query === null) {
        return toolResult("Invalid search query.", { error: "\"query\" must be a non-empty string" }, true);
      }

      const page = await searchDocuments(env, {
        query,
        limit: optionalNumber(args, "limit"),
        cursor: optionalString(args, "cursor"),
        libraryProject: optionalString(args, "library_project"),
        libraryTag: optionalString(args, "library_tag"),
        project: optionalString(args, "project"),
        teamId: optionalString(args, "team_id"),
        projectId: optionalString(args, "project_id"),
        docKind: optionalString(args, "doc_kind"),
        userId,
      });

      return toolResult(
        `Found ${page.items.length} matching document(s) for "${query}".`,
        {
          query,
          documents: page.items,
          next_cursor: page.nextCursor,
          has_more: page.hasMore,
        }
      );
    }

    case "pidgin_get_document": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid document id.", { error: "\"id\" must be a non-empty string" }, true);
      }

      const mode = (optionalString(args, "mode") || "summary") as DocumentMode;
      if (!["metadata", "summary", "excerpt", "sections", "full", "markdown"].includes(mode)) {
        return toolResult("Invalid mode.", { error: `"mode" must be one of metadata, summary, excerpt, sections, full, markdown` }, true);
      }

      const content = await getDocumentContent(
        env,
        idArg,
        mode,
        normalizeMaxChars(optionalNumber(args, "max_chars")),
        optionalString(args, "section_hint"),
        userId
      );

      if (!content) {
        return toolResult(`Document ${idArg} was not found.`, { id: idArg, found: false }, true);
      }

      return toolResult(
        `Loaded document "${content.title}" in ${mode} mode.`,
        { found: true, document: content }
      );
    }

    case "pidgin_publish_document": {
      const title = requireString(args, "title");
      if (title === null) {
        return toolResult("Invalid title.", { error: '"title" must be a non-empty string' }, true);
      }

      const docId = optionalString(args, "doc_id");
      if (docId) {
        const html = optionalString(args, "html");
        const markdown = optionalString(args, "markdown");
        if (!html === !markdown) {
          return toolResult("Invalid publish request.", { error: 'provide exactly one of "html" or "markdown"' }, true);
        }
        try {
          const version = await publishDocumentVersion(env, {
            docId,
            userId,
            title,
            html,
            markdown,
            summary: optionalString(args, "body"),
            baseVersion: "base_version" in args ? args.base_version : undefined,
            force: optionalBoolean(args, "force"),
            designSystem: optionalString(args, "design_system"),
            enhance: optionalString(args, "enhance"),
            instructions: optionalString(args, "instructions"),
            priority: optionalString(args, "priority") as "normal" | "urgent" | undefined,
            project: optionalString(args, "project"),
            origin: requestUrl ? new URL(requestUrl).origin : undefined,
            teamId: optionalString(args, "team_id"),
          sharing: optionalString(args, "sharing") as Sharing | undefined,
            projectId: optionalString(args, "project_id"),
            public: optionalBoolean(args, "public"),
            docKind: optionalString(args, "doc_kind"),
            interactive: optionalBoolean(args, "interactive"),
          });
          return toolResult(
            `Published "${version.title}" as version ${version.doc_version} (${version.url}).`,
            { document: { ...version, is_latest: true } }
          );
        } catch (err) {
          if (err instanceof DocumentVersionError && err.status === 409) {
            const enhancing = err instanceof DocumentConflictError && err.enhancing;
            return toolResult(
              enhancing
                ? `Not published: an enhancement of this document is still running (it is at v${err.currentVersion}).`
                : `Version conflict — a newer version of this document was published (v${err.currentVersion}). Read ${err.latestId ?? "it"} and publish from that version.`,
              { error: err.message, current_version: err.currentVersion, latest_id: err.latestId },
              true
            );
          }
          if (err instanceof PublishInputError || err instanceof DocumentVersionError || err instanceof UsageRefused) {
            return toolResult(`Could not publish a new version: ${err.message}`, { error: err.message }, true);
          }
          throw err;
        }
      }

      try {
        const document = await publishDocument(env, {
          title,
          html: optionalString(args, "html"),
          markdown: optionalString(args, "markdown"),
          body: optionalString(args, "body"),
          docKind: optionalString(args, "doc_kind") || undefined,
          public: optionalBoolean(args, "public"),
          priority: (optionalString(args, "priority") as "normal" | "urgent" | undefined) || "normal",
          project: optionalString(args, "project"),
          teamId: optionalString(args, "team_id"),
          sharing: optionalString(args, "sharing") as Sharing | undefined,
          projectId: optionalString(args, "project_id"),
          designSystem: optionalString(args, "design_system"),
          enhance: optionalString(args, "enhance"),
          instructions: optionalString(args, "instructions"),
          interactive: optionalBoolean(args, "interactive"),
          userId,
        });
        return toolResult(`Published document "${document.title}".`, { document });
      } catch (err) {
        if (err instanceof PublishInputError) {
          return toolResult("Invalid publish request.", { error: err.message }, true);
        }
        throw err;
      }
    }

    case "pidgin_share_document": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid document id.", { error: "\"id\" must be a non-empty string" }, true);
      }

      if (!userId) {
        return toolResult(`Failed to share document ${idArg}.`, { id: idArg, error: "unauthorized" }, true);
      }

      try {
        // Scope share-link generation to the caller's OWN doc (owner-only).
        const shareData = await buildShareDocData(env, idArg, requestUrl, userId);
        return toolResult(`Generated share link for document ${idArg}.`, shareData);
      } catch (err) {
        const message = err instanceof Error ? err.message : "share failed";
        return toolResult(
          `Failed to share document ${idArg}.`,
          { id: idArg, error: message },
          true
        );
      }
    }

    case "pidgin_get_latest_document": {
      const document = await getLatestDocument(env, {
        project: optionalString(args, "project"),
        public: optionalBoolean(args, "public"),
        teamId: optionalString(args, "team_id"),
        projectId: optionalString(args, "project_id"),
        docKind: optionalString(args, "doc_kind"),
        userId,
      });

      if (!document) {
        return toolResult("No matching documents found.", { found: false }, true);
      }

      return toolResult(`Loaded the latest document "${document.title}".`, {
        found: true,
        document,
      });
    }

    case "pidgin_publish_artifact": {
      try {
        const result = await publishArtifact(env, {
          html: optionalString(args, "html"),
          markdown: optionalString(args, "markdown"),
          title: optionalString(args, "title"),
          description: optionalString(args, "description"),
          favicon: optionalString(args, "favicon"),
          label: optionalString(args, "label"),
          artifactId: optionalString(args, "artifact_id"),
          sourcePath: optionalString(args, "source_path"),
          baseVersion: optionalNumber(args, "base_version"),
          force: optionalBoolean(args, "force"),
          visibility: optionalString(args, "visibility") as "private" | "public" | undefined,
          role: optionalString(args, "role") as "page" | "widget" | undefined,
          // null and "" both mean "clear back to house" (mirrors HTTP);
          // absent means carry the current style forward.
          designSystem:
            "design_system" in args && (args.design_system === null || args.design_system === "")
              ? null
              : optionalString(args, "design_system"),
          sessionId: optionalString(args, "session_id"),
          project: optionalString(args, "project"),
          teamId: optionalString(args, "team_id"),
          sharing: optionalString(args, "sharing") as Sharing | undefined,
          projectId: optionalString(args, "project_id"),
          userId,
        });

        const notify = optionalBoolean(args, "notify");
        if (notify === true || (notify === undefined && result.created)) {
          const pushTitle = result.created
            ? result.artifact.title
            : `${result.artifact.title} (v${result.version})`;
          const pushBody =
            result.artifact.description || (result.created ? "New artifact" : "Artifact updated");
          const push = sendPushNotification(
            env,
            pushTitle,
            pushBody,
            result.artifact.id,
            "artifact",
            userId
          ).catch((err) => console.error("artifact push failed", err));
          if (ctx) ctx.waitUntil(push);
          else await push;
        }

        const segment = await linkSegment(env, { kind: "artifact", id: result.artifact.id });
        const link = await artifactLink(env, result.artifact.id);
        return toolResult(
          `${result.created ? "Published" : "Updated"} artifact "${result.artifact.title}" (v${result.version}): ${link}`,
          {
            artifact: serializeArtifact(env, result.artifact, undefined, segment),
            url: link,
            version: result.version,
            created: result.created,
          }
        );
      } catch (err) {
        if (err instanceof ArtifactConflictError) {
          return toolResult(
            "Version conflict — another session published a newer version.",
            { error: err.message, current_version: err.currentVersion },
            true
          );
        }
        if (err instanceof ArtifactInputError) {
          return toolResult("Invalid artifact publish request.", { error: err.message }, true);
        }
        throw err;
      }
    }

    case "pidgin_list_artifacts": {
      const scopeArg = optionalString(args, "scope");
      const roleArg = optionalString(args, "role");
      const page = await listArtifacts(env, {
        userId,
        limit: optionalNumber(args, "limit"),
        cursor: optionalString(args, "cursor"),
        libraryProject: optionalString(args, "library_project"),
        libraryTag: optionalString(args, "library_tag"),
        teamId: optionalString(args, "team_id"),
        projectId: optionalString(args, "project_id"),
        q: optionalString(args, "q"),
        scope:
          scopeArg === "mine" || scopeArg === "shared" || scopeArg === "all" ? scopeArg : "mine",
        role:
          roleArg === "page" || roleArg === "widget" || roleArg === "all" ? roleArg : "page",
      });
      const segments = await linkSegments(env, page.artifacts.map((a) => ({ kind: "artifact" as const, id: a.id })));
      return toolResult(`Returned ${page.artifacts.length} artifact(s).`, {
        artifacts: page.artifacts.map((a) => serializeArtifact(env, a, undefined, segments.get(segmentKey("artifact", a.id)))),
        next_cursor: page.nextCursor,
        has_more: page.hasMore,
      });
    }

    case "pidgin_get_artifact": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid artifact id.", { error: '"id" must be a non-empty string' }, true);
      }
      const row = await getArtifactById(env, idArg);
      if (!row || !await canReadResource(env, userId, row)) {
        return toolResult(`Artifact ${idArg} was not found.`, { id: idArg, found: false }, true);
      }
      const versions = await listArtifactVersions(env, idArg);
      return toolResult(`Loaded artifact "${row.title}" (v${row.current_version}).`, {
        found: true,
        artifact: serializeArtifact(env, row, undefined, await linkSegment(env, { kind: "artifact", id: idArg })),
        versions: versions.map(serializeArtifactVersion),
      });
    }

    case "pidgin_share_artifact": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid artifact id.", { error: '"id" must be a non-empty string' }, true);
      }
      const row = await getArtifactById(env, idArg);
      if (!row || !await canReadResource(env, userId, row)) {
        return toolResult(`Artifact ${idArg} was not found.`, { id: idArg, found: false }, true);
      }
      if (Object.hasOwn(args, 'recipient_email')) {
        try {
          const data = await createArtifactInvitation(env, row, userId, args.recipient_email, 'en');
          return toolResult('Emailed a one-hour artifact link. Expired links can be re-emailed to the original recipient for seven days from this invitation.', data);
        } catch (error) {
          if (error instanceof ArtifactInvitationError) return toolResult(invitationCatalogs.en[error.code], { error: invitationCatalogs.en[error.code] }, true);
          throw error;
        }
      }
      if (row.team_id && row.sharing !== "shared") return toolResult("Publish to team before sharing this private artifact link.", { id: idArg, sharing: "private" }, true);
      const link = await artifactLink(env, idArg);
      if (row.team_id || editionWorkspaceSignInOnly(env)) {
        return toolResult(`Shared workspace artifact: ${link}`, {
          url: link, expires_at: null, requires_login: true,
        });
      }
      if (row.visibility === "public") {
        return toolResult(`Artifact is public: ${link}`, {
          url: link,
          expires_at: null,
        });
      }
      const expiresAt = Date.now() + 60 * 60 * 1000;
      const token = await signArtifactToken(idArg, expiresAt, env.DOC_SHARE_SECRET ?? env.API_KEY);
      return toolResult(`Generated a one-hour share link for "${row.title}".`, {
        url: `${link}?token=${token}&expires=${expiresAt}`,
        expires_at: Math.floor(expiresAt / 1000),
      });
    }

    case "pidgin_publish_audio": {
      try {
        const audioUrl = optionalString(args, "audio_url");
        if (!audioUrl) {
          throw new AudioInputError("Send audio_url, a link to a finished audio file. This tool does not read documents aloud");
        }
        const audio = await storeAudioFromUrl(env, userId, audioUrl, optionalString(args, "title"));
        return toolResult(
          audio.status === "ready"
            ? `Published audio "${audio.title}": ${env.WORKER_URL}${audio.web_url}`
            : `Started audio "${audio.title}" (${audio.mode}, about ${audio.estimated_seconds}s of source). It is processing: ${env.WORKER_URL}${audio.web_url}`,
          {
            id: audio.id,
            status: audio.status,
            mode: audio.mode,
            estimated_seconds: audio.estimated_seconds,
            web_url: `${env.WORKER_URL}${audio.web_url}`,
            stream_url: `${env.WORKER_URL}${audio.stream_url}`,
          }
        );
      } catch (err) {
        if (err instanceof AudioInputError || err instanceof UsageRefused) {
          return toolResult(err.message, { error: err.message }, true);
        }
        throw err;
      }
    }

    case "pidgin_list_audio": {
      try {
        const limit = Math.min(Math.max(Math.floor(optionalNumber(args, "limit") ?? 25), 1), 50);
        const page = await listAudioItems(env, userId, { limit, cursor: optionalString(args, "cursor") });
        return toolResult(`Returned ${page.items.length} audio item(s).`, {
          items: page.items.map((item) => ({ ...item, web_url: `${env.WORKER_URL}${item.web_url}` })),
          next_cursor: page.next_cursor,
        });
      } catch (err) {
        if (err instanceof AudioCursorError) return toolResult(err.message, { error: err.message }, true);
        throw err;
      }
    }

    case "pidgin_delete_artifact": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid artifact id.", { error: '"id" must be a non-empty string' }, true);
      }
      const deleted = await deleteArtifact(env, idArg, userId);
      if (!deleted) {
        return toolResult(`Artifact ${idArg} was not found.`, { id: idArg, found: false }, true);
      }
      return toolResult(`Deleted artifact ${idArg}.`, { id: idArg, deleted: true });
    }

    case "pidgin_list_messages": {
      const typeFilter = optionalString(args, "type");
      const projectFilter = optionalString(args, "project");
      const sourceFilter = optionalString(args, "source");
      const sessionIdFilter = optionalString(args, "session_id");
      const priorityFilter = optionalString(args, "priority");
      const modelFilter = optionalString(args, "model");
      const repliedFilter = optionalBoolean(args, "replied");
      const sinceFilter = optionalString(args, "since");
      const beforeFilter = optionalString(args, "before");
      const unreadOnly = optionalBoolean(args, "unread_only") ?? false;
      const sortOrder = optionalString(args, "sort") || "newest";
      const limit = Math.max(1, Math.min(optionalNumber(args, "limit") ?? 10, 25));
      const qFilter = optionalString(args, "q");

      const personalRead = "CASE WHEN messages.team_id IS NULL THEN messages.read ELSE COALESCE((SELECT state.read FROM message_user_state state WHERE state.message_id = messages.id AND state.user_id = ?), 0) END";
      let query = `SELECT id, type, title, body, priority, ${personalRead} AS read, reply, replied_at, created_at, source_url, team_id, project_id FROM messages WHERE type != 'document' AND ${messageReadSql("messages")}`;
      const binds: (string | number)[] = [userId, userId, userId];
      const scope = optionalString(args, "scope") || "all";
      if (scope === "personal") query += " AND messages.team_id IS NULL";
      if (scope === "shared") query += " AND messages.team_id IS NOT NULL";
      for (const field of ["team_id", "project_id"] as const) {
        const value = optionalString(args, field);
        if (value) { query += ` AND messages.${field} = ?`; binds.push(value); }
      }
      if (qFilter) { query += " AND (title LIKE ? OR body LIKE ?)"; const pat = `%${qFilter}%`; binds.push(pat, pat); }
      if (typeFilter) { query += " AND type = ?"; binds.push(typeFilter); }
      if (priorityFilter) { query += " AND priority = ?"; binds.push(priorityFilter); }
      if (modelFilter) { query += " AND instance_model = ?"; binds.push(modelFilter); }
      if (projectFilter) { query += " AND instance_project = ?"; binds.push(projectFilter); }
      if (sourceFilter) { query += " AND instance_source = ?"; binds.push(sourceFilter); }
      if (sessionIdFilter) { query += " AND instance_session_id = ?"; binds.push(sessionIdFilter); }
      if (repliedFilter === true) { query += " AND reply IS NOT NULL"; }
      else if (repliedFilter === false) { query += " AND reply IS NULL"; }
      if (sinceFilter) { query += " AND created_at > ?"; binds.push(sinceFilter); }
      if (beforeFilter) { query += " AND created_at < ?"; binds.push(beforeFilter); }
      if (unreadOnly) { query += ` AND ${personalRead} = 0`; binds.push(userId); }
      query += ` ORDER BY created_at ${sortOrder === "oldest" ? "ASC" : "DESC"} LIMIT ?`;
      binds.push(limit + 1);

      const result = await env.DB.prepare(query).bind(...binds).all<{
        id: string; type: string; title: string; body: string | null; team_id: string | null; project_id: string | null;
        priority: string; read: number; reply: string | null;
        replied_at: string | null; created_at: string; source_url: string | null;
      }>();

      const hasMore = result.results.length > limit;
      const rows = hasMore ? result.results.slice(0, limit) : result.results;
      const items = rows.map((row) => ({
        id: row.id,
        team_id: row.team_id,
        project_id: row.project_id,
        type: row.type,
        title: row.title,
        body: row.body ? row.body.slice(0, 200) : null,
        priority: row.priority,
        read: Boolean(row.read),
        reply: row.reply,
        replied_at: row.replied_at,
        created_at: row.created_at,
        source_url: row.source_url,
      }));

      return toolResult(
        `Found ${items.length} message(s)${hasMore ? " (more available)" : ""}.`,
        { messages: items, count: items.length, has_more: hasMore }
      );
    }

    case "pidgin_get_reply": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }

      const row = await env.DB.prepare(
        `SELECT id, type, title, reply, replied_at, replied_via FROM messages WHERE id = ? AND ${messageReadSql("messages")}`
      )
        .bind(idArg, userId, userId)
        .first<{ id: string; type: string; title: string; reply: string | null; replied_at: string | null; replied_via: string | null }>();

      if (!row) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, found: false }, true);
      }

      const a2ui = row.reply !== null ? await loadA2uiResponse(env, row.id) : null;
      // Many MCP clients read only this text, so it names the credential the
      // way replied_via does instead of implying the person replied.
      return toolResult(
        row.reply
          ? `${replySender(row.replied_via)}: "${row.reply}"${a2ui ? `\nA2UI action: ${JSON.stringify(a2ui.a2ui_action)}` : ""}`
          : `No reply yet for "${row.title}".`,
        {
          id: row.id,
          title: row.title,
          type: row.type,
          replied: row.reply !== null,
          reply: row.reply,
          replied_at: row.replied_at,
          replied_via: row.replied_via ?? null,
          ...(a2ui ?? {}),
        }
      );
    }

    case "pidgin_count": {
      const [totalRow, unreadRow, questionsRow, urgentRow] = await Promise.all([
        env.DB.prepare(`SELECT COUNT(*) as count FROM messages WHERE user_id = ? AND ${messageReadSql("messages")}`).bind(userId, userId, userId).first<{ count: number }>(),
        env.DB.prepare(`SELECT COUNT(*) as count FROM messages WHERE read = 0 AND user_id = ? AND ${messageReadSql("messages")}`).bind(userId, userId, userId).first<{ count: number }>(),
        env.DB.prepare(`SELECT COUNT(*) as count FROM messages WHERE type = 'question' AND reply IS NULL AND user_id = ? AND ${messageReadSql("messages")}`).bind(userId, userId, userId).first<{ count: number }>(),
        env.DB.prepare(`SELECT COUNT(*) as count FROM messages WHERE priority = 'urgent' AND read = 0 AND user_id = ? AND ${messageReadSql("messages")}`).bind(userId, userId, userId).first<{ count: number }>(),
      ]);
      const counts = {
        total: totalRow?.count ?? 0,
        unread: unreadRow?.count ?? 0,
        urgent_unread: urgentRow?.count ?? 0,
        unanswered_questions: questionsRow?.count ?? 0,
      };
      const urgentNote = counts.urgent_unread > 0 ? `, ${counts.urgent_unread} urgent` : "";
      return toolResult(
        `${counts.total} messages (${counts.unread} unread${urgentNote}, ${counts.unanswered_questions} unanswered questions).`,
        counts
      );
    }

    case "pidgin_delete_message": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }
      const deleted = await deleteMessageForUser(env, userId, idArg);
      if (!deleted) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, deleted: false }, true);
      }
      return toolResult(`Deleted message ${idArg}.`, { id: idArg, deleted: true });
    }

    case "pidgin_mark_all_read": {
      const result = await env.DB.prepare(
        "UPDATE messages SET read = 1, read_at = datetime('now') WHERE read = 0 AND user_id = ? AND team_id IS NULL"
      ).bind(userId).run();
      const marked = result.meta.changes ?? 0;
      return toolResult(
        `Marked ${marked} message(s) as read.`,
        { marked_read: marked }
      );
    }

    case "pidgin_mark_read": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }
      const markRead = optionalBoolean(args, "read") ?? true;
      const shared = await loadTeamMessageForState(env, userId, idArg);
      if (shared === false) return toolResult(`Message ${idArg} not found.`, { id: idArg, found: false }, true);
      if (shared) {
        await setTeamMessageState(env, userId, idArg, { read: markRead });
        return toolResult(`Message ${idArg} marked ${markRead ? "read" : "unread"}.`, { id: idArg, read: markRead, personal_state: true });
      }
      const exists = await env.DB.prepare("SELECT id FROM messages WHERE id = ? AND user_id = ?").bind(idArg, userId).first<{ id: string }>();
      if (!exists) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, found: false }, true);
      }
      if (markRead) {
        await env.DB.prepare("UPDATE messages SET read = 1, read_at = datetime('now') WHERE id = ? AND user_id = ?").bind(idArg, userId).run();
      } else {
        await env.DB.prepare("UPDATE messages SET read = 0, read_at = NULL WHERE id = ? AND user_id = ?").bind(idArg, userId).run();
      }
      return toolResult(
        `Message ${idArg} marked ${markRead ? "read" : "unread"}.`,
        { id: idArg, read: markRead }
      );
    }

    case "pidgin_get_message": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }

      let row = await env.DB.prepare(
        `SELECT id, type, title, body, priority, read, reply, replied_at, created_at, source_url,
                instance_model, instance_session_id, instance_project, instance_source, user_id, team_id, project_id
         FROM messages WHERE id = ? AND ${messageReadSql("messages")}`
      )
        .bind(idArg, userId, userId)
        .first<{
          user_id: string; team_id: string | null; project_id: string | null;
          id: string; type: string; title: string; body: string | null;
          priority: string; read: number; reply: string | null; replied_at: string | null;
          created_at: string; source_url: string | null;
          instance_model: string; instance_session_id: string;
          instance_project: string; instance_source: string;
        }>();

      if (!row) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, found: false }, true);
      }

      row = await applyTeamMessageState(env, userId, row) as typeof row;

      return toolResult(
        `Loaded ${row.type} "${row.title}"${row.reply ? ` — replied: "${row.reply}"` : ""}.`,
        {
          found: true,
          message: {
            id: row.id,
            team_id: row.team_id,
            project_id: row.project_id,
            type: row.type,
            title: row.title,
            body: row.body,
            priority: row.priority,
            read: Boolean(row.read),
            reply: row.reply,
            replied_at: row.replied_at,
            created_at: row.created_at,
            source_url: row.source_url,
            instance: {
              model: row.instance_model,
              session_id: row.instance_session_id,
              project: row.instance_project,
              source: row.instance_source,
            },
          },
        }
      );
    }

    case "pidgin_get_message_context": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }

      let [message, instance] = await Promise.all([
        env.DB.prepare(
          `SELECT id, type, title, body, priority, read, reply, replied_at, created_at, source_url, instance_session_id, user_id, team_id FROM messages WHERE id = ? AND ${messageReadSql("messages")}`
        ).bind(idArg, userId, userId).first<{
          user_id: string; team_id: string | null;
          id: string; type: string; title: string; body: string | null; priority: string;
          read: number; reply: string | null; replied_at: string | null; created_at: string;
          source_url: string | null; instance_session_id: string;
        }>(),
        // Scope BOTH the instance read and the inner subquery to the caller, so
        // sender context can't be derived for another tenant's message id.
        env.DB.prepare(
          `SELECT instance_id, model, project, working_on, source, last_heartbeat
           FROM instances WHERE instance_id = (SELECT instance_session_id FROM messages WHERE id = ? AND user_id = ?) AND user_id = ?`
        ).bind(idArg, userId, userId).first<{
          instance_id: string; model: string; project: string; working_on: string | null;
          source: string; last_heartbeat: string;
        }>(),
      ]);

      if (!message) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, found: false }, true);
      }

      message = await applyTeamMessageState(env, userId, message) as typeof message;
      const heartbeatAge = instance ? Date.now() - new Date(instance.last_heartbeat).getTime() : null;
      return toolResult(
        `Loaded "${message.title}" from ${instance?.project ?? "unknown"} (${instance ? (heartbeatAge! < 5 * 60 * 1000 ? "live" : "stale") : "instance not found"}).`,
        {
          found: true,
          message: { id: message.id, type: message.type, title: message.title, body: message.body, priority: message.priority, read: Boolean(message.read), reply: message.reply, created_at: message.created_at, source_url: message.source_url },
          instance: instance ? { ...instance, status: heartbeatAge! < 5 * 60 * 1000 ? "live" : "stale" } : null,
        }
      );
    }

    case "pidgin_get_stats": {
      const [dailyRows, projectRows, modelRows] = await Promise.all([
        env.DB.prepare(
          `SELECT date(created_at) as day, COUNT(*) as count FROM messages
           WHERE created_at >= date('now', '-7 days') AND user_id = ? AND ${messageReadSql("messages")}
           GROUP BY day ORDER BY day DESC`
        ).bind(userId, userId, userId).all<{ day: string; count: number }>(),
        env.DB.prepare(
          `SELECT instance_project as project, COUNT(*) as count FROM messages
           WHERE user_id = ? AND ${messageReadSql("messages")}
           GROUP BY instance_project ORDER BY count DESC LIMIT 10`
        ).bind(userId, userId, userId).all<{ project: string; count: number }>(),
        env.DB.prepare(
          `SELECT instance_model as model, COUNT(*) as count FROM messages
           WHERE user_id = ? AND ${messageReadSql("messages")}
           GROUP BY instance_model ORDER BY count DESC LIMIT 10`
        ).bind(userId, userId, userId).all<{ model: string; count: number }>(),
      ]);
      const stats = {
        messages_per_day: dailyRows.results,
        top_projects: projectRows.results,
        top_models: modelRows.results,
      };
      const total7d = dailyRows.results.reduce((sum, r) => sum + r.count, 0);
      return toolResult(
        `${total7d} messages over the past 7 days. Top project: ${projectRows.results[0]?.project ?? "none"}.`,
        stats
      );
    }

    case "pidgin_update_priority": {
      const idArg = requireString(args, "id");
      if (idArg === null) {
        return toolResult("Invalid id.", { error: "\"id\" must be a non-empty string" }, true);
      }
      const priority = optionalString(args, "priority");
      if (priority !== "normal" && priority !== "urgent") {
        return toolResult("Invalid priority.", { error: "priority must be 'normal' or 'urgent'" }, true);
      }
      if (!await updateMessagePriority(env, userId, idArg, priority)) {
        return toolResult(`Message ${idArg} not found.`, { id: idArg, updated: false }, true);
      }
      return toolResult(
        `Message ${idArg} priority set to ${priority}.`,
        { id: idArg, priority, updated: true }
      );
    }

    case "pidgin_get_instance": {
      const instanceId = requireString(args, "instance_id");
      if (instanceId === null) {
        return toolResult("Invalid instance_id.", { error: "\"instance_id\" must be a non-empty string" }, true);
      }

      const row = await env.DB.prepare(
        "SELECT instance_id, model, project, working_on, source, registered_at, last_heartbeat FROM instances WHERE instance_id = ? AND user_id = ?"
      ).bind(instanceId, userId).first<{
        instance_id: string; model: string; project: string; working_on: string | null;
        source: string; registered_at: string; last_heartbeat: string;
      }>();

      if (!row) {
        return toolResult(`Instance ${instanceId} not found.`, { instance_id: instanceId, found: false }, true);
      }

      const heartbeatAge = Date.now() - new Date(row.last_heartbeat).getTime();
      const instance = { ...row, status: heartbeatAge < 5 * 60 * 1000 ? "live" : "stale" };
      return toolResult(
        `Instance ${instanceId} is ${instance.status} — ${instance.working_on ?? "idle"}.`,
        { found: true, instance }
      );
    }

    case "pidgin_list_instances": {
      const statusFilter = optionalString(args, "status") || "all";
      const rows = await env.DB.prepare(
        "SELECT instance_id, model, project, working_on, source, registered_at, last_heartbeat FROM instances WHERE user_id = ? ORDER BY last_heartbeat DESC"
      ).bind(userId).all<{
        instance_id: string; model: string; project: string; working_on: string | null;
        source: string; registered_at: string; last_heartbeat: string;
      }>();

      const now = Date.now();
      const instances = rows.results.map((row) => {
        const age = now - new Date(row.last_heartbeat).getTime();
        return { ...row, status: age < 5 * 60 * 1000 ? "live" : "stale" };
      }).filter((inst) => statusFilter === "all" || inst.status === statusFilter);

      const liveCount = instances.filter((i) => i.status === "live").length;
      return toolResult(
        `${instances.length} instance(s) (${liveCount} live).`,
        { instances, count: instances.length, live: liveCount }
      );
    }

    case "pidgin_heartbeat": {
      const instanceId = requireString(args, "instance_id");
      if (instanceId === null) {
        return toolResult("Invalid instance_id.", { error: "\"instance_id\" must be a non-empty string" }, true);
      }
      const workingOn = args["working_on"] !== undefined ? (typeof args["working_on"] === "string" ? args["working_on"] : null) : undefined;
      const result = await env.DB.prepare(
        `UPDATE instances SET last_heartbeat = datetime('now')${workingOn !== undefined ? ", working_on = ?" : ""} WHERE instance_id = ? AND user_id = ?`
      ).bind(...(workingOn !== undefined ? [workingOn || null, instanceId, userId] : [instanceId, userId])).run();
      if (result.meta.changes === 0) {
        return toolResult(`Instance ${instanceId} not found.`, { instance_id: instanceId, found: false }, true);
      }
      return toolResult(
        `Heartbeat recorded for ${instanceId}.`,
        { instance_id: instanceId, working_on: workingOn ?? undefined }
      );
    }

    case "pidgin_deregister": {
      const instanceId = requireString(args, "instance_id");
      if (instanceId === null) {
        return toolResult("Invalid instance_id.", { error: "\"instance_id\" must be a non-empty string" }, true);
      }
      await env.DB.prepare("DELETE FROM instances WHERE instance_id = ? AND user_id = ?").bind(instanceId, userId).run();
      await env.DB.prepare(
        `INSERT INTO audit_log (action, instance_id, details, user_id) VALUES (?, ?, ?, ?)`
      ).bind("deregister", instanceId, "Session ended via MCP", userId).run();
      return toolResult(
        `Instance ${instanceId} deregistered.`,
        { instance_id: instanceId, removed: true }
      );
    }

    case "pidgin_send_message": {
      const title = requireString(args, "title");
      if (title === null) {
        return toolResult("Invalid title.", { error: "\"title\" must be a non-empty string" }, true);
      }
      const body = optionalString(args, "body") || null;
      const msgType = (optionalString(args, "type") || "message") as "message" | "question" | "status";
      const priority = (optionalString(args, "priority") || "normal") as "normal" | "urgent";
      const project = optionalString(args, "project") || "pidgin";
      const docKind = optionalString(args, "doc_kind");
      const sourceUrl = optionalString(args, "source_url") || null;
      const instanceId = optionalString(args, "instance_id");
      const workingOn = optionalString(args, "working_on");
      if (args.final !== undefined && typeof args.final !== "boolean") return toolResult("Invalid final value.", { error: "final must be a boolean" }, true);
      const final = args.final === true;

      if (instanceId && workingOn !== undefined) {
        // Scope the working_on update to the caller so one tenant can't write
        // into another tenant's registered instance.
        await env.DB.prepare(
          `UPDATE instances SET last_heartbeat = datetime('now'), working_on = ? WHERE instance_id = ? AND user_id = ?`
        ).bind(workingOn ?? null, instanceId, userId).run();
      }

      let created: CreateMessageResult & { folded?: boolean };
      try {
        const messageInput: CreateMessageInput = {
            type: msgType,
            title,
            body,
            priority,
            sourceUrl,
          instance: {
            // The label people see beside the message.
            model: optionalString(args, "agent_name")?.trim() || "codex-pidgin-mcp",
            session_id: instanceId || `mcp-${crypto.randomUUID()}`,
            project,
            source: "mcp",
          },
          teamId: optionalString(args, "team_id"),
          projectId: optionalString(args, "project_id"),
          docKind: docKind || "doc",
          userId,
          blocks: args.blocks as MessageBlockInput[] | undefined,
        };
        // Only a caller-supplied instance_id is a stable session; the generated mcp-<uuid> never folds.
        created = instanceId && msgType === "status" && args.blocks === undefined
          ? await createOrFoldStatus(env, messageInput, {
              userId, teamId: optionalString(args, "team_id") ?? null, projectId: optionalString(args, "project_id") ?? null,
              sessionId: instanceId, instanceProject: project, title, body, final,
            }, ctx)
          : await createMessage(env, messageInput, ctx);
      } catch (err) {
        if (err instanceof MessageBlockInputError) {
          return toolResult("Invalid composed message.", { error: err.message }, true);
        }
        throw err;
      }

      if (created.folded) {
        return toolResult(`Updated status "${title}".`, {
          message: { id: created.id, type: msgType, title, priority, project, folded: true },
        });
      }

      return toolResult(
        `Sent ${msgType} "${title}" (${priority}).`,
        {
          message: {
            id: created.id,
            type: msgType,
            title,
            priority,
            project,
            body: created.body,
            visual_count: created.blocks.filter((block) => block.type !== "markdown").length,
          },
        }
      );
    }

    case "pidgin_list_design_systems": {
      const systems = await listDesignSystems(env, userId);
      return toolResult(`Returned ${systems.length} design system(s).`, { design_systems: systems });
    }

    case "pidgin_get_design_system": {
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid name.", { error: '"name" must be a non-empty string' }, true);
      }
      const system = await getDesignSystem(env, userId, name);
      if (!system) {
        return toolResult(`Design system "${name}" was not found.`, { name, found: false }, true);
      }
      return toolResult(`Loaded design system "${name}".`, {
        found: true,
        design_system: {
          name: system.name,
          display_name: system.displayName,
          description: system.description,
          voice: system.voice,
          source: system.source,
          tokens: system.tokens,
          css: system.css,
        },
      });
    }

    case "pidgin_design_check": {
      const subject = requireString(args, "subject");
      if (subject === null) {
        return toolResult("Invalid subject.", { error: '"subject" must be a non-empty string' }, true);
      }
      const designSystem = optionalString(args, "design_system") ?? "";
      try {
        const report = await runDesignCheck(env, userId, { designSystem, subject }, { extraBlockedHosts: ownHostList(requestUrl) }, ctx);
        return toolResult(reportText(report), { report });
      } catch (error) {
        if (error instanceof DesignCheckError) return toolResult(error.message, { error: error.code }, true);
        throw error;
      }
    }

    case "pidgin_put_design_system": {
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid name.", { error: '"name" must be a non-empty string' }, true);
      }
      const tokens = args.tokens;
      const css = optionalString(args, "css");
      const errors = validateDesignSystem({ tokens, css });
      if (errors.length) {
        return toolResult("Design system failed validation.", { errors }, true);
      }
      try {
        const summary = await putDesignSystem(env, userId, {
          name,
          displayName: optionalString(args, "display_name"),
          description: optionalString(args, "description"),
          tokens: tokens as Record<string, unknown>,
          css,
        });
        return toolResult(`Saved design system "${name}".`, { design_system: summary });
      } catch (err) {
        const message = err instanceof Error ? err.message : "save failed";
        return toolResult(`Failed to save design system "${name}".`, { error: message }, true);
      }
    }

    case "pidgin_delete_design_system": {
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid name.", { error: '"name" must be a non-empty string' }, true);
      }
      if (isReservedDesignSystemName(name)) {
        return toolResult(`"${name}" is built-in and cannot be deleted.`, { name, error: "builtin" }, true);
      }
      const deleted = await deleteDesignSystem(env, userId, name);
      if (!deleted) {
        return toolResult(`Design system "${name}" was not found.`, { name, found: false }, true);
      }
      return toolResult(`Deleted design system "${name}".`, { name, deleted: true });
    }

    case "pidgin_import_design_system": {
      const name = requireString(args, "name");
      if (name === null) {
        return toolResult("Invalid name.", { error: '"name" must be a non-empty string' }, true);
      }
      const material = requireString(args, "material");
      if (material === null) {
        return toolResult("Invalid material.", { error: '"material" must be a non-empty string' }, true);
      }
      if (!isValidDesignSystemName(name) || isReservedDesignSystemName(name)) {
        return toolResult(
          `"${name}" is not a usable design system name.`,
          { error: "name must be kebab-case and not a built-in/reserved name" },
          true
        );
      }
      if (!env.ANTHROPIC_API_KEY) {
        return toolResult(
          "Design-system import is unavailable.",
          { error: "ANTHROPIC_API_KEY is not configured on the server" },
          true
        );
      }
      await env.ENHANCE_QUEUE.send({ kind: "import", name, material, userId });
      return toolResult(`Import of design system "${name}" queued.`, { name, status: "queued" });
    }

    case "pidgin_chat_start": {
      const title = requireString(args, "title");
      if (title === null) {
        return toolResult("Invalid title.", { error: '"title" must be a non-empty string' }, true);
      }
      const body = requireString(args, "body");
      if (body === null) {
        return toolResult("Invalid body.", { error: '"body" must be a non-empty string' }, true);
      }
      const project = optionalString(args, "project") || "claudia-pidgin";

      if (!(await checkRateLimit(env, `chat-start:${userId}`, 10, 300))) {
        return toolResult(
          "Rate limited.",
          { error: "too many new conversations — wait a few minutes" },
          true
        );
      }

      const conversation = await createConversation(env, {
        userId,
        title,
        instanceSessionId: "mcp",
        instanceProject: project,
      });
      const { message } = await insertChatMessage(env, {
        conversationId: conversation.id,
        sender: "agent",
        channel: null,
        body,
      });
      await env.DB.prepare(
        `INSERT INTO audit_log (action, instance_id, details, user_id) VALUES (?, ?, ?, ?)`
      )
        .bind("chat_start", "mcp", `opened conversation "${title}" (${project})`, userId)
        .run();
      if (message) {
        await deferFanOut(fanOutChatMessage(env, conversation, message));
      }

      return toolResult(
        chatOpenedText(title, conversation.id),
        { conversation: { id: conversation.id, title, status: conversation.status } }
      );
    }

    case "pidgin_chat_send": {
      const conversationId = requireString(args, "conversation_id");
      if (conversationId === null) {
        return toolResult(
          "Invalid conversation_id.",
          { error: '"conversation_id" must be a non-empty string' },
          true
        );
      }
      const body = requireString(args, "body");
      if (body === null) {
        return toolResult("Invalid body.", { error: '"body" must be a non-empty string' }, true);
      }

      const conversation = await getConversation(env, conversationId, userId);
      if (!conversation) {
        return toolResult(
          `Conversation ${conversationId} not found.`,
          { id: conversationId, found: false },
          true
        );
      }
      if (conversation.status !== "open") {
        return toolResult(
          `Conversation "${conversation.title}" is closed.`,
          { id: conversation.id, status: conversation.status },
          true
        );
      }
      // Per-conversation outbound cap so a runaway agent can't flood the phone.
      if (!(await checkRateLimit(env, `chat-send:${conversation.id}`, 30, 300))) {
        return toolResult(
          "Rate limited.",
          { error: "too many messages in this conversation — wait a few minutes" },
          true
        );
      }

      const { message } = await insertChatMessage(env, {
        conversationId: conversation.id,
        sender: "agent",
        channel: null,
        body,
      });
      await touchConversation(env, conversation.id);
      if (message) {
        await deferFanOut(fanOutChatMessage(env, conversation, message));
      }

      return toolResult(`Sent message in "${conversation.title}".`, {
        conversation_id: conversation.id,
        message: message ? { id: message.id, seq: message.seq } : null,
      });
    }

    case "pidgin_chat_poll": {
      const conversationId = requireString(args, "conversation_id");
      if (conversationId === null) {
        return toolResult(
          "Invalid conversation_id.",
          { error: '"conversation_id" must be a non-empty string' },
          true
        );
      }
      const after = optionalNumber(args, "after") ?? 0;

      const conversation = await getConversation(env, conversationId, userId);
      if (!conversation) {
        return toolResult(
          `Conversation ${conversationId} not found.`,
          { id: conversationId, found: false },
          true
        );
      }
      // Liveness stamp so the UI can show "agent is listening".
      await stampConversationPoll(env, conversation.id);

      const messages = await listMessagesAfter(env, conversation.id, after, {
        senders: ["user", "system"],
      });
      const cursor = messages.length > 0 ? messages[messages.length - 1].seq : after;

      return toolResult(
        messages.length > 0
          ? `${messages.length} new message(s) in "${conversation.title}".`
          : `No new messages in "${conversation.title}".`,
        {
          conversation_id: conversation.id,
          status: conversation.status,
          cursor,
          // Provenance metadata travels with every message so consumers can
          // attribute replies (and future multi-sender data needs no reshape).
          messages: messages.map((m) => ({
            seq: m.seq,
            sender: m.sender,
            channel: m.channel,
            body: m.body,
            created_at: m.created_at,
          })),
        }
      );
    }

    case "pidgin_chat_close": {
      const conversationId = requireString(args, "conversation_id");
      if (conversationId === null) {
        return toolResult(
          "Invalid conversation_id.",
          { error: '"conversation_id" must be a non-empty string' },
          true
        );
      }
      const summary = optionalString(args, "summary");

      const conversation = await getConversation(env, conversationId, userId);
      if (!conversation) {
        return toolResult(
          `Conversation ${conversationId} not found.`,
          { id: conversationId, found: false },
          true
        );
      }
      const closed = await closeConversation(env, conversation.id, userId);
      if (closed && summary) {
        const { message } = await insertChatMessage(env, {
          conversationId: conversation.id,
          sender: "system",
          channel: null,
          body: summary,
        });
        if (message) {
          await deferFanOut(fanOutChatMessage(env, conversation, message, { push: false }));
        }
      }
      if (closed) {
        await env.DB.prepare(
          `INSERT INTO audit_log (action, instance_id, details, user_id) VALUES (?, ?, ?, ?)`
        )
          .bind("chat_close", "mcp", `closed conversation "${conversation.title}"`, userId)
          .run();
      }

      return toolResult(`Closed "${conversation.title}".`, {
        conversation_id: conversation.id,
        status: "closed",
      });
    }

    case "pidgin_chat_list": {
      const statusArg = optionalString(args, "status") || "open";
      const status = statusArg === "open" || statusArg === "closed" ? statusArg : undefined;
      const conversations = await listConversations(env, userId, { status });
      return toolResult(
        `${conversations.length} conversation(s).`,
        {
          conversations: conversations.map((c) => ({
            id: c.id,
            title: c.title,
            status: c.status,
            project: c.instance_project,
            created_at: c.created_at,
            last_activity_at: c.last_activity_at,
          })),
        }
      );
    }

    default:
      throw new Error(`No handler for tool ${name}`);
  }
}

type Caller =
  | { kind: "agent"; agent: NonNullable<Awaited<ReturnType<typeof resolveAgentCredential>>>; userId?: string }
  | { kind: "person"; agent?: undefined; userId: string };

/** Every tool this deployment has, for any caller. */
function deploymentTools(env: Env, caller: Caller): McpTool[] {
  const tools: McpTool[] = [
    ...agentBoardTools(), ...TOOLS, ...ASSIGNMENT_TOOLS, ...eventToolsFor("user"),
    ...(editionLibraryEnabled(env) ? LIBRARY_TOOLS : []),
    ...editionWorkspaceTools(env, caller.kind),
  ];
  // The public site does not serve the help API or the security digest.
  return tools.filter((tool) => !(PUBLIC_SITE_HIDDEN.has(tool.name) && editionPublicSite(env))).map((tool) => withAgentName(tool, env));
}

/** Tools that read or change one person's own content. */
const PERSONAL_TOOLS: ReadonlySet<string> = new Set([...TOOLS, ...LIBRARY_TOOLS].map((tool) => tool.name));

const PUBLIC_SITE_HIDDEN = new Set([HELP_TOOL_NAME, "pidgin_security_digest"]);

/** The tools this caller may use. An Agent key has no personal content; a person cannot act as an agent. */
function listedTools(env: Env, caller: Caller): McpTool[] {
  const agentEvents = new Set(eventToolsFor("agent").map((tool) => tool.name));
  return deploymentTools(env, caller).filter(({ name }) => {
    if (caller.kind === "person") return !AGENT_ONLY_BOARD_TOOLS.has(name);
    if (isEventTool(name)) return agentEvents.has(name);
    return caller.userId !== undefined || !PERSONAL_TOOLS.has(name);
  });
}

/** A tool definition as clients see it: the edition's names, a title, hints, and its MCP App page when it has one. */
function toolListing(tool: McpTool): Record<string, unknown> {
  return {
    ...tool,
    name: clientToolName(tool.name),
    title: toolTitle(tool),
    description: clientToolText(tool.description),
    inputSchema: clientToolSchema(describedSchema(tool.name, tool.inputSchema)),
    annotations: listedAnnotations(tool),
    ...toolAppMeta(tool),
  };
}

/** The MCP `serverInfo`: the wire name, the product name to display, and the product icon when the edition has one. */
export function mcpServerInfo(env: Pick<Env, "BASE_PATH" | "WORKER_URL">): Record<string, unknown> {
  const identity = editionProductIdentity();
  return {
    ...serverInfo(),
    title: identity.name,
    ...(identity.iconPath && env.WORKER_URL ? { icons: [{ src: appHref(env, identity.iconPath) }] } : {}),
  };
}

export async function handleMcp(
  request: Request,
  env: Env,
  ctx?: ExecutionContext
): Promise<Response> {
  const foreignOrigin = originRefusal(request, env.WORKER_URL);
  if (foreignOrigin) return foreignOrigin;

  const agentKey = request.headers.get("Authorization")?.startsWith("Agent ") ?? false;
  const agent = await resolveAgentCredential(request.headers, env);
  const person = agentKey ? null : await resolveApiKeyUser(request.headers, env)
    ?? await resolveOAuthUser(request.headers, env);
  if (!person && !agent) {
    return oauthUnauthorized(request, getBearerToken(request.headers) ? "invalid_token" : undefined, env);
  }
  // An OAuth connection can be bound to an agent; then it is the agent, and it also reaches the person's content.
  const caller: Caller = agent ? { kind: "agent", agent, userId: person?.userId } : { kind: "person", userId: person!.userId };

  // Without sessions or a server stream there is nothing to GET or DELETE.
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }

  const rpc = await readMcpRequest(request);
  if (rpc instanceof Response) return rpc;
  if (rpc.id === undefined) return new Response(null, { status: 202 });

  switch (rpc.method) {
    case "server/discover":
      if (!rpc.modern) break;
      return rpcResult(rpc, { supportedVersions: SUPPORTED_PROTOCOL_VERSIONS, ...serverDescription(caller) }, true);

    case "initialize":
      if (rpc.modern) break;
      return rpcResult(rpc, {
        protocolVersion: negotiateLegacyVersion(rpc.params.protocolVersion), serverInfo: mcpServerInfo(env), ...serverDescription(caller),
      });

    case "ping":
      if (rpc.modern) break;
      return rpcResult(rpc, {});

    case "tools/list":
      return rpcResult(rpc, { tools: listedTools(env, caller).map(toolListing) }, true);

    case "tools/call":
      return callMcpTool(rpc, caller, request, env, ctx);

    // MCP Apps pages (ui://...) that some tools render in; see mcp-apps.ts.
    case "resources/list":
      return rpcResult(rpc, { resources: mcpAppResources(env).map(({ uri, name, title, description }) => ({
        uri, name, title: title ?? name, description, mimeType: MCP_APP_MIME_TYPE,
      })) }, true);

    case "resources/templates/list":
      return rpcResult(rpc, { resourceTemplates: [] }, true);

    case "resources/read": {
      const { uri } = rpc.params;
      if (typeof uri !== "string" || uri === "") return rpcError(rpc.id, RpcCode.InvalidParams, '"uri" must be a non-empty string');
      const resource = mcpAppResources(env).find((item) => item.uri === uri);
      if (!resource) {
        return rpcError(rpc.id, rpc.modern ? RpcCode.InvalidParams : RpcCode.LegacyResourceNotFound, "Resource not found", { data: { uri } });
      }
      return rpcResult(rpc, { contents: [{
        uri, mimeType: MCP_APP_MIME_TYPE, text: resource.html(env),
        // No outside origins: the page draws only what its tool returns and calls tools through the host.
        _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } } },
      }] }, true);
    }
  }
  return rpcError(rpc.id, RpcCode.MethodNotFound, `Method not found: ${rpc.method}`, { status: rpc.modern ? 404 : 200 });
}

/** What the server offers and what it is for; the same for both kinds of client. */
const serverDescription = (caller: Caller) => ({
  capabilities: {
    tools: { listChanged: false },
    resources: { listChanged: false },
    extensions: { [MCP_UI_EXTENSION]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
  },
  instructions: mcpInstructions(caller.kind === "agent", caller.userId !== undefined),
});

async function callMcpTool(rpc: McpRequest, caller: Caller, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const { name: requestedName, arguments: sentArguments = {} } = rpc.params;
  if (typeof requestedName !== "string" || requestedName === "") return rpcError(rpc.id, RpcCode.InvalidParams, '"name" must be a non-empty string');
  if (typeof sentArguments !== "object" || sentArguments === null || Array.isArray(sentArguments)) return rpcError(rpc.id, RpcCode.InvalidParams, '"arguments" must be an object');

  const name = sourceToolName(requestedName);
  const tool = deploymentTools(env, caller).find((item) => item.name === name);
  if (!tool) return rpcError(rpc.id, RpcCode.InvalidParams, `Unknown tool: ${requestedName}`);

  if (!caller.userId && PERSONAL_TOOLS.has(name)) {
    return rpcError(rpc.id, RpcCode.InvalidParams, "Agent credentials can only use project board and Teams inclusion tools");
  }

  const wait = toolCallWait(caller.agent ? `agent:${caller.agent.agentId}` : `user:${caller.userId}`);
  if (wait) return rpcResult(rpc, toolResult(`Too many tool calls. Try again in ${wait} seconds.`, { error: "rate_limited", retry_after: wait }, true));

  const denied = await editionMcpWriteRefusal(env, name);
  if (denied) {
    const error = await denied.json<{ error: string }>();
    const response = rpcResult(rpc, toolResult(error.error, error, true));
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  // Any tool may be told who is calling; only the tools that speak to others ask for it.
  const { agent_name: agentName, ...sent } = sentArguments as Record<string, unknown>;
  const speaks = Object.hasOwn(tool.inputSchema.properties ?? {}, "agent_name");
  const args = withoutNulls(tool.inputSchema, speaks && agentName !== undefined ? { ...sent, agent_name: agentName } : sent);
  const speaker = calledBy(args);
  const unnamed = asksForName(name, speaker);
  if (unnamed && agentNameRequired(env)) return rpcResult(rpc, toolResult(NAME_REFUSAL, { error: "who_are_you" }, true));
  const problems = schemaErrors(tool.inputSchema, args);
  if (problems.length) {
    return rpcResult(rpc, toolResult(`Invalid arguments for ${requestedName}: ${problems.join("; ")}.`, { error: "invalid_arguments", problems }, true));
  }
  try {
    const result = await runTool(name, args, caller, request, env, ctx);
    if (speaks && speaker && !result.isError) await recordAgentName(env, name, speaker, caller.agent?.userId ?? caller.userId!);
    return rpcResult(rpc, { ...(unnamed && !result.isError ? withNameReminder(result) : result), ...resultAppMeta(tool, requestedName, env) });
  } catch (error) {
    // The client gets a JSON-RPC answer and no internal detail; the log has the cause.
    console.error(`MCP tool ${name} failed`, error);
    return rpcResult(rpc, toolResult(`${requestedName} failed because of a server error. Try again later.`, { error: "internal_error" }, true));
  }
}

async function runTool(
  name: string, args: Record<string, unknown>, caller: Caller, request: Request, env: Env, ctx?: ExecutionContext,
): Promise<Record<string, unknown>> {
  const { agent, userId } = caller;
  if (ASSIGNMENT_TOOLS.some((tool) => tool.name === name)) {
    return await callAssignmentTool(name, args, env, agent ?? { userId: caller.userId!, agentId: null });
  }
  const libraryResult = await callLibraryTool({ env, request, name, args });
  if (libraryResult) return toolResult(libraryResult.text, libraryResult.data, libraryResult.isError);
  // Edition tools (Microsoft Teams inclusions, in one edition) are handled by the edition.
  const editionResult = await editionCallWorkspaceTool({ env, request, userId, name, args });
  if (editionResult) return toolResult(editionResult.text, editionResult.data, editionResult.isError);
  // Team events: an agent credential reads as the agent, anyone else as the person.
  if (isEventTool(name)) {
    return await callEventTool(name, args, env, agent ? { kind: "agent", agentId: agent.agentId } : { kind: "user", userId: caller.userId! });
  }
  if (agentBoardTools().some((tool) => tool.name === name)) {
    return await callAgentBoardTool(name, args, request, env, agent ? undefined : userId);
  }
  // callMcpTool refused these to a caller without a person.
  return await callTool(env, name, await resolveItemArgs(env, name, args, userId!), request.url, userId!, ctx);
}

function getBearerToken(headers: Headers): string | null {
  const auth = headers.get("Authorization");
  if (!auth) return null;
  const [scheme, token] = auth.split(" ");
  return scheme === "Bearer" && token ? token : null;
}
