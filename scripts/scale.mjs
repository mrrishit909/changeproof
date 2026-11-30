// Local scale note. Seeds a throwaway in-memory SQLite database with the real migrations and synthetic runs, then
// times the three most common queries. Touches no network and no deployed database. Usage: node scripts/scale.mjs
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
const dir = new URL("../migrations/", import.meta.url);
const db = new DatabaseSync(":memory:");
for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
const sample = JSON.parse(JSON.parse(readFileSync(new URL("../fixtures/evidence.json", import.meta.url), "utf8")).runs[3].body);   // the failing phone run
const WORKSPACES = 200, BUILDS = 10, PROFILES = ["desktop-1280", "phone-390"];
const t0 = performance.now();
db.exec("BEGIN");
const insW = db.prepare("INSERT INTO workspaces (id, name, kind, created_at) VALUES (?, ?, 'pilot', '2026-11-29')");
const insR = db.prepare("INSERT INTO releases (workspace_id, build_id, commit_sha, author_name, author_email, committed_on, message, change_summary, first_imported_at) VALUES (?,?,?,?,?,?,?,?,?)");
const insRun = db.prepare("INSERT INTO runs (workspace_id, run_id, build_id, commit_sha, profile_id, browser, fixture_version, journey_id, journey_version, target_key, started_at, finished_at, bundle_sha256, signature, imported_at, bundle) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
const insA = db.prepare("INSERT INTO audit_events (workspace_id, at, actor, action, subject) VALUES (?,?,?,?,?)");
let runs = 0;
for (let w = 0; w < WORKSPACES; w++) {
  const ws = `ws_${String(w).padStart(4, "0")}`;
  insW.run(ws, `Workspace ${w}`);
  for (let b = 0; b < BUILDS; b++) {
    const build = String(3000 + b);
    insR.run(ws, build, "abc1234", "A", "a@example.test", "2026-11-29", "m", "s", "2026-11-29T00:00:00.000Z");
    for (const p of PROFILES) {
      const bundle = JSON.stringify({ ...sample, run_id: `r-${build}-${p[0]}-01`, build: { ...sample.build, id: build }, profile: { ...sample.profile, id: p } });
      insRun.run(ws, `r-${build}-${p[0]}-01`, build, "abc1234", p, "chromium", "v14", sample.journey.id, 3, "fixture", `2026-11-${String(10 + b).padStart(2, "0")}T00:00:00.000Z`, "2026-11-29T00:00:10.000Z", "0".repeat(64), "0".repeat(64), "2026-11-29T00:01:00.000Z", bundle);
      runs++;
    }
    for (let k = 0; k < 5; k++) insA.run(ws, "2026-11-29T00:00:00.000Z", "m", "run.import", build);
  }
}
db.exec("COMMIT");
const seedMs = performance.now() - t0;
const ws = "ws_0100";
function time(name, sql, params, post = (rows) => rows) {
  const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...params).map((r) => r.detail).join("; ");
  const st = db.prepare(sql), N = 200, a = performance.now();
  let rows; for (let i = 0; i < N; i++) rows = post(st.all(...params));
  console.log(`| ${name} | ${rows.length} | ${((performance.now() - a) / N).toFixed(3)} | ${plan} |`);
}
console.log(`seeded ${WORKSPACES} workspaces, ${WORKSPACES * BUILDS} releases, ${runs} runs, ${WORKSPACES * BUILDS * 5} audit events in ${Math.round(seedMs)} ms; average stored bundle ${Math.round(JSON.stringify(sample).length / 1024 * 10) / 10} KB\n`);
console.log("| Query | Rows | Mean ms (200 runs) | Plan |\n|---|---:|---:|---|");
time("compare: runs of two builds in one workspace", "SELECT run_id, imported_at, bundle_sha256, bundle FROM runs WHERE workspace_id = ?1 AND (?2 IS NULL OR build_id IN (SELECT value FROM json_each(?2))) ORDER BY started_at LIMIT 200", [ws, '["3008","3009"]']);
time("compare, including JSON.parse of each bundle", "SELECT run_id, imported_at, bundle_sha256, bundle FROM runs WHERE workspace_id = ?1 AND (?2 IS NULL OR build_id IN (SELECT value FROM json_each(?2))) ORDER BY started_at LIMIT 200", [ws, '["3008","3009"]'], (rows) => rows.map((r) => JSON.parse(r.bundle)));
time("releases list: every run of one workspace, parsed", "SELECT run_id, imported_at, bundle_sha256, bundle FROM runs WHERE workspace_id = ?1 AND (?2 IS NULL OR build_id IN (SELECT value FROM json_each(?2))) ORDER BY started_at LIMIT 200", [ws, null], (rows) => rows.map((r) => JSON.parse(r.bundle)));
time("activity: latest 50 audit events of one workspace", "SELECT a.id, a.at, a.action, a.subject FROM audit_events a WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50", [ws]);
