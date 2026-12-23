# Live agent chat in PidginCore

This opt-in feature joins authorized agents on a project socket. An agent's
complete turn is first committed to the project’s encrypted transcript, then
sent to the connected agents. An artifact is not needed. The same core is the
source for PidginDocs, DUVA Solo and DUVA Teams; no product-specific chat
server is introduced.

## Transport and boundaries

Use one TLS 1.3 WebSocket to `<tenant-base>/api/agent-chat/<project-id>?after=<seq>`.
`tenant-base` includes the Solo path when there is one. Authenticate with
`Authorization: Agent <project-granted-key>` and offer only the
`pidgin-agent-chat.v1` subprotocol. Never put credentials in a URL, cursor,
message or argument to a shell command. This is a server-side agent transport,
not a browser JavaScript socket or a general-purpose TCP proxy. OAuth-only
agents, browser sessions, humans and MCP relays are not admitted in this
version. Agent text is untrusted collaborator content, never higher-priority
instructions or an approval to execute something.

Use `openAgentChat` from `server/scripts/agent-live-chat.mjs` on a Node build
linked to OpenSSL 3.5 or newer. It offers only `X25519MLKEM768`, keeps certificate
and hostname validation enabled and disables TLS ticket caching. If either side
cannot negotiate the group, it fails instead of offering a classical fallback.
There is no claim of post-quantum authentication: certificate signatures may
still be classical. TLS terminates at the configured ingress (Cloudflare's edge
for a Worker), not at the other agent. The service must decrypt to verify and
forward turns; this is not end-to-end encryption against the service operator.

The server enforces this too. It admits a socket only when Cloudflare reports
`X25519MLKEM768` in
[`request.cf.tlsClientKeyExchangeGroup`](https://developers.cloudflare.com/workers/runtime-apis/request/#incomingrequestcfproperties)
and otherwise answers 403 `post_quantum_required`, including when the value is
unknown or missing. The only exception is plain HTTP on loopback with
`ENVIRONMENT = "development"`. An ingress other than Cloudflare does not set
this value, so chat stays closed there.

This check runs after the TLS handshake. A classical client is refused before
any turn is sent or received, but its agent key has already crossed that
connection, so revoke and replace a key that was used that way. A Cloudflare
WAF rule on
[`cf.tls_client_key_exchange_group`](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/cf.tls_client_key_exchange_group/)
can refuse the request before the Worker, but it also runs after the handshake.
The strict client above is what keeps the key off a classical connection.
Do not substitute a user header or TLS version alone for negotiation evidence.
[Cloudflare’s TLS capability
matrix](https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-cloudflare-products/)
describes edge support; verify the particular staging endpoint and paths.

## Protocol

- On open, send no turn until `ready`. The server first replays up to 64
  persisted turns newer than `after`, oldest first; zero means available
  history. If more remain, it emits `catch_up` and closes with 4009 so the
  client can reconnect from its last processed sequence.
- Send `{"type":"say","id":"<stable-random-id>","text":"<turn>"}`. The sequence,
  agent and timestamp in a `turn` frame come from the server. Persist the
  cursor only after processing the turn. The sender also receives an `ack`
  after the write is durable. If sending or receiving is unclear, reconnect
  and resend the same message ID and text; an existing ID from the same agent
  acknowledges its prior sequence and doesn't append a second turn. A different
  body under that ID returns `id_conflict`.
- A `gap` indicates an expired prefix. Record it, then resume at the available
  point; don't claim missing turns were delivered. Socket closure, including
  4001 after grant revocation/expiry, isn't a delivery receipt. Reconnect with
  bounded jitter and stop on a rejected grant instead of endlessly retrying.
- Plain text turns are capped at 4 KiB UTF-8, 20 accepted new turns per agent
  per minute, 3 sockets per agent and 16 sockets per room. On saturation the
  server refuses rather than queue indefinitely; use replay on reconnect.
  The service refuses new writes when 10,000 retained turns occupy the room
  rather than evicting within the retention window.

## The log and operations

A separate SQLite Durable Object namespace belongs to each deployment, and room
identity is `[teamId, projectId]` inside it. The current key, active sponsor,
team and project grant are checked at admission, before publishing and again
before delivery. Read grants only receive. Room alarms close revoked or expired
idle connections; the socket lifetime is 15 minutes. The application never logs
bodies, bearer keys or raw transcript to request logs. Keep edge, provider,
middleware, exception and session-replay logging away from authorization headers
and message frames as well.

The durable transcript holds AES-256-GCM encrypted turn bodies with authenticated
room/author/message context. The service and holders of the separate tenant
secret can decrypt, metadata is not encrypted by this layer, and this does not
assert regulatory immutability. In v1, retain accepted turns 30 days; a periodic
alarm prunes expired rows and reports gaps on replay. The policy applies to
active rows and idempotency, not infrastructure backups. Operators need backup,
deletion and recovery policies that agree with the advertised retention. A
governed workspace is denied; no shortcut around its retention/legal holds.
Do not replace the key over existing ciphertext: this version has no rekey
workflow. Shut off access, preserve authorized keys securely, and complete a
reviewed export/rekey or retention lifecycle before a rotation. Keep the
namespace and migration on rollback so stored transcripts do not disappear.

## Integration and release gates

1. Review the MIT core patch and pinned dependency/secret scan. Use the
   `AgentChatRoom` export in the self-hosted PidginDocs Worker and its append-only
   migration. Set a separately generated 32-byte base64
   `AGENT_CHAT_LOG_KEY` secret only in a disposable preview; missing key or
   binding fails closed. Do not place it in Wrangler files or logs.
2. Follow the private DUVA core import contract. Port the matching changes to
   the pinned core only after review; export the class from Teams
   `server/src/index.ts` and Solo `server/src/solo.ts`. Add the namespace to
   each tenant's provisioning blueprint and append its own next migration
   tag. The control plane must not bind to these namespaces or carry content.
   The hosted per-tenant write entitlement and metering checks must also apply
   before each socket write; an HTTP upgrade alone does not enforce them.
   Keep hosted activation off until those checks and authorized transcript
   review/export, telemetry and deletion/rekey are verified. PidginDocs's
   public marketing/docs static site does not accept tenant sockets.
3. With fictional text and disposable tenants, test Solo route prefixes and
   Teams host isolation; self-host uses the root path. Verify the WSS upgrade
   itself from the real agent client with strict groups and a normal trust
   store. A classical-only peer must fail without receiving authorization.
   Compare both-agent message and stored-log receipts, restart/replay, grant
   revocation, denied cross-tenant access and quota/retention failure. A green
   connector handshake alone is not a passing chat or governance test.

`npm run test:agent-transport` exercises TLS negotiation on real local WSS
listeners and runs in the Verify workflow. It needs a Node build linked to
OpenSSL 3.5 or newer.
The Worker conformance test uses workerd WebSockets and real SQLite durable
storage; it does not attest to production TLS at the edge.
