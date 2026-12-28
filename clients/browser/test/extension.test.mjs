import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { callTool } from "../src/mcp.js";
import { finishSignIn, OAuthError, pkceChallenge, refreshConnection, startSignIn } from "../src/oauth.js";
import { saveCall } from "../src/save.js";
import { workspaceBase, workspaceHosts } from "../src/workspace.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Answers fetch from a list of { url: body } and records what was sent. */
function fakeServer(answers) {
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    sent.push({ url: String(url), ...init });
    const answer = answers[url];
    return answer ? Response.json(answer.body ?? answer, { status: answer.status ?? 200 }) : new Response("", { status: 404 });
  };
  return sent;
}

test("a workspace address is read from a name, a link or an MCP address", () => {
  for (const [typed, domain, base] of [
    ["acme", "example.com", "https://acme.example.com"],
    ["acme.example.com", "example.com", "https://acme.example.com"],
    ["https://acme.example.com/docs/1?x=2", "example.com", "https://acme.example.com"],
    ["example.com/alex/workspace", "example.com", "https://example.com/alex"],
    ["example.com", "example.com", null],
    ["example.com/mcp", "example.com", null],
    ["https://docs.example.org/alex/mcp", "", "https://docs.example.org/alex"],
    ["http://localhost:8787", "", "http://localhost:8787"],
    ["http://docs.example.org", "", null],
    ["https://user:pass@docs.example.org", "", null],
    ["javascript:alert(1)", "", null],
    ["", "", null],
  ]) assert.equal(workspaceBase(typed, domain), base, typed);
});

test("only the product's own hosts, or the one typed host, are requested", () => {
  const brand = { hosts: ["https://example.com/*", "https://*.example.com/*"] };
  assert.deepEqual(workspaceHosts("https://acme.example.com", brand), brand.hosts);
  assert.deepEqual(workspaceHosts("https://badexample.com", brand), ["https://badexample.com/*"]);
  assert.deepEqual(workspaceHosts("http://localhost:8787", brand), ["http://localhost/*"]);
});

const base = "https://example.com/alex";
const signInServer = {
  "https://example.com/.well-known/oauth-protected-resource/alex/mcp": { resource: `${base}/mcp`, authorization_servers: ["https://id.example.com"] },
  "https://id.example.com/.well-known/oauth-authorization-server": {
    issuer: "https://id.example.com", authorization_endpoint: "https://id.example.com/authorize",
    token_endpoint: "https://id.example.com/token", registration_endpoint: "https://id.example.com/register",
    authorization_response_iss_parameter_supported: true,
  },
  "https://id.example.com/register": { status: 201, body: { client_id: "client-1" } },
  "https://id.example.com/token": { access_token: "access-1", refresh_token: "refresh-1", expires_in: 900 },
};

test("sign-in discovers the server, uses PKCE and trades the code", async () => {
  const sent = fakeServer(signInServer);
  const { page, pending } = await startSignIn(base, "Test extension");
  const query = new URL(page).searchParams;
  assert.equal(query.get("redirect_uri"), `${base}/mcp`);
  assert.equal(query.get("code_challenge"), await pkceChallenge(pending.verifier));

  const back = `${base}/mcp?code=code-1&state=${pending.state}&iss=${encodeURIComponent("https://id.example.com")}`;
  const connection = await finishSignIn(pending, back);
  assert.equal(connection.accessToken, "access-1");
  const form = new URLSearchParams(sent.at(-1).body);
  assert.equal(form.get("code"), "code-1");
  assert.equal(form.get("code_verifier"), pending.verifier);
  assert.equal(form.get("resource"), `${base}/mcp`);
});

test("sign-in refuses an answer that is not its own", async () => {
  const sent = fakeServer(signInServer);
  const { pending } = await startSignIn(base, "Test extension");
  const before = sent.length;
  const refused = (query, code) => assert.rejects(finishSignIn(pending, `${base}/mcp?${query}`), (error) => error instanceof OAuthError && error.code === code);
  await refused("code=x&state=other", "wrong_state");
  await refused(`code=x&state=${pending.state}`, "wrong_issuer");
  await refused(`code=x&state=${pending.state}&iss=https://evil.example`, "wrong_issuer");
  await refused(`error=access_denied&state=${pending.state}&iss=https://id.example.com`, "access_denied");
  assert.equal(sent.length, before, "no code was sent");
});

test("sign-in stops when the server describes another resource or issuer", async () => {
  const [resourceUrl, issuerUrl] = Object.keys(signInServer);
  fakeServer({ ...signInServer, [resourceUrl]: { ...signInServer[resourceUrl], resource: "https://evil.example/mcp" } });
  await assert.rejects(startSignIn(base, "Test"), { code: "wrong_resource" });
  fakeServer({ ...signInServer, [issuerUrl]: { ...signInServer[issuerUrl], issuer: "https://evil.example" } });
  await assert.rejects(startSignIn(base, "Test"), { code: "wrong_issuer" });
});

test("a refresh replaces both tokens and reports a refused one", async () => {
  const connection = { tokenEndpoint: "https://id.example.com/token", clientId: "client-1", mcp: `${base}/mcp`, refreshToken: "refresh-0" };
  fakeServer(signInServer);
  assert.equal((await refreshConnection(connection)).refreshToken, "refresh-1");
  fakeServer({ "https://id.example.com/token": { status: 400, body: { error: "invalid_grant" } } });
  await assert.rejects(refreshConnection(connection), { code: "invalid_grant" });
});

test("a tool call returns structured content and raises tool and server errors", async () => {
  const connection = { mcp: `${base}/mcp`, accessToken: "access-1" };
  const answer = (body, status) => fakeServer({ [connection.mcp]: { body, status } });
  const sent = answer({ jsonrpc: "2.0", id: 1, result: { structuredContent: { count: 2 }, content: [] } });
  assert.deepEqual(await callTool(connection, "count"), { count: 2 });
  assert.equal(sent[0].headers.Authorization, "Bearer access-1");
  answer({ jsonrpc: "2.0", id: 1, result: { isError: true, structuredContent: { error: "forbidden" } } });
  await assert.rejects(callTool(connection, "count"), { message: "forbidden" });
  answer({ ok: false, error: "unauthorized" }, 401);
  await assert.rejects(callTool(connection, "count"), { status: 401 });
});

test("a save is private unless a project is chosen", () => {
  const save = { title: "T", url: "https://example.org/a", note: "Read this", text: "Body" };
  const page = saveCall({ kind: "page", ...save });
  assert.equal(page.tool, "publish_document");
  assert.equal(page.args.sharing, "private");
  assert.equal(page.args.markdown, "Read this\n\n<https://example.org/a>\n\n---\n\nBody");
  const shared = saveCall({ kind: "selection", ...save, project: { id: "p", teamId: "t" } });
  assert.deepEqual([shared.args.sharing, shared.args.team_id, shared.args.project_id], ["shared", "t", "p"]);
  const link = saveCall({ kind: "link", ...save, note: "" });
  assert.deepEqual(link, { tool: "send_message", args: { title: "T", body: "https://example.org/a", source_url: "https://example.org/a" } });
});

test("a captured page keeps its structure and cannot add HTML or script links", () => {
  const long = "This sentence makes the article long enough to count as the main text of the page. ".repeat(12);
  const { window } = new JSDOM(`<title>Report</title><nav>Menu</nav><article><h2>Results</h2><p>${long}</p>
    <p>Use &lt;script&gt;alert(1)&lt;/script&gt; with <a href="/more">more</a> and <a href="javascript:alert(1)">bad</a>.</p>
    <table><thead><tr><th>Name</th><th>Score</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table></article>`,
  { url: "https://example.org/report", runScripts: "outside-only" });
  const { document } = window;
  window.getSelection().selectAllChildren(document.querySelector("article p:nth-of-type(2)"));
  const scripts = ["@mozilla/readability/Readability.js", "turndown/dist/turndown.js", "turndown-plugin-gfm/dist/turndown-plugin-gfm.js"]
    .map((path) => read(`../node_modules/${path}`));
  const page = window.eval([...scripts, read("../src/capture.js")].join("\n;"));
  assert.equal(page.title, "Report");
  assert.match(page.page, /Results/);
  assert.match(page.page, /\| A \| 1 \|/);
  assert.match(page.selection, /&lt;script>alert\(1\)&lt;\/script>/);
  assert.match(page.selection, /\[more\]\(https:\/\/example\.org\/more\)/);
  assert.doesNotMatch(page.page + page.selection, /<script|javascript:/);
  assert.match(document.body.innerHTML, /<nav>Menu/, "the page itself is unchanged");
});

test("every language has the same labels, and every label in use exists", () => {
  const languages = readdirSync(new URL("../src/_locales", import.meta.url));
  const labels = (language) => Object.keys(JSON.parse(read(`../src/_locales/${language}/messages.json`))).sort();
  const english = labels("en");
  for (const language of languages) assert.deepEqual(labels(language), english, language);
  const { description } = JSON.parse(read("../brand/brand.json"));
  assert.deepEqual(Object.keys(description).sort(), languages.sort());
  const source = ["background.js", "popup.js", "popup.html"].map((file) => read(`../src/${file}`)).join("\n");
  const used = [...source.matchAll(/(?:\btext\(|data-(?:text|label)=)"(\w+)"/g)].map((match) => match[1]);
  for (const key of used) assert.ok(english.includes(key), key);
});
