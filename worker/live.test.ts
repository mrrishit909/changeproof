// The live explanation path with the Anthropic client mocked. No network call is made anywhere in this file.
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import recorded from "../fixtures/recorded-explanations.json";
import type { Bundle } from "../shared/verdict";

const sdk = vi.hoisted(() => ({ requests: [] as any[], counted: [] as any[], reply: null as any, fail: null as any }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; constructor(status?: number, message = "provider message that must never be stored") { super(message); this.status = status; } }
  class OverloadedError extends APIError {}
  class BadRequestError extends APIError {}
  class APIConnectionTimeoutError extends APIError {}
  class Anthropic {
    static APIError = APIError; static OverloadedError = OverloadedError; static BadRequestError = BadRequestError; static APIConnectionTimeoutError = APIConnectionTimeoutError;
    constructor(public opts: unknown) {}
    messages = {
      countTokens: async (req: unknown) => { sdk.counted.push(req); return { input_tokens: 4200 }; },
      create: async (req: unknown) => { sdk.requests.push(req); await new Promise((r) => setTimeout(r, 30)); if (sdk.fail) throw sdk.fail; const { parsed_output, text, ...rest } = sdk.reply; return { ...rest, content: text !== undefined ? [{ type: "text", text }] : parsed_output == null ? [] : [{ type: "text", text: JSON.stringify(parsed_output) }] }; },
    };
  }
  return { default: Anthropic };
});

import { EVIDENCE, runJob } from "./domain";
import { importBundle } from "./bundle";
import { MAX_IMAGE_BYTES, userBlocks } from "./explain";
import { d1 } from "./lib";

const SECRET = "live-test-import-secret";
function world() {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  raw.exec("INSERT INTO workspaces (id, name, kind, created_at) VALUES ('pilot1', 'Pilot', 'pilot', '2026-11-29')");
  return { raw, db: d1(DB) };
}
const png = (run: string, frame: string) => new Uint8Array(readFileSync(new URL(`../public/evidence/${run}/${frame}.webp`, import.meta.url)));
const answer = recorded.items["r-2291-p-01>r-2304-p-01"];

describe("live explanation request (mocked client)", () => {
  beforeEach(() => { sdk.requests.length = 0; sdk.counted.length = 0; sdk.fail = null; sdk.reply = { parsed_output: answer, stop_reason: "end_turn", usage: { input_tokens: 4200, output_tokens: 600 }, _request_id: "req_mock" }; });

  async function seed(patch: (b: Bundle) => void = () => {}) {
    const w = world();
    for (const run of ["r-2291-p-01", "r-2304-p-01"]) {
      const b = JSON.parse(EVIDENCE.find((e) => e.head.run_id === run)!.body) as Bundle;
      if (run === "r-2304-p-01") patch(b);
      const body = JSON.stringify(b);
      await importBundle(w.db, "pilot1", body, `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`, [SECRET], ["http://127.0.0.1:8799"]);
    }
    w.raw.prepare("INSERT INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES ('pilot1', 'live-job-0001', 'explain', 'queued', ?, 'live', '2026-11-29', '2026-11-29')")
      .run(JSON.stringify({ before_run: "r-2291-p-01", after_run: "r-2304-p-01" }));
    return w;
  }
  const job = (w: ReturnType<typeof world>) => w.raw.prepare("SELECT status, error, result FROM jobs WHERE id = 'live-job-0001'").get() as { status: string; error: string | null; result: string | null };

  it("sends the redacted text plus the failing frame pair as two image blocks, and settles the ledger from usage", async () => {
    // The commit text of the after build carries a credential and an address. Imports do not scan that field, so only redaction stands between it and the model.
    const w = await seed((b) => { b.build.change_summary += " Deployed using Bearer live-9f8e7d6c5b4a by ops@fernhill.test, session_token=abc123xyz."; });
    const asked: string[] = [];
    await runJob(w.db, { ANTHROPIC_API_KEY: "test-key-never-sent" }, "pilot1", "live-job-0001", null, async (run, frame) => { asked.push(`${run}/${frame}`); return png(run, frame); });
    expect(job(w)).toMatchObject({ status: "reviewable", error: null });
    expect(asked).toEqual(["r-2291-p-01/2291-P-07", "r-2304-p-01/2304-P-07"]);

    expect(sdk.requests).toHaveLength(1);
    const req = sdk.requests[0];
    expect(req).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1500 });
    expect(req.system).toContain("untrusted data");
    expect(req.output_config.format).toBeDefined();
    expect(req.messages).toHaveLength(1);
    const blocks = req.messages[0].content as any[];
    expect(blocks.map((b) => b.type)).toEqual(["text", "text", "image", "text", "image"]);
    expect([blocks[1].text, blocks[3].text]).toEqual(["Frame 2291-P-07 (before build):", "Frame 2304-P-07 (after build):"]);
    for (const [i, frame] of [[2, png("r-2291-p-01", "2291-P-07")], [4, png("r-2304-p-01", "2304-P-07")]] as const) {
      expect(blocks[i].source).toMatchObject({ type: "base64", media_type: "image/webp" });
      const sent = Buffer.from(blocks[i].source.data, "base64");
      expect(sent.equals(Buffer.from(frame))).toBe(true);
      expect(sent.length).toBeLessThan(MAX_IMAGE_BYTES);
    }
    // Redaction ran before the request was built: the same request went to token counting and to the model, and neither carries the secrets.
    expect(sdk.counted[0].messages).toEqual(req.messages);
    const text = blocks[0].text as string;
    for (const leak of ["live-9f8e7d6c5b4a", "ops@fernhill.test", "abc123xyz", "marguerite@fernhill.test", "127.0.0.1", "sha256="]) expect(JSON.stringify(req)).not.toContain(leak);
    expect(text).toContain("Bearer [redacted]");
    expect(text).toContain("[redacted email]");
    expect(text).toContain('"runner_result": "fail"');
    expect(text).toContain("<citable_ids>");
    expect(JSON.stringify(req)).not.toContain("test-key-never-sent");

    const result = JSON.parse(job(w).result!);
    expect(result).toMatchObject({ recorded: false, model: "claude-haiku-5-5", prompt_version: "explain-v4", sent: { image_frame_ids: ["2291-P-07", "2304-P-07"] } });
    expect(w.raw.prepare("SELECT status, input_tokens, output_tokens, settled_nano, request_id FROM ledger").all()).toEqual([{ status: "settled", input_tokens: 4200, output_tokens: 600, settled_nano: 4200 * 100 + 600 * 500, request_id: "req_mock" }]);
    // The request's duration is recorded on the ledger row and carried into the result.
    const lat = (w.raw.prepare("SELECT latency_ms FROM ledger").get() as { latency_ms: number }).latency_ms;
    expect(lat).toBeGreaterThanOrEqual(25);
    expect(lat).toBeLessThan(2000);
    expect(result.latency_ms).toBe(lat);
    expect((w.raw.prepare("SELECT l.latency_ms FROM jobs j JOIN ledger l ON l.run_id = j.workspace_id || ':' || j.id").get() as { latency_ms: number }).latency_ms).toBe(lat);
    expect(w.raw.prepare("SELECT reserved_nano, settled_nano FROM budget").get()).toEqual({ reserved_nano: 0, settled_nano: 720_000 });
  });

  it("a model answer that cites a missing ID, is cut off, or is refused never becomes a result", async () => {
    for (const [reply, code] of [
      [{ parsed_output: { ...answer, suggested_next_check: "Run npx playwright test --headed against https://shop.example" }, stop_reason: "end_turn" }, "unsafe_text"],
      [{ parsed_output: { ...answer, observed_failure: { text: "x", evidence_ids: ["2304-P-99.asr"] } }, stop_reason: "end_turn" }, "unknown_evidence_id"],
      [{ parsed_output: answer, stop_reason: "max_tokens" }, "truncated"],
      [{ parsed_output: null, stop_reason: "refusal" }, "refusal"],
      [{ parsed_output: null, stop_reason: "end_turn" }, "malformed"]] as const) {
      const w = await seed();
      sdk.reply = { ...reply, usage: { input_tokens: 10, output_tokens: 10 }, _request_id: "req_mock" };
      await runJob(w.db, { ANTHROPIC_API_KEY: "k" }, "pilot1", "live-job-0001", null, async () => null);
      expect(job(w), code).toMatchObject({ status: "failed", error: code });
      expect(JSON.parse(job(w).result ?? "{}").explanation).toBeUndefined();
    }
  });

  it("sends at most two frames, leaves out one over the size limit, and sends text alone when no frame can be loaded", async () => {
    const ref = (frame_id: string) => ({ run_id: "r", frame_id, side: "after" as const });
    const small = new Uint8Array(1000), big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    const r = userBlocks("evidence", [{ ref: ref("a"), bytes: big }, { ref: ref("b"), bytes: small }, { ref: ref("c"), bytes: null }, { ref: ref("d"), bytes: small }]);
    expect(r.sent).toEqual(["b"]);                                        // only the first two candidates are considered at all
    expect(r.blocks.map((b) => b.type)).toEqual(["text", "text", "image"]);
    expect(userBlocks("evidence", [{ ref: ref("a"), bytes: null }]).blocks).toEqual([{ type: "text", text: "evidence" }]);
    const w = await seed();
    await runJob(w.db, { ANTHROPIC_API_KEY: "k" }, "pilot1", "live-job-0001");   // no frame loader at all
    expect(sdk.requests[0].messages[0].content.map((b: any) => b.type)).toEqual(["text"]);
    expect(JSON.parse(job(w).result!).sent.image_frame_ids).toEqual([]);
  });

  it("a response that arrives is always settled: an over-long or cut-off answer is a malformed result, never an unknown reservation", async () => {
    // The model is not bound by the schema's length limits. The SDK's parse helper used to throw on this, after the call was paid for.
    for (const [reply, detail] of [
      [{ parsed_output: { ...answer, observed_failure: { text: "x".repeat(901), evidence_ids: ["2304-P-07.asr"] } } }, "schema: observed_failure.text too_big"],
      [{ parsed_output: { ...answer, confidence_limits: Array.from({ length: 7 }, () => "limit") } }, "schema: confidence_limits too_big"],
      [{ text: '{"outcome":"explained","observed_failure":{"text":"cut off in the mid' }, "not_json"],
      [{ parsed_output: null }, "no_text_block"]] as const) {
      const w = await seed();
      sdk.reply = { ...reply, stop_reason: "end_turn", usage: { input_tokens: 5000, output_tokens: 900 }, _request_id: "req_mock" };
      await runJob(w.db, { ANTHROPIC_API_KEY: "k" }, "pilot1", "live-job-0001");
      expect(job(w), detail).toMatchObject({ status: "failed", error: "malformed", result: JSON.stringify({ detail }) });
      expect(w.raw.prepare("SELECT status, settled_nano, input_tokens, output_tokens, error_kind FROM ledger").get(), detail).toEqual({ status: "settled", settled_nano: 5000 * 100 + 900 * 500, input_tokens: 5000, output_tokens: 900, error_kind: null });
      expect(w.raw.prepare("SELECT reserved_nano FROM budget").get()).toEqual({ reserved_nano: 0 });
    }
  });

  it("a failed request records its kind and status, never the provider's message; a 4xx is released, anything else stays held", async () => {
    const A = Anthropic as any;
    for (const [fail, kind, status, ledger, reserved] of [
      [new A.OverloadedError(529), "OverloadedError", 529, "unknown", true], [new A.BadRequestError(400), "BadRequestError", 400, "released", false],
      [new A.APIConnectionTimeoutError(), "timeout", null, "unknown", true], [new TypeError("network down: secret detail"), "TypeError", null, "unknown", true]] as const) {
      const w = await seed();
      sdk.fail = fail;
      await runJob(w.db, { ANTHROPIC_API_KEY: "k" }, "pilot1", "live-job-0001");
      expect(job(w)).toMatchObject({ status: "failed", error: "provider_error", result: JSON.stringify({ kind, status, ledger_status: ledger }) });
      const row = w.raw.prepare("SELECT status, error_kind, reserved_nano FROM ledger").get() as { status: string; error_kind: string; reserved_nano: number };
      expect([row.status, row.error_kind]).toEqual([ledger, status ? `${kind} ${status}` : kind]);
      expect((w.raw.prepare("SELECT reserved_nano FROM budget").get() as { reserved_nano: number }).reserved_nano).toBe(reserved ? row.reserved_nano : 0);
      expect(JSON.stringify(w.raw.prepare("SELECT * FROM ledger").all()) + JSON.stringify(job(w))).not.toMatch(/never be stored|secret detail/);
    }
  });
});
