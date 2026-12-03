# Deployment

Target: Cloudflare Workers (free plan), one Worker with static assets and one D1 database. Nothing has been deployed yet; these steps are written from the configuration, not from a completed deploy.

## Secrets and settings (names only)

| Name | Where | Purpose |
|---|---|---|
| `SESSION_SECRET` | Worker secret | Signs session cookies and derives report tokens |
| `IMPORT_SECRET` | Worker secret, and `CHANGEPROOF_IMPORT_SECRET` in the runner's environment | HMAC key for signed imports |
| `OWNED_PREVIEW_ORIGIN` | Worker variable, optional | The one extra origin imported runs may have targeted |
| `ANTHROPIC_API_KEY` | Worker secret, only when live mode is deliberately enabled | Live explanations for pilot workspaces |
| `CLAUDE_MODEL` | Worker variable, optional | Set to `claude-sonnet-5-5` in `wrangler.jsonc`; the code default is `claude-haiku-5-5` |

Never put a value in `wrangler.jsonc`, a workflow file or the shell history. Locally they live in the git-ignored `.dev.vars`.

## First deploy and redeploy

```
npx wrangler login
scripts/deploy.sh
```

The script is idempotent: it runs typecheck, tests and build, creates the D1 database if missing and writes its ID into `wrangler.jsonc`, applies migrations remotely, deploys, sets `SESSION_SECRET` and `IMPORT_SECRET` to random values only if they are absent (never printing them), then requests `/`, `/compare`, an unknown route and two API routes and prints the status codes. It refuses to run when not logged in. Commit the `database_id` change it makes.

After it: open the sample journey, a report link, its export, and confirm the ledger shows no settled spend.

## Rollback

- Code: `npx wrangler rollback` returns the Worker to the previous version; or check out the previous commit and run `scripts/deploy.sh`.
- Data: migrations are additive (new tables and columns only), so the previous code runs against the newer schema. Do not write a down migration; restore instead. Before a risky migration take `npx wrangler d1 export changeproof --remote --output backup.sql`; D1 Time Travel (`npx wrangler d1 time-travel restore changeproof --timestamp <iso>`) restores to a point in time.
- Imported runs are immutable, so a rollback never needs to repair results.

## Pilot workspaces

A pilot workspace is created by hand. It starts empty, never expires on its own, and is the only kind of workspace that can make a live (paid) explanation.

1. Create it: `node scripts/create-pilot.mjs "Workspace name" "Owner name" --remote` (add `--origin https://preview.customer.example` if the customer's runner targets their own preview; the fixture app is always allowed). The script prints the workspace ID and the invite code once. Only the SHA-256 of the code is stored.
2. Send both values to the owner. They sign in at `/login` (workspace ID plus invite code; 5 attempts per address and workspace in 15 minutes; a session lasts 7 days).
3. On the Runs screen the owner sees the workspace ID and can show the runner secret for that workspace. It is derived from `IMPORT_SECRET` and the workspace ID, so it signs imports for that workspace only. Rotating `IMPORT_SECRET` rotates every workspace's runner secret at once; there is no per-workspace rotation yet.
4. The runner posts signed results: `CHANGEPROOF_IMPORT_SECRET=<runner secret> npm run runner -- --build <build> --import production --workspace <workspace id>`, once for the before build and once for the after build. `production` is the import destination named in `runner/config.json`.
5. In the app: Releases, Compare these builds, Request explanation (one metered call to the model in `CLAUDE_MODEL`), then record the decision and share a report.

Live explanation is off, with the reason shown on the comparison screen, when no API key is bound, the kill switch is on, the cap is reached, the price table is stale or the ledger cannot be read. To stop all paid calls at once: `npx wrangler d1 execute changeproof --remote --command "UPDATE budget SET kill = 1"`.

To delete a pilot workspace and everything in it (there is no button yet), for its workspace ID:

```
for t in audit_events reports jobs triage frame_blobs runs releases members; do
  npx wrangler d1 execute changeproof --remote --command "DELETE FROM $t WHERE workspace_id = '<WORKSPACE_ID>'"
done
npx wrangler d1 execute changeproof --remote --command "DELETE FROM workspaces WHERE id = '<WORKSPACE_ID>'"
npx wrangler d1 execute changeproof --remote --command "DELETE FROM rate_limits WHERE key LIKE '%:<WORKSPACE_ID>'"
```

Report links for that workspace stop working with it. Ledger rows keep the workspace ID as a prefix of `run_id` and carry no customer content; keep them for reconciliation.

## Data deletion and retention for a pilot customer

- Demo workspaces expire after 24 hours and are swept on the next demo start.
- To delete a pilot workspace: delete its rows from `audit_events`, `reports`, `jobs`, `triage`, `frame_blobs`, `runs`, `releases`, `members`, then `workspaces` (this is `wipeWorkspace()` in `worker/domain.ts`; there is no button for it yet). Revoke its report links first if any were shared.
- To delete one person's details: `DELETE FROM pilot_interest WHERE email = ?`, and remove or rename their `members` row. Their name stays on past decisions unless those releases are deleted too; say so when asked.
- Retention: there is no automatic pruning of pilot runs yet. Until there is, agree a period with the customer and delete by `imported_at` by hand.

## The manual runner workflow

`.github/workflows/runner.yml` is started by hand (workflow_dispatch) with two fixed choice inputs: the fixture build and the device profile. There is no free-text input, so nothing typed into GitHub can become a URL or a command. It installs Chromium, lets the runner start the owned fixture app on loopback, runs the reviewed journey, and uploads `runner/out/` (the signed bundle and its frames).

Storage: a public repository's artifacts count against a 500 MB account-wide allowance. One manual run executes up to two device profiles. Each writes 8 to 11 WebP frames of roughly 15 KB and a bundle of about 200 KB that carries the same frames inline, so a workflow run uploads under 1 MB. Retention is 3 days, so even 100 manual runs in a 3-day window stay under 100 MB. The CI workflow uploads artifacts only on failure, also for 3 days. The demo never reads artifact storage: the evidence it shows is committed in `public/evidence/`.

To import a workflow run: download the artifact, then `POST` its `bundle.json` to `/api/imports` with the `sha256=` value from `signature.txt` and the workspace header (see `docs/API.md`). The workflow signs only if the repository secret `CHANGEPROOF_IMPORT_SECRET` is set.
