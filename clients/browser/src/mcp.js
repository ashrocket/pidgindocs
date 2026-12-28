// One MCP tool call over Streamable HTTP. The server keeps no session, so each call stands alone.

const PROTOCOL_VERSION = "2025-06-18";

export class McpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function callTool({ mcp, accessToken }, name, args = {}) {
  const response = await fetch(mcp, {
    method: "POST",
    credentials: "omit",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error) {
    throw new McpError(body?.error?.message ?? `HTTP ${response.status}`, response.status);
  }
  const { structuredContent, content, isError } = body.result;
  if (isError) throw new McpError(structuredContent?.error ?? content?.[0]?.text ?? name, response.status);
  return structuredContent;
}
