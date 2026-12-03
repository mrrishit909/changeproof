# Limitations

Stated plainly. Nothing here is hidden elsewhere.

## Fixture only

- The sample never makes a live call. Both explanations in the sample are hand-written to the output schema and labeled as recorded. Live calls have been made only through the operator evaluation route; the pilot path's live call is tested with a mocked client.
- The live request path is covered by a test with a mocked client. Real token counts, latency, cost and answer quality are unmeasured.
- There is no labeled evaluation set and no held-out split yet.
- "Rerun" in the hosted sample imports a committed runner result. A fresh run needs the local runner or the manual workflow.

## Not built

- Tenant quotas, billing, client-branded reports, self-serve sign-up, password reset, member management. A pilot workspace has exactly one owner, created by the operator.
- A pilot customer's runner can run only the journey committed in this repository. A journey for their own app has to be written, reviewed and committed here (and their preview origin added to `runner/config.json` and to the workspace) before a real run of their product is possible. The pilot path as built is proven with the fixture app.
- The runner secret of a workspace cannot be rotated on its own.
- More than one journey; a journey editor (journeys are read only on purpose).
- Retention cleanup: `retention_days` in the runner config and expired demo sweep exist, but old runs and frames of a pilot workspace are not pruned by code.
- Rate limiting beyond a flat cap on the pilot-interest table.

## Not verified

- Nothing is deployed. `scripts/deploy.sh` and both GitHub workflows have not been run by the author of this document.
- Screen readers, real phones, real WebKit on iOS. Device profiles are emulated; the runner uses Chromium only.
- Lighthouse numbers are lab numbers on localhost. The default simulated LCP is above the 2.5 s target (see `evidence/lighthouse.md`).
- Frames sent to the model are size-checked and already downscaled by the runner; the Worker does not resize.

- At 200% zoom of a 1440x900 window the fixed phone stepper takes about 130 of 450 CSS px of height. Nothing is cut off, but the reading area is small.

## Known ceilings

- Frames imported over HTTP are stored in D1 as base64, 200 KB each. Fine for a pilot, wrong for volume.
- List endpoints parse every stored bundle of a workspace (capped at 200 runs). That is the first bottleneck (see `evidence/scale.md`).
- The export ZIP is built in the request, uncompressed.
- The prose check on model output is a pattern list. After the first live evaluation it was narrowed to things shaped like a command, a web address, markup or a code call, so the runner's own "page.click: Timeout" and ordinary sentences pass. It can still miss a command written in an unusual way, and it refuses any host name, including one that appears in the evidence.
- Three live Haiku requests in the first evaluation ended as `provider_error` with the reservation held as unknown. The cause was not recorded then. One code path that produces exactly that was found and removed (the SDK helper threw when an answer that had arrived missed the schema or was cut off); whether it was the cause is not proven. Failures now record the error class and HTTP status. The three rows were settled at their full reservation ($0.0036 in total) as an upper bound on 2026-12-03.
- Evaluation bundles written before console lines carried an attempt are sent with the attempt "not recorded". The model cannot compare attempts on those.
