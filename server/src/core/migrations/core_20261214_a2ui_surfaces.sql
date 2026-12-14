-- A2UI v1.0 surfaces (agent-described forms) in composed messages.
-- Each surface sits at a message_blocks position whose kind is 'markdown' and
-- whose text is the surface's plain-language summary, so every older reader
-- (native apps, search, audio, exports) still shows a readable fallback.
-- action holds the A2UI renderer-to-agent message the person sent from the
-- surface; data_model holds the form values sent with it.
CREATE TABLE message_a2ui_surfaces (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  surface_id TEXT NOT NULL,
  messages TEXT NOT NULL CHECK (json_valid(messages)),
  send_data_model INTEGER NOT NULL DEFAULT 0 CHECK (send_data_model IN (0, 1)),
  action TEXT CHECK (action IS NULL OR json_valid(action)),
  data_model TEXT CHECK (data_model IS NULL OR json_valid(data_model)),
  acted_at TEXT,
  PRIMARY KEY (message_id, position),
  UNIQUE (message_id, surface_id)
);
