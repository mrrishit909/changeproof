# ChangeProof: working notes for Claude Code

Commission and plan: `~/Projects/five-builds-studio/FIVE-BUILDS.md` (section 3) and `PLAN.md`. Design: `design/changeproof/brief.md`, `prototype.html`, `design/REVIEW.md` items 2, 7 and 8. API contract: `docs/API.md`.

## Domain invariants (tests enforce these; do not weaken them)

- Only imported runner data decides pass or fail. No table has a status column: `stepStatus()` in `shared/verdict.ts` derives pass, flaky, fail or not reached from the stored attempts on every read. `runs` rows cannot be updated (trigger).
- A run enters only through `importBundle()` in `worker/bundle.ts`: HMAC-SHA256 over the exact body, strict schema (an extra field is refused), target origin on the allow-list, dedupe by run ID, never overwrite, a build ID never moves to another commit.
- The public demo key in `shared/demo-key.ts` signs only `fixtures/evidence.json` and is accepted only by the seed and the demo rerun. `POST /api/imports` accepts `IMPORT_SECRET` and nothing else.
- The runner executes only the journey committed in `runner/journeys/`, only against targets named in `runner/config.json`. It takes no URL, script or command from arguments, issues, request bodies or model text. Every attempt is kept. Cookies, auth headers, bodies and card fields are never recorded.
- Model output passes `checkExplanation()` before it is stored: a cited frame or event ID that does not exist rejects the whole answer. Model text is rendered as text and has no path to a run, a status or the decision gate.
- The approval gate (`gate()` in `shared/verdict.ts`) reads imported runs and who is asking. A failed or not-reached assertion blocks approval. Self-approval is blocked unless an owner turns the setting on. The approver's name is stored with the decision.
- A report is an immutable sanitized snapshot behind a derived token (only its hash is stored), with expiry and revocation. One renderer (`reportHtml`) serves the link and the export folder.
- Every query is scoped by the session's `workspace_id`. Reader role cannot mutate. Decisions and settings check `version` (409 on mismatch). Mutations write an audit event.
- All text is untrusted: Zod on every body, 16 KB cap (3 MB for imports), React text rendering only, never `dangerouslySetInnerHTML`, CSP on static files, the app shell and the report.
- `pilot_interest` is write-only from the web: one public POST that requires consent, and no route that reads it. Prices on `/pricing` are a hypothesis and say so.
- Frames on screen at once (the selected pair, the strip) load eagerly and decode before paint; everything else is lazy. An e2e test checks they are painted in every mode.
- A journey runs only if its source hash matches `runner/journeys/reviews.json`. The web app shows journeys and targets read only and has no route that accepts one.
- Triage (`new`, `known`, `accepted_risk`) is a person's note on a recorded failure, set by owner or reviewer and audited. It never changes a result or opens the gate.
- Live requests are built from redacted text first, then at most two masked frames under 300 KB. `worker/live.test.ts` mocks the client; nothing in the test suite reaches the network.
- Recorded output is always labeled "Recorded example, not a live analysis". A missing key, timeout, refusal, truncation, malformed or uncited answer ends a job as `failed`.

## Run

`npm run preview` (build + local D1 + Worker on 8789, inspector 9239), `npm test`, `npm run e2e`, `npm run typecheck`, `npm run runner -- --build 2305` (fixture app on 127.0.0.1:8799). Details in `README.md`.

## Source policy

- Migrations: add a new numbered file. Never edit an applied one.
- `worker/meter.ts` is the only module that may import the Anthropic SDK. Do not rewrite `meter.ts` or `lib.ts` (copied from bidpilot, see their first line).
- Evidence is generated: `npm run evidence:runner` rewrites `fixtures/evidence.json` and `public/evidence/`. Commit both together, then check `fixtures/recorded-explanations.json` still cites IDs that exist (`npm test` does).
- A journey changes only by editing `runner/journeys/` in a reviewed commit.
- No ORM, state library, UI kit or CSS framework. Plain CSS with the brief's tokens.
- The characters U+2014 and U+2015 must not appear anywhere (files, copy, commits).
- No invented customers, logos, testimonials or performance numbers. Fernhill Supply stays visibly fictional.

## Budget boundary

- Hard cap for this product: 35 USD, in `migrations/0001_ledger.sql`. Smoke stage 2 USD. Nothing has been spent; no live call has ever been made.
- Never export an API key into the shell or the Claude Code process. The key lives only in the Worker environment (`.dev.vars` locally, `wrangler secret` when deployed).
- The public demo never makes a paid call, with or without a key. Tests and CI are fixtures only.
- Do not deploy, push or create a remote without the owner asking.

## Release checklist

1. `npm run typecheck`, `npm test`, `npm run e2e` all green on Chromium and WebKit.
2. Open the screenshots in `evidence/` and read them: landing and workspace at 1440, 1024, 768, 390 and 360.
3. Replace the placeholder `database_id` in `wrangler.jsonc`; apply migrations to a disposable D1 first.
4. Set `SESSION_SECRET` and `IMPORT_SECRET` as secrets (the API key only when live mode is being enabled).
5. After deploy: check `/`, a refresh on `/compare`, the demo journey, a report link, its export, a 404, and that no paid call happened.
6. Record the commit, migration state, URL and spend in `five-builds-studio/STATE.json`.
