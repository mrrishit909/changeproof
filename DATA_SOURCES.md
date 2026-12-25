# Data sources and assets

Everything in this repository is synthetic or produced by code in this repository. There is no customer data, no third-party dataset and no stock imagery.

| Item | Path | Origin | License | Size |
|---|---|---|---|---|
| Fixture shop "Fernhill Supply" | `fixture-app/` | Written for this repository. Fictional shop, products, people, commits and builds | Repository license (unlicensed, all rights reserved by the owner) | under 30 KB |
| Runner evidence set: 6 signed result bundles | `fixtures/evidence.json` | Real output of `npm run evidence:runner` against the fixture app, regenerated 2026-11-30 | Same | 44 KB |
| Frames for those runs: 52 WebP images, at most 960 px wide, quality 0.8 | `public/evidence/` | Screenshots the runner took of the fixture app (card fields masked), downscaled by the runner | Same | 754 KB of image data (844 KB on disk) |
| Recorded explanations (2) | `fixtures/recorded-explanations.json` | Written by hand to the output schema. Not model output | Same | 3 KB |
| Review record for the journey | `runner/journeys/reviews.json` | Written for this repository | Same | under 1 KB |
| Example report export | `examples/changeproof-report-2305/` and `.zip` | Produced by `scripts/make-example.mjs` from a local server | Same | 62 KB zipped |
| Example explanation input and reference answer | `examples/explain-input.json`, `examples/explain-output.md` | `scripts/make-explain-input.mjs` over the evidence set; the answer is hand-written | Same | 10 KB, 2 KB |
| Walkthrough | `public/walkthrough.*`, `walkthrough/standalone.html` | Written for this repository; frames are SVG drawings made in code | Same | 13 KB standalone |
| Favicon | `public/favicon.svg` | Drawn for this repository | Same | under 1 KB |
| Screenshots of the app | `evidence/*.png` | Taken by `e2e/evidence.spec.ts` | Same | about 12 MB |
| Barlow 400, 500, 600, 700 (Latin subset, woff2) | `public/fonts/barlow-latin-*.woff2` | `@fontsource/barlow` 5.3.0, copied unmodified 2026-11-29. Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow) | SIL Open Font License 1.1 (`public/fonts/OFL.txt`) | 22 to 23 KB each, 90 KB |
| IBM Plex Mono 400, 500, 400 italic (Latin subset, woff2) | `public/fonts/ibm-plex-mono-latin-*.woff2` | `@fontsource/ibm-plex-mono` 5.3.0, copied unmodified 2026-11-29. Copyright 2017 IBM Corp. (https://github.com/IBM/plex) | SIL Open Font License 1.1 | 15 to 16 KB each, 46 KB |

Competitor prices quoted on `/pricing` (Chromatic, Argos) were read from their public pricing pages on 2026-11-29 and are attributed there.

The demo key in `shared/demo-key.ts` is public by design. It signs only the committed evidence set and is accepted only by the demo seed.
