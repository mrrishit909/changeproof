// Signed import. A result bundle becomes a stored run only if its signature verifies, its shape is exact,
// its target is on the allow-list and its run ID is new. This is the only writer of the runs table.
import { z } from "zod";
import { redactText } from "../shared/redact.ts";
import { attemptFrameId, stepId, type Bundle, type Frame } from "../shared/verdict.ts";
import type { d1 } from "./lib";

type Sql = ReturnType<typeof d1>;
export const MAX_FRAME_BYTES = 200_000;
export const MAX_IMPORT_BODY = 3 * 1024 * 1024;

const text = (max: number) => z.string().max(max);
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const px = z.number().int().min(0).max(10_000);

// Strict objects throughout: a bundle that carries a field this schema does not name (a "status", say) is refused.
const makeBundleSchema = (attempt: z.ZodType<number | null>) => {
const FrameSchema = z.strictObject({ id: text(40), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().min(1).max(MAX_FRAME_BYTES), data: z.string().max(280_000).optional() });
const StepSchema = z.strictObject({
  n: z.number().int().min(1).max(40), name: text(80).min(1), short: text(16).min(1),
  action: z.strictObject({ text: text(200), ms: z.number().int().min(0).nullable() }),
  assertion: z.strictObject({ text: text(200).min(1) }),
  attempts: z.array(z.strictObject({ n: z.number().int().min(1).max(10), result: z.enum(["pass", "fail"]), error: text(400).nullable(), ms: z.number().int().min(0), at: iso, frame: FrameSchema.nullable().optional() })).max(10),
  console: z.array(z.strictObject({ attempt, level: text(12), text: text(300) })).max(20),
  network: z.array(z.strictObject({ attempt, method: text(8), path: text(160), status: z.number().int().min(100).max(599).nullable(), ms: z.number().int().min(0).nullable() })).max(30),
  frame: FrameSchema.nullable(),
  marks: z.array(z.strictObject({ kind: z.enum(["target", "intercept"]), label: text(80), x: px, y: px, w: px, h: px })).max(4),
});
return z.strictObject({
  schema: z.literal("changeproof.bundle/1"),
  run_id: z.string().regex(/^[a-z0-9][a-z0-9-]{5,63}$/),
  journey: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{3,64}$/), name: text(120).min(1), version: z.number().int().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), reviewed_by: text(80), reviewed_on: day }),
  target: z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/), origin: z.string().max(200) }),
  build: z.strictObject({ id: z.string().regex(/^\d{1,12}$/), commit_sha: z.string().regex(/^[0-9a-f]{7,40}$/), author_name: text(80).min(1), author_email: text(190).min(3), committed_on: day, message: text(200), change_summary: text(1500) }),
  fixture_version: text(24).min(1),
  profile: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{3,32}$/), browser: text(24).min(1), browser_version: text(40), width: px.min(200), height: px.min(200), dpr: z.number().min(1).max(4), touch: z.boolean() }),
  runner: z.strictObject({ version: text(20), max_attempts: z.number().int().min(1).max(10), action_timeout_ms: z.number().int().min(1), assert_timeout_ms: z.number().int().min(1), blocked_requests: z.number().int().min(0) }),
  started_at: iso, finished_at: iso,
  steps: z.array(StepSchema).min(1).max(40),
});
};
const AttemptNo = z.number().int().min(1).max(10);
// What an import must be: every console line and request says which attempt it happened in.
export const BundleSchema = makeBundleSchema(AttemptNo);
// The same shape for a bundle read but never stored (the operator evaluation route): an absent attempt stays absent, as null.
export const LooseBundleSchema = makeBundleSchema(AttemptNo.nullable().optional().transform((v) => v ?? null) as unknown as z.ZodType<number | null>);
// The schema and the shared type must describe the same thing; this line fails to compile if they drift.
const _same = (b: z.infer<typeof BundleSchema>): Bundle => b; void _same;

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
}
const sha256Bytes = async (b: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", b as unknown as ArrayBuffer));
function sameText(a: string, b: string): boolean {   // constant time for equal lengths
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export function base64Bytes(s: string): Uint8Array | null {
  try { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; } catch { return null; }
}
// A WebP file: "RIFF" <size> "WEBP".
const isWebp = (b: Uint8Array) => b.length > 12 && [0x52, 0x49, 0x46, 0x46].every((v, i) => b[i] === v) && [0x57, 0x45, 0x42, 0x50].every((v, i) => b[8 + i] === v);

export class ImportRefused extends Error {
  constructor(public status: 400 | 401 | 409 | 422, public code: string, message: string) { super(message); }
}

export type Imported = { run_id: string; build_id: string; profile_id: string; duplicate: boolean; frames_stored: number };

// keys: the secrets this caller accepts. allowedOrigins: the owned targets a run may have been made against.
export async function importBundle(db: Sql, ws: string, raw: string, signatureHeader: string | undefined | null, keys: string[], allowedOrigins: string[], now = new Date()): Promise<Imported> {
  const sig = /^sha256=([0-9a-f]{64})$/.exec(signatureHeader ?? "")?.[1];
  if (!sig) throw new ImportRefused(401, "unsigned", "The import has no signature. Results are accepted only from a runner that signs them.");
  let verified = false;
  for (const k of keys) if (k && sameText(await hmacHex(k, raw), sig)) verified = true;
  if (!verified) throw new ImportRefused(401, "bad_signature", "The signature does not match this bundle. It was altered after signing or signed with a different secret.");

  let json: unknown;
  try { json = JSON.parse(raw); } catch { throw new ImportRefused(400, "malformed", "The bundle is not valid JSON."); }
  const parsed = BundleSchema.safeParse(json);
  if (!parsed.success) throw new ImportRefused(400, "malformed", `The bundle does not match schema changeproof.bundle/1: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const b = parsed.data;

  if (!allowedOrigins.includes(b.target.origin)) throw new ImportRefused(422, "target_not_allowed", "This run was made against a target that is not on this workspace's allow-list of owned targets.");
  if (new Set(b.steps.map((s) => s.n)).size !== b.steps.length || b.steps.some((s, i) => s.n !== i + 1)) throw new ImportRefused(400, "malformed", "Steps must be numbered 1, 2, 3 in order.");
  // Defence in depth: the runner redacts before signing; a bundle that still carries a credential is refused rather than stored.
  for (const s of b.steps) for (const t of [...s.console.map((c) => c.text), ...s.network.map((n) => n.path), ...s.attempts.map((a) => a.error ?? "")])
    if (redactText(t, 1000) !== t) throw new ImportRefused(422, "contains_secret", `Step ${s.n} carries text that looks like a credential, a card number or an email address. Redact it in the runner.`);

  const blobs: { id: string; sha256: string; bytes: number; data: string }[] = [];
  const bare = (f: Frame) => ({ id: f.id, sha256: f.sha256, bytes: f.bytes });
  for (const s of b.steps) {
    const owned: [Frame | null | undefined, string][] = [[s.frame, stepId(b, s.n)], ...s.attempts.map((a): [Frame | null | undefined, string] => [a.frame, attemptFrameId(b, s.n, a.n)])];
    for (const [f, want] of owned) {
      if (!f) continue;
      if (f.id !== want) throw new ImportRefused(400, "malformed", `Frame ID ${f.id} does not belong to step ${s.n} of this run.`);
      if (f.data === undefined) continue;
      const bytes = base64Bytes(f.data);
      if (!bytes || bytes.length !== f.bytes || bytes.length > MAX_FRAME_BYTES || !isWebp(bytes)) throw new ImportRefused(400, "bad_frame", `Frame ${f.id} is not a WebP image of the stated size (limit ${MAX_FRAME_BYTES} bytes).`);
      if ((await sha256Bytes(bytes)) !== f.sha256) throw new ImportRefused(400, "bad_frame", `Frame ${f.id} does not match its SHA-256.`);
      blobs.push({ id: f.id, sha256: f.sha256, bytes: bytes.length, data: f.data });
    }
  }
  // What is stored is the bundle without pixels. Its hash identifies the results for dedupe.
  const stored = JSON.stringify({ ...b, steps: b.steps.map((s) => ({ ...s, frame: s.frame ? bare(s.frame) : null, attempts: s.attempts.map((a) => ({ ...a, frame: a.frame ? bare(a.frame) : null })) })) });
  const storedSha = hex(await crypto.subtle.digest("SHA-256", enc.encode(stored)));

  const had = await db.first<{ bundle_sha256: string }>("SELECT bundle_sha256 FROM runs WHERE workspace_id = ? AND run_id = ?", ws, b.run_id);
  if (had) {
    if (had.bundle_sha256 !== storedSha) throw new ImportRefused(409, "run_id_conflict", `Run ${b.run_id} is already stored with different results. Imported runs are never overwritten; a rerun needs a new run ID.`);
    return { run_id: b.run_id, build_id: b.build.id, profile_id: b.profile.id, duplicate: true, frames_stored: 0 };
  }
  const t = now.toISOString();
  await db.run("INSERT OR IGNORE INTO releases (workspace_id, build_id, commit_sha, author_name, author_email, committed_on, message, change_summary, first_imported_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ws, b.build.id, b.build.commit_sha, b.build.author_name, b.build.author_email, b.build.committed_on, b.build.message, b.build.change_summary, t);
  const rel = await db.first<{ commit_sha: string }>("SELECT commit_sha FROM releases WHERE workspace_id = ? AND build_id = ?", ws, b.build.id);
  if (rel?.commit_sha !== b.build.commit_sha) throw new ImportRefused(409, "build_commit_mismatch", `Build ${b.build.id} is already recorded at commit ${rel?.commit_sha}. A build ID never moves to another commit.`);
  const inserted = await db.run(
    `INSERT OR IGNORE INTO runs (workspace_id, run_id, build_id, commit_sha, profile_id, browser, fixture_version, journey_id, journey_version, target_key, started_at, finished_at, bundle_sha256, signature, imported_at, bundle)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ws, b.run_id, b.build.id, b.build.commit_sha, b.profile.id, b.profile.browser, b.fixture_version, b.journey.id, b.journey.version, b.target.key, b.started_at, b.finished_at, storedSha, sig, t, stored);
  if (inserted !== 1) return { run_id: b.run_id, build_id: b.build.id, profile_id: b.profile.id, duplicate: true, frames_stored: 0 };   // lost a race with the same import
  for (const f of blobs) await db.run("INSERT OR IGNORE INTO frame_blobs (workspace_id, run_id, frame_id, sha256, bytes, data) VALUES (?,?,?,?,?,?)", ws, b.run_id, f.id, f.sha256, f.bytes, f.data);
  return { run_id: b.run_id, build_id: b.build.id, profile_id: b.profile.id, duplicate: false, frames_stored: blobs.length };
}
