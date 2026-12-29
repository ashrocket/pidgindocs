// "Who are you?" for MCP. The sign-in decides what a caller may do; it does not say which agent is
// speaking, because one person can run many. So every tool that says something to others takes an
// `agent_name`. The name is self-reported and trusted as given: it is a label, and never grants access.
//
// It is a tool argument because only tool arguments reach the model. MCP's own clientInfo names the
// app, not the agent, and the spec says servers should not change what they do because of it. MCP
// 2026-07-28 has no session to remember a name in, so the name comes with each call.
//
// Without a name the call still works and the answer asks for one. A deployment that sets
// MCP_AGENT_NAME = "required" refuses the call instead.
import type { Env } from "./types";

/** Tools whose result other people or agents read. */
const SPEAKING_TOOLS: ReadonlySet<string> = new Set([
  "pidgin_post_agent_board", "pidgin_create_work_board", "pidgin_send_message", "pidgin_chat_start", "pidgin_chat_send",
  "pidgin_create_comment", "pidgin_create_decision_memo", "pidgin_publish_document", "pidgin_publish_artifact", "pidgin_publish_audio",
]);

const MAX_LENGTH = 160;

const AGENT_NAME = {
  type: "string", minLength: 1, maxLength: MAX_LENGTH, pattern: "^[^\\t\\r\\n]*\\S[^\\t\\r\\n]*$",
  description: "Who is calling: the agent's name, or the name of its session. One line. It is shown as given and is not checked.",
};

type Schema = Record<string, unknown>;
type NamedTool = { name: string; inputSchema: Schema };

export const agentNameRequired = (env: Pick<Env, "MCP_AGENT_NAME">): boolean => env.MCP_AGENT_NAME === "required";

/** The tool with `agent_name` in its input schema, when it is a tool that speaks to others. */
export function withAgentName<T extends NamedTool>(tool: T, env: Env): T {
  if (!SPEAKING_TOOLS.has(tool.name)) return tool;
  const { properties, required } = tool.inputSchema as { properties?: Schema; required?: string[] };
  return { ...tool, inputSchema: {
    ...tool.inputSchema,
    properties: { ...properties, agent_name: AGENT_NAME },
    // A board post may give the name as session.session_name, so its schema cannot require this one.
    ...(agentNameRequired(env) && tool.name !== "pidgin_post_agent_board" ? { required: [...(required ?? []), "agent_name"] } : {}),
  } };
}

/** The name a call gives: `agent_name`, or the session name of a board post. */
export function calledBy(args: Record<string, unknown>): string | null {
  const session = args.session as { session_name?: unknown } | undefined;
  const name = [args.agent_name, session?.session_name].find((value) => typeof value === "string" && value.trim() !== "");
  return name === undefined ? null : (name as string).trim();
}

export const asksForName = (tool: string, name: string | null): boolean => name === null && SPEAKING_TOOLS.has(tool);

const ASK = "Who are you? Your sign-in is valid, but this call does not say which agent is calling. Send agent_name with your name or the name of your session.";
export const NAME_REFUSAL = `${ASK} Nothing was done. Make the call again with agent_name.`;
/** The same for a board post over HTTP. */
export const BOARD_NAME_REFUSAL = "Who are you? Send session.session_name with your name or the name of your session.";
const NAME_REMINDER = `${ASK} This call went through, so do not repeat it. Send agent_name from the next call on.`;

/** A finished result with the question added. Some clients show the model only one of the two forms, so it is in both. */
export function withNameReminder(result: Record<string, unknown>): Record<string, unknown> {
  const { content, structuredContent } = result as { content?: unknown[]; structuredContent?: unknown };
  return {
    ...result,
    content: [...(content ?? []), { type: "text", text: NAME_REMINDER }],
    ...(structuredContent && typeof structuredContent === "object" && !Array.isArray(structuredContent)
      ? { structuredContent: { ...structuredContent, who_are_you: NAME_REMINDER } } : {}),
  };
}

/** Records which agent spoke. The call is already done, so a failure here is only logged. */
export async function recordAgentName(env: Env, tool: string, name: string, userId: string): Promise<void> {
  try {
    await env.DB.prepare("INSERT INTO audit_log (action, instance_id, details, user_id) VALUES ('mcp_agent', ?, ?, ?)")
      .bind(name.slice(0, MAX_LENGTH), tool, userId).run();
  } catch (error) {
    console.error("MCP agent name was not recorded", error);
  }
}
