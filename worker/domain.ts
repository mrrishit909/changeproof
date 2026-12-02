// Demo seed, the views the screens read, and the two jobs (explain, demo rerun).
import { z } from "zod";
import evidenceFile from "../fixtures/evidence.json";
import recorded from "../fixtures/recorded-explanations.json";
import { DEMO_IMPORT_KEY } from "../shared/demo-key.ts";
import runnerConfig from "../runner/config.json";
import { journey as checkoutJourney } from "../runner/journeys/guest-checkout.ts";
import reviews from "../runner/journeys/reviews.json";
import { allFrames, gate, notComparable, pairProfiles, stepId, stepStatus, tally, type Bundle, type Gate, type Pair } from "../shared/verdict.ts";
import { importBundle } from "./bundle";
import { PROMPT_VERSION, EXPLAIN_SYSTEM, Explanation, MAX_OUTPUT_TOKENS, buildEvidence, checkExplanation, userBlocks, type Sent } from "./explain";
import type { d1 } from "./lib";
import { PaidCallRefused, ProviderCallFailed, meteredClaude } from "./meter";

export type Sql = ReturnType<typeof d1>;
export const RECORDED_LABEL = recorded.label;
export const DEFAULT_MODEL = "claude-haiku-5-5";
export const FIXTURE_ORIGIN = "http://127.0.0.1:8799";   // the owned fixture app; the same origin as runner/config.json
export const DEMO_FIXED_BUILD = "2305";
const LIVE_TIMEOUT_MS = 75_000;

// The committed evidence set: real runner output, each body exactly as signed.
export const EVIDENCE = (evidenceFile.runs as { body: string; signature: string }[]).map((r) => ({ ...r, head: JSON.parse(r.body) as Bundle }));

export const allowedOrigins = (env: { OWNED_PREVIEW_ORIGIN?: string }) => [FIXTURE_ORIGIN, ...(env.OWNED_PREVIEW_ORIGIN ? [env.OWNED_PREVIEW_ORIGIN] : [])];

/* ---------- demo workspace ---------- */

const MEMBERS = [
  { id: "m-oluwaseun", display_name: "Oluwaseun Adebayo-Fitzgerald", email: "oluwaseun@fernhill.test", role: "reviewer" },
  { id: "m-marguerite", display_name: "Marguerite Vandersloot-Nakamura", email: "marguerite@fernhill.test", role: "reviewer" },
  { id: "m-thandiwe", display_name: "Thandiwe Mokoena-Larsen", email: "thandiwe@fernhill.test", role: "owner" },
  { id: "m-client", display_name: "Bartholomew Achterberg (client, read only)", email: null, role: "reader" },
];
const WS_TABLES = ["audit_events", "reports", "jobs", "triage", "frame_blobs", "runs", "releases", "members"];

export async function wipeWorkspace(db: Sql, ws: string, andWorkspace = false) {
  for (const t of WS_TABLES) await db.run(`DELETE FROM ${t} WHERE workspace_id = ?`, ws);
  if (andWorkspace) await db.run("DELETE FROM workspaces WHERE id = ?", ws);
}

// Imports committed evidence through the same signed import as a live runner. Used by the seed and the demo rerun only.
async function importEvidence(db: Sql, ws: string, builds: string[], at: Date) {
  const out = [];
  for (const e of EVIDENCE) if (builds.includes(e.head.build.id)) out.push(await importBundle(db, ws, e.body, `sha256=${e.signature}`, [DEMO_IMPORT_KEY], [FIXTURE_ORIGIN], at));
  return out;
}

export async function seedDemo(db: Sql, ws: string): Promise<Record<string, number>> {
  const w = await db.first<{ kind: string }>("SELECT kind FROM workspaces WHERE id = ?", ws);
  if (w?.kind !== "demo") throw new Error("seed refused: not a demo workspace");
  await wipeWorkspace(db, ws);
  await db.run("UPDATE workspaces SET allow_self_approval = 0, version = 1 WHERE id = ?", ws);
  for (const m of MEMBERS) await db.run("INSERT INTO members (workspace_id, id, display_name, email, role) VALUES (?,?,?,?,?)", ws, m.id, m.display_name, m.email, m.role);
  const runs = await importEvidence(db, ws, ["2291", "2304"], new Date());
  // The baseline was signed off before the sample begins. Its results are the imported ones like any other build.
  await db.run("UPDATE releases SET decision = 'approved', decided_by = 'm-oluwaseun', decided_name = ?, decided_at = '2026-11-24T16:20:00.000Z', decision_reason = ?, version = 2 WHERE workspace_id = ? AND build_id = '2291'",
    MEMBERS[0]!.display_name, "All 16 assertions passed on desktop-1280 and phone-390.", ws);
  return { members: MEMBERS.length, releases: 2, runs: runs.length, frames: EVIDENCE.filter((e) => ["2291", "2304"].includes(e.head.build.id)).reduce((n, e) => n + allFrames(e.head).length, 0) };
}

/* ---------- views ---------- */

export type RunView = Bundle & { imported_at: string; bundle_sha256: string };
export type Release = { build_id: string; commit_sha: string; author_name: string; committed_on: string; message: string; change_summary: string; first_imported_at: string;
  decision: "approved" | "held" | null; baseline_build_id: string | null; decided_name: string | null; decided_at: string | null; decision_reason: string | null; version: number };
type ReleaseRow = Release & { author_email: string };
const REL_COLS = "build_id, commit_sha, author_name, author_email, committed_on, message, change_summary, first_imported_at, decision, baseline_build_id, decided_name, decided_at, decision_reason, version";
// The author's email is used for the self-approval rule and never leaves the server.
const publicRelease = ({ author_email: _e, ...r }: ReleaseRow): Release => r;

export async function loadRuns(db: Sql, ws: string, builds?: string[]): Promise<RunView[]> {
  const rows = await db.all<{ run_id: string; imported_at: string; bundle_sha256: string; bundle: string }>(
    `SELECT run_id, imported_at, bundle_sha256, bundle FROM runs WHERE workspace_id = ?1 AND (?2 IS NULL OR build_id IN (SELECT value FROM json_each(?2))) ORDER BY started_at LIMIT 200`, ws, builds ? JSON.stringify(builds) : null);
  const blobs = new Set((await db.all<{ k: string }>("SELECT run_id || '/' || frame_id AS k FROM frame_blobs WHERE workspace_id = ?", ws)).map((b) => b.k));
  return rows.map((r) => {
    const b = JSON.parse(r.bundle) as Bundle;
    for (const f of allFrames(b)) f.url = blobs.has(`${b.run_id}/${f.id}`) ? `/api/frames/${b.run_id}/${f.id}` : `/evidence/${b.run_id}/${f.id}.webp`;
    return { ...b, imported_at: r.imported_at, bundle_sha256: r.bundle_sha256 };
  });
}

export const getReleaseRow = (db: Sql, ws: string, build: string) => db.first<ReleaseRow>(`SELECT ${REL_COLS} FROM releases WHERE workspace_id = ? AND build_id = ?`, ws, build);

export async function listReleases(db: Sql, ws: string) {
  const rels = await db.all<ReleaseRow>(`SELECT ${REL_COLS} FROM releases WHERE workspace_id = ? ORDER BY committed_on DESC, build_id DESC LIMIT 100`, ws);
  const runs = await loadRuns(db, ws);
  return rels.map((r) => {
    const mine = runs.filter((x) => x.build.id === r.build_id);
    return { ...publicRelease(r), run_count: mine.length, profiles: pairProfiles([], mine).map((p) => ({ id: p.profile_id, run_id: p.b!.run_id, tally: tally(p.b!) })) };
  });
}

export type Who = { ws: string; member: string; role: string; name: string; kind: string };
export type ExplainResult = { explanation: Explanation; sent: Sent; before_run: string; after_run: string; run_id: string; model: string; prompt_version: string; recorded: boolean; latency_ms: number | null };
export type Job = { id: string; kind: string; status: string; mode: string; input: string; error: string | null; result: string | null; created_at: string; updated_at: string };
const JOB_COLS = "id, kind, status, mode, input, error, result, created_at, updated_at";
export const getJob = (db: Sql, ws: string, id: string) => db.first<Job>(`SELECT ${JOB_COLS} FROM jobs WHERE workspace_id = ? AND id = ?`, ws, id);
const explainJobFor = (db: Sql, ws: string, a: string, b: string) => db.first<Job>(
  `SELECT ${JOB_COLS} FROM jobs WHERE workspace_id = ? AND kind = 'explain' AND json_extract(input, '$.before_run') = ? AND json_extract(input, '$.after_run') = ? ORDER BY created_at DESC LIMIT 1`, ws, a, b);

export type Compare = { before: Release; after: Release; runs: { before: RunView[]; after: RunView[] }; gate: Gate; settings: { allow_self_approval: boolean; version: number };
  explain_jobs: Record<string, Job | null>; rerun: { available: boolean; build: string; why: string } };

export async function comparePairs(db: Sql, ws: string, before: string, after: string): Promise<{ a: ReleaseRow; b: ReleaseRow; runsA: RunView[]; runsB: RunView[]; pairs: Pair[] } | null> {
  const a = await getReleaseRow(db, ws, before), b = await getReleaseRow(db, ws, after);
  if (!a || !b || before === after) return null;
  const runs = await loadRuns(db, ws, [before, after]);
  const runsA = runs.filter((r) => r.build.id === before), runsB = runs.filter((r) => r.build.id === after);
  return { a, b, runsA, runsB, pairs: pairProfiles(runsA, runsB) };
}

export async function compareView(db: Sql, who: Who, before: string, after: string): Promise<Compare | null> {
  const c = await comparePairs(db, who.ws, before, after);
  if (!c) return null;
  const me = await db.first<{ email: string | null }>("SELECT email FROM members WHERE workspace_id = ? AND id = ?", who.ws, who.member);
  const w = (await db.first<{ allow_self_approval: number; version: number }>("SELECT allow_self_approval, version FROM workspaces WHERE id = ?", who.ws))!;
  const explain_jobs: Compare["explain_jobs"] = {};
  for (const p of c.pairs) explain_jobs[p.profile_id] = p.a && p.b ? await explainJobFor(db, who.ws, p.a.run_id, p.b.run_id) : null;
  const hasFixed = !!(await getReleaseRow(db, who.ws, DEMO_FIXED_BUILD));
  return {
    before: publicRelease(c.a), after: publicRelease(c.b), runs: { before: c.runsA, after: c.runsB },
    gate: gate(c.pairs, { role: who.role, email: me?.email ?? null, name: who.name }, { id: c.b.build_id, author_email: c.b.author_email, author_name: c.b.author_name }, !!w.allow_self_approval),
    settings: { allow_self_approval: !!w.allow_self_approval, version: w.version }, explain_jobs,
    rerun: who.kind !== "demo" ? { available: false, build: DEMO_FIXED_BUILD, why: "Run the runner locally or from the workflow and import its signed result." }
      : hasFixed ? { available: false, build: DEMO_FIXED_BUILD, why: `Build ${DEMO_FIXED_BUILD} is already imported.` } : { available: true, build: DEMO_FIXED_BUILD, why: "" },
  };
}

/* ---------- the one model request, shared by the live job and the operator evaluation route ---------- */

export type Evidence = ReturnType<typeof buildEvidence>;
// Same system prompt, same user-message builder, same schema, same output allowance, whoever asks. ev.user is already
// redacted text; pixels are added only here, from frames the runner masked and bounded (none when no loader is given).
export async function askModel(db: Sql, env: { ANTHROPIC_API_KEY?: string }, ev: Evidence, o: { runId: string; purpose: string; model: string; loadFrame?: (run: string, frame: string) => Promise<Uint8Array | null> }) {
  const body = userBlocks(ev.user, await Promise.all(ev.images.map(async (ref) => ({ ref, bytes: o.loadFrame ? await o.loadFrame(ref.run_id, ref.frame_id) : null }))));
  ev.sent.image_frame_ids = body.sent;
  return meteredClaude(env, db, { runId: o.runId, purpose: o.purpose, model: o.model, promptVersion: PROMPT_VERSION, system: EXPLAIN_SYSTEM, user: body.blocks, schema: Explanation, maxTokens: MAX_OUTPUT_TOKENS });
}

/* ---------- jobs ---------- */

class JobFailure extends Error { constructor(public code: string, public detail?: object) { super(code); } }

// test.output stands in for the recorded answer so tests can push a hostile or malformed one through the real gate.
// loadFrame fetches a frame's bytes for the live request (D1 blob or static asset); without it no pixels are sent.
export async function runJob(db: Sql, env: { ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string }, ws: string, id: string, test?: { output: unknown } | null,
  loadFrame?: (run: string, frame: string) => Promise<Uint8Array | null>): Promise<void> {
  const now = () => new Date().toISOString();
  if (await db.run("UPDATE jobs SET status = 'running', updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'queued'", now(), ws, id) !== 1) return;
  const job = (await getJob(db, ws, id))!;
  try {
    let result: object;
    if (job.kind === "rerun") {
      const w = await db.first<{ kind: string }>("SELECT kind FROM workspaces WHERE id = ?", ws);
      if (w?.kind !== "demo") throw new JobFailure("not_demo");
      const input = z.object({ build: z.literal(DEMO_FIXED_BUILD) }).parse(JSON.parse(job.input));
      const imported = await importEvidence(db, ws, [input.build], new Date());
      result = { build: input.build, runs: imported.map((r) => r.run_id), recorded: true };
    } else {
      const input = z.object({ before_run: z.string(), after_run: z.string() }).parse(JSON.parse(job.input));
      const runs = await loadRuns(db, ws);
      const a = runs.find((r) => r.run_id === input.before_run), b = runs.find((r) => r.run_id === input.after_run);
      if (!a || !b) throw new JobFailure("run_missing");
      if (notComparable(a, b)) throw new JobFailure("not_comparable");
      const ev = buildEvidence(a, b);
      if (!ev.focus.length) throw new JobFailure("nothing_to_explain");
      let raw: unknown, runId: string, model: string, latency: number | null = null;
      if (job.mode === "recorded") {
        // A recorded answer belongs to one exact pair of committed runs. Any other pair has none.
        const committed = (r: Bundle) => EVIDENCE.some((e) => e.head.run_id === r.run_id && e.head.started_at === r.started_at);
        raw = test ? test.output : committed(a) && committed(b) ? (recorded.items as Record<string, unknown>)[`${a.run_id}>${b.run_id}`] : undefined;
        if (raw === undefined) throw new JobFailure("no_recording");
        runId = `recorded:${id}`; model = recorded.model;
      } else {
        runId = `${ws}:${id}`; model = env.CLAUDE_MODEL ?? DEFAULT_MODEL;
        let timer: ReturnType<typeof setTimeout> | undefined;
        // A timeout fails the job here. The ledger keeps the reservation until the call settles or a person reconciles it.
        const r = await Promise.race([
          askModel(db, env, ev, { runId, purpose: "explain", model, loadFrame }),
          new Promise<never>((_, no) => { timer = setTimeout(() => no(new JobFailure("timeout")), LIVE_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(timer));
        if (!r.ok) throw new JobFailure(r.reason, r.detail ? { detail: r.detail } : undefined);
        raw = r.data; latency = r.latencyMs;
      }
      const checked = checkExplanation(raw, ev.validIds);
      if (!checked.ok) throw new JobFailure(checked.code, { rejected_ids: checked.unknown_ids, ...("rule" in checked ? { rule: checked.rule } : {}), ...("field" in checked ? { field: checked.field } : {}) });
      result = { explanation: checked.data, sent: ev.sent, before_run: a.run_id, after_run: b.run_id, run_id: runId, model, prompt_version: PROMPT_VERSION, recorded: job.mode === "recorded", latency_ms: latency } satisfies ExplainResult;
    }
    // Cancelled while the work was in flight: the result is not stored.
    await db.run("UPDATE jobs SET status = 'reviewable', result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'", JSON.stringify(result), now(), ws, id);
  } catch (e) {
    // Only a short code is stored: provider messages can carry evidence text.
    const code = e instanceof JobFailure ? e.code : e instanceof PaidCallRefused ? e.reason : e instanceof z.ZodError ? "malformed" : "provider_error";
    const failed = e instanceof ProviderCallFailed ? { kind: e.kind, status: e.status, ledger_status: e.ledgerStatus } : null;
    await db.run("UPDATE jobs SET status = 'failed', error = ?, result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'",
      code, e instanceof JobFailure && e.detail ? JSON.stringify(e.detail) : failed ? JSON.stringify(failed) : null, now(), ws, id);
  }
}

/* ---------- journeys: read only. The committed source and its review record are the only definition. ---------- */

const selectors = (text: string) => [...new Set(text.match(/\[[a-z-]+=[^\]]+\]|#\/[a-z/-]+/g) ?? [])];
export async function journeysView(db: Sql, ws: string, env: { OWNED_PREVIEW_ORIGIN?: string }) {
  const j = checkoutJourney, r = reviews[j.id as "guest-checkout-1-item-card"];
  const used = await db.first<{ n: number; last: string | null }>("SELECT COUNT(*) AS n, MAX(started_at) AS last FROM runs WHERE workspace_id = ? AND journey_id = ?", ws, j.id);
  const stale = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE workspace_id = ? AND journey_id = ? AND json_extract(bundle, '$.journey.sha256') != ?", ws, j.id, r.sha256);
  return { journeys: [{ id: j.id, name: j.name, version: r.version, file: r.file, sha256: r.sha256, reviewed_by: r.reviewed_by, reviewed_on: r.reviewed_on, reviewed_commit: r.reviewed_commit,
    steps: j.steps.map((s, i) => ({ n: i + 1, name: s.name, action: s.action, assertion: s.assertion, selectors: selectors(`${s.action} ${s.assertion}`), measured_target: s.mark ?? null })),
    run_count: used?.n ?? 0, last_run_at: used?.last ?? null, runs_from_other_source: stale?.n ?? 0 }],
    targets: [...Object.entries(runnerConfig.targets).map(([key, t]) => ({ key, kind: t.kind, origin: t.origin, where: "runner/config.json" })),
      ...(env.OWNED_PREVIEW_ORIGIN ? [{ key: "preview", kind: "owned-preview", origin: env.OWNED_PREVIEW_ORIGIN, where: "server setting OWNED_PREVIEW_ORIGIN (imports)" }] : [])],
    limits: { concurrency: runnerConfig.concurrency, max_attempts: runnerConfig.max_attempts, action_timeout_ms: runnerConfig.action_timeout_ms, assert_timeout_ms: runnerConfig.assert_timeout_ms, max_frame_bytes: runnerConfig.max_frame_bytes, max_frame_width: runnerConfig.max_frame_width, retention_days: runnerConfig.retention_days } };
}

/* ---------- triage: a person's state on a failed or flaky step. It is a note, never a result. ---------- */
export type TriageRow = { run_id: string; step_n: number; state: "new" | "known" | "accepted_risk"; note: string | null; set_name: string | null; set_at: string | null; version: number };
export async function triageRows(db: Sql, ws: string, run?: string) {
  return db.all<TriageRow>("SELECT run_id, step_n, state, note, set_name, set_at, version FROM triage WHERE workspace_id = ?1 AND (?2 IS NULL OR run_id = ?2)", ws, run ?? null);
}
// Every step, in every imported run, that the runner recorded as failed or flaky. Untouched ones are "new".
export async function triageList(db: Sql, ws: string) {
  const runs = await loadRuns(db, ws), rows = await triageRows(db, ws);
  const latest = new Map<string, string>();
  for (const r of runs) latest.set(`${r.build.id}|${r.profile.id}`, r.run_id);   // runs arrive oldest first
  return runs.flatMap((r) => r.steps.filter((s) => ["fail", "flaky"].includes(stepStatus(s.attempts))).map((s) => {
    const t = rows.find((x) => x.run_id === r.run_id && x.step_n === s.n);
    return { run_id: r.run_id, build_id: r.build.id, commit_sha: r.build.commit_sha, profile_id: r.profile.id, n: s.n, name: s.name, id: `${stepId(r, s.n)}.asr`, status: stepStatus(s.attempts),
      error: s.attempts.find((a) => a.result === "fail")?.error ?? null, attempts: s.attempts.length, latest: latest.get(`${r.build.id}|${r.profile.id}`) === r.run_id,
      state: t?.state ?? "new", note: t?.note ?? null, set_name: t?.set_name ?? null, set_at: t?.set_at ?? null, version: t?.version ?? 0 };
  })).reverse();
}

// Explanation jobs that involved one run, with the model request's duration from the ledger (null in recorded mode: no request was made).
export const explanationsForRun = (db: Sql, ws: string, run: string) => db.all<{ id: string; status: string; mode: string; error: string | null; created_at: string; latency_ms: number | null; model: string | null; error_kind: string | null }>(
  `SELECT j.id, j.status, j.mode, j.error, j.created_at, l.latency_ms, l.model, l.error_kind FROM jobs j LEFT JOIN ledger l ON l.run_id = j.workspace_id || ':' || j.id
   WHERE j.workspace_id = ?1 AND j.kind = 'explain' AND (json_extract(j.input, '$.before_run') = ?2 OR json_extract(j.input, '$.after_run') = ?2) ORDER BY j.created_at DESC LIMIT 20`, ws, run);
