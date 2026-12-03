// The cutting room: overview strip of the whole journey, a zoomed synchronized pair, aligned event lanes, and a margin
// column that keeps the runner's result (solid, mono) apart from the AI explanation (dashed, prose) and the human decision.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { STATUS, pad, pairProfiles, runVerdict, stepId, tally, vpLetter, type Bundle, type Pair } from "../shared/verdict";
import { ApiError, api, fmtDay, newKey, useApi, useMedia, type Compare, type ExplainResult, type Job } from "./api";
import { Cite, FactBox, Fig, Lanes, Shot, Tag, profileLabel, statusOf } from "./frames";
import { Link, navigate, useApp } from "./main";

type Mode = "2up" | "swipe" | "onion";
type View = "compare" | "list";
type Live = { available: boolean; reason: string | null; message: string | null; model: string | null };
type CompareData = Compare & { analysis_mode: "recorded" | "live"; live: Live };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const JOB_ERRORS: Record<string, string> = {
  unknown_evidence_id: "Rejected by code: the answer cited evidence IDs that do not exist in these runs. It is not shown.",
  uncited: "Rejected by code: the answer cited no evidence. It is not shown.",
  unsafe_text: "Rejected by code: the answer contained a web address, a command or code. It is not shown.",
  unknown_id_in_prose: "Rejected by code: a sentence named an evidence ID that the model was not shown. It is not shown.",
  malformed: "The answer did not match the required shape. It is not shown.",
  no_recording: "No recorded example exists for this pair of runs, and live explanation is not available in this workspace.",
  nothing_to_explain: "Every assertion in this pair passed on the first attempt, so there is nothing to explain.",
  no_key: "Live explanation is off: no Claude API key is bound to this deployment. No call was made.", prompt_too_large: "The evidence for this pair is too large for one call, so no call was made.",
  ledger_unavailable: "The spend ledger could not be read, so no call was made.", unknown_model: "The configured model is not in the price table, so no call was made.", duplicate_run: "This request was already made once. Request again.", cap_reached: "The spending cap for this product has been reached. No call was made.",
  kill_switch: "Paid calls are switched off. No call was made.", stale_prices: "The price table is out of date, so no paid call was made.",
  timeout: "The model did not answer in time. Nothing is shown.", refusal: "The model declined to answer. Nothing is shown.", truncated: "The answer was cut off. Nothing is shown.",
  not_comparable: "These two runs come from different environments and are not compared.", provider_error: "The model service returned an error. Nothing is shown.",
};

// Polls a job until it settles, then tells the caller. Refreshing the page resumes from the stored job.
function useJobWatch(job: Job | null | undefined, done: () => void) {
  useEffect(() => {
    if (!job || !["queued", "running"].includes(job.status)) return;
    let stop = false;
    const tick = async () => {
      try { const r = await api<{ job: Job }>(`/api/jobs/${job.id}`); if (!stop && !["queued", "running"].includes(r.job.status)) return done(); } catch { /* keep polling */ }
      if (!stop) timer = setTimeout(tick, 700);
    };
    let timer = setTimeout(tick, 300);
    return () => { stop = true; clearTimeout(timer); };
  }, [job?.id, job?.status, done]);
}

/* ---------- AI explanation: interpretation, structurally apart from the runner box ---------- */
function AiBox({ pair, job, mode, live, onCite, reload }: { pair: Pair; job: Job | null; mode: string; live: Live; onCite: (id: string) => void; reload: () => Promise<void> }) {
  const { canEdit, readOnlyWhy, say, session } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useJobWatch(job, useCallback(() => void reload(), [reload]));
  const { a, b } = pair;
  const odd = !!a && !!b && [...a.steps, ...b.steps].some((s) => statusOf(s) !== "pass");
  const why = !a || !b ? "Both builds need an imported run on this profile." : pair.why_not ? `Not comparable: ${pair.why_not}.` : !odd ? "Every assertion passed on the first attempt on both builds, so there is nothing to explain." : readOnlyWhy ?? (mode === "live" && !live.available ? live.message : null);
  const request = async () => {
    if (why || busy || !a || !b) return;
    setBusy(true); setErr("");
    try { await api("/api/explanations", "POST", { idempotency_key: newKey(), before_run: a.run_id, after_run: b.run_id }); say("Explanation requested."); await reload(); }
    catch (e) { setErr((e as ApiError).message); say((e as ApiError).message); }
    setBusy(false);
  };
  const cancel = async () => { if (job) { await api(`/api/jobs/${job.id}/cancel`, "POST").catch(() => null); await reload(); } };
  const r = job?.status === "reviewable" && job.result ? (JSON.parse(job.result) as ExplainResult) : null;
  const rejected = job?.status === "failed" && job.result ? ((JSON.parse(job.result) as { rejected_ids?: string[] }).rejected_ids ?? []) : [];
  const Ev = ({ ids }: { ids: string[] }) => <p className="evd">Evidence {ids.map((id) => <Cite key={id} id={id} onCite={onCite} />)}</p>;
  return <section className="ai" aria-label="AI explanation">
    <h3>AI explanation: interpretation<span>Not a test result. It cannot change what the runner recorded.</span></h3>
    {r ? <>
      {r.recorded && <p className="rec">{session?.recorded_label ?? "Recorded example, not a live analysis"}</p>}
      {r.explanation.outcome === "insufficient_evidence" && <p className="insuf"><span className="st skip">? INSUFFICIENT EVIDENCE</span> The model did not name a cause.</p>}
      <h4>Observed failure</h4><p>{r.explanation.observed_failure.text}</p><Ev ids={r.explanation.observed_failure.evidence_ids} />
      {r.explanation.possible_explanation && <><h4>Possible explanation</h4><p>{r.explanation.possible_explanation.text}</p><Ev ids={r.explanation.possible_explanation.evidence_ids} /></>}
      <h4>Confidence limits</h4><ul>{r.explanation.confidence_limits.map((l, i) => <li key={i}>{l}</li>)}</ul>
      <h4>Suggested next check</h4><p>{r.explanation.suggested_next_check}</p>
      <p className="sent">Sent to the model for {r.sent.profile}: steps {r.sent.steps.map(pad).join(", ")} in full and a one-line record of each other step that passed; {r.sent.assertion_ids.length} assertion records with every attempt; their console and network summaries; runner geometry; frame IDs {r.sent.frame_ids.join(", ")}{r.sent.image_frame_ids?.length ? `; frames ${r.sent.image_frame_ids.join(" and ")} as images` : " (as IDs, not pixels)"}; the change summary. Removed first: {r.sent.removed}.</p>
      <p className="sent mono">{r.recorded ? "recorded, no model request" : `Live analysis by ${r.model}, ${r.latency_ms ?? "?"} ms`} · prompt {r.prompt_version} · {r.before_run} vs {r.after_run}</p>
    </> : job && ["queued", "running"].includes(job.status) ? <>
      <p aria-busy="true">Explaining from the imported evidence ({job.mode} mode)</p>
      <button className="btn" onClick={() => void cancel()}>Cancel</button>
    </> : <>
      {job?.status === "failed" && <p className="jerr" role="alert">{JOB_ERRORS[job.error ?? ""] ?? "The explanation failed. Nothing is shown."}{rejected.length > 0 && <> Rejected IDs: <code>{rejected.join(", ")}</code>.</>}</p>}
      {job?.status === "cancelled" && <p>The last request was cancelled.</p>}
      {!job && <p>No explanation has been requested for this pair of runs.</p>}
      <button className="btn" aria-disabled={!!why || busy} onClick={() => void request()}>{busy ? "Requesting" : job ? "Request again" : "Request explanation"}</button>
      {why ? <p className="why" id="aiWhy">{why}</p> : <p className="why" id="aiWhy">{mode === "live" ? `Live explanation is available. This makes one metered call to ${live.model}.` : "This workspace replays a recorded example through the same checks. No model call is made."}</p>}
      {err && <p className="jerr" role="alert">{err}</p>}
    </>}
  </section>;
}

/* ---------- human release decision ---------- */
function Decision({ data, pairs, vp, step, reload }: { data: CompareData; pairs: Pair[]; vp: string; step: number; reload: () => Promise<void> }) {
  const { session, canEdit, readOnlyWhy, say } = useApp();
  const rel = data.after, g = data.gate;
  const firstFail = g.reasons.find((r) => /assertion .* failed/.test(r))?.match(/(\d+-[DP]-\d+\.asr)/)?.[1];
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [rerun, setRerun] = useState<Job | null>(null);
  useEffect(() => { setReason(""); setMsg(null); }, [rel.build_id]);
  const failing = pairs.some((p) => p.b && runVerdict(p.b) === "fail");
  const send = async (decision: "approved" | "held" | "none") => {
    if (busy) return;
    const text = reason.trim() || (decision === "held" && firstFail ? `${firstFail} failed` : "");
    setBusy(true);
    try {
      await api(`/api/releases/${rel.build_id}/decision`, "POST", { version: rel.version, decision, baseline_build: data.before.build_id, reason: text || undefined });
      const done = decision === "approved" ? `Build ${rel.build_id} approved by ${session!.member.display_name}. Logged.` : decision === "held" ? `Hold recorded on ${rel.commit_sha} by ${session!.member.display_name}. Logged.` : "Decision withdrawn. Logged.";
      setMsg({ text: done, bad: false }); say(done); setReason(""); await reload();
    } catch (e) {
      const m = (e as ApiError).status === 409 ? "Someone else changed this decision first. The latest state is now shown; try again." : (e as ApiError).message;
      setMsg({ text: m, bad: true }); say(m); if ((e as ApiError).status === 409) await reload();
    }
    setBusy(false);
  };
  const doneRerun = useCallback(() => { say(`Build ${data.rerun.build} imported.`); navigate(`/compare?before=${data.before.build_id}&after=${data.rerun.build}&vp=${vp}&step=${step}`); }, [data.before.build_id, data.rerun.build, vp, step, say]);
  useJobWatch(rerun, doneRerun);
  const startRerun = async () => {
    if (!canEdit || rerun) return;
    try { const r = await api<{ job: Job }>("/api/reruns", "POST", { idempotency_key: newKey(), build: data.rerun.build }); if (r.job.status === "reviewable") doneRerun(); else if (r.job.status === "failed") setMsg({ text: "The rerun import failed. Nothing changed.", bad: true }); else setRerun(r.job); }
    catch (e) { setMsg({ text: (e as ApiError).message, bad: true }); say((e as ApiError).message); }
  };
  const setSelf = async (allow: boolean) => {
    try { await api("/api/settings", "PATCH", { version: data.settings.version, allow_self_approval: allow }); say(allow ? "Commit authors may now sign off their own releases." : "Self-approval is blocked again."); await reload(); }
    catch (e) { setMsg({ text: (e as ApiError).message, bad: true }); say((e as ApiError).message); await reload(); }
  };
  const isOwner = session?.member.role === "owner";
  return <section className="dec" aria-labelledby="decH">
    <h3 id="decH">Release decision (human)</h3>
    <p id="decState" className="now">{rel.decision
      ? <>{rel.decision === "approved" ? "Approved" : "Held"} by {rel.decided_name} on {fmtDay(rel.decided_at)}{rel.baseline_build_id ? `, against build ${rel.baseline_build_id}` : ""}.{rel.decision_reason && <> Reason: {rel.decision_reason}</>}</>
      : <>No decision recorded for <code>{rel.commit_sha}</code> (build {rel.build_id}).</>}</p>
    <p>Deciding as {session?.member.display_name} ({session?.member.role}). Commit author: {rel.author_name}.</p>
    {!g.ok && <div className="blocked"><p>Sign-off is unavailable:</p><ul>{g.reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
    {g.cautions.length > 0 && <div className="blocked"><p>Passed only after a retry. Approval needs a stated reason:</p><ul>{g.cautions.map((r) => <li key={r}>{r}</li>)}</ul></div>}
    <label className="fld" htmlFor="reason">Reason <span>(needed for a hold{g.cautions.length ? " and for this approval" : ""})</span></label>
    <input id="reason" type="text" maxLength={300} value={reason} disabled={!canEdit} placeholder={firstFail ? `${firstFail} failed` : ""} onChange={(e) => setReason(e.target.value)} />
    <div className="acts">
      <button className="btn" aria-disabled={!g.ok || busy || rel.decision === "approved"} onClick={() => { if (g.ok && rel.decision !== "approved") void send("approved"); }}>Approve build {rel.build_id}</button>
      <button className="btn" aria-disabled={!canEdit || busy || rel.decision === "held"} onClick={() => { if (canEdit && rel.decision !== "held") void send("held"); }}>Record hold on {rel.commit_sha}</button>
      {rel.decision && <button className="btn" aria-disabled={!canEdit || busy} onClick={() => { if (canEdit) void send("none"); }}>Withdraw decision</button>}
    </div>
    {readOnlyWhy && <p className="why">{readOnlyWhy}</p>}
    {msg && <p className={msg.bad ? "jerr" : "okmsg"} role={msg.bad ? "alert" : undefined} id="decMsg">{msg.text}</p>}
    {failing && data.rerun.available && <div className="next">
      <button className="btn" aria-disabled={!canEdit || !!rerun} onClick={() => void startRerun()}>{rerun ? "Importing the rerun" : `Rerun on fixed build ${data.rerun.build}`}</button>
      <p className="why">Recorded runner result: this imports a real run of the fixed build that is committed with the repository, through the same signed import. The hosted sample cannot launch a browser; <code>npm run runner</code> does it live.</p>
    </div>}
    {!data.rerun.available && data.rerun.build !== rel.build_id && failing && <p className="next"><Link className="btn" to={`/compare?before=${data.before.build_id}&after=${data.rerun.build}&vp=${vp}&step=${step}`}>Compare with fixed build {data.rerun.build}</Link></p>}
    <p className="next"><Link className="btn" to={`/reports?before=${data.before.build_id}&after=${rel.build_id}`}>Share a release report</Link></p>
    <label className="chk self"><input type="checkbox" checked={data.settings.allow_self_approval} disabled={!isOwner} onChange={(e) => void setSelf(e.target.checked)} /> Let commit authors sign off their own release</label>
    {!isOwner && <p className="why">Only a workspace owner can change this setting. It is off by default.</p>}
  </section>;
}

/* ---------- the workspace ---------- */
export function Workspace({ url }: { url: URL }) {
  const { say } = useApp();
  const q = url.searchParams;
  const before = q.get("before") ?? "2291", after = q.get("after") ?? "2304";
  const cmp = useApi<CompareData>(`/api/compare?before=${encodeURIComponent(before)}&after=${encodeURIComponent(after)}`);
  const small = useMedia("(max-width:760px)"), reduced = useMedia("(prefers-reduced-motion:reduce)");
  const data = cmp.data;
  const pairs = useMemo(() => (data ? pairProfiles(data.runs.before, data.runs.after) : []), [data]);
  const vpAsked = q.get("vp") === "d" ? "D" : "P";
  const pair = pairs.find((p) => vpLetter(p.profile_id) === vpAsked) ?? pairs[0];
  const ref: Bundle | null = pair?.b ?? pair?.a ?? null;
  const count = ref?.steps.length ?? 0;
  const firstOdd = pair?.b?.steps.find((s) => statusOf(s) === "fail" || statusOf(s) === "flaky")?.n;
  const step = clamp(Number(q.get("step")) || firstOdd || 1, 1, Math.max(1, count));
  const vp = pair ? vpLetter(pair.profile_id).toLowerCase() : "p";
  const desktop = vp === "d";

  const [modePick, setModePick] = useState<Mode | null>(null);
  const mode: Mode = modePick ?? (desktop ? "swipe" : "2up");   // desktop frames are too small side by side, so swipe opens first
  const [viewPick, setViewPick] = useState<View | null>(null);
  const view: View = small ? "list" : viewPick ?? (reduced ? "list" : "compare");
  const [marks, setMarks] = useState(true);
  const [pos, setPosRaw] = useState(50);
  const [op, setOp] = useState(50);
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState(true);
  const [cited, setCited] = useState<string | null>(null);
  const [showPassed, setShowPassed] = useState(false);
  const setPos = (v: number) => setPosRaw(clamp(Math.round(v), 0, 100));

  const go = useCallback((patch: Record<string, string | number>, replace = true) => {
    const p = new URLSearchParams({ before, after, vp, step: String(step) });
    for (const [k, v] of Object.entries(patch)) p.set(k, String(v));
    navigate(`/compare?${p}`, replace);
  }, [before, after, vp, step]);
  const sa = pair?.a?.steps[step - 1], sb = pair?.b?.steps[step - 1];
  const setStep = (n: number, quiet = false) => {
    const k = clamp(n, 1, count); setOpen(true); setZoom(null); go({ step: k });
    const x = pair?.a?.steps[k - 1], y = pair?.b?.steps[k - 1];
    if (!quiet) say(`Step ${k} of ${count}, ${ref?.steps[k - 1]?.name}. Before ${STATUS[statusOf(x)].word}. After ${STATUS[statusOf(y)].word}.`);
  };
  const setVp = (v: "d" | "p") => {
    setZoom(null); go({ vp: v });
    const p = pairs.find((x) => vpLetter(x.profile_id).toLowerCase() === v);
    say(`${v === "d" ? "Desktop" : "Phone"} comparison. Before ${p?.a ? tally(p.a).text : "no run"}. After ${p?.b ? tally(p.b).text : "no run"}.`);
  };

  /* playhead under the strip */
  const strip = useRef<HTMLDivElement>(null), ph = useRef<HTMLElement>(null);
  const placePh = useCallback(() => {
    const s = strip.current, c = s?.querySelector<HTMLElement>(".cell[aria-current]");
    if (!s || !c || !ph.current || !c.offsetWidth) return;
    ph.current.style.width = `${c.offsetWidth}px`; ph.current.style.transform = `translateX(${c.offsetLeft}px)`;
    if (c.offsetLeft < s.scrollLeft) s.scrollLeft = c.offsetLeft;
    else if (c.offsetLeft + c.offsetWidth > s.scrollLeft + s.clientWidth) s.scrollLeft = c.offsetLeft + c.offsetWidth - s.clientWidth;
  }, []);
  useEffect(() => { placePh(); addEventListener("resize", placePh); void document.fonts?.ready.then(placePh); return () => removeEventListener("resize", placePh); }, [placePh, step, vp, data, view]);

  /* phone: keep the selected row in view when the stepper moves */
  const stepped = useRef(false);
  useEffect(() => { if (small && stepped.current) { stepped.current = false; document.querySelector(`#list .row[data-step="${step}"]`)?.scrollIntoView({ block: "start" }); } }, [step, small]);

  /* cited evidence: move to its profile and step, then outline and focus it */
  const sheet = useRef<HTMLDialogElement>(null), explainBtn = useRef<HTMLButtonElement>(null), citing = useRef(false);
  const showCite = (id: string) => {
    const m = /^(\d+)-([DP])-(\d+)/.exec(id);
    if (!m) return;
    if (sheet.current?.open) { citing.current = true; sheet.current.close(); }
    setOpen(true); setZoom(null); go({ vp: m[2]!.toLowerCase(), step: Number(m[3]) });
    setCited(id); say(`Showing evidence ${id}.`);
  };
  useEffect(() => {
    document.querySelectorAll(".cited").forEach((e) => e.classList.remove("cited"));
    if (!cited) return;
    const all = [...document.querySelectorAll<HTMLElement>(`main [data-id="${CSS.escape(cited)}"]`)];
    const el = all.find((e) => e.offsetParent) ?? document.querySelector<HTMLElement>(".frames");
    if (!el) return;
    el.classList.add("cited"); el.tabIndex = -1; el.scrollIntoView({ block: "center" }); el.focus({ preventScroll: true });
  }, [cited, step, vp, view, mode, data]);

  /* swipe divider: drag, or arrow keys on the slider */
  const cmpEl = useRef<HTMLDivElement>(null), handle = useRef<HTMLDivElement>(null);
  const drag = (e: PointerEvent<HTMLDivElement>) => { const r = cmpEl.current!.getBoundingClientRect(); setPos(((e.clientX - r.left) / r.width) * 100); };
  const onKeySlider = (e: KeyboardEvent) => {
    const d = e.shiftKey ? 10 : 2, k: Record<string, number> = { ArrowLeft: pos - d, ArrowDown: pos - d, ArrowRight: pos + d, ArrowUp: pos + d, PageDown: pos - 10, PageUp: pos + 10, Home: 0, End: 100 };
    if (k[e.key] == null) return;
    e.preventDefault(); setPos(k[e.key]!);
  };
  const onKeyStrip = (e: KeyboardEvent) => {
    const k: Record<string, number> = { ArrowLeft: step - 1, ArrowRight: step + 1, Home: 1, End: count };
    if (k[e.key] == null) return;
    e.preventDefault(); setStep(k[e.key]!);
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(".cell[aria-current]")?.focus());
  };

  // Phone: the list leads with the first step that did not simply pass. The steps before it fold into one row.
  const oddStep = ref?.steps.find((s) => statusOf(pair?.a?.steps[s.n - 1]) !== "pass" || statusOf(pair?.b?.steps[s.n - 1]) !== "pass")?.n ?? 0;
  const folded = small && !showPassed && oddStep > 2 && step >= oddStep ? oddStep - 1 : 0;

  if (cmp.loading && !data) return <div className="wrap"><p className="state" aria-busy="true">Loading the comparison</p></div>;
  if (cmp.error && !data) return <div className="wrap"><div className="state" role="alert"><h1 tabIndex={-1}>Comparison unavailable</h1><p>{cmp.error.message}</p>
    {cmp.error.status === 404 ? <Link className="btn" to="/releases">Choose two builds</Link> : <button className="btn" onClick={() => void cmp.reload()}>Try again</button>}</div></div>;
  if (!data || !pair || !ref) return <div className="wrap"><div className="state"><h1 tabIndex={-1}>Nothing to compare yet</h1><p>No run has been imported for these builds.</p><Link className="btn" to="/activity">How to import a run</Link></div></div>;

  const tallyB = (letter: string) => { const p = pairs.find((x) => vpLetter(x.profile_id) === letter); return p?.b ? `B ${tally(p.b).text}` : "no run of B"; };
  const hasVp = (letter: string) => pairs.some((x) => vpLetter(x.profile_id) === letter);
  const target = (sb ?? sa)?.marks.find((m) => m.kind === "target");
  const job = data.explain_jobs[pair.profile_id] ?? null;
  const W = ref.profile.width, H = ref.profile.height;
  const stB = statusOf(sb);
  const frameStyle = { "--pos": `${pos}%`, "--op": op / 100, aspectRatio: `${W} / ${H}` } as CSSProperties;

  return <div className={`vp-${vp}${marks ? "" : " nomarks"}`} id="workspace">
    <div className="wrap">
      <div className="wh">
        <div>
          <p className="eyebrow">Fernhill Supply fixture {ref.fixture_version} / journey v{ref.journey.version}</p>
          <h1 tabIndex={-1}>{ref.journey.name}</h1>
          <p className="meta">
            <span className="ml"><Tag side="A" /> before <b>{data.before.commit_sha}</b> build <b>#{data.before.build_id}</b> {data.before.committed_on}</span>
            <span className="ml"><Tag side="B" /> after <b>{data.after.commit_sha}</b> build <b>#{data.after.build_id}</b> {data.after.committed_on} "{data.after.message}"</span>
            <span className="ml">device profile <b>{profileLabel(ref)}</b> · run <b>{pair.a?.run_id ?? "none"} vs {pair.b?.run_id ?? "none"}</b></span>
          </p>
        </div>
        <div className="vps seg" role="group" aria-label="Viewport comparison">
          <button className="btn" aria-pressed={desktop} aria-disabled={!hasVp("D")} onClick={() => hasVp("D") && setVp("d")}>Desktop 1280×800<span>{tallyB("D")}</span></button>
          <button className="btn" aria-pressed={!desktop} aria-disabled={!hasVp("P")} onClick={() => hasVp("P") && setVp("p")}>Phone 390×844<span>{tallyB("P")}</span></button>
        </div>
      </div>
      {pair.why_not && <p className="jerr" role="alert">These two runs are not compared: {pair.why_not}. Only runs from the same environment line up.</p>}

      <div className="strip" id="strip" ref={strip} role="group" aria-label={`Journey overview, ${count} steps. Arrow keys move between steps.`} onKeyDown={onKeyStrip}>
        {ref.steps.map((s) => {
          const x = pair.a?.steps[s.n - 1], y = pair.b?.steps[s.n - 1], a = statusOf(x), b = statusOf(y), on = s.n === step;
          return <button key={s.n} className="cell" aria-current={on ? "step" : undefined} tabIndex={on ? 0 : -1} onClick={() => setStep(s.n)}>
            <span className="vh">Step {pad(s.n)}, {s.name}. Before {STATUS[a].word}, after {STATUS[b].word}.</span>
            <span className="cn" aria-hidden="true">{pad(s.n)} {s.short}</span>
            <span className="th"><Shot run={pair.a} step={x} side="A" thumb eager /><Shot run={pair.b} step={y} side="B" thumb eager /></span>
            <span className="cr" aria-hidden="true"><span className={a}>A {STATUS[a].glyph}</span><span className={b}>B {STATUS[b].glyph}{b === "pass" ? "" : ` ${STATUS[b].word.replace(" pass", "")}`}</span></span>
          </button>;
        })}
        <i className="ph" ref={ph} aria-hidden="true" />
      </div>

      <div className="wsg">
        <div>
          <div className="tb">
            <button className="btn" aria-disabled={step === 1} onClick={() => step > 1 && setStep(step - 1)}>◀ Prev</button>
            <button className="btn" aria-disabled={step === count} onClick={() => step < count && setStep(step + 1)}>Next ▶</button>
            <h2 id="stepT">Step <code>{pad(step)}</code> of <code>{pad(count)}</code>: {ref.steps[step - 1]!.name}</h2>
            <span className="grow" />
            <div className="seg" role="group" aria-label="View">
              <button className="btn" aria-pressed={view === "compare"} onClick={() => { setViewPick("compare"); say("Compare view."); }}>Compare</button>
              <button className="btn" aria-pressed={view === "list"} onClick={() => { setViewPick("list"); say("Static frame list."); }}>Frame list</button>
            </div>
            {view === "compare" && <div className="seg" id="modes" role="group" aria-label="Comparison mode">
              {([["2up", "2-up"], ["swipe", "Swipe"], ["onion", "Onion skin"]] as const).map(([m, label]) =>
                <button key={m} className="btn" aria-pressed={mode === m} onClick={() => { setModePick(m); setZoom(null); say(`${label} mode.`); }}>{label}</button>)}
            </div>}
            <label className="chk"><input type="checkbox" checked={marks} onChange={(e) => { setMarks(e.target.checked); say(e.target.checked ? "Runner marks shown." : "Runner marks hidden."); }} /> Runner marks</label>
          </div>
          {view === "compare" && mode === "2up" && <div className="tb2" id="zoomCtl">
            <button className="btn" aria-disabled={!target} onClick={() => { if (target) { setZoom({ x: ((target.x + target.w / 2) / W) * 100, y: ((target.y + target.h / 2) / H) * 100 }); say("Both frames zoomed to the step's target."); } }}>Zoom both to target</button>
            <button className="btn" aria-disabled={!zoom} onClick={() => { if (zoom) { setZoom(null); say("Zoom reset."); } }}>Reset zoom</button>
            <span>{zoom ? "Both frames are magnified 2.5× around the same point." : target ? "Or click a spot on either frame to magnify both sides there." : "Click a spot on either frame to magnify both sides there. This step has no measured target."}</span>
          </div>}
          {view === "compare" && mode === "swipe" && <div className="tb2" id="swCtl">
            <button className="btn" aria-label="Move divider left, show more of B after" onClick={() => setPos(pos - 10)}>◀ Divider</button>
            <output>{pos}% before</output>
            <button className="btn" aria-label="Move divider right, show more of A before" onClick={() => setPos(pos + 10)}>Divider ▶</button>
            <button className="btn" onClick={() => setPos(50)}>Centre</button>
            <span>Drag the divider, or focus it and use the arrow keys.</span>
          </div>}
          {view === "compare" && mode === "onion" && <div className="tb2" id="onCtl">
            <label htmlFor="op"><Tag side="B" /> after, opacity over <Tag side="A" /> before</label>
            <input type="range" id="op" min={0} max={100} step={5} value={op} aria-valuetext={`B after at ${op}% opacity`} onChange={(e) => setOp(Number(e.target.value))} />
            <output>{op}%</output>
          </div>}

          {view === "compare" ? <div id="compare"><div className="stage" id="stage">
            <div className="frames">
              {mode === "2up" ? <>
                <Fig run={pair.a} step={sa} side="A" n={step} marks zoom={zoom} eager onPick={(x, y) => setZoom(zoom ? null : { x, y })} />
                <Fig run={pair.b} step={sb} side="B" n={step} marks zoom={zoom} eager onPick={(x, y) => setZoom(zoom ? null : { x, y })} />
              </> : <div className={`cmp ${mode}`} ref={cmpEl} style={frameStyle}
                  onPointerDown={mode === "swipe" ? (e) => { e.currentTarget.setPointerCapture(e.pointerId); drag(e); } : undefined}
                  onPointerMove={mode === "swipe" ? (e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e); } : undefined}
                  onPointerUp={mode === "swipe" ? () => handle.current?.focus() : undefined}>
                <div className="lb" data-id={pair.b && sb?.frame ? stepId(pair.b, step) : undefined}><Shot run={pair.b} step={sb} side="B" marks eager /></div>
                <div className="la" data-id={pair.a && sa?.frame ? stepId(pair.a, step) : undefined}><Shot run={pair.a} step={sa} side="A" marks eager /></div>
                <span className="cl clA"><Tag side="A" /> before</span><span className="cl clB"><Tag side="B" /> after</span>
                {mode === "swipe" && <div className="hd" ref={handle} role="slider" tabIndex={0} aria-orientation="horizontal" aria-label="Swipe divider. A before is left of it, B after is right." aria-valuemin={0} aria-valuemax={100} aria-valuenow={pos} aria-valuetext={`${pos}% before, ${100 - pos}% after`} onKeyDown={onKeySlider} />}
              </div>}
            </div>
            <Lanes run={pair.a} step={sa} side="A" n={step} /><Lanes run={pair.b} step={sb} side="B" n={step} />
          </div></div> : <div id="listwrap">
            <p className="lnote">{reduced && !small ? "Reduced motion is on, so the static frame list is shown first. " : ""}Static frame list: every step with both frames and its events, no slider.</p>
            <ol id="list">
              {folded > 0 && <li className="row fold"><button className="rh" aria-expanded={false} onClick={() => { setShowPassed(true); say(`Showing all ${count} steps.`); }}>
                <span className="mini"><Shot run={pair.a} step={pair.a?.steps[0]} side="A" thumb /><Shot run={pair.b} step={pair.b?.steps[0]} side="B" thumb /></span>
                <span className="rt"><span>{folded} steps passed</span><small>{pad(1)} to {pad(folded)} · A {STATUS.pass.glyph} pass · B {STATUS.pass.glyph} pass on each</small></span>
              </button></li>}
              {ref.steps.filter((s) => s.n > folded).map((s) => {
              const x = pair.a?.steps[s.n - 1], y = pair.b?.steps[s.n - 1], a = statusOf(x), b = statusOf(y), me = s.n === step, on = me && open;
              return <li key={s.n} className={`row${me ? " sel" : ""}`} data-step={s.n}>
                <h3><button className="rh" aria-expanded={on} aria-controls={`rb${s.n}`} onClick={() => (me ? setOpen(!open) : setStep(s.n))}>
                  <span className="mini"><Shot run={pair.a} step={x} side="A" thumb /><Shot run={pair.b} step={y} side="B" thumb /></span>
                  <span className="rt"><span>{pad(s.n)} {s.name}</span><small>A {STATUS[a].glyph} {STATUS[a].word} · <span className={b}>B {STATUS[b].glyph} {STATUS[b].word}</span></small></span>
                </button></h3>
                {on && <div className="rb" id={`rb${s.n}`}>
                  <div className="pair"><Fig run={pair.a} step={x} side="A" n={s.n} /><Fig run={pair.b} step={y} side="B" n={s.n} /></div>
                  <div className="evg"><Lanes run={pair.a} step={x} side="A" n={s.n} /><Lanes run={pair.b} step={y} side="B" n={s.n} /></div>
                </div>}
              </li>;
            })}</ol>
          </div>}
        </div>

        <aside className="rail" aria-label="Runner result, explanation and decision">
          <FactBox pair={pair} onCite={showCite} />
          {pair.b && <p className="runlink"><Link to={`/run?id=${pair.b.run_id}#step-${step}`}>Run detail: every attempt with its frame</Link> · <Link to="/triage">Triage</Link></p>}
          {!small && <AiBox pair={pair} job={job} mode={data.analysis_mode} live={data.live} onCite={showCite} reload={cmp.reload} />}
          <Decision data={data} pairs={pairs} vp={vp} step={step} reload={cmp.reload} />
        </aside>
      </div>
    </div>

    <div className="stepper">
      <button className="btn" aria-label="Previous step" aria-disabled={step === 1} onClick={() => { if (step > 1) { stepped.current = true; setStep(step - 1); } }}>◀</button>
      <output>{pad(step)} / {pad(count)}<br />B {STATUS[stB].glyph} {STATUS[stB].word}</output>
      <button className="btn" aria-label="Next step" aria-disabled={step === count} onClick={() => { if (step < count) { stepped.current = true; setStep(step + 1); } }}>▶</button>
      <button className="btn" ref={explainBtn} onClick={() => sheet.current?.showModal()}>Explanation</button>
    </div>
    <dialog id="sheet" ref={sheet} aria-labelledby="sheetH" onClose={() => { if (citing.current) citing.current = false; else explainBtn.current?.focus(); }} onClick={(e) => { if (e.target === sheet.current) sheet.current?.close(); }}>
      <div className="sh"><h2 id="sheetH">Runner result and explanation</h2><button className="btn" onClick={() => sheet.current?.close()}>Close</button></div>
      <div id="sheetBody">{small && <><FactBox pair={pair} onCite={showCite} /><AiBox pair={pair} job={job} mode={data.analysis_mode} live={data.live} onCite={showCite} reload={cmp.reload} /></>}</div>
    </dialog>
  </div>;
}
