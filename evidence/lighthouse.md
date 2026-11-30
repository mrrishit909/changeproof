# Lighthouse, lab, emulated

Lab measurements on a laptop against the production build served by `npm run preview` (wrangler dev, local D1) at `http://localhost:8789/`, the seeded public entry route. Emulated mobile device and throttled network. Not real-user data and not a real phone.

Lighthouse 13.6.0, headless Chromium 159 (the Playwright build), 2026-11-30.

```
CHROME_PATH=<playwright chromium> npx lighthouse http://localhost:8789/ --form-factor=mobile --screenEmulation.mobile \
  --only-categories=performance,accessibility --chrome-flags="--headless=new" --output=json
```

## Before (commit 9601bb7 plus the WebP frames, one run, default simulated throttling)

| Performance | Accessibility | LCP | CLS | TBT | FCP |
|---:|---:|---:|---:|---:|---:|
| 95 | 98 | 3.0 s | 0.001 | 50 ms | 0.8 s |

Findings: LCP over 2.5 s (the step 07 frame was discovered only after the script ran), and heading order (an h3 directly after the h1).

## What changed

- The headline and the step 07 pair are in `index.html` as static markup with image preloads at high priority; React adopts those image elements instead of rendering new ones.
- Workspace screens load as separate chunks (entry script 98 KB to 84 KB transferred).
- Landing thumbnails below the pair load lazily.
- The runner result box on the landing is an h2.

## After, default simulated throttling (5 runs)

| Run | Performance | Accessibility | LCP | CLS | TBT | FCP |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 97 | 100 | 2.7 s | 0.001 | 0 ms | 0.8 s |
| 2 | 98 | 100 | 2.4 s | 0.001 | 20 ms | 0.8 s |
| 3 | 95 | 100 | 3.0 s | 0.001 | 0 ms | 0.8 s |
| 4 | 95 | 100 | 2.9 s | 0.001 | 0 ms | 0.8 s |
| 5 | 96 | 100 | 2.7 s | 0.001 | 0 ms | 0.8 s |

Median: performance 96, accessibility 100, LCP 2.7 s, CLS 0.001.

**Deviation: simulated LCP is still over the 2.5 s target** (median 2.7 s, range 2.4 to 3.0). Performance, accessibility and CLS meet their targets.

## After, applied throttling (`--throttling-method=devtools`, 3 runs)

The same emulated slow 4G and 4x CPU slowdown, but applied to the real page load and measured, instead of estimated from an unthrottled load.

| Run | Performance | Accessibility | LCP | CLS | TBT | FCP |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 99 | 100 | 1.7 s | 0.001 | 0 ms | 1.6 s |
| 2 | 99 | 100 | 1.7 s | 0.001 | 9 ms | 1.6 s |
| 3 | 99 | 100 | 1.7 s | 0.001 | 0 ms | 1.6 s |

No "before" figure was taken with this method, so it is not a before-and-after comparison.

## Reading the two

On localhost every request finishes within about 100 ms, before the largest paint is observed. The simulated method then treats the script and all six font files as work that precedes that paint and charges their bytes to it. Under applied throttling the image paints at 1.7 s, before the script has finished. Which of the two is closer to a real phone on a real network is not established here; it needs a measurement on the deployed site.

Remaining lever if the simulated figure matters: fewer bytes before first paint (the six font files are 137 KB, the entry script 84 KB).

## Reflow and zoom

`e2e/evidence.spec.ts` loads the landing and the workspace at 320 CSS px wide and at 200% zoom of a 1440x900 window (720x450 CSS px at twice the density), asserts no horizontal scrolling, and writes `evidence/reflow-320-*.png` and `evidence/zoom-200-*.png`.
