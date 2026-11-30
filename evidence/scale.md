# Local scale note

Measured on 2026-11-30 with `node scripts/scale.mjs`: an in-memory SQLite database (node:sqlite) built from the real migrations and filled with synthetic runs. Local laptop, no network, no deployed database. D1 adds network and its own overhead; these numbers bound the query shape, not production latency.

```
seeded 200 workspaces, 2000 releases, 4000 runs, 10000 audit events in 116 ms; average stored bundle 7 KB

| Query | Rows | Mean ms (200 runs) | Plan |
|---|---:|---:|---|
| compare: runs of two builds in one workspace | 4 | 0.027 | SEARCH runs USING INDEX sqlite_autoindex_runs_1 (workspace_id=?); LIST SUBQUERY 1; SCAN json_each VIRTUAL TABLE INDEX 1:; CREATE BLOOM FILTER; USE TEMP B-TREE FOR ORDER BY |
| compare, including JSON.parse of each bundle | 4 | 0.091 | SEARCH runs USING INDEX sqlite_autoindex_runs_1 (workspace_id=?); LIST SUBQUERY 1; SCAN json_each VIRTUAL TABLE INDEX 1:; CREATE BLOOM FILTER; USE TEMP B-TREE FOR ORDER BY |
| releases list: every run of one workspace, parsed | 20 | 0.459 | SEARCH runs USING INDEX sqlite_autoindex_runs_1 (workspace_id=?); LIST SUBQUERY 1; SCAN json_each VIRTUAL TABLE INDEX 1:; CREATE BLOOM FILTER; USE TEMP B-TREE FOR ORDER BY |
| activity: latest 50 audit events of one workspace | 50 | 0.025 | SEARCH a USING INDEX audit_ws (workspace_id=?) |
```

## Indexes used

- Runs of a workspace: the primary key `(workspace_id, run_id)`. The `runs_build` index `(workspace_id, build_id, profile_id, started_at)` exists but the planner prefers the primary key for the current query form.
- Audit log: `audit_ws (workspace_id, id)`.

## First bottleneck

Not the SQL. The list endpoints (`/api/releases`, `/api/activity`, `/api/triage`) load and `JSON.parse` every stored bundle of the workspace, capped at 200 runs. At about 7 KB per bundle that is about 0.4 ms for 20 runs here, so roughly 4 ms at the 200-run cap on this machine, against a 10 ms CPU budget per request on the Workers free plan. The fix when a pilot gets near it: store the per-step attempt results in their own narrow table at import time (still derived from the signed bundle) and page the lists.

## Contribution per paying workspace

Prices from `worker/meter.ts` (checked 2026-11-29): claude-haiku-5-5 at 100 nano-USD per input token and 500 per output token; claude-sonnet-5-5 at 2,000 and 10,000.

Assumptions, none measured (no live call has been made):
- One explanation sends about 2,600 tokens of text (10 KB of evidence at 4 characters per token), a 450-token system prompt and two frames at about 1,000 tokens each: 5,050 input tokens. It returns about 700 output tokens, with a hard limit of 1,500.
- Light use: 10 explanations a month. Heavy use: the 100 a month the team plan is assumed to include.
- Hosting on the Cloudflare free plan costs nothing at this size. Support time is not costed.
- Price: the untested hypothesis of 79 USD per team per month.

| | Per explanation | Light (10/month) | Heavy (100/month) | Contribution at 79 USD |
|---|---:|---:|---:|---:|
| Haiku 5.5 | 0.0009 USD | 0.01 USD | 0.09 USD | 78.99 / 78.91 USD |
| Sonnet 5.5 | 0.0171 USD | 0.17 USD | 1.71 USD | 78.83 / 77.29 USD |
| Worst case reserved, Haiku (full 1,500 output) | 0.0013 USD | 0.01 USD | 0.13 USD | |

So model cost is not what decides the margin. Support and the cost of running a team's own browser runs (which they pay for in their own CI) are.
