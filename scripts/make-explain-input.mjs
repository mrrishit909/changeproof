// Writes the redacted evidence the explanation step would send, for two committed runs, as a small JSON file.
// Usage: node scripts/make-explain-input.mjs r-2291-p-01 r-2304-p-01 > examples/explain-input.json
import { readFileSync } from "node:fs";
import { buildEvidence } from "../worker/explain.ts";
const [a, b] = process.argv.slice(2);
const runs = JSON.parse(readFileSync(new URL("../fixtures/evidence.json", import.meta.url), "utf8")).runs.map((r) => JSON.parse(r.body));
const find = (id) => { const r = runs.find((x) => x.run_id === id); if (!r) { console.error(`no committed run ${id}`); process.exit(1); } return r; };
const e = buildEvidence(find(a), find(b));
console.log(JSON.stringify({ note: "Synthetic: real runner output against the fictional Fernhill Supply fixture app, redacted by buildEvidence().", before_run: a, after_run: b, focus_steps: e.focus, citable_ids: [...e.validIds].sort(), evidence_text: e.user }, null, 1));
