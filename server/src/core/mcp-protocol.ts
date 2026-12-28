// The MCP request and result rules for the /mcp endpoint (Streamable HTTP, JSON answers, no sessions).
// Two kinds of client reach the same endpoint:
//   - modern (2026-07-28): no handshake; every request names its version and capabilities in params._meta,
//     and repeats the version, method and tool name in HTTP headers;
//   - legacy (2025-11-25, 2025-06-18): an `initialize` handshake first, then plain requests.
// Spec: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
import { editionWireFormat } from "./edition-hooks";

export type JsonRpcId = string | number | null;

export interface McpRequest {
  /** Undefined for a notification, which gets no answer. */
  id: string | number | undefined;
  method: string;
  params: Record<string, unknown>;
  modern: boolean;
}

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** Newest first: `initialize` offers the first one to a client that asks for a version we do not have. */
export const LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18"];
export const SUPPORTED_PROTOCOL_VERSIONS = [MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS];

const SERVER_VERSION = "2.1.0";

const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo";

export const RpcCode = {
  Parse: -32700, InvalidRequest: -32600, MethodNotFound: -32601, InvalidParams: -32602,
  /** Before 2026-07-28 only; later versions use InvalidParams. */
  LegacyResourceNotFound: -32002,
  HeaderMismatch: -32020, UnsupportedVersion: -32022,
} as const;

/** The `params` field that the Mcp-Name header repeats, per method. */
const NAMED_BY: Record<string, string> = { "tools/call": "name", "resources/read": "uri", "prompts/get": "name" };

/** How long a client may reuse a list or a page. Private: tools differ by credential and workspace. */
const CACHE_HINTS = { ttlMs: 300_000, cacheScope: "private" };

export const serverInfo = () => ({ name: editionWireFormat().mcpServerName, version: SERVER_VERSION });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function rpcError(id: JsonRpcId | undefined, code: number, message: string, options: { status?: number; data?: unknown } = {}): Response {
  const error = { code, message, ...(options.data === undefined ? {} : { data: options.data }) };
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error }, { status: options.status ?? 200 });
}

/** A result. Modern clients also get the fields that 2026-07-28 requires; `cacheable` marks lists, discovery and pages. */
export function rpcResult(rpc: McpRequest, result: Record<string, unknown>, cacheable = false): Response {
  const full = rpc.modern
    ? {
      resultType: "complete", ...result, ...(cacheable ? CACHE_HINTS : {}),
      _meta: { ...(isObject(result._meta) ? result._meta : {}), [SERVER_INFO_KEY]: serverInfo() },
    }
    : result;
  return Response.json({ jsonrpc: "2.0", id: rpc.id, result: full });
}

/** The version that `initialize` answers with: the one the client asked for, or our newest legacy version. */
export function negotiateLegacyVersion(requested: unknown): string {
  return LEGACY_PROTOCOL_VERSIONS.find((version) => version === requested) ?? LEGACY_PROTOCOL_VERSIONS[0];
}

function isOriginOf(url: string, origin: string): boolean {
  try { return new URL(url).origin === origin; } catch { return false; }
}

/** A browser extension is an app the person installed. No website can send one of these origins. */
const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\/[^/]+$/;

/** Refuses a browser page on another site (DNS rebinding). Clients that are not browsers send no Origin. */
export function originRefusal(request: Request, deploymentUrl: string): Response | null {
  const origin = request.headers.get("Origin");
  if (origin === null || isOriginOf(deploymentUrl, origin) || EXTENSION_ORIGIN.test(origin)) return null;
  return rpcError(null, RpcCode.InvalidRequest, "Origin not allowed", { status: 403 });
}

/** Reads one JSON-RPC message from the request body, or returns the error to send. */
export async function readMcpRequest(request: Request): Promise<McpRequest | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, RpcCode.Parse, "Parse error: the body is not JSON", { status: 400 });
  }
  const invalid = (message: string, id?: JsonRpcId) => rpcError(id, RpcCode.InvalidRequest, `Invalid Request: ${message}`, { status: 400 });
  if (Array.isArray(body)) return invalid("send one JSON-RPC message per request, not a batch");
  if (!isObject(body)) return invalid("the body must be a JSON-RPC object");

  const { id, method } = body;
  if (id !== undefined && typeof id !== "string" && typeof id !== "number") return invalid("id must be a string or a number");
  const requestId = id as string | number | undefined;
  if (body.jsonrpc !== "2.0") return invalid('jsonrpc must be "2.0"', requestId);
  if (typeof method !== "string") return invalid("method must be a string", requestId);
  if (body.params !== undefined && !isObject(body.params)) return rpcError(requestId, RpcCode.InvalidParams, "params must be an object", { status: 400 });

  const params = body.params ?? {};
  const meta = isObject(params._meta) ? params._meta : {};
  const headerVersion = request.headers.get("MCP-Protocol-Version");
  // `initialize` exists only in legacy versions, so a request for it never counts as modern by its header alone.
  const modern = meta[VERSION_KEY] !== undefined || (headerVersion === MODERN_PROTOCOL_VERSION && method !== "initialize");
  const rpc: McpRequest = { id: requestId, method, params: params as Record<string, unknown>, modern };
  if (rpc.id === undefined) return rpc;
  return (modern ? modernRefusal(rpc, meta, request.headers) : legacyRefusal(rpc, headerVersion)) ?? rpc;
}

function unsupportedVersion(rpc: McpRequest, requested: string): Response {
  return rpcError(rpc.id, RpcCode.UnsupportedVersion, "Unsupported protocol version", {
    status: 400, data: { supported: SUPPORTED_PROTOCOL_VERSIONS, requested },
  });
}

function legacyRefusal(rpc: McpRequest, headerVersion: string | null): Response | null {
  // A client that sends no header predates it; `initialize` negotiates in its body.
  if (headerVersion === null || rpc.method === "initialize" || LEGACY_PROTOCOL_VERSIONS.includes(headerVersion)) return null;
  return unsupportedVersion(rpc, headerVersion);
}

function modernRefusal(rpc: McpRequest, meta: Record<string, unknown>, headers: Headers): Response | null {
  const version = meta[VERSION_KEY];
  if (typeof version !== "string") return rpcError(rpc.id, RpcCode.InvalidParams, `params._meta["${VERSION_KEY}"] is required`, { status: 400 });
  const sentVersion = headers.get("MCP-Protocol-Version");
  if (sentVersion !== null && sentVersion !== version) {
    return rpcError(rpc.id, RpcCode.HeaderMismatch, "Header mismatch: the MCP-Protocol-Version header does not match the request body", { status: 400 });
  }
  if (version !== MODERN_PROTOCOL_VERSION) return unsupportedVersion(rpc, version);
  if (!isObject(meta[CAPABILITIES_KEY])) return rpcError(rpc.id, RpcCode.InvalidParams, `params._meta["${CAPABILITIES_KEY}"] is required`, { status: 400 });

  const expected: [header: string, value: unknown][] = [["MCP-Protocol-Version", version], ["Mcp-Method", rpc.method]];
  const nameField = NAMED_BY[rpc.method];
  if (nameField) expected.push(["Mcp-Name", rpc.params[nameField]]);
  for (const [header, value] of expected) {
    const sent = headers.get(header);
    if (sent === null) return rpcError(rpc.id, RpcCode.HeaderMismatch, `Header mismatch: the ${header} header is required`, { status: 400 });
    if (decodeHeader(sent) !== value) return rpcError(rpc.id, RpcCode.HeaderMismatch, `Header mismatch: the ${header} header does not match the request body`, { status: 400 });
  }
  return null;
}

/** Header text that is not plain ASCII travels as `=?base64?...?=`. Returns null when the encoding is broken. */
function decodeHeader(value: string): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!encoded) return value;
  try {
    const bytes = Uint8Array.from(atob(encoded[1]), (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}
