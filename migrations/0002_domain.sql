-- ChangeProof domain. Every row belongs to one workspace. Times are ISO 8601 UTC text; *_on columns are dates.

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('demo','pilot')),  -- demo rows are disposable and resettable
  created_at TEXT NOT NULL,
  expires_at TEXT,                                     -- demo workspaces are swept after this
  allow_self_approval INTEGER NOT NULL DEFAULT 0,      -- off by default: a commit author cannot sign off their own release
  version INTEGER NOT NULL DEFAULT 1                   -- optimistic concurrency on settings
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,                                          -- compared with the commit author for the self-approval rule
  role TEXT NOT NULL CHECK (role IN ('owner','reviewer','reader')),
  invite_hash TEXT,                                    -- SHA-256 of the invite code; null for demo actors
  PRIMARY KEY (workspace_id, id)
);

-- One row per build that has at least one imported run. Commit facts come from the first signed import and never change.
CREATE TABLE releases (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  build_id TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL,
  committed_on TEXT NOT NULL,
  message TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  first_imported_at TEXT NOT NULL,
  -- the human release decision; null means none recorded
  decision TEXT CHECK (decision IN ('approved','held')),
  baseline_build_id TEXT,
  decided_by TEXT,                                     -- member id
  decided_name TEXT,                                   -- the approver's name as it was when they decided
  decided_at TEXT,
  decision_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,                  -- optimistic concurrency on the decision
  PRIMARY KEY (workspace_id, build_id)
);
CREATE TRIGGER releases_commit_immutable BEFORE UPDATE OF build_id, commit_sha, author_name, author_email, committed_on, message, change_summary ON releases
BEGIN SELECT RAISE(ABORT, 'commit facts of a release are immutable'); END;

-- An imported run. The signed bundle text is stored whole and is the only source of assertion results.
-- There is no status column anywhere: pass, flaky, fail and not reached are derived from the attempts on every read.
CREATE TABLE runs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  build_id TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  browser TEXT NOT NULL,
  fixture_version TEXT NOT NULL,
  journey_id TEXT NOT NULL,
  journey_version INTEGER NOT NULL,
  target_key TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  bundle_sha256 TEXT NOT NULL,
  signature TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  bundle TEXT NOT NULL,                                -- frames carry id, hash and size here; pixels are not in this column
  PRIMARY KEY (workspace_id, run_id)
);
CREATE INDEX runs_build ON runs (workspace_id, build_id, profile_id, started_at);
CREATE TRIGGER runs_immutable BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'imported runs are immutable'); END;

-- Pixels for frames that arrived inside a signed import. Frames of the committed evidence set are static assets instead.
-- Ceiling: 200 KB per frame as base64 text in D1; move to object storage if a pilot outgrows it.
CREATE TABLE frame_blobs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  frame_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes <= 200000),
  data TEXT NOT NULL,
  PRIMARY KEY (workspace_id, run_id, frame_id)
);
CREATE TRIGGER frame_blobs_immutable BEFORE UPDATE ON frame_blobs BEGIN SELECT RAISE(ABORT, 'imported frames are immutable'); END;

CREATE TABLE jobs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,                                    -- the client's idempotency key
  kind TEXT NOT NULL CHECK (kind IN ('explain','rerun')),
  status TEXT NOT NULL CHECK (status IN ('queued','running','reviewable','failed','cancelled')),
  input TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('recorded','live')),
  error TEXT,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX jobs_recent ON jobs (workspace_id, kind, created_at);

-- A shareable report is an immutable, sanitized snapshot. Only the SHA-256 of its token is stored.
CREATE TABLE reports (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  before_build_id TEXT NOT NULL,
  after_build_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  snapshot TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TRIGGER reports_snapshot_immutable BEFORE UPDATE OF snapshot, token_hash, expires_at ON reports BEGIN SELECT RAISE(ABORT, 'report snapshots are immutable'); END;

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX audit_ws ON audit_events (workspace_id, id);

CREATE TABLE pilot_interest (                          -- private; never served by a public route
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, email TEXT NOT NULL, note TEXT, consent INTEGER NOT NULL CHECK (consent = 1)
);
