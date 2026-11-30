// PUBLIC, not a secret. Signs only the evidence set committed in fixtures/evidence.json, and is accepted only by
// the demo seed and demo rerun code paths, which read that file and nothing else. POST /api/imports never accepts it.
export const DEMO_IMPORT_KEY = "changeproof-public-demo-evidence-key-v1";
