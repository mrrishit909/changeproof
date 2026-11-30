// Demo seed, the views the screens read, and the two jobs (explain, demo rerun).
import { z } from "zod";
import evidenceFile from "../fixtures/evidence.json";
import recorded from "../fixtures/recorded-explanations.json";
import { DEMO_IMPORT_KEY } from "../shared/demo-key.ts";
import { gate, notComparable, pairProfiles, tally, type Bundle, type Gate, type Pair } from "../shared/verdict.ts";
import { importBundle } from "./bundle";
import { PROMPT_VERSION, EXPLAIN_SYSTEM, Explanation, MAX_OUTPUT_TOKENS, buildEvidence, checkExplanation, type Sent } from "./explain";
import type { d1 } from "./lib";
import { PaidCallRefused, meteredClaude } from "./meter";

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
const WS_TABLES = ["audit_events", "reports", "jobs", "frame_blobs", "runs", "releases", "members"];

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
  return { members: MEMBERS.length, releases: 2, runs: runs.length, frames: EVIDENCE.filter((e) => ["2291", "2304"].includes(e.head.build.id)).reduce((n, e) => n + e.head.steps.filter((s) => s.frame).length, 0) };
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
    for (const s of b.steps) if (s.frame) s.frame.url = blobs.has(`${b.run_id}/${s.frame.id}`) ? `/api/frames/${b.run_id}/${s.frame.id}` : `/evidence/${b.run_id}/${s.frame.id}.png`;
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
export type ExplainResult = { explanation: Explanation; sent: Sent; before_run: string; after_run: string; run_id: string; model: string; prompt_version: string; recorded: boolean };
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

/* ---------- jobs ---------- */

class JobFailure extends Error { constructor(public code: string, public detail?: object) { super(code); } }

// test.output stands in for the recorded answer so tests can push a hostile or malformed one through the real gate.
export async function runJob(db: Sql, env: { ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string }, ws: string, id: string, test?: { output: unknown }): Promise<void> {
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
      let raw: unknown, runId: string, model: string;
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
          meteredClaude(env, db, { runId, purpose: "explain", model, promptVersion: PROMPT_VERSION, system: EXPLAIN_SYSTEM, user: ev.user, schema: Explanation, maxTokens: MAX_OUTPUT_TOKENS }),
          new Promise<never>((_, no) => { timer = setTimeout(() => no(new JobFailure("timeout")), LIVE_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(timer));
        if (!r.ok) throw new JobFailure(r.reason);
        raw = r.data;
      }
      const checked = checkExplanation(raw, ev.validIds);
      if (!checked.ok) throw new JobFailure(checked.code, { rejected_ids: checked.unknown_ids });
      result = { explanation: checked.data, sent: ev.sent, before_run: a.run_id, after_run: b.run_id, run_id: runId, model, prompt_version: PROMPT_VERSION, recorded: job.mode === "recorded" } satisfies ExplainResult;
    }
    // Cancelled while the work was in flight: the result is not stored.
    await db.run("UPDATE jobs SET status = 'reviewable', result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'", JSON.stringify(result), now(), ws, id);
  } catch (e) {
    // Only a short code is stored: provider messages can carry evidence text.
    const code = e instanceof JobFailure ? e.code : e instanceof PaidCallRefused ? e.reason : e instanceof z.ZodError ? "malformed" : "provider_error";
    await db.run("UPDATE jobs SET status = 'failed', error = ?, result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'",
      code, e instanceof JobFailure && e.detail ? JSON.stringify(e.detail) : null, now(), ws, id);
  }
}
