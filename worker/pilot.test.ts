// The pilot path: sign-in, an empty workspace fed by its own runner secret, tenant boundaries, and the live
// explanation through the same routes the screens call. The Anthropic client is mocked; nothing here reaches a network.
import { createHash, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import recorded from "../fixtures/recorded-explanations.json";
import type { Bundle } from "../shared/verdict";

const sdk = vi.hoisted(() => ({ requests: [] as any[], reply: null as any }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; }
  class Anthropic {
    static APIError = APIError;
    constructor(public opts: unknown) {}
    messages = {
      countTokens: async () => ({ input_tokens: 3000 }),
      create: async (req: unknown) => { sdk.requests.push(req); const { parsed_output, ...rest } = sdk.reply; return { ...rest, content: [{ type: "text", text: JSON.stringify(parsed_output) }] }; },
    };
  }
  return { default: Anthropic };
});

import { EVIDENCE } from "./domain";
import { PROMPT_VERSION } from "./explain";
import app from "./index";

const answer = recorded.items["r-2291-p-01>r-2304-p-01"];
const body = (run: string, patch: (b: Bundle) => void = () => {}) => { const b = JSON.parse(EVIDENCE.find((e) => e.head.run_id === run)!.body) as Bundle; patch(b); return JSON.stringify(b); };
const sign = (text: string, secret: string) => `sha256=${createHmac("sha256", secret).update(text).digest("hex")}`;

function world(extra: Record<string, string> = {}) {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  const env = { DB, SESSION_SECRET: "session-secret", IMPORT_SECRET: "server-import-secret", CLAUDE_MODEL: "claude-sonnet-5-5", ASSETS: { fetch: async (u: URL) => (String(u).includes("/evidence/") ? new Response("no", { status: 404 }) : new Response("shell")) }, ...extra };
  const call = async (method: string, path: string, cookie?: string, json?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, body: json === undefined ? undefined : typeof json === "string" ? json : JSON.stringify(json), headers: { ...(cookie ? { Cookie: cookie } : {}), ...(json === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, env);
    const text = await res.text();
    return { status: res.status, res, text, json: (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : null as any };
  };
  // What scripts/create-pilot.mjs writes: an empty pilot workspace, one owner, the hash of an invite code.
  const pilot = (ws: string, code: string, origins: string | null = null) => {
    raw.prepare("INSERT INTO workspaces (id, name, kind, created_at, expires_at, allowed_origins) VALUES (?, ?, 'pilot', '2026-12-02', NULL, ?)").run(ws, `Pilot ${ws}`, origins);
    raw.prepare("INSERT INTO members (workspace_id, id, display_name, role, invite_hash) VALUES (?, ?, ?, 'owner', ?)").run(ws, `m_${ws}`, `Owner of ${ws}`, createHash("sha256").update(code).digest("hex"));
  };
  const login = async (ws: string, code: string) => { const r = await call("POST", "/api/login", undefined, { workspace_id: ws, invite_code: code }); return { ...r, cookie: r.res.headers.get("set-cookie")?.split(";")[0] ?? "" }; };
  const secret = async (cookie: string) => (await call("POST", "/api/workspace/runner-secret", cookie, {})).json.secret as string;
  const push = (ws: string, text: string, key: string) => call("POST", "/api/imports", undefined, text, { "X-ChangeProof-Workspace": ws, "X-ChangeProof-Signature": sign(text, key) });
  const count = (sql: string, ...p: string[]) => (raw.prepare(sql).get(...p) as { n: number }).n;
  return { raw, call, pilot, login, secret, push, count };
}

describe("pilot sign-in", () => {
  it("signs in with the right code, and gives one generic answer for a wrong code, an unknown workspace and a sample workspace", async () => {
    const w = world();
    w.pilot("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001");
    const demo = (await w.call("POST", "/api/demo/start", undefined, {})).json.workspace_id as string;
    for (const [ws, code] of [["pilot_aaaaaaaaaaaa", "invite-code-for-a-0002"], ["pilot_does_not_exist", "invite-code-for-a-0001"], [demo, "invite-code-for-a-0001"]] as const) {
      const r = await w.login(ws, code);
      expect([r.status, r.json.error, r.cookie]).toEqual([401, { code: "bad_login", message: "That workspace and invite code do not match." }, ""]);
    }
    expect((await w.call("POST", "/api/login", undefined, { workspace_id: "pilot_aaaaaaaaaaaa", invite_code: "short" })).status).toBe(400);
    const ok = await w.login("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001");
    expect([ok.status, ok.json]).toEqual([200, { workspace_id: "pilot_aaaaaaaaaaaa", member: { id: "m_pilot_aaaaaaaaaaaa", display_name: "Owner of pilot_aaaaaaaaaaaa", role: "owner" } }]);
    expect(ok.res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect((await w.call("GET", "/api/session", ok.cookie)).json).toMatchObject({ workspace: { id: "pilot_aaaaaaaaaaaa", kind: "pilot", expires_at: null }, member: { role: "owner" }, analysis_mode: "live" });
    // The code is stored only as a hash and appears in no log row.
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM members").all()) + JSON.stringify(w.raw.prepare("SELECT * FROM audit_events").all())).not.toContain("invite-code-for-a");
    expect((w.raw.prepare("SELECT action FROM audit_events WHERE workspace_id = 'pilot_aaaaaaaaaaaa'").all() as any[]).map((a) => a.action)).toEqual(["auth.login"]);
    // Sign out clears the cookie.
    const out = await w.call("POST", "/api/logout", ok.cookie);
    expect([out.status, out.res.headers.get("set-cookie")]).toEqual([200, expect.stringMatching(/cp_session=;.*Max-Age=0/i)]);
  });

  it("rate limits sign-in per address and workspace: the sixth attempt in 15 minutes is refused even with the right code", async () => {
    const w = world();
    w.pilot("pilot_bbbbbbbbbbbb", "invite-code-for-b-0001");
    for (let i = 0; i < 5; i++) expect((await w.login("pilot_bbbbbbbbbbbb", `wrong-code-${i}-xxxx`)).status).toBe(401);
    const sixth = await w.login("pilot_bbbbbbbbbbbb", "invite-code-for-b-0001");
    expect([sixth.status, sixth.json.error.code, sixth.cookie]).toEqual([429, "rate_limited", ""]);
    w.pilot("pilot_cccccccccccc", "invite-code-for-c-0001");
    expect((await w.login("pilot_cccccccccccc", "invite-code-for-c-0001")).status).toBe(200);   // another workspace is not locked out
  });
});

describe("a pilot workspace: empty at first, fed only by its own runner", () => {
  it("starts with nothing, shows its ID and runner secret to the owner, and accepts imports signed with that secret", async () => {
    const w = world();
    w.pilot("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001");
    const a = await w.login("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001");
    expect((await w.call("GET", "/api/releases", a.cookie)).json).toEqual({ releases: [] });
    expect((await w.call("GET", "/api/triage", a.cookie)).json).toEqual({ items: [] });
    expect((await w.call("GET", "/api/compare?before=2291&after=2304", a.cookie)).status).toBe(404);
    const act = (await w.call("GET", "/api/activity", a.cookie)).json;
    expect(act).toMatchObject({ runs: [], journey: null, analysis_mode: "live", runner: { workspace_id: "pilot_aaaaaaaaaaaa", secret_available: true, import_url: "http://localhost/api/imports" } });
    expect(act.budget).toBeUndefined();                       // product-wide spend is operator only
    // Sample-only controls are refused.
    expect((await w.call("POST", "/api/demo/reset", a.cookie)).status).toBe(403);
    expect((await w.call("POST", "/api/demo/actor", a.cookie, { member_id: "m_pilot_aaaaaaaaaaaa" })).status).toBe(403);
    expect((await w.call("POST", "/api/reruns", a.cookie, { idempotency_key: "pilot-rerun-01", build: "2305" })).json.error.code).toBe("runner_required");
    const key = await w.secret(a.cookie);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toBe("server-import-secret");
    expect((await w.push("pilot_aaaaaaaaaaaa", body("r-2291-p-01"), key)).status).toBe(201);
    expect((await w.push("pilot_aaaaaaaaaaaa", body("r-2304-p-01"), key)).json).toMatchObject({ run_id: "r-2304-p-01", duplicate: false });
    expect((await w.push("pilot_aaaaaaaaaaaa", body("r-2304-p-01"), key)).json.duplicate).toBe(true);
    const cmp = (await w.call("GET", "/api/compare?before=2291&after=2304", a.cookie)).json;
    expect(cmp.runs.after[0].steps[6].attempts).toHaveLength(3);
    expect(cmp.gate.reasons).toContain("phone-390: assertion 2304-P-07.asr failed.");
    // The owner of the workspace records the decision, by name.
    const held = await w.call("POST", "/api/releases/2304/decision", a.cookie, { version: 1, decision: "held", reason: "2304-P-07.asr failed" });
    expect(held.json.release).toMatchObject({ decision: "held", decided_name: "Owner of pilot_aaaaaaaaaaaa" });
    expect((w.raw.prepare("SELECT action FROM audit_events WHERE workspace_id = 'pilot_aaaaaaaaaaaa' ORDER BY id").all() as any[]).map((x) => x.action)).toEqual(["auth.login", "runner_secret.view", "run.import", "run.import", "release.hold"]);
  });

  it("tenant boundary: one pilot's secret, session and data open nothing in another pilot or in the sample", async () => {
    const w = world();
    w.pilot("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001"); w.pilot("pilot_bbbbbbbbbbbb", "invite-code-for-b-0001");
    const a = await w.login("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001"), b = await w.login("pilot_bbbbbbbbbbbb", "invite-code-for-b-0001");
    const demo = await w.call("POST", "/api/demo/start", undefined, {}), demoCookie = demo.res.headers.get("set-cookie")!.split(";")[0]!, demoWs = demo.json.workspace_id as string;
    const keyA = await w.secret(a.cookie), keyB = await w.secret(b.cookie);
    expect(keyA).not.toBe(keyB);
    const text = body("r-2304-p-01");
    // A's secret signs for A only.
    for (const target of ["pilot_bbbbbbbbbbbb", demoWs]) { const r = await w.push(target, text, keyA); expect([r.status, r.json.error.code]).toEqual([401, "bad_signature"]); }
    expect((await w.push("pilot_aaaaaaaaaaaa", text, keyB)).status).toBe(401);
    expect((await w.push("pilot_aaaaaaaaaaaa", text, keyA)).status).toBe(201);
    expect(w.count("SELECT COUNT(*) AS n FROM runs WHERE workspace_id != 'pilot_aaaaaaaaaaaa' AND workspace_id NOT LIKE 'demo_%'")).toBe(0);
    // B and the sample cannot read A's run, frames, triage or reports; A cannot read the sample's.
    for (const cookie of [b.cookie, demoCookie]) {
      expect(((await w.call("GET", "/api/releases", cookie)).json.releases as any[]).some((r) => r.run_count === 1 && r.build_id === "2304" && r.profiles.length === 1)).toBe(false);
      expect((await w.call("PUT", "/api/runs/r-2304-p-01/steps/7/triage", cookie, { version: 0, state: "known" })).json.triage?.set_name ?? "").not.toContain("pilot_aaaaaaaaaaaa");
    }
    expect((await w.call("GET", "/api/runs/r-2304-p-01", b.cookie)).status).toBe(404);
    expect((await w.call("GET", "/api/runs/r-2304-d-01", a.cookie)).status).toBe(404);          // exists only in the sample
    expect((await w.call("GET", "/api/triage", a.cookie)).json.items.map((i: any) => i.state)).toEqual(["new"]);   // untouched by the others
    // The sample has no runner secret, and a pilot cookie with a forged workspace gets nothing.
    expect((await w.call("POST", "/api/workspace/runner-secret", demoCookie, {})).json.error.code).toBe("pilot_only");
    const [name, value] = a.cookie.split("="), [payload, sig] = value!.split(".");
    const forged = Buffer.from(Buffer.from(payload!, "base64url").toString().replace("pilot_aaaaaaaaaaaa", "pilot_bbbbbbbbbbbb")).toString("base64url");
    expect(forged).not.toBe(payload);
    expect((await w.call("GET", "/api/session", `${name}=${forged}.${sig}`)).status).toBe(401);
    // An owned origin belongs to the workspace it was configured for.
    w.pilot("pilot_dddddddddddd", "invite-code-for-d-0001", '["https://preview.customer.example"]');
    const d = await w.login("pilot_dddddddddddd", "invite-code-for-d-0001"), keyD = await w.secret(d.cookie);
    const preview = body("r-2305-p-01", (x) => { x.target = { key: "preview", origin: "https://preview.customer.example" }; });
    expect((await w.push("pilot_dddddddddddd", preview, keyD)).status).toBe(201);
    expect((await w.push("pilot_aaaaaaaaaaaa", preview, keyA)).json.error.code).toBe("target_not_allowed");
  });
});

describe("the live explanation in a pilot workspace", () => {
  beforeEach(() => { sdk.requests.length = 0; sdk.reply = { parsed_output: answer, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_pilot" }; });
  afterEach(() => { vi.useRealTimers(); });

  async function ready(extra: Record<string, string> = { ANTHROPIC_API_KEY: "test-key-never-sent" }) {
    const w = world(extra);
    w.pilot("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001");
    const a = await w.login("pilot_aaaaaaaaaaaa", "invite-code-for-a-0001"), key = await w.secret(a.cookie);
    await w.push("pilot_aaaaaaaaaaaa", body("r-2291-p-01"), key); await w.push("pilot_aaaaaaaaaaaa", body("r-2304-p-01"), key);
    const ask = (k: string) => w.call("POST", "/api/explanations", a.cookie, { idempotency_key: k, before_run: "r-2291-p-01", after_run: "r-2304-p-01" });
    const live = async () => (await w.call("GET", "/api/compare?before=2291&after=2304", a.cookie)).json.live;
    return { w, a, ask, live };
  }

  it("runs through the same routes the screen calls, with the configured model, and is never labeled as recorded", async () => {
    const { w, a, ask, live } = await ready();
    expect(await live()).toEqual({ available: true, reason: null, message: null, model: "claude-sonnet-5-5" });
    const r = await ask("pilot-explain-0001");
    expect([r.status, r.json.job.mode, r.json.job.status]).toEqual([202, "live", "reviewable"]);
    const result = JSON.parse(r.json.job.result);
    expect(result).toMatchObject({ recorded: false, model: "claude-sonnet-5-5", prompt_version: PROMPT_VERSION, explanation: { outcome: "explained" } });
    expect(sdk.requests).toHaveLength(1);
    expect(sdk.requests[0]).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 1500 });
    expect(JSON.stringify(sdk.requests[0])).not.toContain("test-key-never-sent");
    // The comparison now carries the live job; the workspace sees its own call, and no product-wide budget.
    const cmp = (await w.call("GET", "/api/compare?before=2291&after=2304", a.cookie)).json;
    expect(cmp.explain_jobs["phone-390"]).toMatchObject({ id: "pilot-explain-0001", mode: "live", status: "reviewable" });
    const act = (await w.call("GET", "/api/activity", a.cookie)).json;
    expect(act.calls).toMatchObject({ runs: 1, settled_nano: 3000 * 2000 + 500 * 10000 });
    expect((await w.call("GET", "/api/runs/r-2304-p-01", a.cookie)).json.explanations).toMatchObject([{ mode: "live", status: "reviewable", model: "claude-sonnet-5-5", latency_ms: expect.any(Number) }]);
    // The explanation changed nothing: approval is still refused by the runner's result.
    expect((await w.call("POST", "/api/releases/2304/decision", a.cookie, { version: 1, decision: "approved", baseline_build: "2291" })).json.error.code).toBe("not_approvable");
    // A report built now carries the live explanation without the recorded label.
    const rep = await w.call("POST", "/api/reports", a.cookie, { idempotency_key: "pilot-report-0001", before: "2291", after: "2304" });
    const html = (await w.call("GET", rep.json.path)).text;
    expect(html).toContain("AI explanation");
    expect(html).not.toContain("Recorded example");
  });

  it("gives the exact reason when live is unavailable, creates no job and offers no recorded stand-in", async () => {
    for (const [name, setup, reason, message] of [
      ["no key", { env: {} }, "no_key", "Live explanation is off: no Claude API key is bound to this deployment."],
      ["kill switch", { sql: "UPDATE budget SET kill = 1" }, "kill_switch", "Live explanation is off: the operator has switched paid calls off."],
      ["cap reached", { sql: "UPDATE budget SET settled_nano = cap_nano" }, "cap_reached", "Live explanation is off: the product's spending cap has been reached."],
      ["stale prices", { clock: "2027-06-01T00:00:00Z" }, "stale_prices", "Live explanation is off: the pinned price table is too old and must be rechecked before any paid call."],
      ["no ledger", { sql: "DELETE FROM budget" }, "ledger_unavailable", "Live explanation is off: the spend ledger could not be read."]] as const) {
      if ("clock" in setup) vi.useFakeTimers({ now: new Date(setup.clock), toFake: ["Date"] });
      const { w, ask, live } = await ready("env" in setup ? setup.env : { ANTHROPIC_API_KEY: "k" });
      if ("sql" in setup) w.raw.exec(setup.sql);
      expect(await live(), name).toEqual({ available: false, reason, message, model: null });
      const r = await ask(`pilot-off-${reason.slice(0, 6)}-01`);
      expect([r.status, r.json.error], name).toEqual([409, { code: "live_unavailable", message, reason }]);
      expect(w.count("SELECT COUNT(*) AS n FROM jobs"), name).toBe(0);
      vi.useRealTimers();
    }
    expect(sdk.requests).toHaveLength(0);
  });

  it("a refusal that can only be known at call time fails the job with its reason; the public sample stays recorded whatever is bound", async () => {
    const { w, ask } = await ready({ ANTHROPIC_API_KEY: "k", CLAUDE_MODEL: "claude-not-in-the-price-table" });
    const r = await ask("pilot-unknown-model");
    expect(r.json.job).toMatchObject({ mode: "live", status: "failed", error: "unknown_model", result: null });
    expect(sdk.requests).toHaveLength(0);
    // Sample workspace on the same deployment, key bound: recorded, labeled, no call.
    const demo = await w.call("POST", "/api/demo/start", undefined, {}), cookie = demo.res.headers.get("set-cookie")!.split(";")[0]!;
    const cmp = (await w.call("GET", "/api/compare?before=2291&after=2304", cookie)).json;
    expect([cmp.analysis_mode, cmp.live]).toEqual(["recorded", { available: false, reason: "demo", message: "The sample workspace never makes a paid call. It replays a recorded example.", model: null }]);
    const job = (await w.call("POST", "/api/explanations", cookie, { idempotency_key: "sample-explain-01", before_run: "r-2291-p-01", after_run: "r-2304-p-01" })).json.job;
    expect([job.mode, job.status, JSON.parse(job.result).recorded, JSON.parse(job.result).model]).toEqual(["recorded", "reviewable", true, "recorded"]);
    expect(sdk.requests).toHaveLength(0);
    expect(w.count("SELECT COUNT(*) AS n FROM ledger WHERE status = 'settled'")).toBe(0);
  });
});
