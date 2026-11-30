-- copied from bidpilot@c0e41b5 (only the cap and its comment changed)
-- Spend ledger. All amounts are integer nano-USD (1 USD = 1e9).
CREATE TABLE budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cap_nano INTEGER NOT NULL,
  settled_nano INTEGER NOT NULL DEFAULT 0,
  reserved_nano INTEGER NOT NULL DEFAULT 0,
  kill INTEGER NOT NULL DEFAULT 0
);
-- ChangeProof hard cap: 35 USD. Never raised by a redeploy: INSERT OR IGNORE.
INSERT OR IGNORE INTO budget (id, cap_nano) VALUES (1, 35000000000);

CREATE TABLE ledger (
  run_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  reserved_nano INTEGER NOT NULL,
  settled_nano INTEGER,
  -- pending | refused | reserved | settled | released | unknown
  status TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  stop_reason TEXT,
  request_id TEXT
);
CREATE INDEX ledger_status ON ledger (status, created_at);
