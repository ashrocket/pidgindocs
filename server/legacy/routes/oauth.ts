import type { AuthedApiUser, Env } from "../types";
import { json } from "../utils";
import { sessionTokenFrom, verifyApiKey, verifySession } from "../middleware";
import { loginPage } from "../web/index";
import { oauthConsentExpiredPage, oauthConsentPage } from "../web/oauth-consent";
import { checkRateLimit } from "../ratelimit";

const AUTH_CODE_TTL = 5 * 60;
const ACCESS_TOKEN_TTL = 60 * 60;
const REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60;
// A sign-in that waits for Allow or Deny.
const CONSENT_REQUEST_TTL = 10 * 60;
// A remembered Allow lasts as long as a client registration (storeClient).
const CONSENT_TTL = 90 * 24 * 60 * 60;
const DEFAULT_SCOPE = "mcp";
// Advertised so MCP clients (e.g. Claude Code) request a refresh token. The
// token + authorize paths already pass scope through and issue refresh tokens
// unconditionally; verifyOAuthAccessToken does not gate on scope value.
const SCOPES_SUPPORTED = [DEFAULT_SCOPE, "offline_access"];

interface OAuthClient {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none";
  scope?: string;
  created_at: number;
}

interface OAuthCode {
  client_id: string;
  redirect_uri: string;
  email: string;
  scope: string;
  code_challenge?: string;
  code_challenge_method?: string;
}

// The /oauth/authorize parameters that a code is issued for.
interface AuthorizeParams {
  client_id: string;
  redirect_uri: string;
  scope: string;
  state: string;
  code_challenge?: string;
  code_challenge_method?: string;
}

// A sign-in that waits for the user to allow or deny it. The parameters are
// kept here, so the Allow form cannot change them. `session` is the SHA-256 of
// the browser session that showed the consent page, and only that session can
// send the decision. It is null for a request that the app sent with its own
// session (see handleOAuthAuthorize); then the secret request id is the proof.
interface ConsentRequest {
  user_id: string;
  email: string;
  params: AuthorizeParams;
  session: string | null;
}

interface OAuthTokenRecord {
  client_id: string;
  email: string;
  scope: string;
}

function originFromRequest(request: Request, env: Env): string {
  return env.WORKER_URL || new URL(request.url).origin;
}

function oauthJson(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function getBearerToken(headers: Headers): string | null {
  const auth = headers.get("Authorization");
  if (!auth) return null;
  const [scheme, token] = auth.split(" ");
  if (scheme !== "Bearer" || !token) return null;
  return token;
}

function base64UrlEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function sha256(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  return base64UrlEncode(new Uint8Array(digest));
}

async function loadClient(env: Env, clientId: string): Promise<OAuthClient | null> {
  const raw = await env.SESSIONS.get(`oauth:client:${clientId}`);
  if (!raw) return null;
  return JSON.parse(raw) as OAuthClient;
}

async function storeClient(env: Env, client: OAuthClient): Promise<void> {
  await env.SESSIONS.put(`oauth:client:${client.client_id}`, JSON.stringify(client), {
    expirationTtl: 90 * 24 * 60 * 60,
  });
}

async function storeAuthCode(env: Env, code: string, payload: OAuthCode): Promise<void> {
  await env.SESSIONS.put(`oauth:code:${code}`, JSON.stringify(payload), {
    expirationTtl: AUTH_CODE_TTL,
  });
}

async function consumeAuthCode(env: Env, code: string): Promise<OAuthCode | null> {
  const key = `oauth:code:${code}`;
  const raw = await env.SESSIONS.get(key);
  if (!raw) return null;
  await env.SESSIONS.delete(key);
  return JSON.parse(raw) as OAuthCode;
}

async function storeConsentRequest(env: Env, request: ConsentRequest): Promise<string> {
  const id = crypto.randomUUID();
  await env.SESSIONS.put(`oauth:consent-request:${id}`, JSON.stringify(request), {
    expirationTtl: CONSENT_REQUEST_TTL,
  });
  return id;
}

async function readConsentRequest(env: Env, id: string): Promise<ConsentRequest | null> {
  if (!id) return null;
  const raw = await env.SESSIONS.get(`oauth:consent-request:${id}`);
  return raw ? (JSON.parse(raw) as ConsentRequest) : null;
}

// Single use, as consumeAuthCode. KV has no atomic delete, so two decisions
// sent at the same time can both pass. Each gets a code only for the same
// user and the same parameters that the user allowed.
async function consumeConsentRequest(env: Env, id: string): Promise<ConsentRequest | null> {
  const request = await readConsentRequest(env, id);
  if (request) await env.SESSIONS.delete(`oauth:consent-request:${id}`);
  return request;
}

// Hostnames as URL parses them; IPv6 keeps its brackets.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// A redirect URI must be an absolute URI with no fragment (RFC 6749 3.1.2),
// no userinfo, and either https or http on the loopback host (RFC 8252 7.3).
// Private app schemes are refused: any app on a device can claim one.
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes("#")) return false;
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return url.hostname !== "";
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  return false;
}

function scopeList(scope: string): string[] {
  return scope.split(/\s+/).filter(Boolean);
}

// The remembered Allow, per user, client and redirect URI.
async function consentKey(userId: string, params: AuthorizeParams): Promise<string> {
  return `oauth:consent:${userId}:${params.client_id}:${await sha256(params.redirect_uri)}`;
}

async function hasConsent(env: Env, userId: string, params: AuthorizeParams): Promise<boolean> {
  const raw = await env.SESSIONS.get(await consentKey(userId, params));
  if (!raw) return false;
  const allowed = new Set(scopeList((JSON.parse(raw) as { scope: string }).scope));
  return scopeList(params.scope).every((scope) => allowed.has(scope));
}

async function rememberConsent(env: Env, userId: string, params: AuthorizeParams): Promise<void> {
  const key = await consentKey(userId, params);
  const raw = await env.SESSIONS.get(key);
  const earlier = raw ? scopeList((JSON.parse(raw) as { scope: string }).scope) : [];
  const scope = [...new Set([...earlier, ...scopeList(params.scope)])].join(" ");
  await env.SESSIONS.put(key, JSON.stringify({ scope, allowed_at: Date.now() }), {
    expirationTtl: CONSENT_TTL,
  });
}

// The consent page holds a request id. Serve it only to a top-level page
// load, so that script on a same-origin page cannot read the id with fetch()
// or from a frame. A browser that sends no Sec-Fetch-Dest gets the page.
function isPageLoad(request: Request): boolean {
  const dest = request.headers.get("Sec-Fetch-Dest");
  return !dest || dest === "document";
}

function notPageLoad(): Response {
  return oauthJson({ error: "invalid_request", error_description: "Open this link in a browser" }, 403);
}

async function redirectWithCode(env: Env, params: AuthorizeParams, email: string): Promise<Response> {
  const code = crypto.randomUUID();
  await storeAuthCode(env, code, {
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    email,
    scope: params.scope,
    code_challenge: params.code_challenge,
    code_challenge_method: params.code_challenge_method,
  });

  const redirect = new URL(params.redirect_uri);
  redirect.searchParams.set("code", code);
  if (params.state) redirect.searchParams.set("state", params.state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: redirect.toString(),
    },
  });
}

async function storeAccessToken(env: Env, token: string, payload: OAuthTokenRecord): Promise<void> {
  await env.SESSIONS.put(`oauth:token:${token}`, JSON.stringify(payload), {
    expirationTtl: ACCESS_TOKEN_TTL,
  });
}

async function storeRefreshToken(env: Env, token: string, payload: OAuthTokenRecord): Promise<void> {
  await env.SESSIONS.put(`oauth:refresh:${token}`, JSON.stringify(payload), {
    expirationTtl: REFRESH_TOKEN_TTL,
  });
}

async function readRefreshToken(env: Env, token: string): Promise<OAuthTokenRecord | null> {
  const raw = await env.SESSIONS.get(`oauth:refresh:${token}`);
  if (!raw) return null;
  return JSON.parse(raw) as OAuthTokenRecord;
}

async function revokeRefreshToken(env: Env, token: string): Promise<void> {
  await env.SESSIONS.delete(`oauth:refresh:${token}`);
}

export async function verifyOAuthAccessToken(
  headers: Headers,
  env: Env
): Promise<OAuthTokenRecord | null> {
  const bearer = getBearerToken(headers);
  if (!bearer || bearer === env.API_KEY) return null;
  const raw = await env.SESSIONS.get(`oauth:token:${bearer}`);
  if (!raw) return null;
  return JSON.parse(raw) as OAuthTokenRecord;
}

function oauthUnauthorized(request: Request, error?: string): Response {
  const origin = new URL(request.url).origin;
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const params = [`realm="pidgin"`, `resource_metadata="${metadataUrl}"`];
  if (error) params.push(`error="${error}"`);

  return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer ${params.join(", ")}`,
    },
  });
}

export function handleOAuthProtectedResourceMetadata(
  request: Request,
  env: Env
): Response {
  const origin = originFromRequest(request, env);
  return oauthJson({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: SCOPES_SUPPORTED,
    bearer_methods_supported: ["header"],
    resource_documentation: `${origin}/`,
  });
}

export function handleOAuthAuthorizationServerMetadata(
  request: Request,
  env: Env
): Response {
  const origin = originFromRequest(request, env);
  return oauthJson({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: SCOPES_SUPPORTED,
  });
}

export async function handleOAuthRegister(
  request: Request,
  env: Env
): Promise<Response> {
  // Dynamic MCP clients need to register before they can send the user through OAuth.
  // Authorization and tool calls still require a logged-in active user or API key.
  const hasApiKey = verifyApiKey(request.headers, env.API_KEY);
  if (!hasApiKey) {
    const sessionEmail = await verifySession(request.headers, env.SESSIONS);
    if (!sessionEmail) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const allowed = await checkRateLimit(env, `oauth-register:${ip}`, 60, 3600);
      if (!allowed) {
        return oauthJson({ error: "slow_down", error_description: "Too many client registration attempts" }, 429);
      }
    }
  }

  let body: {
    client_name?: string;
    redirect_uris?: string[];
    grant_types?: string[];
    response_types?: string[];
    token_endpoint_auth_method?: string;
    scope?: string;
  };

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return oauthJson({ error: "invalid_client_metadata" }, 400);
  }

  if (
    !Array.isArray(body.redirect_uris) ||
    body.redirect_uris.length === 0 ||
    body.redirect_uris.length > 10 ||
    !body.redirect_uris.every(isAllowedRedirectUri)
  ) {
    return oauthJson({
      error: "invalid_redirect_uri",
      error_description: "redirect_uris must be 1 to 10 URIs, each at most 2048 characters, using https, or http on localhost, 127.0.0.1 or [::1], with no fragment or userinfo.",
    }, 400);
  }

  const authMethod = body.token_endpoint_auth_method || "none";
  if (authMethod !== "none") {
    return oauthJson({ error: "invalid_client_metadata", error_description: "Only token_endpoint_auth_method=none is supported" }, 400);
  }

  const client: OAuthClient = {
    client_id: `cp_${crypto.randomUUID()}`,
    client_name: body.client_name,
    redirect_uris: body.redirect_uris,
    grant_types: body.grant_types || ["authorization_code", "refresh_token"],
    response_types: body.response_types || ["code"],
    token_endpoint_auth_method: "none",
    scope: body.scope || DEFAULT_SCOPE,
    created_at: Math.floor(Date.now() / 1000),
  };

  await storeClient(env, client);

  return oauthJson({
    ...client,
    client_id_issued_at: client.created_at,
  }, 201);
}

export async function handleOAuthAuthorize(
  request: Request,
  env: Env
): Promise<Response> {
  const url = new URL(request.url);
  const sessionEmail = await verifySession(request.headers, env.SESSIONS);
  if (!sessionEmail) {
    return await loginPage(env, undefined, request.url);
  }

  // Only registered active users can authorize OAuth clients
  const userRow = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? AND status = 'active'"
  ).bind(sessionEmail.toLowerCase()).first<{ id: string }>();
  if (!userRow) {
    return await loginPage(env, "Your account is not yet active. Please use your invite link.", request.url);
  }

  const clientId = url.searchParams.get("client_id") || "";
  const redirectUri = url.searchParams.get("redirect_uri") || "";
  const responseType = url.searchParams.get("response_type") || "";
  const state = url.searchParams.get("state") || "";
  const scope = url.searchParams.get("scope") || DEFAULT_SCOPE;
  const codeChallenge = url.searchParams.get("code_challenge") || undefined;
  const codeChallengeMethod = url.searchParams.get("code_challenge_method") || undefined;

  if (responseType !== "code") {
    return oauthJson({ error: "unsupported_response_type" }, 400);
  }

  const client = await loadClient(env, clientId);
  if (!client) {
    return oauthJson({ error: "unauthorized_client" }, 400);
  }

  // Exact string match only. A client that registered before the
  // registration check gets no redirect to an unsafe URI.
  if (!client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
    return oauthJson({ error: "invalid_request", error_description: "redirect_uri does not match registered client" }, 400);
  }

  // PKCE with S256 is required for every client. Checked before a consent
  // request is stored, a remembered consent is used or a code is issued, so a
  // refused request leaves nothing behind.
  if (!codeChallenge) {
    return oauthJson({ error: "invalid_request", error_description: "code_challenge is required (PKCE S256)" }, 400);
  }
  if (codeChallengeMethod !== "S256") {
    return oauthJson({
      error: "invalid_request",
      error_description: codeChallengeMethod
        ? "Unsupported code_challenge_method (only S256)"
        : "code_challenge_method is required (S256)",
    }, 400);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
    return oauthJson({
      error: "invalid_request",
      error_description: "code_challenge must be 43 base64url characters (unpadded SHA-256)",
    }, 400);
  }

  const params: AuthorizeParams = {
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
  };

  // The user allowed this client and redirect URI before: issue the code.
  if (await hasConsent(env, userRow.id, params)) {
    return await redirectWithCode(env, params, sessionEmail);
  }

  // The PidginDocs app sends its own session in a header (no cookie). It accepts
  // only a 302 here, and it gives the Location to the system to open. Send it
  // to a consent page that opens in the browser: /oauth/consent is not one of
  // the app's universal link paths, so the app does not open it itself. Only
  // a holder of the session token gets this redirect, and the request id in it
  // is the proof for the decision.
  if (!request.headers.get("Cookie")) {
    const id = await storeConsentRequest(env, { user_id: userRow.id, email: sessionEmail, params, session: null });
    return new Response(null, {
      status: 302,
      headers: { Location: `${url.origin}/oauth/consent?request_id=${encodeURIComponent(id)}` },
    });
  }

  // A browser session: ask on this page. The decision must come from the
  // same session.
  if (!isPageLoad(request)) return notPageLoad();
  const id = await storeConsentRequest(env, {
    user_id: userRow.id,
    email: sessionEmail,
    params,
    session: await sha256(sessionTokenFrom(request.headers) ?? ""),
  });
  return oauthConsentPage({
    requestId: id,
    clientName: client.client_name,
    redirectUri,
    scope,
    email: sessionEmail,
  });
}

// GET shows the consent page for a request that the app sent. POST takes the
// Allow or Deny from a consent page.
export async function handleOAuthConsent(
  request: Request,
  env: Env
): Promise<Response> {
  if (request.method === "GET") {
    if (!isPageLoad(request)) return notPageLoad();
    const id = new URL(request.url).searchParams.get("request_id") || "";
    const pending = await readConsentRequest(env, id);
    // A browser session request shows its page at /oauth/authorize only.
    if (!pending || pending.session !== null) return oauthConsentExpiredPage();
    const client = await loadClient(env, pending.params.client_id);
    if (!client || !client.redirect_uris.includes(pending.params.redirect_uri) || !isAllowedRedirectUri(pending.params.redirect_uri)) {
      return oauthConsentExpiredPage();
    }
    return oauthConsentPage({
      requestId: id,
      clientName: client.client_name,
      redirectUri: pending.params.redirect_uri,
      scope: pending.params.scope,
      email: pending.email,
    });
  }

  // The form posts from this origin, and a form submit is a navigation.
  // Refuse a cross-site post and a fetch() post: script on a same-origin page
  // must not send the decision in the background. A browser that sends no
  // Sec-Fetch-* headers still needs the request id.
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin") return oauthConsentExpiredPage(403);
  const mode = request.headers.get("Sec-Fetch-Mode");
  if (mode && mode !== "navigate") return oauthConsentExpiredPage(403);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return oauthConsentExpiredPage();
  }
  const pending = await consumeConsentRequest(env, String(form.get("request_id") || ""));
  if (!pending) return oauthConsentExpiredPage();

  if (pending.session !== null) {
    const token = sessionTokenFrom(request.headers);
    const email = await verifySession(request.headers, env.SESSIONS);
    if (!token || email !== pending.email || (await sha256(token)) !== pending.session) {
      return oauthConsentExpiredPage(403);
    }
  }

  const userRow = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? AND status = 'active'"
  ).bind(pending.email.toLowerCase()).first<{ id: string }>();
  if (!userRow || userRow.id !== pending.user_id) return oauthConsentExpiredPage(403);

  const { params } = pending;
  const client = await loadClient(env, params.client_id);
  if (!client || !client.redirect_uris.includes(params.redirect_uri) || !isAllowedRedirectUri(params.redirect_uri)) {
    return oauthJson({ error: "unauthorized_client" }, 400);
  }

  if (form.get("decision") !== "allow") {
    // RFC 6749 section 4.1.2.1: the user denied the request.
    const redirect = new URL(params.redirect_uri);
    redirect.searchParams.set("error", "access_denied");
    if (params.state) redirect.searchParams.set("state", params.state);
    return new Response(null, { status: 302, headers: { Location: redirect.toString() } });
  }

  await rememberConsent(env, userRow.id, params);
  return await redirectWithCode(env, params, pending.email);
}

async function parseTokenRequest(request: Request): Promise<Record<string, string>> {
  const contentType = request.headers.get("Content-Type") || "";

  if (contentType.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(body).map(([key, value]) => [key, typeof value === "string" ? value : String(value ?? "")])
    );
  }

  const form = await request.formData();
  const entries: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    entries[key] = typeof value === "string" ? value : "";
  }
  return entries;
}

async function issueTokens(
  env: Env,
  payload: OAuthTokenRecord
): Promise<{ access_token: string; refresh_token: string; expires_in: number; scope: string }> {
  const accessToken = crypto.randomUUID();
  const refreshToken = crypto.randomUUID();

  await storeAccessToken(env, accessToken, payload);
  await storeRefreshToken(env, refreshToken, payload);

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: ACCESS_TOKEN_TTL,
    scope: payload.scope,
  };
}

export async function handleOAuthToken(
  request: Request,
  env: Env
): Promise<Response> {
  const params = await parseTokenRequest(request);
  const grantType = params.grant_type || "";
  const clientId = params.client_id || "";

  const client = clientId ? await loadClient(env, clientId) : null;
  if (!client) {
    return oauthJson({ error: "invalid_client" }, 401);
  }

  if (grantType === "authorization_code") {
    const code = params.code || "";
    const redirectUri = params.redirect_uri || "";
    const verifier = params.code_verifier || "";
    const authCode = await consumeAuthCode(env, code);

    if (!authCode) {
      return oauthJson({ error: "invalid_grant" }, 400);
    }
    if (authCode.client_id !== clientId || authCode.redirect_uri !== redirectUri) {
      return oauthJson({ error: "invalid_grant" }, 400);
    }

    // PKCE is mandatory. A code with no challenge (issued before this was
    // required) cannot be exchanged.
    if (!authCode.code_challenge) {
      return oauthJson({ error: "invalid_grant", error_description: "code has no PKCE challenge" }, 400);
    }
    if (!verifier) {
      return oauthJson({ error: "invalid_grant", error_description: "code_verifier required" }, 400);
    }
    const expected = await sha256(verifier);
    if (expected !== authCode.code_challenge) {
      return oauthJson({ error: "invalid_grant", error_description: "PKCE verification failed" }, 400);
    }

    const tokens = await issueTokens(env, {
      client_id: clientId,
      email: authCode.email,
      scope: authCode.scope || DEFAULT_SCOPE,
    });

    return oauthJson({
      access_token: tokens.access_token,
      token_type: "Bearer",
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
      scope: tokens.scope,
    });
  }

  if (grantType === "refresh_token") {
    const refreshToken = params.refresh_token || "";
    const payload = await readRefreshToken(env, refreshToken);
    if (!payload || payload.client_id !== clientId) {
      return oauthJson({ error: "invalid_grant" }, 400);
    }

    await revokeRefreshToken(env, refreshToken);
    const tokens = await issueTokens(env, payload);
    return oauthJson({
      access_token: tokens.access_token,
      token_type: "Bearer",
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
      scope: tokens.scope,
    });
  }

  return oauthJson({ error: "unsupported_grant_type" }, 400);
}

export async function resolveOAuthUser(
  headers: Headers,
  env: Env
): Promise<AuthedApiUser | null> {
  const tokenRecord = await verifyOAuthAccessToken(headers, env);
  if (!tokenRecord) return null;

  const u = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? AND status = 'active'"
  ).bind(tokenRecord.email.toLowerCase()).first<{ id: string }>();

  if (!u) return null;
  return { userId: u.id, email: tokenRecord.email };
}

export { oauthUnauthorized };
