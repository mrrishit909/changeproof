# ChangeProof API

Same-origin JSON under `/api/*`. Errors are `{ "error": { "code", "message", ... } }`. Bodies are validated with Zod and capped at 16 KB (3 MB for `/api/imports`). Non-GET requests with a foreign `Origin` are refused (403 `cross_origin`).

Auth is a signed httpOnly `cp_session` cookie (SameSite=Lax), except where noted. Role and membership are re-read from the database on every request. Every query is scoped to the session's workspace. Roles: `owner`, `reviewer`, `reader` (read only).

## Demo workspace

| Method and path | Auth | Notes |
|---|---|---|
| `POST /api/demo/start` `{ role? }` | none | Creates a disposable workspace (24 h), seeds members and imports builds 2291 and 2304 from the committed evidence through the signed import. 201 `{ workspace_id, member, counts }`. 503 `demo_full`. |
| `POST /api/demo/reset` | demo | Idempotent reseed. Same `counts` every time. |
| `POST /api/demo/actor` `{ member_id }` | demo | Switch to another seeded member to try a role. |
| `GET /api/session` | any | Workspace, member, members, `analysis_mode` (`recorded` or `live`), `recorded_label`. |

## Pilot sign-in

| Method and path | Notes |
|---|---|
| `POST /api/login` `{ workspace_id, invite_code }` | No session needed. 200 sets the session cookie (kind `pilot`, 7 days). 401 `bad_login` with one message for a wrong code, an unknown workspace and a sample workspace. 429 `rate_limited` after 5 attempts per address and workspace in 15 minutes. The code is compared as a SHA-256 digest against every member row. |
| `POST /api/logout` | Clears the cookie. |
| `POST /api/workspace/runner-secret` | Pilot owner only (403 `pilot_only`, `forbidden`). Returns `{ workspace_id, secret }`: the HMAC key this workspace's runner signs imports with. Audited as `runner_secret.view`. |

A pilot workspace starts empty and is always in live mode. `GET /api/compare` and `GET /api/activity` carry `live: { available, reason, message, model }`; when `available` is false, `POST /api/explanations` answers 409 `live_unavailable` with the same `reason` (`no_key`, `kill_switch`, `cap_reached`, `stale_prices`, `ledger_unavailable`) and creates no job. The sample workspace is always recorded (`reason: "demo"`), whatever is bound. Product-wide budget figures are not returned to any workspace.

## Pilot interest

`POST /api/pilot-interest` `{ email, organisation, plan: "team" | "agency", note?, consent: true }`. Public, no session. 201 `{ stored: true }`; 400 without consent or with a malformed email; 503 `list_full` past 5,000 rows. Rows live in the private `pilot_interest` table (a row cannot exist without consent). No route of any kind reads the table back.

## Signed import (the runner's only way in)

`POST /api/imports`. No cookie. Headers: `X-ChangeProof-Signature: sha256=<hex HMAC-SHA256 of the exact body>`, `X-ChangeProof-Workspace: <id>`. The key is the workspace's own runner secret (it signs for that workspace only) or the operator's `IMPORT_SECRET`. Allowed target origins are the fixture app, `OWNED_PREVIEW_ORIGIN`, and the origins configured for that workspace when it was created. Body: a `changeproof.bundle/1` document (schema in `worker/bundle.ts`, type in `shared/verdict.ts`).

Stored per run, immutably: commit SHA, build ID, browser and device profile, fixture version, journey ID, version and source hash, every step's action, assertion text, attempts (result, error, duration, time), console and network summaries, frame references (ID, SHA-256, size), runner-measured boxes, start and finish times, the signature.

| Result | Meaning |
|---|---|
| 201 `{ run_id, build_id, profile_id, duplicate: false, frames_stored }` | Stored. |
| 200 `{ ..., duplicate: true }` | Same run ID with identical results: stored once. |
| 401 `unsigned`, `bad_signature` | No signature, altered after signing, or wrong secret. Checked before anything else. |
| 400 `malformed`, `bad_frame` | Not the schema (strict: unknown fields are refused), or a frame that is not a WebP image of the stated size and hash (limit 200 KB). |
| 422 `target_not_allowed` | The run's target origin is not the fixture app or the configured `OWNED_PREVIEW_ORIGIN`. |
| 422 `contains_secret` | A console, network or error text still looks like a credential, card number or email. |
| 409 `run_id_conflict`, `build_commit_mismatch` | A stored run is never overwritten; a build ID never moves to another commit. |
| 404, 413, 503 `imports_disabled` | Unknown workspace, body over 3 MB, no `IMPORT_SECRET` on the server. |

Audit events: `run.import`, `run.import_refused`.

## Reads

| Path | Returns |
|---|---|
| `GET /api/releases` | Builds with commit facts, per-profile tallies derived from imported runs, and the decision. |
| `GET /api/compare?before=<build>&after=<build>` | Both releases, their runs (frames carry a `url`), the approval `gate` `{ ok, reasons, cautions }` for the caller, `settings`, the latest explanation job per profile for the exact pair of runs, and whether the demo rerun is available. 404 if either build has no run. |
| `GET /api/frames/:run/:frame` | WebP image of a frame that arrived inside an import, for its workspace only. Frames of the committed set are static files under `/evidence/`. |
| `GET /api/activity` | Reviewed journey, allowed targets, imported runs, audit log, jobs, usage. `budget` is null unless the caller is an owner. |

Pass, flaky, fail and not reached are never stored. Both the server and the client derive them from attempts with `stepStatus()`.

## Journeys, run detail, triage

| Method and path | Notes |
|---|---|
| `GET /api/journeys` | Read only. The committed journey (steps, action and assertion text, selectors, measured target), its review record (`reviewed_by`, `reviewed_on`, `reviewed_commit`, source `sha256`), the runner's allow-listed targets and limits. There is no write route for journeys, targets or scripts. |
| `GET /api/runs/:id` | One imported run in full: every step, every attempt with its result, error, duration, start time and its own frame (`attempts[].frame`, kept for each attempt of a step that needed more than one), plus triage rows and `explanations` (jobs that involved the run, with `latency_ms` from the ledger; null in recorded mode). Console lines and requests carry the `attempt` they happened in. |
| `GET /api/triage` | Every failed or flaky step across imported runs with its triage state (`new` when untouched). |
| `PUT /api/runs/:id/steps/:n/triage` `{ version, state: "new" | "known" | "accepted_risk", note? }` | Owner or reviewer (403 for reader). 422 `not_a_failure` unless the runner recorded that step as failed or flaky; 422 `note_required` for `accepted_risk` without a note; 409 on a stale `version` (0 when never triaged). Audit: `triage.set`. Triage never changes a result or the approval gate. |

## Jobs

Both job endpoints take a client `idempotency_key` (8 to 64 URL-safe characters), return 202 `{ job, reused }`, and reuse the existing job for a repeated key or an identical job still in flight. Poll `GET /api/jobs/:id`. `POST /api/jobs/:id/cancel` cancels a queued or running job (409 `already_finished`). States: `queued`, `running`, `reviewable`, `failed`, `cancelled`.

`POST /api/explanations` `{ idempotency_key, before_run, after_run }` (owner or reviewer). Code selects and redacts the evidence (`buildEvidence`); in live mode the first failing step's frame pair (at most two WebP frames, each under 300 KB, already masked and downscaled by the runner) is added as image blocks after the redacted text. The model answers in the `Explanation` schema (prompt `explain-v4`), and `checkExplanation` first drops `possible_explanation` from an `insufficient_evidence` answer, then rejects what is left if it misses the schema (`malformed`), if a prose field contains a web address or host name, a command line, markup or program code (`unsafe_text`, with `rule`: `url`, `shell`, `script` or `code_format`, and the `field`), if a cited ID was not shown to the model (`unknown_evidence_id`), if it cites nothing (`uncited`), or if an ID written inside a sentence was not shown (`unknown_id_in_prose`). The prompt states these rules and the length limits. The runner's own wording ("page.click: Timeout ...") and ordinary sentences are not commands; a backtick is refused only in `suggested_next_check`. Untrusted text is entity- or unicode-escaped before it is placed inside a prompt tag. The result carries `latency_ms` for a live request. Result: `{ explanation, sent, before_run, after_run, run_id, model, prompt_version, recorded }`. Recorded mode feeds a committed answer through the same check and exists only for the committed runs. Failure codes: `unknown_evidence_id` and `unknown_id_in_prose` (with `rejected_ids`), `uncited`, `unsafe_text` (with `rule` and `field`), `malformed` (with `detail` naming the schema path, `not_json` or `no_text_block`), `no_recording`, `nothing_to_explain`, `not_comparable`, `no_key`, `cap_reached`, `kill_switch`, `stale_prices`, `prompt_too_large`, `timeout`, `refusal`, `truncated`, `provider_error` (with `kind`, `status`, `ledger_status`). A failed job never carries an explanation. A response that arrives is always settled on the ledger, whatever is wrong with its content.

`POST /api/reruns` `{ idempotency_key, build: "2305" }` (demo only; 422 `runner_required` elsewhere). Imports the committed runs of the fixed build through the signed import.

## Decisions and settings

`POST /api/releases/:build/decision` `{ version, decision: "approved" | "held" | "none", baseline_build?, reason? }` (owner or reviewer; 403 for reader).

- `approved` needs `baseline_build` and an open gate: 422 `not_approvable` with `reasons` when an assertion failed or was not reached, the runs are not comparable, or the caller wrote the commit and self-approval is off. 422 `reason_required` when an assertion passed only after a retry and no reason is given.
- `held` needs a reason. `none` withdraws the decision.
- 409 `version_conflict` with `current_version` on a stale `version`. The approver's name is stored with the decision. Audit: `release.approve`, `release.hold`, `release.clear_decision`.

`PATCH /api/settings` `{ version, allow_self_approval }` (owner only, 409 on stale version). Audit: `settings.self_approval`.

## Reports

| Method and path | Notes |
|---|---|
| `POST /api/reports` `{ idempotency_key, before, after, expires_in_days: 1 | 7 | 30 }` | Owner or reviewer. Freezes a sanitized snapshot. 201 `{ id, token, path, expires_at }`; the same key returns the same report. |
| `GET /api/reports` | List with `state` (`active`, `expired`, `revoked`) and `path`. |
| `POST /api/reports/:id/revoke` | 409 `already_revoked`. |
| `GET /api/reports/:id/export.zip` | The static export folder: `index.html`, `report.json`, `frames/*.webp`. Opens from disk. |
| `GET /r/:token` | Public, no session. The report as HTML. 404 unknown, 410 expired or revoked. |
| `GET /r/:token/frames/:run/:frame.webp` | Only frames named in that snapshot. |

A snapshot holds: builds and commits, the decision with the approver's name, the runner verdict, per-step results with attempts, key frames, and any accepted explanation with its recorded label. It never holds console or network detail, addresses, member emails, the commit author or signatures. Only the SHA-256 of the token is stored.

## Operator routes

Not part of any workspace and never linked from the app. Both return 404 unless the `ADMIN_TOKEN` secret is set, and 401 unless `X-Admin-Token` matches it (digests are compared). No session is involved.

`GET /api/admin/ledger`: `{ budget, by_status, recent (50), key_configured }` for the product-wide spend ledger.

`POST /api/admin/eval` `{ run_id, model, input }` (body up to 64 KB). `input` is the `input` object of an evaluation case; only `input.bundles.before` and `input.bundles.after` are read, each a `changeproof.bundle/1` document (a console line or request without an `attempt` keeps none: the model is told it was "not recorded"). The request to the model is built by the same code as a live explanation (`buildEvidence`, `EXPLAIN_SYSTEM`, the `Explanation` schema, 1,500 output tokens) with purpose `eval`, text only. The answer goes through `checkExplanation`. Nothing is imported or stored except the ledger row.

| Result | Meaning |
|---|---|
| 200 `{ ok: true, output, validation, raw, model, prompt_version, cost_nano, latency_ms, sent }` | `raw` is the parsed model answer. `output` is the answer after the gate with a `_meta` block (latency, tokens, model), or `null` when the gate rejects it; `validation` says why: `code` (`malformed`, `unsafe_text`, `unknown_evidence_id`, `uncited`, `unknown_id_in_prose`) plus `rule`, `field` and `unknown_ids` where they apply. |
| 200 `{ ok: false, reason, detail, cost_nano, latency_ms }` | `refusal`, `truncated` or `malformed` on the model side. For `malformed`, `detail` names what was wrong (`schema: observed_failure.text too_big`, `not_json`, `no_text_block`), never the text. The call is settled. |
| 402 `{ error: { code } }` | The paid call was refused: `duplicate_run`, `cap_reached`, `kill_switch`, `no_key`, `stale_prices`, `unknown_model`, `prompt_too_large`, `ledger_unavailable`. No request was sent. |
| 422 `not_comparable`, `nothing_to_explain` | The live step would not call the model for this pair. |
| 502 `{ error: { code: "provider_error", kind, status, ledger_status } }` | The request failed. `kind` is the SDK error class or `timeout`, `status` the HTTP status if there was one. `ledger_status` is `released` for a 4xx (nothing billed) and `unknown` otherwise (reservation held). The same `kind status` is on the ledger row as `error_kind`. No provider text is returned or stored. |
