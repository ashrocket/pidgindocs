-- An invitation remembers the original recipient and a fixed renewal deadline.
-- Access links are separately signed, with their own non-renewable one-hour expiry.
CREATE TABLE artifact_share_invitations (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  sender_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  created_at_ms INTEGER NOT NULL,
  renew_until_ms INTEGER NOT NULL,
  last_attempt_at_ms INTEGER NOT NULL
);
CREATE INDEX artifact_share_invitations_artifact ON artifact_share_invitations(artifact_id);
