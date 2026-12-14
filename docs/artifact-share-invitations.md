# Artifact invitations by email

Private personal artifacts can be shared with a named email recipient through
`POST /api/artifacts/:id/share` with `{"recipient_email":"reader@example.com"}`,
or the `pidgin_share_artifact` MCP tool with the same optional argument. Sending
an invitation is an explicit sender action. The artifact remains private.

Every emailed link expires exactly one hour after it is created. On the expired
page, **Email me a new link** sends a newly signed link to the original recipient.
The old link remains expired. Neither the recipient address nor the replacement
access link is returned to an anonymous visitor. A plain page visit does not send
mail; this prevents mail scanners and previews from triggering resends.

Resends end exactly seven days after the original invitation. Resending never
moves that deadline. The page then says **Ask the sender to invite you again.**
A link issued just before the deadline retains its full hour of access. The
sender can issue a new invitation with a new seven-day window.

Invitations require the existing mail provider configuration. Applying
`core_20261130_artifact_share_invitations.sql` adds the recipient and deadline
records. Editions that apply their own migration directory must include this
schema before enabling the feature. No host, credential, or recipient data is
part of the migration.

Access tokens use a separate HMAC domain and a fresh nonce. Their expired
signatures prove only which stored invitation may be re-emailed. Resource
ownership, sender status, edition access policy, and personal-artifact scope are
checked again. Deleting an artifact deletes its invitation records. Team and
sign-in-only editions cannot use these invitations to bypass membership.

Resends use a conditional D1 update for a one-minute cooldown, including failed
delivery attempts. Concurrent clicks cannot both claim the same cooldown.
Sending a new invitation is limited to twenty attempts per sender per hour.
Provider failures do not report success or revive the original link. A failed
initial invitation is revoked, including when the provider response is uncertain.

Existing share calls without `recipient_email` retain their existing behavior:
public and team URLs remain stable; personal private links last one hour and
have no email recovery. There is no recipient to infer from those older links.
Documents and account sign-in links are outside this artifact-specific change.

The expired, sent, failed, cooldown, and ended pages use stored English, Russian,
Swedish, and Spanish catalogs, respect `WEB_LANGUAGES`, and require no JavaScript.
Responses containing access links or invitation pages are private and not stored
in browser caches.

## Verification

`artifact-share-invitations.test.ts` uses real D1 migrations and R2 storage,
with only the external email delivery stubbed. It checks the one-hour and
seven-day boundaries, fresh tokens, original-recipient binding, concurrent
requests, delivery failure, signature tampering, sender suspension, deletion,
MCP use, team restrictions, language catalogs, and existing unaddressed links.

Run it with the core conformance configuration, then run TypeScript and both
the legacy and conformance suites. No production email is necessary for these
checks. A deployment and real recipient delivery are separate release checks.
