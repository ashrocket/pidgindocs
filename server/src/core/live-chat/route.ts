// PidginCore: agent-key WebSocket admission. No write or credential in a URL.
import { liveChatBoardPrincipal } from "../agent-board";
import { sha256Hex } from "../auth-utils";
import type { Env } from "../types";
import { idPattern, LIVE_CHAT_PROTOCOL, parseAfter, validLogKey } from "./protocol";

const POST_QUANTUM_GROUP = "X25519MLKEM768";

/**
 * Cloudflare reports the group that the client negotiated with its edge. Only the hybrid
 * post-quantum group passes: classical, "UNK", "NONE" and missing values are all refused.
 * The field is newer than the installed workers-types, hence the cast.
 */
function isPostQuantum(request: Request): boolean {
  const cf = request.cf as { tlsClientKeyExchangeGroup?: unknown } | undefined;
  return cf?.tlsClientKeyExchangeGroup === POST_QUANTUM_GROUP;
}

export async function handleAgentLiveChat(request: Request, env: Env, projectId: string): Promise<Response> {
  const refuse = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: { "Cache-Control": "private, no-store" } });
  if (request.method !== "GET") return refuse(405, "method_not_allowed");
  if (!idPattern.test(projectId)) return refuse(404, "not_found");
  const url = new URL(request.url);
  const localDev = url.protocol === "http:" && env.ENVIRONMENT === "development"
    && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !localDev) return refuse(403, "https_required");
  if (!localDev && !isPostQuantum(request)) return refuse(403, "post_quantum_required");
  if ([...url.searchParams.keys()].some(k => k !== "after") || url.searchParams.getAll("after").length > 1) {
    return refuse(400, "invalid_query");
  }
  const after = parseAfter(url.searchParams.get("after") ?? "0");
  if (after === null) return refuse(400, "invalid_cursor");
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return refuse(426, "websocket_required");
  if (request.headers.get("Sec-WebSocket-Protocol") !== LIVE_CHAT_PROTOCOL) return refuse(400, "unsupported_protocol");
  // Browser cookies, interactive OAuth sessions and owner keys are not agent identities.
  const match = /^Agent (pidgin_abk_[a-f0-9]{64})$/.exec(request.headers.get("Authorization") ?? "");
  if (!match) return refuse(404, "not_found");
  const keyHash = await sha256Hex(match[1]);
  const principal = await liveChatBoardPrincipal(env, projectId, keyHash);
  if (!principal) return refuse(404, "not_found");
  if (!env.AGENT_CHAT || !validLogKey(env.AGENT_CHAT_LOG_KEY)) return refuse(503, "agent_chat_disabled");
  const name = JSON.stringify([principal.teamId, projectId]);
  const room = env.AGENT_CHAT.get(env.AGENT_CHAT.idFromName(name));
  return room.fetch("https://agent-chat.internal/connect", { headers: {
    Upgrade: "websocket",
    "X-Agent-Chat-Admission": JSON.stringify({ keyHash, agentId: principal.agentId, teamId: principal.teamId, projectId, after }),
  } });
}
