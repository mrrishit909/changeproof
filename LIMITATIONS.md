# Limitations

Stated plainly. Nothing here is hidden elsewhere.

## Fixture only

- No live model call has ever been made. Both explanations in the sample are hand-written to the output schema and labeled as recorded.
- The live request path is covered by a test with a mocked client. Real token counts, latency, cost and answer quality are unmeasured.
- There is no labeled evaluation set and no held-out split yet.
- "Rerun" in the hosted sample imports a committed runner result. A fresh run needs the local runner or the manual workflow.

## Not built

- Pilot sign-in (invite codes), tenant quotas, billing, client-branded reports.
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
- The prose check on model output is a pattern list. It rejects some harmless sentences and cannot catch every phrasing of a command.
