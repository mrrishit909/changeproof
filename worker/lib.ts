// copied from bidpilot@2ff7bc9
// Small shared pieces: D1 adapter, signed session cookie, CSV, hashing.
import type { Db } from "./meter";

export const d1 = (db: D1Database): Db & { all<T>(sql: string, ...p: unknown[]): Promise<T[]> } => ({
  run: async (sql, ...p) => (await db.prepare(sql).bind(...p).run()).meta.changes ?? 0,
  first: async (sql, ...p) => (await db.prepare(sql).bind(...p).first()) as never,
  all: async (sql, ...p) => (await db.prepare(sql).bind(...p).all()).results as never,
});

const enc = new TextEncoder();
const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export type Session = { ws: string; member: string; role: "owner" | "reviewer" | "reader"; kind: "demo" | "pilot"; exp: number };

export async function signSession(secret: string, s: Session): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(s)));
  return `${body}.${await hmac(secret, body)}`;
}

export async function readSession(secret: string, cookie: string | undefined, now = Date.now()): Promise<Session | null> {
  if (!cookie) return null;
  const [body, sig] = cookie.split(".");
  if (!body || !sig) return null;
  const want = await hmac(secret, body);
  // Constant-time compare.
  if (want.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  try {
    const bytes = Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
    const s = JSON.parse(new TextDecoder().decode(bytes)) as Session;
    return s.exp > now ? s : null;
  } catch { return null; }
}

// Spreadsheet formula injection: a cell starting with = + - @ tab or CR is prefixed with a quote.
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
