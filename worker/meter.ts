// copied from bidpilot@2ff7bc9
// local changes (changeproof), nothing else differs from the copied file:
// 1. The duration of the model request is recorded on the ledger row as latency_ms (migration 0005) and returned as latencyMs.
// 2. The request goes out with messages.create and the answer is parsed here, not by the SDK's parse helper. That helper
//    throws when the model's JSON misses the schema or is cut off, which lost the usage of a response that had arrived
//    and left its reservation "unknown". Now every response that arrives is settled, and a schema miss is "malformed".
// 3. A failed request records what kind of failure it was (SDK error class and HTTP status, never provider text) on the
//    ledger row as error_kind (migration 0006) and throws ProviderCallFailed carrying the same.
// The only module allowed to call the Anthropic SDK. Every paid call is
// reserved against the ledger first and settled from response usage after.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";

// Minimal SQL seam: D1 in the Worker, node:sqlite in tests.
export interface Db {
  run(sql: string, ...params: unknown[]): Promise<number>; // rows changed
  first<T>(sql: string, ...params: unknown[]): Promise<T | null>;
}

// Integer nano-USD per token. Source: platform.claude.com/docs/en/about-claude/pricing
export const PRICES = {
  checkedOn: "2026-11-29",
  maxAgeDays: 45,
  models: {
    "claude-haiku-5-5": { in: 100, out: 500, maxPromptTokens: 100_000 }, // 5x rate above 100K: refused instead
    "claude-sonnet-5-5": { in: 2000, out: 10000, maxPromptTokens: 200_000 },
  } as Record<string, { in: number; out: number; maxPromptTokens: number }>,
};

export type Refusal =
  | "no_key" | "kill_switch" | "stale_prices" | "unknown_model"
  | "prompt_too_large" | "cap_reached" | "ledger_unavailable" | "duplicate_run";

export class PaidCallRefused extends Error {
  constructor(public reason: Refusal) { super(`paid call refused: ${reason}`); }
}

export async function reserve(db: Db, runId: string, nano: number, meta: { purpose: string; model: string; promptVersion: string }, now = new Date()): Promise<void> {
  let inserted: number;
  try {
    inserted = await db.run(
      "INSERT OR IGNORE INTO ledger (run_id, created_at, purpose, model, prompt_version, reserved_nano, status) VALUES (?,?,?,?,?,?, 'pending')",
      runId, now.toISOString(), meta.purpose, meta.model, meta.promptVersion, nano);
  } catch { throw new PaidCallRefused("ledger_unavailable"); }
  if (inserted !== 1) throw new PaidCallRefused("duplicate_run");
  // Atomic check-and-reserve: one statement, so concurrent requests cannot both pass.
  let ok: number;
  try {
    ok = await db.run(
      "UPDATE budget SET reserved_nano = reserved_nano + ?1 WHERE id = 1 AND kill = 0 AND settled_nano + reserved_nano + ?1 <= cap_nano", nano);
  } catch {
    await db.run("UPDATE ledger SET status = 'refused' WHERE run_id = ?", runId).catch(() => {});
    throw new PaidCallRefused("ledger_unavailable");
  }
  if (ok !== 1) {
    await db.run("UPDATE ledger SET status = 'refused' WHERE run_id = ?", runId);
    const b = await db.first<{ kill: number }>("SELECT kill FROM budget WHERE id = 1");
    throw new PaidCallRefused(!b ? "ledger_unavailable" : b.kill ? "kill_switch" : "cap_reached");
  }
  await db.run("UPDATE ledger SET status = 'reserved' WHERE run_id = ?", runId);
}

// Two statements, budget first: the budget row is what enforcement reads. If the second fails, the ledger row stays
// 'reserved' and shows up in reconciliation (rows not settled, released or refused), never as extra allowance.
export async function settle(db: Db, runId: string, reservedNano: number, actualNano: number, u: { input: number; output: number; stop: string | null; requestId: string | null }) {
  await db.run("UPDATE budget SET reserved_nano = reserved_nano - ?, settled_nano = settled_nano + ? WHERE id = 1", reservedNano, actualNano);
  await db.run("UPDATE ledger SET status = 'settled', settled_nano = ?, input_tokens = ?, output_tokens = ?, stop_reason = ?, request_id = ? WHERE run_id = ?",
    actualNano, u.input, u.output, u.stop, u.requestId, runId);
}

// Provider rejected the request before doing work (4xx): nothing was billed.
export async function release(db: Db, runId: string, reservedNano: number) {
  await db.run("UPDATE budget SET reserved_nano = reserved_nano - ? WHERE id = 1", reservedNano);
  await db.run("UPDATE ledger SET status = 'released', settled_nano = 0 WHERE run_id = ?", runId);
}

// Outcome unknown (timeout, dropped connection, 5xx): the reservation stays held until a human reconciles it.
export async function markUnknown(db: Db, runId: string) {
  await db.run("UPDATE ledger SET status = 'unknown' WHERE run_id = ?", runId);
}

export function pricesStale(now = new Date()): boolean {
  return (now.getTime() - Date.parse(PRICES.checkedOn)) / 86_400_000 > PRICES.maxAgeDays;
}

// What kind of failure a request ended in, from the error's class and status only. Provider messages can quote the prompt, so they are never kept.
export function errorKind(e: unknown): { kind: string; status: number | null } {
  const name = e instanceof Error ? (e.constructor?.name || e.name || "Error") : "non_error";
  const status = e instanceof Anthropic.APIError && typeof e.status === "number" ? e.status : null;
  return { kind: /Timeout/i.test(name) ? "timeout" : /^[A-Za-z]{1,40}$/.test(name) ? name : "Error", status };
}
export class ProviderCallFailed extends Error {
  constructor(public kind: string, public status: number | null, public ledgerStatus: "released" | "unknown") { super(`provider call failed: ${kind}${status ? " " + status : ""}`); }
}

export type MeteredResult<T> =
  | { ok: true; data: T; runId: string; model: string; promptVersion: string; costNano: number; latencyMs: number }
  | { ok: false; reason: "refusal" | "truncated" | "malformed"; detail?: string; runId: string; costNano: number; latencyMs: number };

export async function meteredClaude<S extends z.ZodType>(env: { ANTHROPIC_API_KEY?: string }, db: Db, a: {
  runId: string; purpose: string; model: string; promptVersion: string;
  system: string; user: string | Anthropic.ContentBlockParam[]; schema: S; maxTokens: number;
}): Promise<MeteredResult<z.infer<S>>> {
  if (!env.ANTHROPIC_API_KEY) throw new PaidCallRefused("no_key");
  if (pricesStale()) throw new PaidCallRefused("stale_prices");
  const price = PRICES.models[a.model];
  if (!price) throw new PaidCallRefused("unknown_model");

  // maxRetries 0: an automatic retry after an unknown outcome would spend outside the reservation.
  // timeout (ms) is below any caller-side race, so a slow call ends here and is recorded as unknown, not abandoned.
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 60_000 });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: a.user }];
  const { input_tokens } = await client.messages.countTokens({ model: a.model, system: a.system, messages }); // free endpoint
  if (input_tokens > price.maxPromptTokens) throw new PaidCallRefused("prompt_too_large");

  // Worst case: all counted input plus the full output allowance (thinking is billed as output and is inside max_tokens).
  const reservedNano = input_tokens * price.in + a.maxTokens * price.out;
  await reserve(db, a.runId, reservedNano, a);

  let res;
  const sentAt = Date.now();
  const tookMs = async () => { const ms = Date.now() - sentAt; await db.run("UPDATE ledger SET latency_ms = ? WHERE run_id = ?", ms, a.runId).catch(() => 0); return ms; };
  try {
    res = await client.messages.create({
      model: a.model, max_tokens: a.maxTokens, system: a.system, messages,
      output_config: { effort: "low", format: zodOutputFormat(a.schema) },
    });
  } catch (e) {
    await tookMs();
    const k = errorKind(e);
    // A 4xx means the provider rejected the request before doing work: nothing was billed, so the reservation is freed.
    const released = k.status !== null && k.status >= 400 && k.status < 500;
    if (released) await release(db, a.runId, reservedNano); else await markUnknown(db, a.runId);
    await db.run("UPDATE ledger SET error_kind = ? WHERE run_id = ?", `${k.kind}${k.status ? " " + k.status : ""}`, a.runId).catch(() => 0);
    throw new ProviderCallFailed(k.kind, k.status, released ? "released" : "unknown");
  }
  const u = res.usage;
  const cw = u.cache_creation_input_tokens ?? 0, cr = u.cache_read_input_tokens ?? 0;
  const inTok = u.input_tokens + cw + cr;
  // No caching is requested today. If it ever appears in usage, bill writes at the dearest (1 hour, 2x) rate and reads at 0.1x.
  const costNano = u.input_tokens * price.in + cw * price.in * 2 + Math.ceil(cr * price.in / 10) + u.output_tokens * price.out;
  await settle(db, a.runId, reservedNano, costNano, { input: inTok, output: u.output_tokens, stop: res.stop_reason, requestId: res._request_id ?? null });

  const base = { runId: a.runId, costNano, latencyMs: await tookMs() };
  if (res.stop_reason === "refusal") return { ok: false, reason: "refusal", ...base };
  if (res.stop_reason === "max_tokens") return { ok: false, reason: "truncated", ...base };
  // The response has arrived and is paid for. Whatever is wrong with its content is a result, not an exception.
  const text = res.content.find((b) => b.type === "text");
  if (!text || text.type !== "text") return { ok: false, reason: "malformed", detail: "no_text_block", ...base };
  let json: unknown;
  try { json = JSON.parse(text.text); } catch { return { ok: false, reason: "malformed", detail: "not_json", ...base }; }
  const parsed = a.schema.safeParse(json);
  // The detail names schema paths and rule codes (for example "observed_failure.text too_big"), never the model's text.
  if (!parsed.success) return { ok: false, reason: "malformed", detail: `schema: ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".")} ${i.code}`).join("; ")}`, ...base };
  return { ok: true, data: parsed.data as z.infer<S>, model: a.model, promptVersion: a.promptVersion, ...base };
}
