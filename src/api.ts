// Fetch wrapper, a small data hook and helpers shared by the screens. Types come from the Worker so the two cannot drift.
// The fetch wrapper and useApi follow bidpilot's src/api.ts.
import { useCallback, useEffect, useRef, useState } from "react";
export type { Compare, ExplainResult, Job, Release, RunView } from "../worker/domain";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, "offline", "The server could not be reached. Check your connection and try again."); }
  const data = await res.json().catch(() => null) as { error?: { code?: string; message?: string } & Record<string, unknown> } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? `Request failed (${res.status}).`, data?.error ?? {});
  return data as T;
}

export type Loaded<T> = { data: T | null; error: ApiError | null; loading: boolean; reload: () => Promise<void> };

// path null means "do not load". A reload keeps the previous data on screen while it runs.
export function useApi<T>(path: string | null): Loaded<T> {
  const [st, setSt] = useState<{ path: string | null; data: T | null; error: ApiError | null; loading: boolean }>({ path, data: null, error: null, loading: !!path });
  const want = useRef(path);
  want.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api<T>(path);
      if (want.current === path) setSt({ path, data, error: null, loading: false });
    } catch (e) {
      if (want.current === path) setSt((s) => ({ ...s, path, error: e as ApiError, loading: false }));
    }
  }, [path]);
  useEffect(() => {
    setSt((s) => (s.path === path ? s : { path, data: null, error: null, loading: !!path }));
    void reload();
  }, [path, reload]);
  const fresh = st.path === path;
  return { data: fresh ? st.data : null, error: fresh ? st.error : null, loading: fresh ? st.loading : !!path, reload };
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => { const m = matchMedia(query), f = () => setOn(m.matches); m.addEventListener("change", f); f(); return () => m.removeEventListener("change", f); }, [query]);
  return on;
}

export type Member = { id: string; display_name: string; role: "owner" | "reviewer" | "reader" };
export type SessionInfo = { workspace: { id: string; kind: string; name: string; expires_at: string | null }; member: Member; members: Member[]; analysis_mode: "recorded" | "live"; recorded_label: string };

const utc = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...o });
export const fmtDay = (iso: string | null) => (iso ? iso.slice(0, 10) : "never");
export const fmtStamp = (iso: string) => `${utc({ day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso))} UTC`;
export const usd = (nano: number) => `$${(nano / 1e9).toFixed(2)}`;
