-- Triage: a person's note on a failed or flaky step of one imported run. It never changes a result or the approval gate.
CREATE TABLE triage (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  step_n INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('new','known','accepted_risk')),
  note TEXT,
  set_by TEXT NOT NULL,                                -- member id
  set_name TEXT NOT NULL,
  set_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,                  -- optimistic concurrency
  PRIMARY KEY (workspace_id, run_id, step_n)
);
ALTER TABLE pilot_interest ADD COLUMN organisation TEXT;
