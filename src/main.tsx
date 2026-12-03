// App shell: tiny history router, session, live region. No router or state library.
import { StrictMode, Suspense, createContext, lazy, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { ApiError, api, useApi, useMedia, type SessionInfo } from "./api";
import { Landing } from "./Landing";
// The entry route ships the landing only. Every workspace screen loads on demand.
const Pages = () => import("./Pages"), Runs = () => import("./Runs");
const Activity = lazy(() => Pages().then((m) => ({ default: m.Activity }))), NotFound = lazy(() => Pages().then((m) => ({ default: m.NotFound })));
const Login = lazy(() => Pages().then((m) => ({ default: m.Login })));
const Pricing = lazy(() => Pages().then((m) => ({ default: m.Pricing }))), Releases = lazy(() => Pages().then((m) => ({ default: m.Releases }))), Reports = lazy(() => Pages().then((m) => ({ default: m.Reports })));
const Journeys = lazy(() => Runs().then((m) => ({ default: m.Journeys }))), RunDetail = lazy(() => Runs().then((m) => ({ default: m.RunDetail }))), Triage = lazy(() => Runs().then((m) => ({ default: m.Triage })));
const Workspace = lazy(() => import("./Workspace").then((m) => ({ default: m.Workspace })));

/* ---------- routing ---------- */
const listen = (f: () => void) => { addEventListener("popstate", f); return () => removeEventListener("popstate", f); };
export const useUrl = () => new URL(useSyncExternalStore(listen, () => location.pathname + location.search), location.origin);
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page"; "aria-label"?: string }) {
  const go = (e: MouseEvent) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); navigate(to); };
  return <a href={to} onClick={go} {...rest}>{children}</a>;
}

/* ---------- session and announcements ---------- */
type Ctx = { session: SessionInfo | null; loading: boolean; error: ApiError | null; reload: () => Promise<void>; start: () => Promise<boolean>; say: (msg: string) => void; canEdit: boolean; readOnlyWhy: string | null };
const AppCtx = createContext<Ctx>(null as never);
export const useApp = () => useContext(AppCtx);

export const SAMPLE = "/compare?before=2291&after=2304&vp=p&step=7";
const NAV = [["/", "Overview"], ["/releases", "Releases"], ["/compare", "Comparison"], ["/triage", "Triage"], ["/activity", "Runs"], ["/journeys", "Journeys"], ["/reports", "Reports"], ["/pricing", "Pricing"]] as const;
const TITLES: Record<string, string> = { "/": "ChangeProof: the same journey, before and after a release", "/releases": "Releases · ChangeProof", "/compare": "Compare builds · ChangeProof",
  "/reports": "Release reports · ChangeProof", "/activity": "Runs and activity · ChangeProof", "/pricing": "Pricing (a hypothesis) · ChangeProof", "/triage": "Triage of failed and flaky steps · ChangeProof",
  "/journeys": "Reviewed journeys (read only) · ChangeProof", "/run": "Run detail · ChangeProof", "/login": "Pilot sign-in · ChangeProof" };

// Shown by any screen that needs a workspace when there is none yet. Starting the sample is always an explicit act.
export function Gate({ children }: { children: ReactNode }) {
  const { session, loading, error, reload, start } = useApp();
  const [busy, setBusy] = useState(false);
  if (session) return <>{children}</>;
  if (loading) return <div className="wrap"><p className="state" aria-busy="true">Loading the workspace</p></div>;
  if (error) return <div className="wrap"><div className="state" role="alert"><h1 tabIndex={-1}>The workspace could not be loaded</h1><p>{error.message}</p><button className="btn" onClick={() => void reload()}>Try again</button></div></div>;
  return <div className="wrap"><div className="state">
    <h1 tabIndex={-1}>Open the sample workspace</h1>
    <p>This screen reads a sample workspace: two builds of an owned fixture shop, imported from a real runner. Nothing to sign up for. It is yours alone and expires after a day.</p>
    <button className="go" disabled={busy} onClick={async () => { setBusy(true); await start(); setBusy(false); }}>{busy ? "Starting the sample" : "Start the sample"}</button>
    <p className="note">Invited to a pilot? <Link to="/login">Sign in with your invite code</Link>.</p>
  </div></div>;
}

function App() {
  const url = useUrl(), path = url.pathname;
  const s = useApi<SessionInfo>("/api/session");
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [topMsg, setTopMsg] = useState("");
  const say = useCallback((msg: string) => { setLive(""); requestAnimationFrame(() => setLive(msg)); }, []);
  const session = s.error?.status === 401 ? null : s.data;
  const start = useCallback(async () => {
    try { await api("/api/demo/start", "POST", {}); await s.reload(); return true; }
    catch (e) { say((e as ApiError).message); setTopMsg((e as ApiError).message); return false; }
  }, [s.reload, say]);
  const canEdit = !!session && session.member.role !== "reader";
  const ctx: Ctx = { session, loading: s.loading, error: s.error?.status === 401 ? null : s.error, reload: s.reload, start, say, canEdit,
    readOnlyWhy: session && !canEdit ? `${session.member.display_name} has the reader role, which can read but not change this workspace.` : null };

  const known = path in TITLES;
  const first = useRef(true);
  useEffect(() => {
    document.title = TITLES[path] ?? "Page not found · ChangeProof";
    if (first.current) { first.current = false; return; }
    scrollTo(0, 0);
    let tries = 0;
    const focus = () => { const h = document.querySelector<HTMLElement>("main h1"); if (h) h.focus({ preventScroll: true }); else if (tries++ < 40) setTimeout(focus, 50); };
    focus();
  }, [path]);

  const act = async (what: "reset" | "actor", member?: string) => {
    setBusy(true);
    try {
      if (what === "reset") await api("/api/demo/reset", "POST");
      else await api("/api/demo/actor", "POST", { member_id: member });
      // Every screen reloads its own data from the restored workspace. A reset returns to the first comparison.
      if (what === "reset" && path === "/compare") location.assign(SAMPLE); else location.reload();
    } catch (e) { setTopMsg((e as ApiError).message); say((e as ApiError).message); setBusy(false); }
  };

  const small = useMedia("(max-width:760px)");
  const pilot = session?.workspace.kind === "pilot";
  const signOut = async () => { setBusy(true); try { await api("/api/logout", "POST"); } finally { location.assign("/"); } };
  const controls = session && <>
    <label><span>Acting as</span>
      <select value={session.member.id} disabled={busy || session.workspace.kind !== "demo"} onChange={(e) => void act("actor", e.target.value)}>
        {session.members.map((m) => <option key={m.id} value={m.id}>{m.display_name} ({m.role})</option>)}
      </select>
    </label>
    {session.workspace.kind === "demo" && <button className="btn" disabled={busy} onClick={() => void act("reset")}>Restore sample</button>}
    {pilot && <button className="btn" disabled={busy} onClick={() => void signOut()}>Sign out</button>}
  </>;

  return (
    <AppCtx.Provider value={ctx}>
      <a className="skiplink" href="#main">Skip to content</a>
      <div className="wrap">
        <header className="bar">
          <Link className="wm" to="/"><i aria-hidden="true" />ChangeProof</Link>
          <nav aria-label="Views">
            {NAV.map(([to, label]) => <Link key={to} to={to === "/compare" && path !== "/compare" ? (pilot ? "/releases" : SAMPLE) : to} aria-current={path === to || (to === "/activity" && path === "/run") ? "page" : undefined}>{label}</Link>)}
          </nav>
        </header>
        {session && path !== "/" && path !== "/pricing" && path !== "/login" && (
          small ? (
            // Phone: one line. The actor select and the restore control sit behind a "Sample" menu.
            <details className="demo samplemenu">
              <summary><span>{pilot ? "Pilot" : "Sample"}</span> {session.member.display_name} ({session.member.role})</summary>
              <div>{controls}</div>
            </details>
          ) : <div className="demo"><span className="mono">{session.workspace.kind === "demo" ? "Sample workspace, fictional data" : `Pilot workspace: ${session.workspace.name}`}</span>{controls}</div>
        )}
        {topMsg && <p className="topmsg" role="alert">{topMsg} <button className="btn" onClick={() => setTopMsg("")}>Dismiss</button></p>}
      </div>
      <main id="main" className={path === "/compare" ? "ws" : undefined}>
        <Suspense fallback={<div className="wrap"><p className="state" aria-busy="true">Loading the screen</p></div>}>
        {path === "/" ? <Landing /> : path === "/releases" ? <Gate><Releases /></Gate> : path === "/compare" ? <Gate><Workspace url={url} /></Gate>
          : path === "/reports" ? <Gate><Reports url={url} /></Gate> : path === "/activity" ? <Gate><Activity /></Gate> : path === "/pricing" ? <Pricing /> : path === "/login" ? <Login />
          : path === "/triage" ? <Gate><Triage /></Gate> : path === "/journeys" ? <Gate><Journeys /></Gate> : path === "/run" ? <Gate><RunDetail url={url} /></Gate> : <NotFound />}
        </Suspense>
      </main>
      {known && path !== "/compare" && path !== "/" && <div className="wrap"><footer className="note">Fernhill Supply is a fictional fixture shop built for this sample. Its builds, commits and people are synthetic. The frames and results are real output of the runner in this repository.</footer></div>}
      <div className="vh" role="status" aria-live="polite">{live}</div>
    </AppCtx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
