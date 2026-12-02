// Pieces shared by the landing sample and the comparison workspace: frames, tags, statuses, event lanes and the
// runner fact box. Everything here renders imported runner data. Model text is never passed through this file.
import type { CSSProperties, ReactNode } from "react";
import { STATUS, pad, stepId, stepStatus, tally, type Bundle, type Pair, type Status, type Step } from "../shared/verdict";

export type Side = "A" | "B";
export const WORD: Record<Side, string> = { A: "before", B: "after" };
export const Tag = ({ side }: { side: Side }) => <span className={`tag t${side}`}>{side}</span>;
export const St = ({ status, short }: { status: Status; short?: boolean }) => <span className={`st ${status}`}>{STATUS[status].glyph} {short ? STATUS[status].word : STATUS[status].caps}</span>;
export const statusOf = (s: Step | undefined) => stepStatus(s?.attempts ?? []);
const pct = (v: number, of: number) => `${(v / of) * 100}%`;

export function altFor(run: Bundle, step: Step, side: Side): string {
  const cover = step.marks.find((m) => m.kind === "intercept");
  return `Frame ${stepId(run, step.n)}: ${step.name}, ${WORD[side]} build ${run.build.id}.` + (cover ? ` The runner measured ${cover.label.replace("on top: ", "")} on top of this step's target.` : "");
}

// A captured frame at its true ratio, never cropped, with the runner's measured boxes drawn over it. zoom magnifies around a point.
// eager: fetched at once and decoded before paint (the selected pair, the overview strip). Everything else is lazy.
// adopt: an <img> that index.html already painted for this frame. It is moved into place instead of being rendered
// again, so the first paint of the entry route stays the largest paint.
export function Shot({ run, step, side, marks = false, thumb = false, zoom = null, eager = false, adopt = null }: { run: Bundle | null; step: Step | undefined; side: Side; marks?: boolean; thumb?: boolean; zoom?: { x: number; y: number } | null; eager?: boolean; adopt?: HTMLImageElement | null }) {
  const w = run?.profile.width ?? 390, h = run?.profile.height ?? 844;
  const ratio: CSSProperties = { aspectRatio: `${w} / ${h}` };
  if (!run || !step?.frame) {
    return <div className={`shot none${thumb ? " thumb" : ""}`} style={ratio} role={thumb ? undefined : "img"} aria-hidden={thumb || undefined} aria-label={thumb ? undefined : `No frame captured for step ${pad(step?.n ?? 0)} on the ${WORD[side]} build: the step was not reached.`}>
      {!thumb && <span><b>No frame captured</b>Step {pad(step?.n ?? 0)} not reached on {side}</span>}
    </div>;
  }
  const inner: CSSProperties | undefined = zoom ? { transform: "scale(2.5)", transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined;
  return <div className={`shot${thumb ? " thumb" : ""}${zoom ? " zoomed" : ""}`} style={ratio}>
    <div className="zin" style={inner} ref={adopt ? (el) => { if (el && adopt.parentElement !== el) el.insertBefore(adopt, el.firstChild); } : undefined}>
      {!adopt && <img src={step.frame.url ?? `/evidence/${run.run_id}/${step.frame.id}.webp`} alt={thumb ? "" : altFor(run, step, side)} width={w} height={h} loading={eager ? "eager" : "lazy"} decoding={eager ? "sync" : "async"} fetchPriority={eager && !thumb ? "high" : undefined} draggable={false} />}
      {marks && step.marks.map((m) => <i key={m.kind} className={`mk ${m.kind}`} style={{ left: pct(m.x, w), top: pct(m.y, h), width: pct(m.w, w), height: pct(m.h, h) }}><b>{m.label}</b></i>)}
    </div>
  </div>;
}

export function Fig({ run, step, side, n, marks = true, zoom, onPick, eager, adopt }: { run: Bundle | null; step: Step | undefined; side: Side; n: number; marks?: boolean; zoom?: { x: number; y: number } | null; onPick?: (x: number, y: number) => void; eager?: boolean; adopt?: HTMLImageElement | null }) {
  const id = run ? stepId(run, n) : `no run, step ${pad(n)}`;
  return <figure className={`fr side-${side}`} data-id={run && step?.frame ? id : undefined}>
    <figcaption><span><Tag side={side} /> {WORD[side]}</span><span>{id}</span>{run && <span className="sha">{run.build.commit_sha}</span>}</figcaption>
    <div className={onPick && step?.frame ? "pick" : undefined} onClick={onPick && step?.frame ? (e) => { const r = e.currentTarget.getBoundingClientRect(); onPick(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100); } : undefined}>
      <Shot run={run} step={step} side={side} marks={marks} zoom={zoom} eager={eager} adopt={adopt} />
    </div>
  </figure>;
}

const Ms = ({ ms }: { ms: number | null }) => <span className="ms">{ms == null ? "n/a" : `${ms} ms`}</span>;

// Four lanes (action, assertion, console, network) for one side of one step. Lane order and row classes line A up with B.
export function Lanes({ run, step, side, n }: { run: Bundle | null; step: Step | undefined; side: Side; n: number }) {
  const id = run ? stepId(run, n) : "";
  const st = statusOf(step);
  const lane = (row: number, label: string, own: string | null, body: ReactNode) =>
    <div className={`ev side-${side} r${row}`} data-id={own ?? undefined} key={row}>
      <div className="evh"><span><Tag side={side} /> {label}</span>{own && <code>{own}</code>}</div>{body}
    </div>;
  if (!run || !step) return <>{lane(1, "Action", null, <span className="none">no run imported for this profile</span>)}</>;
  return <>
    {lane(1, "Action", `${id}.act`, st === "skip" ? <span className="none">not run</span> : <><code>{step.action.text}</code> <Ms ms={step.action.ms} /></>)}
    {lane(2, "Assertion, set by runner", `${id}.asr`, <>
      <St status={st} /> <code>{st === "fail" ? step.attempts[step.attempts.length - 1]!.error : st === "skip" ? "Not reached: an earlier step failed and the journey stopped." : step.assertion.text}</code>
      {st === "fail" && <span className="ln ms">expected: {step.assertion.text}</span>}
      {step.attempts.length > 1 && <ol className="att">{step.attempts.map((a) => <li key={a.n}>attempt {a.n} of {step.attempts.length}: {a.result.toUpperCase()}{!a.error ? "" : st === "fail" && a.error === step.attempts[step.attempts.length - 1]!.error ? ", same error" : `, ${a.error}`}, {a.ms} ms (kept)</li>)}</ol>}
    </>)}
    {lane(3, "Console", null, step.console.length ? step.console.map((c, i) => <span className={`ln lv-${c.level}`} data-id={`${id}.con${i + 1}`} key={i}><span className="ms">con{i + 1}{step.attempts.length > 1 ? ` a${c.attempt ?? "?"}` : ""}</span> [{c.level}] {c.text}</span>) : <span className="none">no console output</span>)}
    {lane(4, "Network", null, step.network.length ? step.network.map((q, i) => <span className="ln" data-id={`${id}.net${i + 1}`} key={i}><span className="ms">net{i + 1}{step.attempts.length > 1 ? ` a${q.attempt ?? "?"}` : ""}</span> {q.method} {q.path} <b>{q.status ?? "no response"}</b> <Ms ms={q.ms} /></span>) : <span className="none">no requests</span>)}
  </>;
}

export const Cite = ({ id, onCite }: { id: string; onCite?: (id: string) => void }) =>
  onCite ? <button type="button" className="cite" onClick={() => onCite(id)} aria-label={`Show evidence ${id}`}>{id}</button> : <code>{id}</code>;

// Runner result: solid border, mono type. The only inputs are the two imported runs of this profile.
export function FactBox({ pair, onCite, h: H = "h3" }: { pair: Pair; onCite?: (id: string) => void; h?: "h2" | "h3" }) {
  const { a, b } = pair;
  const odd = b?.steps.find((s) => statusOf(s) === "fail") ?? b?.steps.find((s) => statusOf(s) === "flaky");
  const st = odd ? statusOf(odd) : "pass";
  return <section className="fact" aria-label="Runner result">
    <H>Runner result: fact, signed import</H>
    <dl>
      <dt><Tag side="A" /> before</dt><dd>{a ? tally(a).text : "no run imported"}</dd>
      <dt><Tag side="B" /> after</dt><dd>{b ? tally(b).text : "no run imported"}</dd>
    </dl>
    {pair.why_not && <p>Not compared: {pair.why_not}.</p>}
    {b && odd && <>
      <p><St status={st} /> <Cite id={`${stepId(b, odd.n)}.asr`} onCite={onCite} /></p>
      <p>{st === "fail" ? odd.attempts[odd.attempts.length - 1]!.error : odd.attempts.find((x) => x.result === "fail")?.error}</p>
      <p>{st === "fail" ? `${odd.attempts.length} of ${odd.attempts.length} attempts failed.` : `Attempt ${odd.attempts.length} of ${odd.attempts.length} passed after ${odd.attempts.length - 1} failed.`} Every attempt is kept.</p>
    </>}
    {b && !odd && <p><St status="pass" /> All {b.steps.length} assertions passed on the first attempt.</p>}
    {b && <p className="sig">Import signature verified. Run {b.run_id}, {b.profile.id}, {b.profile.browser} {b.profile.browser_version.split(".")[0]}.</p>}
  </section>;
}

export const profileLabel = (b: Bundle) => `${b.profile.id}: ${b.profile.browser[0]!.toUpperCase()}${b.profile.browser.slice(1)}, ${b.profile.width}×${b.profile.height}, DPR ${b.profile.dpr}, ${b.profile.touch ? "touch" : "mouse"}`;
