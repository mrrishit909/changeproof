// Releases, shareable reports, runs and activity, 404.
import { useEffect, useState, type ReactNode } from "react";
import type { Verdict } from "../shared/verdict";
import { ApiError, api, fmtDay, fmtStamp, newKey, useApi, usd, type Loaded, type Release } from "./api";
import { Link, navigate, useApp } from "./main";

function Page<T>({ title, lede, q, empty, children }: { title: string; lede: ReactNode; q: Loaded<T>; empty?: (d: T) => boolean; children: (d: T) => ReactNode }) {
  return <div className="wrap page">
    <h1 tabIndex={-1}>{title}</h1>
    <p className="lede">{lede}</p>
    {q.loading && !q.data ? <p className="state" aria-busy="true">Loading</p>
      : q.error && !q.data ? <div className="state" role="alert"><p>{q.error.message}</p><button className="btn" onClick={() => void q.reload()}>Try again</button></div>
      : q.data && empty?.(q.data) ? <div className="state"><p>No run has been imported into this workspace yet. It starts empty: results arrive only as signed imports from your runner.</p><Link className="btn" to="/activity">Set up the runner</Link></div>
      : q.data ? children(q.data) : null}
  </div>;
}
const VERDICT: Record<string, [string, string]> = { pass: ["✓", "pass"], flaky: ["↻", "flaky pass"], fail: ["✕", "fail"], incomplete: ["○", "incomplete"] };
const V = ({ v }: { v: string }) => <span className={`st ${v === "incomplete" ? "skip" : v}`}>{VERDICT[v]?.[0]} {VERDICT[v]?.[1].toUpperCase()}</span>;

/* ---------- releases ---------- */
type Rel = Release & { run_count: number; profiles: { id: string; run_id: string; tally: { text: string; fail: number; skip: number; flaky: number } }[] };
const verdictOf = (t: Rel["profiles"][number]["tally"]): Verdict => (t.fail || t.skip ? "fail" : t.flaky ? "flaky" : "pass");

export function Releases() {
  const q = useApi<{ releases: Rel[] }>("/api/releases");
  const [pick, setPick] = useState<{ before: string; after: string } | null>(null);
  const rels = q.data?.releases ?? [];
  const before = pick?.before ?? rels.find((r) => r.decision === "approved")?.build_id ?? rels[rels.length - 1]?.build_id ?? "";
  const after = pick?.after ?? rels.find((r) => r.build_id !== before)?.build_id ?? "";
  return <Page title="Releases" lede="Every build that has at least one signed, imported run. Results are the runner's; decisions are a named person's." q={q} empty={(d) => !d.releases.length}>{() => <>
    <form className="pickf" onSubmit={(e) => { e.preventDefault(); if (before && after && before !== after) navigate(`/compare?before=${before}&after=${after}`); }}>
      <label>Before (baseline) <select value={before} onChange={(e) => setPick({ before: e.target.value, after })}>{rels.map((r) => <option key={r.build_id} value={r.build_id}>#{r.build_id} {r.commit_sha}</option>)}</select></label>
      <label>After (awaiting decision) <select value={after} onChange={(e) => setPick({ before, after: e.target.value })}>{rels.map((r) => <option key={r.build_id} value={r.build_id}>#{r.build_id} {r.commit_sha}</option>)}</select></label>
      <button className="btn solid" aria-disabled={before === after || !after}>Compare these builds</button>
      {before === after && <p className="why">Choose two different builds.</p>}
    </form>
    <ul className="rels">{rels.map((r) => <li key={r.build_id}>
      <div><h2>Build #{r.build_id} <code>{r.commit_sha}</code></h2><p>{r.message}</p><p className="meta">{r.committed_on} · {r.author_name} · {r.run_count} imported {r.run_count === 1 ? "run" : "runs"}</p></div>
      <dl>{r.profiles.map((p) => <div key={p.id}><dt>{p.id}</dt><dd><V v={verdictOf(p.tally)} /> {p.tally.text}</dd></div>)}</dl>
      <p className="decd">{r.decision ? <><b>{r.decision === "approved" ? "Approved" : "Held"}</b> by {r.decided_name}, {fmtDay(r.decided_at)}</> : "No decision recorded"}</p>
    </li>)}</ul>
  </>}</Page>;
}

/* ---------- shareable sanitized reports ---------- */
type Rep = { id: string; before_build_id: string; after_build_id: string; created_at: string; expires_at: string; revoked_at: string | null; state: "active" | "expired" | "revoked"; path: string; runner_verdict: string; decision: { state: string; by_name: string } | null };

export function Reports({ url }: { url: URL }) {
  const { canEdit, readOnlyWhy, say } = useApp();
  const q = useApi<{ reports: Rep[] }>("/api/reports");
  const rels = useApi<{ releases: Rel[] }>("/api/releases").data?.releases ?? [];
  const [before, setBefore] = useState(url.searchParams.get("before") ?? "");
  const [after, setAfter] = useState(url.searchParams.get("after") ?? "");
  const [days, setDays] = useState(7);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (rels.length && !before) { setBefore(rels[rels.length - 1]!.build_id); setAfter(rels[0]!.build_id); } }, [rels, before]);
  const why = readOnlyWhy ?? (before === after ? "Choose two different builds." : null);
  const tell = (text: string, bad = false) => { setMsg({ text, bad }); say(text); };
  const create = async () => {
    if (why || busy) return;
    setBusy(true);
    try { await api("/api/reports", "POST", { idempotency_key: newKey(), before, after, expires_in_days: days }); tell(`Report link created for build ${after}. It expires in ${days} ${days === 1 ? "day" : "days"}.`); await q.reload(); }
    catch (e) { tell((e as ApiError).message, true); }
    setBusy(false);
  };
  const revoke = async (r: Rep) => { try { await api(`/api/reports/${r.id}/revoke`, "POST", {}); tell("Link revoked. It no longer opens."); await q.reload(); } catch (e) { tell((e as ApiError).message, true); } };
  const copy = async (r: Rep) => { try { await navigator.clipboard.writeText(location.origin + r.path); tell("Link copied."); } catch { tell("Copy is not available in this browser. Open the link and copy its address.", true); } };
  return <Page title="Release reports" lede="A report is a sanitized snapshot for someone outside the team: the decision and who made it, what the runner measured, and the frames that matter. No console or network detail, no addresses, no emails." q={q}>{(d) => <>
    <form className="pickf" onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <label>Before <select value={before} onChange={(e) => setBefore(e.target.value)}>{rels.map((r) => <option key={r.build_id} value={r.build_id}>#{r.build_id} {r.commit_sha}</option>)}</select></label>
      <label>After <select value={after} onChange={(e) => setAfter(e.target.value)}>{rels.map((r) => <option key={r.build_id} value={r.build_id}>#{r.build_id} {r.commit_sha}</option>)}</select></label>
      <label>Link expires in <select value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option></select></label>
      <button className="btn solid" aria-disabled={!!why || busy}>{busy ? "Creating" : "Create report link"}</button>
      {why && <p className="why">{why}</p>}
    </form>
    {msg && <p className={msg.bad ? "jerr" : "okmsg"} role={msg.bad ? "alert" : undefined}>{msg.text}</p>}
    {!d.reports.length ? <p className="state">No report has been shared from this workspace yet. A report freezes what is known now; later changes do not alter it.</p>
      : <ul className="rels reps">{d.reports.map((r) => <li key={r.id} data-report={r.id} data-state={r.state}>
        <div><h2>Build #{r.after_build_id} compared with #{r.before_build_id}</h2>
          <p className="meta">created {fmtStamp(r.created_at)} · {r.state === "active" ? `expires ${fmtStamp(r.expires_at)}` : r.state === "revoked" ? `revoked ${fmtStamp(r.revoked_at!)}` : `expired ${fmtStamp(r.expires_at)}`}</p>
          <p><V v={r.runner_verdict} /> {r.decision ? `${r.decision.state === "approved" ? "Approved" : "Held"} by ${r.decision.by_name}` : "No decision when it was made"}</p></div>
        <div className="acts">
          {r.state === "active" ? <a className="btn" href={r.path} target="_blank" rel="noopener">Open report</a> : <span className="st skip">{r.state.toUpperCase()}</span>}
          {r.state === "active" && <button className="btn" onClick={() => void copy(r)}>Copy link</button>}
          <a className="btn" href={`/api/reports/${r.id}/export.zip`} download>Download folder (.zip)</a>
          {r.state === "active" && <button className="btn" aria-disabled={!canEdit} onClick={() => { if (canEdit) void revoke(r); }}>Revoke link</button>}
        </div>
      </li>)}</ul>}
  </>}</Page>;
}

/* ---------- runs, journey, runner, usage, audit ---------- */
type Act = {
  journey: { id: string; name: string; version: number; sha256: string; reviewed_by: string; reviewed_on: string; steps: { n: number; name: string; action: string; assertion: string }[] } | null;
  allowed_targets: { origin: string; kind: string }[];
  runs: { run_id: string; build_id: string; commit_sha: string; profile_id: string; browser: string; fixture_version: string; started_at: string; imported_at: string; tally: string; verdict: string; attempts: number; bundle_sha256: string }[];
  audit: { id: number; at: string; action: string; subject: string; actor_name: string }[];
  jobs: { id: string; kind: string; status: string; mode: string; error: string | null; created_at: string }[];
  calls: { runs: number; settled_nano: number };
  analysis_mode: string; live: { available: boolean; message: string | null; model: string | null }; imports_enabled: boolean;
  runner: { workspace_id: string; secret_available: boolean; import_url: string };
};

// The workspace's runner secret is fetched only when its owner asks for it, and is never kept in the page after leaving.
function RunnerSecret({ available }: { available: boolean }) {
  const { session, say } = useApp();
  const [secret, setSecret] = useState("");
  const [msg, setMsg] = useState("");
  if (session?.workspace.kind !== "pilot") return <p className="note">In the sample, runs arrive from the committed evidence set. A pilot workspace gets its own runner secret here.</p>;
  const show = async () => {
    try { const r = await api<{ secret: string }>("/api/workspace/runner-secret", "POST", {}); setSecret(r.secret); setMsg(""); say("Runner secret shown."); }
    catch (e) { setMsg((e as ApiError).message); say((e as ApiError).message); }
  };
  return <div className="rsecret">
    <p className="note">Your runner signs each result with this workspace's secret. It opens this workspace and no other. Set it as CHANGEPROOF_IMPORT_SECRET where the runner runs; do not commit it.</p>
    {secret ? <><label htmlFor="rsec">Runner secret for this workspace</label><input id="rsec" type="text" readOnly value={secret} onFocus={(e) => e.currentTarget.select()} /><button className="btn" onClick={() => { setSecret(""); say("Runner secret hidden."); }}>Hide</button></>
      : <button className="btn" aria-disabled={!available} onClick={() => { if (available) void show(); }}>Show runner secret</button>}
    {!available && <p className="why">Only the workspace owner can see the runner secret.</p>}
    {msg && <p className="jerr" role="alert">{msg}</p>}
  </div>;
}

/* ---------- pilot sign-in ---------- */
export function Login() {
  const { reload } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const send = async (e: { preventDefault(): void; currentTarget: HTMLFormElement }) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setMsg("");
    try {
      await api("/api/login", "POST", { workspace_id: String(f.get("workspace") ?? ""), invite_code: String(f.get("code") ?? "") });
      await reload();
      navigate("/activity");
    } catch (err) { setMsg((err as ApiError).status === 400 ? "Enter the workspace ID and the invite code you were sent." : (err as ApiError).message); setBusy(false); }
  };
  return <div className="wrap page">
    <h1 tabIndex={-1}>Sign in with your invite code</h1>
    <p className="lede">Pilot workspaces are created by hand for teams trying ChangeProof on their own runs. The public sample needs no sign-in.</p>
    <form className="pilot login" onSubmit={(e) => void send(e)}>
      <label htmlFor="li-ws">Workspace ID</label>
      <input id="li-ws" name="workspace" type="text" required maxLength={64} autoComplete="username" autoCapitalize="none" spellCheck={false} />
      <label htmlFor="li-code">Invite code</label>
      <input id="li-code" name="code" type="password" required minLength={8} maxLength={128} autoComplete="current-password" />
      <div className="acts"><button className="btn solid" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button><Link className="btn" to="/pricing">Ask about a pilot</Link></div>
      <p className="jerr" role="alert" id="li-msg" hidden={!msg}>{msg}</p>
    </form>
  </div>;
}

export function Activity() {
  const q = useApi<Act>("/api/activity");
  return <Page title="Runs and activity" lede="What the runner is allowed to do, what it imported, and what happened in this workspace." q={q}>{(d) => <>
    <section className="band two">
      <div>
        <h2>Imported runs</h2>
        {!d.runs.length ? <p className="state">No run has been imported yet.</p> : <div className="scroll"><table>
          <thead><tr><th>Run</th><th>Build</th><th>Profile</th><th>Runner result</th><th>Attempts kept</th><th>Imported</th></tr></thead>
          <tbody>{d.runs.map((r) => <tr key={r.run_id}><td><Link to={`/run?id=${r.run_id}`}>{r.run_id}</Link></td><td>#{r.build_id} {r.commit_sha}</td><td>{r.profile_id}<br />{r.browser}</td><td><V v={r.verdict} /> {r.tally}</td><td>{r.attempts}</td><td>{fmtStamp(r.imported_at)}<br /><span className="dim">sha256 {r.bundle_sha256.slice(0, 12)}</span></td></tr>)}</tbody>
        </table></div>}
        <p className="note">Runs are immutable. A rerun is a new run ID; the same run ID imported twice is stored once.</p>
      </div>
      <div>
        <h2>Runner boundary</h2>
        <dl className="manifest">
          <dt>allowed targets</dt><dd>{d.allowed_targets.map((t) => `${t.origin} (${t.kind})`).join("; ")}</dd>
          <dt>signed import</dt><dd>{d.imports_enabled ? "on: POST /api/imports verifies an HMAC-SHA256 signature with the server secret" : "off: no IMPORT_SECRET is set on this server"}</dd>
          <dt>workspace ID</dt><dd id="wsId">{d.runner.workspace_id}</dd>
          <dt>import address</dt><dd>{d.runner.import_url}</dd>
          <dt>run and import</dt><dd>CHANGEPROOF_IMPORT_SECRET=&lt;runner secret&gt; npm run runner -- --build &lt;build&gt; --import {d.runner.import_url.includes("localhost") ? "local" : "production"} --workspace {d.runner.workspace_id}</dd>
          <dt>never accepted</dt><dd>a URL, script or command from an issue, a request body or model text</dd>
        </dl>
        <RunnerSecret available={d.runner.secret_available} />
      </div>
    </section>
    {d.journey && <section className="band">
      <h2>Reviewed journey</h2>
      <p>{d.journey.name}, version {d.journey.version}, {d.journey.steps.length} steps, reviewed by {d.journey.reviewed_by} on {d.journey.reviewed_on}. <Link to="/journeys">Read the journey, its selectors and the allow-listed targets</Link>. Failed and flaky steps are listed under <Link to="/triage">Triage</Link>.</p>
    </section>}
    <section className="band two">
      <div>
        <h2>Activity log</h2>
        <div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Subject</th></tr></thead>
          <tbody>{d.audit.map((a) => <tr key={a.id}><td>{fmtStamp(a.at)}</td><td className="nm">{a.actor_name}</td><td>{a.action}</td><td>{a.subject}</td></tr>)}</tbody></table></div>
      </div>
      <div>
        <h2>AI explanation usage</h2>
        <dl className="manifest">
          <dt>mode</dt><dd>{d.analysis_mode === "live" ? (d.live.available ? `live, model ${d.live.model}` : d.live.message) : "recorded examples only: the sample never makes a paid call"}</dd>
          <dt>explanation jobs</dt><dd>{d.jobs.filter((j) => j.kind === "explain").length} ({d.jobs.filter((j) => j.kind === "explain" && j.status === "failed").length} failed or rejected)</dd>
          <dt>metered calls</dt><dd>{d.calls.runs}, {usd(d.calls.settled_nano)} settled for this workspace</dd>
        </dl>
      </div>
    </section>
  </>}</Page>;
}

/* ---------- pricing: a hypothesis, and a real pilot-interest form ---------- */
export function Pricing() {
  const { say } = useApp();
  const [f, setF] = useState({ email: "", organisation: "", plan: "team", note: "", consent: false });
  const [st, setSt] = useState<{ kind: "idle" | "busy" | "done" | "bad"; text: string }>({ kind: "idle", text: "" });
  const why = !f.email.trim() ? "Enter an email address." : !f.organisation.trim() ? "Say which team or agency this is for." : !f.consent ? "Tick the consent box so your details may be stored." : null;
  const send = async () => {
    if (why || st.kind === "busy") { if (why) { setSt({ kind: "bad", text: why }); say(why); } return; }
    setSt({ kind: "busy", text: "" });
    try {
      await api("/api/pilot-interest", "POST", { email: f.email.trim(), organisation: f.organisation.trim(), plan: f.plan, note: f.note.trim() || undefined, consent: true });
      const text = "Thank you. Your interest is recorded and kept private. Nothing was bought and nothing will be charged.";
      setSt({ kind: "done", text }); say(text); setF({ email: "", organisation: "", plan: f.plan, note: "", consent: false });
    } catch (e) {
      const text = (e as ApiError).code === "bad_request" ? "That does not look like an email address. Nothing was stored." : `${(e as ApiError).message} Your details are still in the form.`;
      setSt({ kind: "bad", text }); say(text);
    }
  };
  return <div className="wrap page">
    <h1 tabIndex={-1}>Pricing</h1>
    <p className="lede">A price hypothesis, not an offer. ChangeProof is not on sale: nothing can be bought here, no card is asked for, and these numbers have not been tested with buyers.</p>
    <ul className="plans">
      <li><p className="eyebrow">Hypothesis · team</p><p className="n">$79 <small>per month, per team</small></p>
        <p>For one product team that signs off its own releases.</p>
        <dl className="manifest">
          <dt>included</dt><dd>10 reviewed journeys, 2 owned targets, any number of frames and reruns, 12 months of release history, unlimited reviewers and read-only seats</dd>
          <dt>explanations</dt><dd>100 AI explanations a month; runner results and sign-off never depend on them</dd>
          <dt>built today</dt><dd>one journey, signed imports, comparison, triage, named sign-off, shareable reports</dd>
        </dl></li>
      <li><p className="eyebrow">Hypothesis · agency</p><p className="n">$199 <small>per month</small></p>
        <p>For an agency that signs off releases for clients.</p>
        <dl className="manifest">
          <dt>included</dt><dd>10 client workspaces, each with the team allowance, and client-branded release reports</dd>
          <dt>move up when</dt><dd>you need a second workspace, a report under a client's name, or more than 10 journeys</dd>
          <dt>built today</dt><dd>reports are not branded yet and there is one workspace per sign-in</dd>
        </dl></li>
    </ul>
    <p className="offer"><b>Pilot offer.</b> The first five teams get 60 days free on their own fixture or preview app, with setup help, in exchange for two 30-minute feedback calls. No card, no automatic conversion. This is an intention, not a contract.</p>
    <section className="band two">
      <div>
        <h2>Why flat, and why these numbers</h2>
        <p>Your own runner produces the frames, so the price is per team and does not grow with snapshot count.</p>
        <dl className="manifest">
          <dt>Chromatic</dt><dd>$179 per month for 35,000 snapshots (public pricing page, read 2026-11-29)</dd>
          <dt>Argos</dt><dd>$100 per month for 35,000 screenshots, then $0.004 each (public pricing page, read 2026-11-29)</dd>
          <dt>biggest risk</dt><dd>Playwright's free trace viewer and HTML report already cover most of the mechanics</dd>
          <dt>status</dt><dd>untested: no customer has paid, and there is no checkout</dd>
        </dl>
      </div>
      <form className="pilot" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <h2>Tell us you would try a pilot</h2>
        <label htmlFor="pi-email">Work email</label>
        <input id="pi-email" type="text" inputMode="email" autoComplete="email" maxLength={190} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <label htmlFor="pi-org">Team or agency</label>
        <input id="pi-org" type="text" autoComplete="organization" maxLength={120} value={f.organisation} onChange={(e) => setF({ ...f, organisation: e.target.value })} />
        <label htmlFor="pi-plan">Which plan fits</label>
        <select id="pi-plan" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}><option value="team">Team, $79 per month</option><option value="agency">Agency, $199 per month</option></select>
        <label htmlFor="pi-note">What would you check before each release? <span>(optional)</span></label>
        <input id="pi-note" type="text" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <label className="chk"><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /> I agree that ChangeProof may store this email address, organisation and note in order to contact me about a pilot.</label>
        <button className="btn solid" aria-disabled={!!why || st.kind === "busy"}>{st.kind === "busy" ? "Sending" : "Register pilot interest"}</button>
        {st.text ? <p className={st.kind === "done" ? "okmsg" : "jerr"} role={st.kind === "bad" ? "alert" : "status"} id="pi-msg">{st.text}</p> : why && <p className="why">{why}</p>}
        <p className="note">Stored privately on the server. No page or API of this site can read the list back, and it is used for nothing else.</p>
      </form>
    </section>
  </div>;
}

export function NotFound() {
  return <div className="wrap page"><h1 tabIndex={-1}>Page not found</h1><p className="lede">Nothing lives at this address.</p><p><Link className="btn" to="/">Back to the overview</Link></p></div>;
}
