// Runner rules that do not need a browser: the target allow-list, argument parsing, redaction, signing, bounded concurrency.
import { createHmac } from "node:crypto";

export class RunnerRefusal extends Error {}

export type Config = {
  targets: Record<string, { origin: string | null; kind: string }>;
  import_origins: Record<string, string>;
  concurrency: number; max_attempts: number; action_timeout_ms: number; assert_timeout_ms: number; max_frame_bytes: number; max_frame_width: number; frame_quality: number; retention_days: number;
};
export const MAX_CONCURRENCY = 4;
export const PROFILES = {
  "desktop-1280": { id: "desktop-1280", width: 1280, height: 800, dpr: 1, touch: false },
  "phone-390": { id: "phone-390", width: 390, height: 844, dpr: 3, touch: true },
} as const;
export type ProfileId = keyof typeof PROFILES;

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// A target is named by key and must be configured. A URL is never accepted, whoever supplies it.
export function resolveTarget(config: Config, key: string): { key: string; origin: string; kind: string } {
  if (!own(config.targets, key)) throw new RunnerRefusal(`target "${key.slice(0, 60)}" is not on the allow-list in runner/config.json`);
  const t = config.targets[key]!;
  if (!t.origin) throw new RunnerRefusal(`target "${key}" is on the allow-list but has no origin configured`);
  const u = new URL(t.origin);
  if (u.origin !== t.origin || !/^https?:$/.test(u.protocol)) throw new RunnerRefusal(`target "${key}" must be a bare http(s) origin`);
  return { key, origin: u.origin, kind: t.kind };
}
export const sameOrigin = (url: string, origin: string) => { try { return new URL(url).origin === origin; } catch { return false; } };

export type Args = { target: string; build: string | null; profile: ProfileId | "all"; importTo: string | null; workspace: string | null; runId: string | null; evidenceSet: boolean };
const FLAGS: Record<string, RegExp> = {
  "--target": /^[a-z][a-z0-9-]{0,30}$/, "--build": /^\d{1,12}$/, "--profile": /^(desktop-1280|phone-390|all)$/,
  "--import": /^[a-z][a-z0-9-]{0,30}$/, "--workspace": /^[A-Za-z0-9_]{4,64}$/, "--run-id": /^[a-z0-9][a-z0-9-]{5,63}$/,
};
// Strict: every flag is known and every value matches a narrow pattern. There is no flag that carries a URL, a script or a command.
export function parseArgs(argv: string[]): Args {
  const a: Args = { target: "fixture", build: null, profile: "all", importTo: null, workspace: null, runId: null, evidenceSet: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i]!;
    if (f === "--evidence-set") { a.evidenceSet = true; continue; }
    const re = FLAGS[f], v = argv[++i];
    if (!re || v === undefined || !re.test(v)) throw new RunnerRefusal(`unsupported argument: ${f.slice(0, 40)}${v === undefined ? "" : " " + v.slice(0, 40)}`);
    if (f === "--target") a.target = v; else if (f === "--build") a.build = v; else if (f === "--profile") a.profile = v as Args["profile"];
    else if (f === "--import") a.importTo = v; else if (f === "--workspace") a.workspace = v; else a.runId = v;
  }
  return a;
}

export { cleanError, redactPath, redactText } from "../shared/redact.ts";

export const signBody = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");

export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const n = Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(limit) || 1)), out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); } }));
  return out;
}
