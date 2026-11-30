# Testing

All suites run on fixtures. None has an API key, and none reaches a network other than localhost.

| Command | What runs |
|---|---|
| `npm run typecheck` | TypeScript over worker, shared, runner, frontend and tests |
| `npm test` | Vitest: ledger, verdicts, redaction, runner rules, API and acceptance cases, the mocked live request |
| `npm run e2e` | Playwright on Chromium and WebKit against the production build on wrangler dev with local D1 (port 8789). Includes axe scans and writes screenshots to `evidence/` |
| `npm run seed` | Against a running local server: proves the demo seed is repeatable |

The e2e runner test starts the fixture app on 127.0.0.1:8799. If another program holds that port the runner refuses to run and that one test fails; nothing else depends on it.

## Acceptance cases

| Test name | What it proves |
|---|---|
| passing assertions stay passing when only cosmetics change | Build 2305 differs from 2291 in every frame (promo strip, pill buttons, lighter headings) and every assertion still passes on the first attempt; the gate opens and approval is recorded with the approver's name |
| a failed assertion cannot turn green whatever the explanation says | A confident explanation claiming success is accepted as text, yet the derived status, the tally, the gate, the approval endpoint and the report all still say fail; no table could hold a model-written status |
| a flaky result retains each attempt | Step 05 on build 2304 keeps attempt 1 (fail) and attempt 2 (pass) with errors and timings; approving over it needs a stated reason; the report lists both |
| a tampered or unsigned import is refused | No signature, wrong secret, a body edited after signing and the public demo key all get 401 and store nothing |
| an off-allow-list target is refused (runner) | The runner resolves only configured target keys; a URL, an unknown key, an unconfigured preview and URL-bearing arguments are refused |
| an off-allow-list target is refused (import) | A correctly signed run made against another origin gets 422 |

## Other things the tests pin down

- Explanation input: no untrusted text can open or close a prompt tag; the citable-ID list equals what is shown; passing steps are summarised; an embedded instruction stays data.
- Explanation output: unknown IDs, no citations, wrong shape, and prose with a command, URL or script are all rejected; refusal, truncation and a missing key fail the job.
- Live request (mocked client): redaction before the request is built, two image blocks under 300 KB, ledger settlement and `latency_ms`.
- Imports: dedupe by run ID, immutability triggers, build pinned to its commit, strict schema, leaked-credential refusal, frame hash and size.
- Decisions: role, self-approval block and the owner setting, optimistic concurrency, audit.
- Triage, read-only journeys, reports (expiry, revocation, escaping, snapshot immutability), pilot interest, workspace isolation.
- Browser: the full demo journey, export folder reopened from disk, phone layout, reduced motion, frames painted in every compare mode, walkthrough by keyboard, 320 px reflow and 200% zoom.
