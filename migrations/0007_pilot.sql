-- Pilot path. Fixed-window counters for sign-in, and the extra owned origins a pilot workspace's runs may target.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,   -- unix seconds
  count INTEGER NOT NULL
);
-- JSON array of bare origins, set by the operator when the workspace is created (scripts/create-pilot.mjs --origin).
-- The fixture app's origin is always allowed in addition. NULL means no extra origin.
ALTER TABLE workspaces ADD COLUMN allowed_origins TEXT;
