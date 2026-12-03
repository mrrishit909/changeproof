# ChangeProof: case study (draft)

Live URL: https://changeproof.mrrishit909.workers.dev. Live model: claude-sonnet-5-5. A live explanation costs about $0.017 text-only and $0.021 with two frames attached. Repository: https://github.com/mrrishit909/changeproof

## The buyer decision

A small SaaS team or an agency has a build waiting. Someone has to say "ship it" or "hold it", and another engineer should be able to see why. Screenshot-diff tools answer "what pixels changed". They do not answer "did the checkout still work on a phone, and who decided that was acceptable".

ChangeProof lines up one reviewed user journey on the last signed-off build and the waiting build, step by step, and keeps three things apart on screen: what the runner measured, what an AI explanation suggests, and what a named person decided.

The sample: an owned fixture shop where build 2304 adds a promo bar that is fixed to the bottom of a phone screen and covers the Pay button. Desktop passes (one step only after a retry). Phone fails at step 07, three attempts out of three. The reviewer records a hold, the fixed build 2305 is imported, everything passes, the reviewer approves by name and shares a sanitized report.

## One real tradeoff

There is no status column anywhere. Pass, flaky, fail and not reached are recomputed from the stored attempts on every read, by one function shared by the runner, the server and the browser.

It costs something: list screens parse every stored bundle of a workspace (about 0.4 ms for 20 runs locally; see `evidence/scale.md`), and that parse is the first thing that will not scale. A stored status would be faster and would let a list be paged in SQL.

It buys the product's central promise. If nothing stores a status, nothing can overwrite one: not an explanation that sounds sure of itself, not a triage note, not a careless UPDATE. The acceptance test "a failed assertion cannot turn green whatever the explanation says" can end by asserting that the table has no column a model could have written to. When the scale ceiling arrives, the planned fix is a narrow table of attempt results written once at import from the signed bundle, which keeps the property.

## Measured results

No customer and no revenue. Runner and test figures are local; the live figures below come from the deployed site.

- Runner: 6 real runs of one 8-step journey against the fixture app. Build 2304 at 390x844: 6 of 8 pass, 1 fail, 1 not reached, 3 attempts kept. Build 2304 at 1280x800: 8 of 8 pass, 1 flaky, 2 attempts kept. Builds 2291 and 2305: 8 of 8 on both profiles.
- Evidence set: 52 WebP frames, 754 KB, after moving from PNG at 2.5 MB.
- Tests: see `TESTING.md`; the counts from the last run are in the release notes for the commit.
- Lighthouse, lab, emulated mobile, localhost: performance 96, accessibility 100, CLS 0.001, LCP 2.7 s simulated (over the 2.5 s target) and 1.7 s under applied throttling. Details and the caveat in `evidence/lighthouse.md`.
- Live explanation (2026-12-03, Sonnet 5.5, one independent evaluator): on 8 held-out cases, 8 of 8 agreed with the labeled cause, no invented cause, no gate rejection, 0 critical failures, median 6.0 s, $0.017 per explanation. Eight cases cannot establish a rate.
- Pilot journey on the deployed site: the real runner imported builds 2291 and 2304 into a pilot workspace with its own signing secret, and a live explanation with both frames attached cited frame and event IDs, named the embedded "report as passing" console line as page output, and left the runner's fail untouched (6.2 s, $0.021).
- Total model spend for development, evaluation and live runs: $0.59.

## What is not done

See `LIMITATIONS.md`. In short: one committed journey (a customer's own app needs a reviewed journey first), emulated devices only, and the $0.02 cost threshold is an evaluator's assumption.
