-- Artifact page comments: a top-level comment can be pinned to a passage or to a
-- spot on the page, and a thread can be resolved and reopened.
-- The anchor follows the W3C Web Annotation TextQuoteSelector: the exact quoted
-- text plus a few characters on each side, so a passage that appears twice is
-- still found. anchor_point pins a comment to a spot instead: JSON
-- {"path":"1/0/3","x":0.4,"y":0.2,"px":0.5,"py":0.1}, the element's child-index
-- path from the body and the spot within it, with the spot on the whole page as a
-- fallback. A comment with neither is about the whole page.
-- resolved_by_user_id and resolved_at are set while status is 'resolved'.
ALTER TABLE resource_comments ADD COLUMN anchor_quote TEXT;
ALTER TABLE resource_comments ADD COLUMN anchor_prefix TEXT;
ALTER TABLE resource_comments ADD COLUMN anchor_suffix TEXT;
ALTER TABLE resource_comments ADD COLUMN anchor_point TEXT;
ALTER TABLE resource_comments ADD COLUMN resolved_by_user_id TEXT REFERENCES users(id);
ALTER TABLE resource_comments ADD COLUMN resolved_at TEXT;
