# Architecture

One Cloudflare Worker (Hono) serves the built React frontend and same-origin `/api/*`. One D1 database holds everything. Nothing is shared at runtime with any other product. A separate Node and Playwright runner lives in this repository and talks to the Worker only through a signed import.

## Data flow

```
fixture-app/ (owned)  <--  runner/run.ts  --signed bundle-->  POST /api/imports  -->  D1 runs (immutable)
                             reviewed journey only               HMAC, strict schema,         |
                             allow-listed target only            allow-listed origin,         v
                                                                 dedupe by run ID      shared/verdict.ts
                                                                                       status, tally, pairing, gate
                                                                                              |
                     explanation job (worker/explain.ts)  <-- redacted evidence --------------+--> screens, report
```

1. `runner/run.ts` runs the journey in `runner/journeys/` (refused unless its hash matches `reviews.json`) against a target named by key in `runner/config.json`. It records every attempt, redacts, stores frames as WebP at most 960 px wide, and signs the bundle with HMAC-SHA256.
2. `POST /api/imports` (`worker/bundle.ts`) verifies the signature first, then the strict schema, the target origin, frame hashes and that no credential-like text remains. It stores the bundle text whole. A run is never updated (database trigger) and never overwritten.
3. Every screen and the report derive pass, flaky, fail and not reached from the stored attempts with `stepStatus()`. No table has a status column.
4. A person records the release decision. `gate()` decides whether "approved" is allowed from imported runs and who is asking.

## The model and code boundary

| Code decides | The model may |
|---|---|
| Which journey runs and where; pass or fail; which runs are comparable; whether approval is allowed; what a report contains | Restate the recorded failure, offer a possible explanation with evidence IDs, list confidence limits, suggest a next check in words, or answer "insufficient evidence" |

Code builds the request (`buildEvidence`): redaction, angle brackets escaped so no input can open or close a prompt tag, a citable-ID list that equals exactly what is shown, then at most two masked frames. Code checks the answer (`checkExplanation`): schema, no web address, command line, markup or code call in any prose field, every ID cited or written in a sentence was shown, at least one citation. The prompt states the same rules. A rejected answer is a failed job and is never rendered. An accepted one is rendered as text. Nothing the model returns has a path to a run, a status, the gate or the runner.

Recorded mode feeds a committed, hand-written answer through the same check. Live mode calls `meteredClaude` in `worker/meter.ts`, the only module that imports the Anthropic SDK.

## The ledger

`migrations/0001_ledger.sql`: one `budget` row with a hard cap of 35 USD in integer nano-USD, and a `ledger` row per call. Before a call the worst case (counted input tokens plus the full output allowance) is reserved in one atomic `UPDATE ... WHERE settled + reserved + :r <= cap AND kill = 0`. After it, the reservation is settled from response usage; a 4xx releases it; a timeout or 5xx leaves it held as `unknown`. Paid work is refused with no key, stale prices, an unknown model, an oversized prompt, a reached cap or the kill switch. `latency_ms` records how long the request took and `error_kind` the class and status of a failed one. A response that arrives is always settled, even when its content is unusable. The ledger test near the cap is in `worker/core.test.ts`.

## Other pieces

- Sessions: signed httpOnly cookie; role and membership re-read from D1 on each request; every query scoped by workspace.
- Jobs: `jobs` table keyed by the client's idempotency key, polled by the client, resumed on refresh.
- Reports: immutable sanitized snapshot, token derived by HMAC (only its hash stored), expiry and revocation; one HTML renderer for the link and the export folder.
- Frontend: Vite and React, no router or state library, plain CSS. The entry route paints the headline and the step 07 pair from static HTML and React adopts those images.
