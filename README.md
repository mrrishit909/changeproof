# ChangeProof

The same user journey, before and after a release, lined up step by step. A runner you own decides pass or fail; an AI explanation sits beside that result, cites the evidence it used, and can change nothing; a named person signs off.

This repository is a thin working journey on synthetic data. Fernhill Supply is a fictional shop that exists only as a test fixture in `fixture-app/`.

## Quick start

```
npm ci
npm run preview        # builds, applies local D1 migrations, serves http://localhost:8789
```

Open http://localhost:8789 and choose "Open this comparison". No sign-up: you get a disposable sample workspace that expires after a day. `npm run seed` checks that the seed is repeatable against a running server.

## The demo script

1. Build 2291 against build 2304 on the phone profile: step 07 fails. The after frame shows the runner's measured boxes: the Pay button, and `div.promo-bar` on top of it.
2. The lanes show the failed interaction: three attempts, all kept, and no order request on the after build.
3. "Request explanation" replays a recorded answer through the same checks a live one gets. It is labeled as recorded.
4. Record a hold. Approval is unavailable while an assertion has failed.
5. "Rerun on fixed build 2305" imports the committed runner result for the fixed build through the signed import. Everything passes; approve it; share a report link or download the export folder.

## The pieces

| Path | What it is |
|---|---|
| `fixture-app/` | Owned static checkout with three builds chosen by `?build=`: 2291 passes, 2304 fixes a promo bar over the Pay button below 480 px, 2305 is the fix. |
| `runner/` | Node and Playwright. Runs the one reviewed journey against allow-listed targets, keeps every attempt, redacts, signs. |
| `fixtures/evidence.json`, `public/evidence/` | A real run of that runner: 6 runs (three builds at 1280x800 and 390x844), 52 WebP frames (at most 960 px wide) including one per attempt of each retried step, 0.75 MB, plus 44 KB of signed bundles. Committed so the demo never depends on CI artifact storage. |
| `worker/` | Hono Worker: signed import, compare view, explanation job, decision gate, reports. |
| `shared/verdict.ts` | Status, tally, pairing and the approval gate. Used by runner, Worker and frontend. |
| `src/` | React frontend: the "cutting room" workspace. |

## Running the runner

```
npm run runner -- --build 2304 --profile phone-390           # writes runner/out/<run_id>/
npm run runner -- --build 2305 --import local --workspace <workspace id>
npm run evidence:runner                                      # regenerates the committed evidence set
```

The runner starts the fixture app on 127.0.0.1:8799 if it is not already running. `--target` and `--import` take a key from `runner/config.json`, never a URL. `.github/workflows/runner.yml` runs the same command by manual trigger with fixed choice inputs, and `.github/workflows/ci.yml` runs typecheck, unit tests, build and the Chromium e2e with fixtures only. Neither has been pushed or run.

## Fixture mode and live mode

Everything here runs in fixture mode. The explanation text in `fixtures/recorded-explanations.json` was written by hand to the output schema; no model produced it and no API call has been made. Live mode needs a pilot workspace (`node scripts/create-pilot.mjs`, sign in at `/login`) and `ANTHROPIC_API_KEY` in the Worker environment; it then calls `meteredClaude` (the only place the SDK is used) under a 35 USD hard cap. See the pilot section of `DEPLOYMENT.md`.

## Walkthrough, skill and plugin

- `/walkthrough` is a self-guided page showing the sign-off decision with synthetic data: no sign-in, no API call. `walkthrough/standalone.html` is the same page as one file with no network requests, and `walkthrough/ARTIFACT_PROMPT.md` is a prompt to recreate it as a Claude.ai Artifact.
- `.claude/skills/explain-release-failure/SKILL.md` is a Claude Code project skill for the product's review task. Inside this repository: `/explain-release-failure examples/explain-input.json`. It reads files only and needs no API key.
- The repository also installs as a Claude Code plugin (`.claude-plugin/plugin.json`). From a clone: `claude --plugin-dir /path/to/changeproof`, then `/changeproof:explain-release-failure <file>`. Installation has not been verified in an isolated profile.
- `examples/` holds the demo's export (`changeproof-report-2305/`, also zipped) and the skill's example input and reference answer.

More: `ARCHITECTURE.md`, `DATA_SOURCES.md`, `TESTING.md`, `LIMITATIONS.md`, `DEPLOYMENT.md`, `VISUAL_DESIGN.md`, `MOTION_SYSTEM.md`, `CASE_STUDY.md`, `docs/API.md`.

## Tests

```
npm run typecheck
npm test               # Vitest: ledger, verdicts, redaction, runner rules, API and acceptance cases
npm run e2e            # Playwright on Chromium and WebKit against the built app, axe scans, screenshots into evidence/
```

Acceptance cases by test name: "passing assertions stay passing when only cosmetics change", "a failed assertion cannot turn green whatever the explanation says", "a flaky result retains each attempt", "a tampered or unsigned import is refused", "an off-allow-list target is refused" (runner and import).

## Known limits

- The hosted app cannot launch a browser. In the sample, "rerun" imports a committed result; a fresh run needs the local runner or the workflow.
- In live mode the model would receive redacted text, measured geometry and the failing frame pair as images. That request is covered by a mocked-client test only; it has never been sent.
- One journey, one browser engine (Chromium) in the runner. Device profiles are emulated, not real devices.
- Frames are WebP, at most 960 px wide and 200 KB each. Imported frames are stored in D1 as base64.
- Journeys are read only by design (`/journeys`); they change through a reviewed commit that also updates `runner/journeys/reviews.json`. No pilot sign-in or deployment yet. `/pricing` states a price hypothesis (not on sale) and stores pilot interest, with consent, in a private table.

Fonts: Barlow and IBM Plex Mono, self-hosted Latin subsets under the SIL Open Font License (`public/fonts/OFL.txt`).
