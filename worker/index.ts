// HTTP surface: same-origin /api/* plus the app shell and the public report link. Contract: docs/API.md.
// Every handler below the session gate reads c.var.s and scopes its SQL by s.ws.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { ImportRefused, LooseBundleSchema, MAX_IMPORT_BODY, base64Bytes, hmacHex, importBundle } from "./bundle";
import { buildEvidence, checkExplanation } from "./explain";
import { PaidCallRefused, ProviderCallFailed, pricesStale } from "./meter";
import { DEFAULT_MODEL, DEMO_FIXED_BUILD, FIXTURE_ORIGIN, RECORDED_LABEL, allowedOrigins, askModel, comparePairs, compareView, explanationsForRun, getJob, getReleaseRow, journeysView, listReleases, loadRuns, runJob, seedDemo, triageList, triageRows, wipeWorkspace, type ExplainResult, type Job, type Sql } from "./domain";
import { d1, newId, readSession, sha256Hex, signSession, type Session } from "./lib";
import { buildReport, reportHtml, zip, type Report } from "./report";
import { notComparable, runVerdict, stepStatus, tally } from "../shared/verdict.ts";

type Env = { DB: D1Database; ASSETS: { fetch(req: Request | URL | string): Promise<Response> }; SESSION_SECRET?: string; IMPORT_SECRET?: string; OWNED_PREVIEW_ORIGIN?: string; ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string; ADMIN_TOKEN?: string };
type Who = Session & { name: string; db: Sql };
type App = { Bindings: Env; Variables: { s: Who } };
type C = Context<App>;

const COOKIE = "cp_session";
const DEMO_TTL_MS = 24 * 3600 * 1000;
const PILOT_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_DEMO_WORKSPACES = 400;   // refuse new demos beyond this until old ones expire
const MAX_BODY = 16 * 1024;
const APP_ROUTES = /^\/(|releases|compare|reports|activity|pricing|journeys|triage|run|login)$/;
const INDEXABLE = /^\/(|pricing)$/;   // marketing routes; everything else is a workspace screen
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" };
// The same policy public/_headers gives static files. The shell is rebuilt here, so it has to be set here too.
const APP_CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const REPORT_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const fail = (c: C, status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503, code: string, message: string, extra: object = {}) =>
  c.json({ error: { code, message, ...extra } }, status);
const now = () => new Date().toISOString();
const canEdit = (s: Who) => s.role === "owner" || s.role === "reviewer";
const auditRow = (db: Sql, ws: string, actor: string, action: string, subject: string, detail?: object) =>
  db.run("INSERT INTO audit_events (workspace_id, at, actor, action, subject, detail) VALUES (?,?,?,?,?,?)", ws, now(), actor, action, subject, detail ? JSON.stringify(detail) : null);
const audit = (s: Who, action: string, subject: string, detail?: object) => auditRow(s.db, s.ws, s.member, action, subject, detail);

async function body<S extends z.ZodType>(c: C, schema: S): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, res: fail(c, 400, "bad_request", "The request body is not valid.", { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }) };
}
const Key = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const Version = z.number().int().min(1);
const Build = z.string().regex(/^\d{1,12}$/);
const RunId = z.string().regex(/^[a-z0-9][a-z0-9-]{5,63}$/);
const FRAME_PATH = /^[a-z0-9][a-z0-9-]{5,63}$/, FRAME_ID = /^\d{1,12}-[DP]-\d{2}(\.a\d{1,2})?$/;

async function startSession(c: C, s: Session) {
  setCookie(c, COOKIE, await signSession(c.env.SESSION_SECRET!, s), {
    httpOnly: true, sameSite: "Lax", path: "/", maxAge: Math.floor((s.exp - Date.now()) / 1000), secure: new URL(c.req.url).protocol === "https:" });
}
const PUBLIC = (path: string) => ["/api/demo/start", "/api/imports", "/api/pilot-interest", "/api/login", "/api/logout"].includes(path) || path.startsWith("/api/admin/");
const MAX_EVAL_BODY = 64 * 1024;   // the largest dev case is a 22.6 KB request

const app = new Hono<App>();

app.onError((e, c) => { console.error(e instanceof Error ? e.message : "error"); return fail(c, 500, "server_error", "Something went wrong on the server. Nothing was changed."); });
app.use("/api/*", (c, next) => {
  const [maxSize, label] = c.req.path === "/api/imports" ? [MAX_IMPORT_BODY, "3 MB"] : c.req.path === "/api/admin/eval" ? [MAX_EVAL_BODY, "64 KB"] : [MAX_BODY, "16 KB"];
  return bodyLimit({ maxSize, onError: (x) => x.json({ error: { code: "too_large", message: `The request body is larger than ${label}.` } }, 413) })(c, next);
});
app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return fail(c, 500, "not_configured", "SESSION_SECRET is not set on the server.");
  if (c.req.method !== "GET") {
    // Cookie auth: refuse cross-site writes outright.
    const origin = c.req.header("Origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return fail(c, 403, "cross_origin", "Cross-site requests are not accepted.");
  }
  await next();
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(HEADERS)) c.header(k, v);
  c.header("X-Robots-Tag", "noindex");
});

/* ---------- public demo, no sign-up ---------- */

app.post("/api/demo/start", async (c) => {
  const b = await body(c, z.object({ role: z.enum(["owner", "reviewer", "reader"]).default("reviewer") }).default({ role: "reviewer" }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  // Sweep expired demo workspaces, then refuse if the table is still full.
  const stale = await db.all<{ id: string }>("SELECT id FROM workspaces WHERE kind = 'demo' AND expires_at < ? LIMIT 20", now());
  for (const w of stale) await wipeWorkspace(db, w.id, true);
  const live = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM workspaces WHERE kind = 'demo'");
  if ((live?.n ?? 0) >= MAX_DEMO_WORKSPACES) return fail(c, 503, "demo_full", "The sample is at capacity. Try again later.");
  const ws = newId("demo"), exp = Date.now() + DEMO_TTL_MS;
  await db.run("INSERT INTO workspaces (id, name, kind, created_at, expires_at) VALUES (?, 'Fernhill Supply (sample workspace)', 'demo', ?, ?)", ws, now(), new Date(exp).toISOString());
  const counts = await seedDemo(db, ws);
  const m = (await db.first<{ id: string; display_name: string; role: Session["role"] }>("SELECT id, display_name, role FROM members WHERE workspace_id = ? AND role = ? ORDER BY rowid LIMIT 1", ws, b.data.role))!;
  const s: Session = { ws, member: m.id, role: m.role, kind: "demo", exp };
  await startSession(c, s);
  await auditRow(db, ws, m.id, "demo.start", ws);
  return c.json({ workspace_id: ws, member: m, counts, expires_at: new Date(exp).toISOString() }, 201);
});

/* ---------- pilot sign-in (same mechanism as bidpilot) ---------- */

// Fixed-window counter in D1. Returns false once the key has been used more than max times in the window.
async function allow(db: Sql, key: string, max: number, windowSec: number): Promise<boolean> {
  const t = Math.floor(Date.now() / 1000);
  await db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN window_start + ?3 <= ?2 THEN 1 ELSE count + 1 END, window_start = CASE WHEN window_start + ?3 <= ?2 THEN ?2 ELSE window_start END`, key, t, windowSec);
  return ((await db.first<{ count: number }>("SELECT count FROM rate_limits WHERE key = ?", key))?.count ?? 0) <= max;
}
const ip = (c: C) => c.req.header("CF-Connecting-IP") ?? "local";
const sameText = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };

// Invite codes are stored as SHA-256 hashes. Unknown workspace, a sample workspace and a wrong code get the same answer.
app.post("/api/login", async (c) => {
  const b = await body(c, z.object({ workspace_id: z.string().trim().min(1).max(64), invite_code: z.string().trim().min(8).max(128) }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  if (!(await allow(db, `login:${ip(c)}:${b.data.workspace_id}`, 5, 900))) return fail(c, 429, "rate_limited", "Too many sign-in attempts. Wait 15 minutes and try again.");
  const members = await db.all<{ id: string; display_name: string; role: Session["role"]; invite_hash: string }>(
    "SELECT m.id, m.display_name, m.role, m.invite_hash FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND w.kind = 'pilot' AND m.invite_hash IS NOT NULL", b.data.workspace_id);
  const given = await sha256Hex(b.data.invite_code);
  let m: (typeof members)[number] | undefined;
  for (const x of members) if (sameText(x.invite_hash, given)) m = x;   // every row is compared: no early exit
  if (!m) return fail(c, 401, "bad_login", "That workspace and invite code do not match.");
  const s: Session = { ws: b.data.workspace_id, member: m.id, role: m.role, kind: "pilot", exp: Date.now() + PILOT_TTL_MS };
  await startSession(c, s);
  await auditRow(db, s.ws, m.id, "auth.login", m.id);
  return c.json({ workspace_id: s.ws, member: { id: m.id, display_name: m.display_name, role: m.role } });
});

app.post("/api/logout", (c) => { deleteCookie(c, COOKIE, { path: "/" }); return c.json({ ok: true }); });

/* ---------- pilot interest: one public write, stored privately. Nothing serves this table back. ---------- */

const MAX_PILOT_ROWS = 5000;   // ponytail: a flat cap instead of rate limiting; add per-address limits if the form is abused
app.post("/api/pilot-interest", async (c) => {
  const b = await body(c, z.object({ email: z.string().trim().max(190).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email address."), organisation: z.string().trim().min(1, "Say which organisation this is for.").max(120), plan: z.enum(["team", "agency"]),
    note: z.string().trim().max(500).optional(), consent: z.literal(true, "Consent is required to store your details.") }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  if (((await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM pilot_interest"))?.n ?? 0) >= MAX_PILOT_ROWS) return fail(c, 503, "list_full", "The pilot list is full for now. Nothing was stored.");
  await db.run("INSERT INTO pilot_interest (at, email, organisation, plan, note, consent) VALUES (?,?,?,?,?,1)", now(), b.data.email, b.data.organisation, b.data.plan, b.data.note || null);
  return c.json({ stored: true }, 201);
});

/* ---------- signed import: the runner's only way in. Authenticated by HMAC, not by a session. ---------- */

// A workspace's own runner secret: derived from the server secret and the workspace ID, so it opens that workspace and no other.
// ponytail: one secret per workspace with no rotation of its own; rotating IMPORT_SECRET rotates them all. Add a per-workspace version if a pilot needs to rotate alone.
const runnerSecret = (c: C, ws: string) => hmacHex(c.env.IMPORT_SECRET!, `runner:${ws}`);
const workspaceOrigins = async (c: C, db: Sql, ws: string) => {
  const w = await db.first<{ allowed_origins: string | null }>("SELECT allowed_origins FROM workspaces WHERE id = ?", ws);
  let extra: string[] = [];
  try { const v: unknown = JSON.parse(w?.allowed_origins ?? "[]"); if (Array.isArray(v)) extra = v.filter((x): x is string => typeof x === "string"); } catch { /* not JSON: no extra origin */ }
  return [...new Set([...allowedOrigins(c.env), ...extra])];
};

app.post("/api/imports", async (c) => {
  if (!c.env.IMPORT_SECRET) return fail(c, 503, "imports_disabled", "IMPORT_SECRET is not set on the server, so no import can be verified.");
  const db = d1(c.env.DB), raw = await c.req.text(), sig = c.req.header("X-ChangeProof-Signature");
  const ws = c.req.header("X-ChangeProof-Workspace") ?? "";
  const named = /^[A-Za-z0-9_]{4,64}$/.test(ws);
  // Two secrets can sign for a workspace: its own runner secret, and the operator's server secret.
  const keys = [c.env.IMPORT_SECRET, ...(named ? [await runnerSecret(c, ws)] : [])];
  // The signature is checked before anything else is revealed, the workspace included.
  let signed = false;
  for (const k of keys) if (sameText(`sha256=${await hmacHex(k, raw)}`, sig ?? "")) signed = true;
  if (!sig || !signed) {
    return sig ? fail(c, 401, "bad_signature", "The signature does not match this bundle. It was altered after signing or signed with a different secret.")
      : fail(c, 401, "unsigned", "The import has no signature. Results are accepted only from a runner that signs them.");
  }
  if (!named || !(await db.first("SELECT 1 AS x FROM workspaces WHERE id = ?", ws))) return fail(c, 404, "not_found", "No such workspace.");
  try {
    const r = await importBundle(db, ws, raw, sig, keys, await workspaceOrigins(c, db, ws));
    if (!r.duplicate) await auditRow(db, ws, "runner", "run.import", r.run_id, { build: r.build_id, profile: r.profile_id, frames_stored: r.frames_stored });
    return c.json(r, r.duplicate ? 200 : 201);
  } catch (e) {
    if (e instanceof ImportRefused) { await auditRow(db, ws, "runner", "run.import_refused", e.code); return fail(c, e.status, e.code, e.message); }
    throw e;
  }
});

/* ---------- operator only: the product-wide spend ledger and the evaluation route. Never linked from the app. ---------- */

// Disabled (404) unless ADMIN_TOKEN is set as a secret. Digests are compared so the comparison does not depend on where the strings differ.
async function operator(c: C): Promise<Response | null> {
  if (!c.env.ADMIN_TOKEN) return fail(c, 404, "not_found", "No such endpoint.");
  if (await sha256Hex(c.req.header("X-Admin-Token") ?? "") !== await sha256Hex(c.env.ADMIN_TOKEN)) return fail(c, 401, "bad_token", "A valid X-Admin-Token header is required.");
  return null;
}

app.get("/api/admin/ledger", async (c) => {
  const no = await operator(c); if (no) return no;
  const db = d1(c.env.DB);
  return c.json({
    budget: await db.first("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1"),
    by_status: await db.all("SELECT status, COUNT(*) AS runs, COALESCE(SUM(reserved_nano), 0) AS reserved_nano, COALESCE(SUM(settled_nano), 0) AS settled_nano FROM ledger GROUP BY status ORDER BY status"),
    recent: await db.all("SELECT run_id, created_at, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens, stop_reason, latency_ms, error_kind FROM ledger ORDER BY created_at DESC LIMIT 50"),
    key_configured: !!c.env.ANTHROPIC_API_KEY,
  });
});

// A labeled case's two bundles go through the live step: the same evidence builder, system prompt, schema and output
// allowance (askModel), then the same gate on the answer (checkExplanation). Nothing is imported or stored in any
// workspace; the only write is the ledger row. A console line or request with no attempt keeps none (null), and the
// model is told it was not recorded: nothing is filled in.
const EvalBundle = LooseBundleSchema;

app.post("/api/admin/eval", async (c) => {
  const no = await operator(c); if (no) return no;
  const b = await body(c, z.object({ run_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{5,79}$/), model: z.string().min(1).max(60), input: z.looseObject({ bundles: z.object({ before: EvalBundle, after: EvalBundle }) }) }));
  if (!b.ok) return b.res;
  const { before, after } = b.data.input.bundles;
  const why = notComparable(before, after);
  if (why) return fail(c, 422, "not_comparable", `These two bundles are not compared: ${why}.`);
  const ev = buildEvidence(before, after);
  if (!ev.focus.length) return fail(c, 422, "nothing_to_explain", "Every assertion passed on the first attempt on both builds; the live step makes no call for such a pair.");
  let r;
  try { r = await askModel(d1(c.env.DB), c.env, ev, { runId: b.data.run_id, purpose: "eval", model: b.data.model }); }
  catch (e) {
    if (e instanceof PaidCallRefused) return c.json({ error: { code: e.reason, message: `Paid call refused: ${e.reason}.` } }, 402);
    // What failed is named by error class and HTTP status only. released: the provider rejected the request and nothing was billed. unknown: the reservation is held.
    const k = e instanceof ProviderCallFailed ? { kind: e.kind, status: e.status, ledger_status: e.ledgerStatus } : { kind: "internal", status: null, ledger_status: "unknown" };
    console.error(`eval provider error: ${k.kind} ${k.status ?? ""}`);
    return c.json({ error: { code: "provider_error", message: "The model request failed. See kind, status and the ledger row before retrying with a new run_id.", ...k } }, 502);
  }
  if (!r.ok) return c.json({ ok: false, reason: r.reason, detail: r.detail ?? null, cost_nano: r.costNano, latency_ms: r.latencyMs });
  const checked = checkExplanation(r.data, ev.validIds);
  const row = await d1(c.env.DB).first<{ input_tokens: number | null; output_tokens: number | null }>("SELECT input_tokens, output_tokens FROM ledger WHERE run_id = ?", b.data.run_id);
  // output is what a reviewer would be shown: the checked answer, or null when the gate rejects it. _meta is the scorer's optional block.
  return c.json({ ok: true,
    output: checked.ok ? { ...checked.data, _meta: { latency_ms: r.latencyMs, input_tokens: row?.input_tokens ?? null, output_tokens: row?.output_tokens ?? null, model: r.model, calls: 1 } } : null,
    validation: checked.ok ? { ok: true } : { ...checked },
    raw: r.data, model: r.model, prompt_version: r.promptVersion, cost_nano: r.costNano, latency_ms: r.latencyMs,
    sent: { steps: ev.sent.steps, citable_ids: [...ev.validIds].sort(), image_frame_ids: ev.sent.image_frame_ids, user_chars: ev.user.length } });
});

/* ---------- session gate ---------- */

app.use("/api/*", async (c, next) => {
  if (PUBLIC(c.req.path)) return next();
  const s = await readSession(c.env.SESSION_SECRET!, getCookie(c, COOKIE));
  if (!s) return fail(c, 401, "no_session", "No session. Start the sample to continue.");
  const db = d1(c.env.DB);
  // Role and membership come from the database on every request, not from the cookie alone.
  const m = await db.first<{ display_name: string; role: Session["role"]; kind: Session["kind"] }>(
    "SELECT m.display_name, m.role, w.kind FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.id = ?", s.ws, s.member);
  if (!m) return fail(c, 401, "no_session", "This sample workspace has expired. Start a new one.");
  c.set("s", { ...s, role: m.role, kind: m.kind, name: m.display_name, db });
  await next();
});

// A live explanation exists only for a pilot workspace. The public sample is always recorded, whatever is bound.
const LIVE_OFF: Record<string, string> = {
  demo: "The sample workspace never makes a paid call. It replays a recorded example.",
  no_key: "Live explanation is off: no Claude API key is bound to this deployment.",
  kill_switch: "Live explanation is off: the operator has switched paid calls off.",
  cap_reached: "Live explanation is off: the product's spending cap has been reached.",
  stale_prices: "Live explanation is off: the pinned price table is too old and must be rechecked before any paid call.",
  ledger_unavailable: "Live explanation is off: the spend ledger could not be read.",
};
async function liveState(c: C): Promise<{ available: boolean; reason: string | null; message: string | null; model: string | null }> {
  const off = (reason: string) => ({ available: false, reason, message: LIVE_OFF[reason]!, model: null });
  if (c.var.s.kind !== "pilot") return off("demo");
  if (!c.env.ANTHROPIC_API_KEY) return off("no_key");
  if (pricesStale()) return off("stale_prices");
  const b = await c.var.s.db.first<{ cap_nano: number; settled_nano: number; reserved_nano: number; kill: number }>("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1").catch(() => null);
  if (!b) return off("ledger_unavailable");
  if (b.kill) return off("kill_switch");
  if (b.settled_nano + b.reserved_nano >= b.cap_nano) return off("cap_reached");
  return { available: true, reason: null, message: null, model: c.env.CLAUDE_MODEL ?? DEFAULT_MODEL };
}
// A pilot workspace is always in live mode: when live is unavailable it gets the reason, never a recorded stand-in.
const mode = (c: C) => (c.var.s.kind === "pilot" ? "live" : "recorded");
const denied = (c: C) => fail(c, 403, "forbidden", `${c.var.s.name} has the ${c.var.s.role} role, which can read but not change this workspace.`);
const conflict = (c: C, current: number | null) => fail(c, 409, "version_conflict", "Someone else changed this first. Reload and try again.", { current_version: current });

app.post("/api/demo/reset", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can be reset.");
  const counts = await seedDemo(s.db, s.ws);
  await audit(s, "demo.reset", s.ws);
  return c.json({ workspace_id: s.ws, counts });
});

// Lets a visitor try each role. Demo only: a pilot member's role is set by the owner, not chosen.
app.post("/api/demo/actor", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can switch actor.");
  const b = await body(c, z.object({ member_id: z.string().max(64) }));
  if (!b.ok) return b.res;
  const m = await s.db.first<{ id: string; display_name: string; role: Session["role"] }>("SELECT id, display_name, role FROM members WHERE workspace_id = ? AND id = ?", s.ws, b.data.member_id);
  if (!m) return fail(c, 404, "not_found", "No such member in this workspace.");
  await startSession(c, { ws: s.ws, member: m.id, role: m.role, kind: "demo", exp: s.exp });
  await audit(s, "demo.actor", m.id);
  return c.json({ member: m });
});

/* ---------- reads ---------- */

app.get("/api/session", async (c) => {
  const s = c.var.s;
  const members = await s.db.all("SELECT id, display_name, role FROM members WHERE workspace_id = ? ORDER BY rowid", s.ws);
  const w = await s.db.first<{ name: string; expires_at: string | null }>("SELECT name, expires_at FROM workspaces WHERE id = ?", s.ws);
  return c.json({ workspace: { id: s.ws, kind: s.kind, name: w?.name, expires_at: w?.expires_at }, member: { id: s.member, display_name: s.name, role: s.role },
    members, analysis_mode: mode(c), recorded_label: RECORDED_LABEL });
});

app.get("/api/releases", async (c) => c.json({ releases: await listReleases(c.var.s.db, c.var.s.ws) }));

app.get("/api/compare", async (c) => {
  const q = z.object({ before: Build, after: Build }).safeParse(c.req.query());
  if (!q.success) return fail(c, 400, "bad_request", "before and after must be build numbers.");
  const v = await compareView(c.var.s.db, c.var.s, q.data.before, q.data.after);
  return v ? c.json({ ...v, analysis_mode: mode(c), live: await liveState(c) }) : fail(c, 404, "not_found", "One of these builds has no imported run in this workspace, or both are the same build.");
});

// Pixels of a frame that arrived inside a signed import. Frames of the committed evidence set are static assets.
app.get("/api/frames/:run/:frame", async (c) => {
  const s = c.var.s;
  const f = await s.db.first<{ data: string }>("SELECT data FROM frame_blobs WHERE workspace_id = ? AND run_id = ? AND frame_id = ?", s.ws, c.req.param("run"), c.req.param("frame"));
  const bytes = f && base64Bytes(f.data);
  if (!bytes) return fail(c, 404, "not_found", "No such frame in this workspace.");
  return c.body(bytes as unknown as ArrayBuffer, 200, { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400, immutable" });
});

app.get("/api/activity", async (c) => {
  const s = c.var.s;
  const runs = (await loadRuns(s.db, s.ws)).reverse();
  const last = runs[0];
  const audit_events = await s.db.all(
    `SELECT a.id, a.at, a.action, a.subject, a.detail, COALESCE(m.display_name, a.actor) AS actor_name FROM audit_events a
     LEFT JOIN members m ON m.workspace_id = a.workspace_id AND m.id = a.actor WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50`, s.ws);
  const jobs = await s.db.all("SELECT id, kind, status, mode, error, created_at, updated_at FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50", s.ws);
  // Ledger rows carry the workspace as a run ID prefix; recorded runs never reach the ledger.
  const calls = await s.db.first("SELECT COUNT(*) AS runs, COALESCE(SUM(settled_nano), 0) AS settled_nano, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens FROM ledger WHERE run_id LIKE ? || ':%'", s.ws);
  // Product-wide budget figures are operator only: GET /api/admin/ledger. A workspace sees its own calls.
  return c.json({
    journey: last ? { ...last.journey, steps: last.steps.map((x) => ({ n: x.n, name: x.name, action: x.action.text, assertion: x.assertion.text })) } : null,
    allowed_targets: (await workspaceOrigins(c, s.db, s.ws)).map((o) => ({ origin: o, kind: o === FIXTURE_ORIGIN ? "owned fixture app" : "owned preview" })),
    runner: { workspace_id: s.ws, secret_available: s.kind === "pilot" && s.role === "owner" && !!c.env.IMPORT_SECRET, import_url: `${new URL(c.req.url).origin}/api/imports` },
    runs: runs.map((r) => ({ run_id: r.run_id, build_id: r.build.id, commit_sha: r.build.commit_sha, profile_id: r.profile.id, browser: `${r.profile.browser} ${r.profile.browser_version}`, fixture_version: r.fixture_version,
      started_at: r.started_at, imported_at: r.imported_at, tally: tally(r).text, verdict: runVerdict(r), attempts: r.steps.reduce((n, x) => n + x.attempts.length, 0), bundle_sha256: r.bundle_sha256 })),
    audit: audit_events, jobs, calls, analysis_mode: mode(c), live: await liveState(c), imports_enabled: !!c.env.IMPORT_SECRET });
});

// The workspace's runner secret, shown to its owner on request. Pilot only: the sample is fed by the demo seed and the operator's secret.
app.post("/api/workspace/runner-secret", async (c) => {
  const s = c.var.s;
  if (s.kind !== "pilot") return fail(c, 403, "pilot_only", "A runner secret exists for a pilot workspace, not for the public sample.");
  if (s.role !== "owner") return fail(c, 403, "forbidden", `Only the workspace owner can see the runner secret. ${s.name} has the ${s.role} role.`);
  if (!c.env.IMPORT_SECRET) return fail(c, 503, "imports_disabled", "Imports are not configured on this deployment.");
  await audit(s, "runner_secret.view", s.ws);
  return c.json({ workspace_id: s.ws, secret: await runnerSecret(c, s.ws) });
});

app.get("/api/journeys", async (c) => c.json(await journeysView(c.var.s.db, c.var.s.ws, c.env)));

app.get("/api/runs/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  const run = RunId.safeParse(id).success ? (await loadRuns(s.db, s.ws)).find((r) => r.run_id === id) : undefined;
  if (!run) return fail(c, 404, "not_found", "No such run in this workspace.");
  return c.json({ run, triage: await triageRows(s.db, s.ws, id), explanations: await explanationsForRun(s.db, s.ws, id) });
});

app.get("/api/triage", async (c) => c.json({ items: await triageList(c.var.s.db, c.var.s.ws) }));

// Triage is a person's note on a recorded failure. It changes no result and does not open the approval gate.
app.put("/api/runs/:id/steps/:n/triage", async (c) => {
  const s = c.var.s, id = c.req.param("id"), n = Number(c.req.param("n"));
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: z.number().int().min(0), state: z.enum(["new", "known", "accepted_risk"]), note: z.string().trim().max(300).optional() }));
  if (!b.ok) return b.res;
  const run = (await loadRuns(s.db, s.ws)).find((r) => r.run_id === id), step = run?.steps[n - 1];
  if (!run || !step || !Number.isInteger(n)) return fail(c, 404, "not_found", "No such step in this workspace.");
  if (!["fail", "flaky"].includes(stepStatus(step.attempts))) return fail(c, 422, "not_a_failure", "Only a failed or flaky step can be triaged.");
  if (b.data.state === "accepted_risk" && !b.data.note) return fail(c, 422, "note_required", "Accepting a risk needs a note saying why.");
  const cur = (await triageRows(s.db, s.ws, id)).find((t) => t.step_n === n);
  const changed = cur
    ? await s.db.run("UPDATE triage SET state = ?, note = ?, set_by = ?, set_name = ?, set_at = ?, version = version + 1 WHERE workspace_id = ? AND run_id = ? AND step_n = ? AND version = ?", b.data.state, b.data.note || null, s.member, s.name, now(), s.ws, id, n, b.data.version)
    : b.data.version !== 0 ? 0 : await s.db.run("INSERT OR IGNORE INTO triage (workspace_id, run_id, step_n, state, note, set_by, set_name, set_at) VALUES (?,?,?,?,?,?,?,?)", s.ws, id, n, b.data.state, b.data.note || null, s.member, s.name, now());
  if (changed !== 1) return conflict(c, cur?.version ?? 0);
  await audit(s, "triage.set", `${id}#${n}`, { from: cur?.state ?? "new", to: b.data.state, note: b.data.note || null });
  return c.json({ triage: (await triageRows(s.db, s.ws, id)).find((t) => t.step_n === n) });
});

/* ---------- human release decision: role check, gate from imported data, optimistic concurrency, audit ---------- */

app.post("/api/releases/:build/decision", async (c) => {
  const s = c.var.s, build = c.req.param("build");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, decision: z.enum(["approved", "held", "none"]), baseline_build: Build.optional(), reason: z.string().trim().max(300).optional() }));
  if (!b.ok) return b.res;
  const rel = await getReleaseRow(s.db, s.ws, build);
  if (!rel) return fail(c, 404, "not_found", "No such build in this workspace.");
  const reason = b.data.reason || null;
  if (b.data.decision === "approved") {
    // The gate reads imported runner data and who is asking. No explanation, job or request field can open it.
    const view = b.data.baseline_build ? await compareView(s.db, s, b.data.baseline_build, build) : null;
    if (!view) return fail(c, 422, "no_baseline", "Approval needs a baseline build with imported runs to compare against.");
    if (!view.gate.ok) return fail(c, 422, "not_approvable", view.gate.reasons[0]!, { reasons: view.gate.reasons });
    if (view.gate.cautions.length && !reason) return fail(c, 422, "reason_required", "An assertion passed only after a retry. Say why the release is still safe to approve.", { cautions: view.gate.cautions });
  }
  if (b.data.decision === "held" && (reason?.length ?? 0) < 3) return fail(c, 422, "reason_required", "A hold needs a reason.");
  const on = b.data.decision !== "none";
  const changed = await s.db.run(
    "UPDATE releases SET decision = ?, baseline_build_id = ?, decided_by = ?, decided_name = ?, decided_at = ?, decision_reason = ?, version = version + 1 WHERE workspace_id = ? AND build_id = ? AND version = ?",
    on ? b.data.decision : null, on ? b.data.baseline_build ?? null : null, on ? s.member : null, on ? s.name : null, on ? now() : null, on ? reason : null, s.ws, build, b.data.version);
  if (changed !== 1) return conflict(c, rel.version);
  await audit(s, { approved: "release.approve", held: "release.hold", none: "release.clear_decision" }[b.data.decision], build, { from: rel.decision, baseline: b.data.baseline_build ?? null, reason });
  return c.json({ release: (await listReleases(s.db, s.ws)).find((r) => r.build_id === build) });
});

app.patch("/api/settings", async (c) => {
  const s = c.var.s;
  if (s.role !== "owner") return fail(c, 403, "forbidden", `Only an owner can change workspace settings. ${s.name} has the ${s.role} role.`);
  const b = await body(c, z.object({ version: Version, allow_self_approval: z.boolean() }));
  if (!b.ok) return b.res;
  const changed = await s.db.run("UPDATE workspaces SET allow_self_approval = ?, version = version + 1 WHERE id = ? AND version = ?", b.data.allow_self_approval ? 1 : 0, s.ws, b.data.version);
  if (changed !== 1) return conflict(c, (await s.db.first<{ version: number }>("SELECT version FROM workspaces WHERE id = ?", s.ws))?.version ?? null);
  await audit(s, "settings.self_approval", s.ws, { allow: b.data.allow_self_approval });
  return c.json({ settings: { allow_self_approval: b.data.allow_self_approval, version: b.data.version + 1 } });
});

/* ---------- jobs: explanation, demo rerun ---------- */

async function startJob(c: C, key: string, kind: "explain" | "rerun", input: object, m: "recorded" | "live") {
  const s = c.var.s, text = JSON.stringify(input);
  const load = (run: string, frame: string) => frameBytes(c, s.db, s.ws, run, frame);
  // The same key, or any job still in flight for the same input, returns the existing job.
  const existing = await getJob(s.db, s.ws, key)
    ?? await s.db.first<Job>("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND kind = ? AND status IN ('queued','running') AND input = ?", s.ws, kind, text);
  if (existing) {
    // A queued job whose first request died is picked up here; runJob ignores anything not queued.
    try { c.executionCtx.waitUntil(runJob(s.db, c.env, s.ws, existing.id, null, load)); } catch { /* tests: jobs run inline */ }
    return c.json({ job: existing, reused: true });
  }
  const t = now();
  await s.db.run("INSERT OR IGNORE INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)", s.ws, key, kind, text, m, t, t);
  await audit(s, "job.create", key, { kind, mode: m, ...input });
  const work = runJob(s.db, c.env, s.ws, key, null, load);
  let background = true;
  try { c.executionCtx.waitUntil(work); } catch { background = false; }   // no execution context outside the Workers runtime
  if (!background) await work;
  return c.json({ job: await getJob(s.db, s.ws, key), reused: false }, 202);
}

app.post("/api/explanations", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, before_run: RunId, after_run: RunId }));
  if (!b.ok) return b.res;
  const n = await s.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE workspace_id = ? AND run_id IN (?, ?)", s.ws, b.data.before_run, b.data.after_run);
  if (n?.n !== 2) return fail(c, 404, "not_found", "One of these runs is not in this workspace.");
  if (s.kind === "pilot") {
    // Nothing fake is offered: when a live call cannot be made, no job is created and the reason is the answer.
    const live = await liveState(c);
    if (!live.available) return fail(c, 409, "live_unavailable", live.message!, { reason: live.reason });
  }
  return startJob(c, b.data.idempotency_key, "explain", { before_run: b.data.before_run, after_run: b.data.after_run }, mode(c));
});

// The hosted app cannot launch a browser. In a sample workspace a "rerun" imports the committed runner result for the
// fixed build through the signed import; everywhere else a rerun is the runner's job.
app.post("/api/reruns", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, build: z.literal(DEMO_FIXED_BUILD) }));
  if (!b.ok) return b.res;
  if (s.kind !== "demo") return fail(c, 422, "runner_required", "Run the runner locally or from the workflow, then import its signed result.");
  return startJob(c, b.data.idempotency_key, "rerun", { build: b.data.build }, "recorded");
});

app.get("/api/jobs/:id", async (c) => {
  const job = await getJob(c.var.s.db, c.var.s.ws, c.req.param("id"));
  return job ? c.json({ job }) : fail(c, 404, "not_found", "No such job in this workspace.");
});

app.post("/api/jobs/:id/cancel", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const job = await getJob(s.db, s.ws, id);
  if (!job) return fail(c, 404, "not_found", "No such job in this workspace.");
  const changed = await s.db.run("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE workspace_id = ? AND id = ? AND status IN ('queued','running')", now(), s.ws, id);
  if (changed !== 1) return fail(c, 409, "already_finished", `This job is already ${job.status}.`);
  await audit(s, "job.cancel", id);
  return c.json({ job: await getJob(s.db, s.ws, id) });
});

/* ---------- shareable report: immutable sanitized snapshot behind a token with expiry and revocation ---------- */

type ReportRow = { id: string; before_build_id: string; after_build_id: string; created_at: string; expires_at: string; revoked_at: string | null; snapshot: string; workspace_id: string };
const REPORT_COLS = "id, before_build_id, after_build_id, created_at, expires_at, revoked_at, snapshot, workspace_id";
// The token is derived, so only its hash is stored and a member can still be shown the link again.
const reportToken = async (c: C, ws: string, id: string) => (await hmacHex(c.env.SESSION_SECRET!, `report:${ws}:${id}`)).slice(0, 40);
const reportState = (r: { expires_at: string; revoked_at: string | null }) => (r.revoked_at ? "revoked" : r.expires_at < now() ? "expired" : "active");

app.post("/api/reports", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, before: Build, after: Build, expires_in_days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7) }));
  if (!b.ok) return b.res;
  const id = b.data.idempotency_key, token = await reportToken(c, s.ws, id);
  const had = await s.db.first<ReportRow>(`SELECT ${REPORT_COLS} FROM reports WHERE workspace_id = ? AND id = ?`, s.ws, id);
  if (had) return c.json({ id, token, path: `/r/${token}`, created_at: had.created_at, expires_at: had.expires_at, reused: true });
  const cmp = await comparePairs(s.db, s.ws, b.data.before, b.data.after);
  if (!cmp) return fail(c, 404, "not_found", "One of these builds has no imported run in this workspace.");
  const explanations: Report["explanations"] = [];
  for (const p of cmp.pairs) {
    if (!p.a || !p.b) continue;
    const j = await s.db.first<{ result: string }>("SELECT result FROM jobs WHERE workspace_id = ? AND kind = 'explain' AND status = 'reviewable' AND json_extract(input, '$.before_run') = ? AND json_extract(input, '$.after_run') = ? ORDER BY created_at DESC LIMIT 1", s.ws, p.a.run_id, p.b.run_id);
    if (j) { const r = JSON.parse(j.result) as ExplainResult; explanations.push({ profile_id: p.profile_id, recorded: r.recorded, model: r.model, prompt_version: r.prompt_version, data: r.explanation }); }
  }
  const t = now(), w = await s.db.first<{ name: string }>("SELECT name FROM workspaces WHERE id = ?", s.ws);
  const snap = buildReport(w?.name ?? "", cmp.a, cmp.b, cmp.pairs, explanations, t);
  const expires = new Date(Date.now() + b.data.expires_in_days * 86_400_000).toISOString();
  await s.db.run("INSERT OR IGNORE INTO reports (workspace_id, id, token_hash, before_build_id, after_build_id, created_by, created_at, expires_at, snapshot) VALUES (?,?,?,?,?,?,?,?,?)",
    s.ws, id, await sha256Hex(token), b.data.before, b.data.after, s.member, t, expires, JSON.stringify(snap));
  await audit(s, "report.create", id, { before: b.data.before, after: b.data.after, expires_at: expires, runner_verdict: snap.runner_verdict });
  return c.json({ id, token, path: `/r/${token}`, created_at: t, expires_at: expires, reused: false }, 201);
});

app.get("/api/reports", async (c) => {
  const s = c.var.s;
  const rows = await s.db.all<ReportRow>(`SELECT ${REPORT_COLS} FROM reports WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50`, s.ws);
  return c.json({ reports: await Promise.all(rows.map(async ({ snapshot, workspace_id: _w, ...r }) => {
    const p = JSON.parse(snapshot) as Report;
    return { ...r, state: reportState(r), path: `/r/${await reportToken(c, s.ws, r.id)}`, runner_verdict: p.runner_verdict, decision: p.decision };
  })) });
});

app.post("/api/reports/:id/revoke", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const changed = await s.db.run("UPDATE reports SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL", now(), s.ws, id);
  if (changed !== 1) return (await s.db.first("SELECT 1 AS x FROM reports WHERE workspace_id = ? AND id = ?", s.ws, id)) ? fail(c, 409, "already_revoked", "This link is already revoked.") : fail(c, 404, "not_found", "No such report in this workspace.");
  await audit(s, "report.revoke", id);
  return c.json({ id, state: "revoked" });
});

async function frameBytes(c: C, db: Sql, ws: string, run: string, frame: string): Promise<Uint8Array | null> {
  if (!FRAME_PATH.test(run) || !FRAME_ID.test(frame)) return null;
  const blob = await db.first<{ data: string }>("SELECT data FROM frame_blobs WHERE workspace_id = ? AND run_id = ? AND frame_id = ?", ws, run, frame);
  if (blob) return base64Bytes(blob.data);
  const res = await c.env.ASSETS.fetch(new URL(`/evidence/${run}/${frame}.webp`, c.req.url));
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
}
const reportFrames = (r: Report) => r.profiles.flatMap((p) => p.key_frames.flatMap((k) => [k.a, k.b])).filter((f): f is NonNullable<typeof f> => !!f);

// The static export folder: index.html, report.json and the frames it shows, as one ZIP. Opens from disk with no server.
app.get("/api/reports/:id/export.zip", async (c) => {
  const s = c.var.s;
  const row = await s.db.first<ReportRow>(`SELECT ${REPORT_COLS} FROM reports WHERE workspace_id = ? AND id = ?`, s.ws, c.req.param("id"));
  if (!row) return fail(c, 404, "not_found", "No such report in this workspace.");
  const snap = JSON.parse(row.snapshot) as Report, enc = new TextEncoder(), dir = `changeproof-report-${snap.after.build_id}`;
  const files: { name: string; data: Uint8Array }[] = [{ name: `${dir}/index.html`, data: enc.encode(reportHtml(snap, (f) => `frames/${f.frame_id}.webp`, null)) }, { name: `${dir}/report.json`, data: enc.encode(JSON.stringify(snap, null, 1)) }];
  for (const f of reportFrames(snap)) { const bytes = await frameBytes(c, s.db, s.ws, f.run_id, f.frame_id); if (bytes) files.push({ name: `${dir}/frames/${f.frame_id}.webp`, data: bytes }); }
  await audit(s, "report.export", row.id);
  return c.body(zip(files) as unknown as ArrayBuffer, 200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${dir}.zip"` });
});

app.all("/api/*", (c) => fail(c, 404, "not_found", "No such endpoint."));

/* ---------- public report link: no session, one report, nothing else ---------- */

const page = (c: C, status: 200 | 404 | 410, html: string) => new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": REPORT_CSP, "X-Robots-Tag": "noindex", ...HEADERS } });
const gone = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · ChangeProof</title><style>body{margin:0;background:#16181B;color:#ECEEF0;font:16px/24px system-ui,sans-serif}main{max-width:520px;margin:0 auto;padding:64px 16px}h1{font-size:28px;line-height:32px}a{color:inherit}</style></head><body><main><h1>${title}</h1><p>${text}</p><p><a href="/">About ChangeProof</a></p></main></body></html>`;

async function publicReport(c: C): Promise<{ row: ReportRow; snap: Report } | Response> {
  const token = c.req.param("token") ?? "";
  if (!c.env.SESSION_SECRET || !/^[0-9a-f]{40}$/.test(token)) return page(c, 404, gone("Report not found", "This link does not match a release report."));
  const row = await d1(c.env.DB).first<ReportRow>(`SELECT ${REPORT_COLS} FROM reports WHERE token_hash = ?`, await sha256Hex(token));
  if (!row) return page(c, 404, gone("Report not found", "This link does not match a release report."));
  const state = reportState(row);
  if (state !== "active") return page(c, 410, gone(state === "revoked" ? "This report link was revoked" : "This report link has expired", "Ask the team that shared it for a new link."));
  return { row, snap: JSON.parse(row.snapshot) as Report };
}

app.get("/r/:token", async (c) => {
  const r = await publicReport(c);
  return r instanceof Response ? r : page(c, 200, reportHtml(r.snap, (f) => `/r/${c.req.param("token")}/frames/${f.run_id}/${f.frame_id}.webp`, "/fonts"));
});

// Only frames named in that report's snapshot are served through its token.
app.get("/r/:token/frames/:run/:file", async (c) => {
  const r = await publicReport(c);
  if (r instanceof Response) return new Response("not found", { status: r.status });
  const run = c.req.param("run"), frame = c.req.param("file").replace(/\.webp$/, "");
  const bytes = reportFrames(r.snap).some((f) => f.run_id === run && f.frame_id === frame) ? await frameBytes(c, d1(c.env.DB), r.row.workspace_id, run, frame) : null;
  return bytes ? new Response(bytes as unknown as ArrayBuffer, { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=3600", ...HEADERS } }) : new Response("not found", { status: 404 });
});

// App shell: known routes get it with 200, everything else gets the same shell with a real 404 status.
app.get("*", async (c) => {
  const shell = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const known = APP_ROUTES.test(new URL(c.req.url).pathname);
  // index.html carries a static first paint of the landing hero. Every other route gets the shell without it.
  const html = (await shell.text()).replace(/<!--hero-->[\s\S]*<!--\/hero-->/, "");
  return new Response(html, { status: known ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Content-Security-Policy": APP_CSP,
    ...(known && INDEXABLE.test(new URL(c.req.url).pathname) ? {} : { "X-Robots-Tag": "noindex" }), ...HEADERS } });
});

export default app;
