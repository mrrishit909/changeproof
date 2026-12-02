// Journeys (read only), run detail with every attempt, and triage of recorded failures.
import { useEffect, useState } from "react";
import { STATUS, pad, stepId, stepStatus, tally, type Bundle, type Status } from "../shared/verdict";
import { ApiError, api, fmtDay, fmtStamp, useApi } from "./api";
import { St, profileLabel } from "./frames";
import { Link, useApp } from "./main";

type TriageState = "new" | "known" | "accepted_risk";
const TRIAGE: Record<TriageState, string> = { new: "New", known: "Known", accepted_risk: "Accepted risk" };
type Tri = { state: TriageState; note: string | null; set_name: string | null; set_at: string | null; version: number };
const NOTE = "Triage is a note for people. It never changes a runner result and never opens sign-off.";

function State({ q, title }: { q: { loading: boolean; error: ApiError | null; reload: () => Promise<void>; data: unknown }; title: string }) {
  if (q.loading && !q.data) return <p className="state" aria-busy="true">Loading {title}</p>;
  if (q.error && !q.data) return <div className="state" role="alert"><p>{q.error.message}</p><button className="btn" onClick={() => void q.reload()}>Try again</button></div>;
  return null;
}

// One failure's triage state. Owner or reviewer only; the server checks the role, the step and the version again.
function TriageControl({ runId, n, id, cur, onDone }: { runId: string; n: number; id: string; cur: Tri; onDone: () => Promise<void> }) {
  const { canEdit, readOnlyWhy, say } = useApp();
  const [state, setState] = useState<TriageState>(cur.state);
  const [note, setNote] = useState(cur.note ?? "");
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setState(cur.state); setNote(cur.note ?? ""); }, [cur.state, cur.note, cur.version]);
  const same = state === cur.state && note.trim() === (cur.note ?? "");
  const why = readOnlyWhy ?? (state === "accepted_risk" && !note.trim() ? "Accepting a risk needs a note saying why." : same ? "Nothing to save." : null);
  const save = async () => {
    if (why || busy) return;
    setBusy(true);
    try {
      await api(`/api/runs/${runId}/steps/${n}/triage`, "PUT", { version: cur.version, state, note: note.trim() || undefined });
      const t = `${id} marked ${TRIAGE[state].toLowerCase()}. Logged.`; setMsg({ text: t, bad: false }); say(t); await onDone();
    } catch (e) {
      const t = (e as ApiError).status === 409 ? "Someone else triaged this first. The latest state is now shown." : (e as ApiError).message;
      setMsg({ text: t, bad: true }); say(t); if ((e as ApiError).status === 409) await onDone();
    }
    setBusy(false);
  };
  return <form className="tri" data-triage={id} onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <fieldset disabled={!canEdit}>
      <legend>Triage of {id}</legend>
      <div className="seg">{(Object.keys(TRIAGE) as TriageState[]).map((k) => <label key={k} className={`btn${state === k ? " on" : ""}`}><input type="radio" name={`tri-${id}`} className="vh" checked={state === k} onChange={() => setState(k)} />{TRIAGE[k]}</label>)}</div>
      <label className="vh" htmlFor={`note-${id}`}>Note for {id}</label>
      <input id={`note-${id}`} type="text" maxLength={300} placeholder="Note (needed for accepted risk)" value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="btn" aria-disabled={!!why || busy}>{busy ? "Saving" : "Save triage"}</button>
    </fieldset>
    <p className="why">{cur.set_name ? `${TRIAGE[cur.state]}, set by ${cur.set_name} on ${fmtDay(cur.set_at)}.` : "Not triaged yet."}{readOnlyWhy ? ` ${readOnlyWhy}` : why && !same ? ` ${why}` : ""}</p>
    {msg && <p className={msg.bad ? "jerr" : "okmsg"} role={msg.bad ? "alert" : "status"}>{msg.text}</p>}
  </form>;
}

/* ---------- triage ---------- */
type Item = Tri & { run_id: string; build_id: string; commit_sha: string; profile_id: string; n: number; name: string; id: string; status: Status; error: string | null; attempts: number; latest: boolean };

export function Triage() {
  const q = useApi<{ items: Item[] }>("/api/triage");
  return <div className="wrap page">
    <h1 tabIndex={-1}>Triage</h1>
    <p className="lede">Every step the runner recorded as failed or flaky, across all imported runs. {NOTE}</p>
    <State q={q} title="failures" />
    {q.data && !q.data.items.length && <p className="state">No failed or flaky step in any imported run. There is nothing to triage.</p>}
    {q.data && q.data.items.length > 0 && <ul className="rels tri-list">{q.data.items.map((i) => <li key={i.id + i.run_id}>
      <div>
        <h2><St status={i.status} /> <code>{i.id}</code></h2>
        <p>Step {pad(i.n)}, {i.name}. Build #{i.build_id} <code>{i.commit_sha}</code>, {i.profile_id}.</p>
        <p className="meta">{i.error}</p>
        <p className="meta">{i.attempts} attempts kept · run <Link to={`/run?id=${i.run_id}#step-${i.n}`}>{i.run_id}</Link>{i.latest ? "" : " · superseded by a newer run of this build"}</p>
      </div>
      <TriageControl runId={i.run_id} n={i.n} id={i.id} cur={i} onDone={q.reload} />
    </li>)}</ul>}
  </div>;
}

/* ---------- run detail ---------- */
type RunData = { run: Bundle & { imported_at: string; bundle_sha256: string }; triage: (Tri & { step_n: number })[];
  explanations: { id: string; status: string; mode: string; error: string | null; created_at: string; latency_ms: number | null; model: string | null; error_kind: string | null }[] };

export function RunDetail({ url }: { url: URL }) {
  const id = url.searchParams.get("id") ?? "";
  const q = useApi<RunData>(id ? `/api/runs/${encodeURIComponent(id)}` : null);
  const r = q.data?.run;
  useEffect(() => { if (r && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, [r]);
  const w = r?.profile.width ?? 1, h = r?.profile.height ?? 1;
  const thumb = (f: { id: string; url?: string } | null | undefined, label: string) => f?.url
    ? <a className="athumb" href={f.url} target="_blank" rel="noopener"><img src={f.url} alt={label} width={w} height={h} loading="lazy" /><span>{f.id}</span></a>
    : <span className="dim">no frame</span>;
  return <div className={`wrap page ${r?.profile.id.startsWith("phone") ? "vp-p" : "vp-d"}`}>
    <h1 tabIndex={-1}>Run {id || "not chosen"}</h1>
    {!id && <div className="state"><p>No run was named.</p><Link className="btn" to="/activity">Choose a run</Link></div>}
    {q.error && !r ? <div className="state" role="alert"><p>{q.error.message}</p>{q.error.status === 404 ? <Link className="btn" to="/activity">Choose a run</Link> : <button className="btn" onClick={() => void q.reload()}>Try again</button>}</div> : <State q={q} title="the run" />}
    {r && <>
      <p className="lede">Exactly what the runner recorded and signed. Nothing on this screen can be edited.</p>
      <dl className="manifest">
        <dt>build / commit</dt><dd>#{r.build.id} / {r.build.commit_sha}, "{r.build.message}"</dd>
        <dt>device profile</dt><dd>{profileLabel(r)}, {r.profile.browser} {r.profile.browser_version}</dd>
        <dt>journey</dt><dd><Link to="/journeys">{r.journey.id}</Link> version {r.journey.version}, source sha256 {r.journey.sha256.slice(0, 12)}</dd>
        <dt>fixture / target</dt><dd>{r.fixture_version} / {r.target.key}</dd>
        <dt>runner result</dt><dd>{tally(r).text}</dd>
        <dt>ran</dt><dd>{fmtStamp(r.started_at)} to {fmtStamp(r.finished_at)}; imported {fmtStamp(r.imported_at)}</dd>
        <dt>limits</dt><dd>up to {r.runner.max_attempts} attempts per step, action timeout {r.runner.action_timeout_ms} ms, assertion timeout {r.runner.assert_timeout_ms} ms, {r.runner.blocked_requests} requests blocked for leaving the target</dd>
        <dt>stored bundle</dt><dd>sha256 {r.bundle_sha256.slice(0, 16)}, signature verified at import</dd>
      </dl>
      {(() => {
        const one = (s: Bundle["steps"][number]) => {
        const st = stepStatus(s.attempts), sid = stepId(r, s.n), t = q.data!.triage.find((x) => x.step_n === s.n);
        return <li key={s.n} id={`step-${s.n}`}>
          <h2>{pad(s.n)} {s.name} <St status={st} /></h2>
          <p className="meta"><b>action</b> {s.action.text} {s.action.ms == null ? "" : `· ${s.action.ms} ms`}<br /><b>assertion</b> {s.assertion.text}</p>
          {st === "skip" ? <p className="dim">Not reached: an earlier step failed and the journey stopped. No attempt, no frame.</p> : <div className="scroll"><table className="stack">
            <thead><tr><th>Attempt</th><th>Result</th><th>Took</th><th>Started</th><th>What the runner saw</th><th>Frame at the end of the attempt</th></tr></thead>
            <tbody>{s.attempts.map((a) => <tr key={a.n} data-attempt={`${sid}.a${a.n}`}>
              <td data-l="attempt">{a.n} of {s.attempts.length}</td><td><span className={`st ${a.result === "pass" ? "pass" : "fail"}`}>{a.result === "pass" ? `${STATUS.pass.glyph} PASS` : `${STATUS.fail.glyph} FAIL`}</span></td>
              <td data-l="took">{a.ms} ms</td><td data-l="started">{a.at.slice(11, 23)}</td><td className="err">{a.error === null ? "assertion held" : a.n > 1 && a.error === s.attempts[0]!.error ? "same error as attempt 1" : a.error}
                {s.attempts.length > 1 && <span className="ln dim">{s.console.filter((c) => c.attempt === a.n).length} console lines, {s.network.filter((q) => q.attempt === a.n).length} requests in this attempt</span>}
                {s.attempts.length > 1 && s.console.map((c, i) => c.attempt === a.n && <span className="ln" key={`c${i}`}><span className="dim">con{i + 1}</span> [{c.level}] {c.text}</span>)}
                {s.attempts.length > 1 && s.network.map((q, i) => q.attempt === a.n && <span className="ln" key={`n${i}`}><span className="dim">net{i + 1}</span> {q.method} {q.path} {q.status ?? "no response"} {q.ms == null ? "" : `${q.ms} ms`}</span>)}</td>
              <td>{thumb(a.frame ?? (a.n === s.attempts.length ? s.frame : null), `Frame after attempt ${a.n} of step ${pad(s.n)}, ${s.name}`)}</td>
            </tr>)}</tbody></table></div>}
          {s.attempts.length > 1 && <p className="note">{s.attempts.length} attempts, all kept. The step's result is {STATUS[st].word}: {st === "flaky" ? "the last attempt passed after an earlier one failed" : "the last attempt failed"}.</p>}
          {(st === "fail" || st === "flaky") && <TriageControl runId={r.run_id} n={s.n} id={`${sid}.asr`} cur={t ?? { state: "new", note: null, set_name: null, set_at: null, version: 0 }} onDone={q.reload} />}
        </li>;
      };
        // Lead with what needs a decision: failed and flaky steps first, then the ones never reached. Steps that
        // simply passed on the first attempt all look alike, so they fold into one row.
        const of = (k: Status[]) => r.steps.filter((s) => k.includes(stepStatus(s.attempts)));
        const odd = of(["fail", "flaky"]), skipped = of(["skip"]), passed = of(["pass"]);
        const wanted = Number(/^#step-(\d+)$/.exec(location.hash)?.[1] ?? 0);
        return <>
          {odd.length > 0 && <ol className="steps">{odd.map(one)}</ol>}
          {skipped.length > 0 && <ol className="steps">{skipped.map(one)}</ol>}
          {passed.length > 0 && (odd.length + skipped.length === 0 ? <ol className="steps">{passed.map(one)}</ol>
            : <details className="passed" open={passed.some((s) => s.n === wanted)}>
                <summary>{passed.length} {passed.length === 1 ? "step" : "steps"} passed on the first attempt <span>({passed.map((s) => pad(s.n)).join(", ")})</span></summary>
                <ol className="steps">{passed.map(one)}</ol>
              </details>)}
        </>;
      })()}
      <section className="band" id="explanations">
        <h2>Explanations requested for this run</h2>
        {!q.data!.explanations.length ? <p className="dim">None yet. An explanation is requested from the comparison screen and never changes anything recorded here.</p>
          : <div className="scroll"><table className="stack"><thead><tr><th>Requested</th><th>Mode</th><th>Outcome</th><th>Model request took</th></tr></thead>
            <tbody>{q.data!.explanations.map((x) => <tr key={x.id}><td data-l="requested">{fmtStamp(x.created_at)}</td><td data-l="mode">{x.mode}{x.model ? `, ${x.model}` : ""}</td><td data-l="outcome">{x.status}{x.error ? ` (${x.error}${x.error_kind ? `: ${x.error_kind}` : ""})` : ""}</td>
              <td data-l="model request took">{x.latency_ms == null ? (x.mode === "recorded" ? "no request: recorded example" : "not recorded") : `${x.latency_ms} ms`}</td></tr>)}</tbody></table></div>}
      </section>
      <p className="note">{NOTE}</p>
    </>}
  </div>;
}

/* ---------- journeys: read only ---------- */
type JData = { journeys: { id: string; name: string; version: number; file: string; sha256: string; reviewed_by: string; reviewed_on: string; reviewed_commit: string; run_count: number; last_run_at: string | null; runs_from_other_source: number;
    steps: { n: number; name: string; action: string; assertion: string; selectors: string[]; measured_target: string | null }[] }[];
  targets: { key: string; kind: string; origin: string | null; where: string }[];
  limits: { concurrency: number; max_attempts: number; action_timeout_ms: number; assert_timeout_ms: number; max_frame_bytes: number; max_frame_width: number; retention_days: number } };

export function Journeys() {
  const q = useApi<JData>("/api/journeys");
  return <div className="wrap page">
    <h1 tabIndex={-1}>Journeys</h1>
    <p className="lede">The journeys the runner may execute, exactly as committed and reviewed. This screen is read only: a journey changes only through a reviewed commit, never through the web interface, and there is nowhere here to type a target, a selector or a script.</p>
    <State q={q} title="journeys" />
    {q.data && <>
      {q.data.journeys.map((j) => <section className="band" key={j.id} data-journey={j.id}>
        <h2>{j.name}</h2>
        <dl className="manifest">
          <dt>id / version</dt><dd>{j.id} / version {j.version}</dd>
          <dt>source</dt><dd>{j.file}, sha256 {j.sha256.slice(0, 16)}</dd>
          <dt>reviewed</dt><dd>by {j.reviewed_by} on {j.reviewed_on}, at commit {j.reviewed_commit}</dd>
          <dt>used by</dt><dd>{j.run_count} imported {j.run_count === 1 ? "run" : "runs"} in this workspace{j.last_run_at ? `, latest ${fmtStamp(j.last_run_at)}` : ""}{j.runs_from_other_source ? `; ${j.runs_from_other_source} came from a different source hash and are not compared with the rest` : "; all from this exact source"}</dd>
        </dl>
        <div className="scroll"><table className="stack"><thead><tr><th>Step</th><th>Action</th><th>Selectors</th><th>Assertion</th><th>Measured target</th></tr></thead>
          <tbody>{j.steps.map((s) => <tr key={s.n}><td className="nm">{pad(s.n)} {s.name}</td><td data-l="action">{s.action}</td><td data-l="selectors">{s.selectors.length ? s.selectors.map((x) => <span className="ln" key={x}>{x}</span>) : <span className="dim">none</span>}</td><td data-l="assertion">{s.assertion}</td><td data-l="measured target">{s.measured_target ?? <span className="dim">none</span>}</td></tr>)}</tbody></table></div>
      </section>)}
      <section className="band two">
        <div>
          <h2>Allow-listed targets</h2>
          <div className="scroll"><table className="stack"><thead><tr><th>Key</th><th>Kind</th><th>Origin</th><th>Defined in</th></tr></thead>
            <tbody>{q.data.targets.map((t) => <tr key={t.key + t.where}><td data-l="key">{t.key}</td><td data-l="kind">{t.kind}</td><td data-l="origin">{t.origin ?? <span className="dim">not configured: the runner refuses this key</span>}</td><td data-l="defined in">{t.where}</td></tr>)}</tbody></table></div>
          <p className="note">The runner names a target by key and blocks every request that leaves its origin. An import whose run targeted any other origin is refused.</p>
        </div>
        <div>
          <h2>Runner limits</h2>
          <dl className="manifest">
            <dt>browsers at once</dt><dd>{q.data.limits.concurrency} (hard ceiling 4)</dd>
            <dt>attempts per step</dt><dd>up to {q.data.limits.max_attempts}, every one kept</dd>
            <dt>timeouts</dt><dd>action {q.data.limits.action_timeout_ms} ms, assertion {q.data.limits.assert_timeout_ms} ms</dd>
            <dt>frame size</dt><dd>WebP, at most {q.data.limits.max_frame_width} px wide and {Math.round(q.data.limits.max_frame_bytes / 1000)} KB each</dd>
            <dt>local output kept</dt><dd>{q.data.limits.retention_days} days (not enforced by code yet)</dd>
            <dt>to change any of this</dt><dd>edit runner/journeys/, runner/journeys/reviews.json or runner/config.json in a reviewed commit</dd>
          </dl>
        </div>
      </section>
    </>}
  </div>;
}
