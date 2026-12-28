// Signs in to an MCP server the way the MCP specification describes: discovery, client registration, PKCE.
// Safari has no identity API, so both browsers use an ordinary tab. The server sends that tab back to its own
// /mcp address, which this extension may read, and the background script picks the code up there.

const SCOPE = "mcp offline_access";

export class OAuthError extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

const base64Url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const randomText = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

export async function pkceChallenge(verifier) {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

async function readJson(url, init) {
  const response = await fetch(url, { credentials: "omit", ...init });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new OAuthError(body?.error ?? "unavailable", body?.error_description);
  return body;
}

/** The metadata address for a server that may live under a path (RFC 8414 and RFC 9728). */
function wellKnown(name, address) {
  const { origin, pathname } = new URL(address);
  return `${origin}/.well-known/${name}${pathname === "/" ? "" : pathname}`;
}

/** Finds the sign-in server, registers this extension, and returns the page to open and what to remember. */
export async function startSignIn(base, clientName) {
  const mcp = `${base}/mcp`;
  const resource = await readJson(wellKnown("oauth-protected-resource", mcp));
  if (resource.resource !== mcp) throw new OAuthError("wrong_resource");
  const issuer = resource.authorization_servers[0];
  const server = await readJson(wellKnown("oauth-authorization-server", issuer));
  if (server.issuer !== issuer) throw new OAuthError("wrong_issuer");

  const client = await readJson(server.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: clientName, redirect_uris: [mcp], scope: SCOPE, token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    }),
  });
  const verifier = randomText();
  const state = randomText();
  const page = new URL(server.authorization_endpoint);
  page.search = new URLSearchParams({
    response_type: "code", client_id: client.client_id, redirect_uri: mcp, scope: SCOPE, state, resource: mcp,
    code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256",
  });
  return {
    page: page.href,
    pending: {
      base, mcp, state, verifier,
      issuer: server.authorization_response_iss_parameter_supported ? issuer : null,
      clientId: client.client_id, tokenEndpoint: server.token_endpoint, revocationEndpoint: server.revocation_endpoint ?? null,
    },
  };
}

async function requestTokens({ tokenEndpoint, clientId, mcp }, grant) {
  const tokens = await readJson(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, resource: mcp, ...grant }).toString(),
  });
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
  };
}

/** Checks the address the sign-in tab came back to and trades its code for a connection. */
export async function finishSignIn(pending, returnedUrl) {
  const query = new URL(returnedUrl).searchParams;
  if (query.get("state") !== pending.state) throw new OAuthError("wrong_state");
  if (pending.issuer && query.get("iss") !== pending.issuer) throw new OAuthError("wrong_issuer");
  if (query.has("error")) throw new OAuthError(query.get("error"));
  const { base, mcp, clientId, tokenEndpoint, revocationEndpoint } = pending;
  const connection = { base, mcp, clientId, tokenEndpoint, revocationEndpoint };
  const tokens = await requestTokens(connection, {
    grant_type: "authorization_code", code: query.get("code") ?? "", redirect_uri: mcp, code_verifier: pending.verifier,
  });
  return { ...connection, ...tokens };
}

export async function refreshConnection(connection) {
  if (!connection.refreshToken) throw new OAuthError("invalid_grant");
  const tokens = await requestTokens(connection, { grant_type: "refresh_token", refresh_token: connection.refreshToken });
  return { ...connection, ...tokens, refreshToken: tokens.refreshToken ?? connection.refreshToken };
}

/** Ends the connection on the server, when the server offers that. */
export async function revokeConnection({ revocationEndpoint, refreshToken, clientId, mcp }) {
  if (!revocationEndpoint || !refreshToken) return;
  await fetch(revocationEndpoint, {
    method: "POST", credentials: "omit",
    body: new URLSearchParams({ token: refreshToken, client_id: clientId, resource: mcp }),
  });
}
