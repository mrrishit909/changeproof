// Landing: the real sample comparison is the first thing on the page. It is drawn from the committed evidence set
// (fixtures/evidence.json, real runner output), not from a live workspace, so it needs no session.
import { useState } from "react";
import evidence from "../fixtures/evidence.json";
import { STATUS, pad, pairProfiles, tally, type Bundle } from "../shared/verdict";
import { FactBox, Fig, Shot, St, Tag, profileLabel, statusOf } from "./frames";
import { Link, SAMPLE, navigate, useApp } from "./main";

const RUNS = (evidence.runs as { body: string }[]).map((r) => JSON.parse(r.body) as Bundle);
const of = (build: string) => RUNS.filter((r) => r.build.id === build);
const PAIR = pairProfiles(of("2291"), of("2304")).find((p) => p.profile_id === "phone-390")!;
const A = PAIR.a!, B = PAIR.b!;
const attempts = RUNS.flatMap((r) => r.steps.filter((s) => s.attempts.length > 1).map((s) => `${s.attempts.length} on ${r.build.id}-${r.profile.id.startsWith("phone") ? "P" : "D"}-${pad(s.n)}`));
const frames = of("2291").concat(of("2304")).reduce((n, r) => n + r.steps.filter((s) => s.frame).length, 0);

// The step 07 pair as index.html painted it, captured before React clears the root. Absent when the app was entered on another route.
const PAINTED = [...document.querySelectorAll<HTMLImageElement>("#root .zp img")];
const painted = (id: string) => PAINTED.find((i) => i.getAttribute("src")?.endsWith(`/${id}.webp`)) ?? null;

export function Landing() {
  const { session, start } = useApp();
  const [busy, setBusy] = useState(false);
  // Opening the comparison is the explicit act that starts a disposable sample workspace.
  const open = async (step: number) => {
    if (busy) return;
    setBusy(true);
    // A pilot workspace holds its own builds, not the sample's: it goes to its release list.
    if (session?.workspace.kind === "pilot") navigate("/releases");
    else if (session || (await start())) navigate(SAMPLE.replace("step=7", `step=${step}`));
    setBusy(false);
  };
  return <>
    <div className="wrap hero">
      <div className="hl">
        <p className="eyebrow">Sample run on an owned fixture app</p>
        <h1 className="big" tabIndex={-1}>The Pay button passed on build <code>{A.build.id}</code>. On build <code>{B.build.id}</code> a phone can't press it.</h1>
      </div>
      <div className="hr">
        <p className="lede">ChangeProof replays your reviewed Playwright journeys on both builds and lines the frames up step by step. Whoever signs off the release sees what changed, what the runner measured, and what is only an explanation.</p>
        <button className="go" disabled={busy} onClick={() => void open(7)}>{busy ? "Opening the sample" : "Open this comparison"} <span aria-hidden="true">▶</span></button>
        <ul className="key" aria-label="How to read the sample">
          <li><Tag side="A" /> Before: the last build you signed off</li>
          <li><Tag side="B" /> After: the build waiting for a decision</li>
          <li><St status="fail" /> Set by the runner only, never by the AI</li>
        </ul>
        <p className="note signed">Results arrive from your own runner as an HMAC-signed import. This sample is {RUNS.length} real runs of the runner in this repository against a fictional fixture shop; unsigned or altered results are refused.</p>
      </div>
      <div className="sm" id="sample">
        <p className="meta">
          <span className="ml"><Tag side="A" /> before <b>{A.build.commit_sha}</b> build <b>#{A.build.id}</b> &nbsp; <Tag side="B" /> after <b>{B.build.commit_sha}</b> build <b>#{B.build.id}</b></span>
          <span className="ml">{profileLabel(B)}</span>
        </p>
        <div className="lstrip">
          {B.steps.map((s) => {
            const b = statusOf(s);
            return <a key={s.n} className={`lc${s.n === 7 ? " hot" : ""}`} href={SAMPLE.replace("step=7", `step=${s.n}`)} onClick={(e) => { e.preventDefault(); void open(s.n); }}>
              <span className="vh">Open step {pad(s.n)}, {s.name}. Before {STATUS[statusOf(A.steps[s.n - 1])].word}, after {STATUS[b].word}.</span>
              <span aria-hidden="true">{pad(s.n)} <span className="sn">{s.short}</span></span>
              <span className="lth"><Shot run={A} step={A.steps[s.n - 1]} side="A" thumb /><Shot run={B} step={s} side="B" thumb /></span>
              <span aria-hidden="true" className={b === "pass" ? "" : "f"}>B {STATUS[b].glyph} {STATUS[b].word}</span>
            </a>;
          })}
        </div>
        <div className="zoom">
          <div className="zp"><Fig run={A} step={A.steps[6]} side="A" n={7} eager adopt={painted("2291-P-07")} /><Fig run={B} step={B.steps[6]} side="B" n={7} eager adopt={painted("2304-P-07")} /></div>
          <div className="zc">
            <FactBox pair={PAIR} h="h2" />
            <p className="note">Under the runner result sits a separate AI explanation. It cites frame and event IDs such as <code>2304-P-07</code> and <code>2304-P-01.con2</code>, lists what it could not establish, and is rejected by code if it cites an ID that does not exist.</p>
          </div>
        </div>
      </div>
    </div>
    <div className="wrap">
      <section className="band" aria-labelledby="howH">
        <h2 className="vh" id="howH">How a sign-off works</h2>
        <ol className="how">
          <li><b>01 RUNNER</b><h3>The runner decides pass or fail</h3><p>Fixed, reviewed journeys run against your fixture app or an owned preview. Results arrive as a signed import. Reruns are kept as attempts, not overwritten.</p></li>
          <li><b>02 EXPLANATION</b><h3>The AI explains, and cites</h3><p>Each claim points to frame or event IDs you can open. It states what it could not establish, and it may answer "insufficient evidence".</p></li>
          <li><b>03 DECISION</b><h3>A named person signs off</h3><p>The decision is stored with the reviewer's name. The author of a commit cannot sign off their own release unless an owner changes that setting.</p></li>
        </ol>
      </section>
      <section className="band two">
        <div>
          <h2>What this sample run stores</h2>
          <dl className="manifest">
            <dt>journey</dt><dd>{B.journey.id} ({B.steps.length} steps, version {B.journey.version}, reviewed {B.journey.reviewed_on})</dd>
            <dt>commit A / build</dt><dd>{A.build.commit_sha} / #{A.build.id}</dd>
            <dt>commit B / build</dt><dd>{B.build.commit_sha} / #{B.build.id}</dd>
            <dt>device profiles</dt><dd>{[...new Set(RUNS.map(profileLabel))].join("; ")}</dd>
            <dt>fixture</dt><dd>Fernhill Supply fixture app {B.fixture_version}, seeded, clock frozen</dd>
            <dt>assertions</dt><dd>{B.steps.length} per run, results set by the runner</dd>
            <dt>frames</dt><dd>{frames} of {4 * B.steps.length} for these two builds ({B.build.id}-P-08 not captured: step not reached)</dd>
            <dt>attempts</dt><dd>all kept: {attempts.join(", ")}</dd>
            <dt>trace refs</dt><dd>redacted: no cookies, session tokens, auth headers or card fields</dd>
            <dt>fixed build</dt><dd>#2305 was also run; the sample lets you import it and compare again</dd>
          </dl>
        </div>
        <div className="price">
          <h2>Priced per team, not per screenshot</h2>
          <p className="n">$79 <small>per month, team</small></p>
          <p className="n">$199 <small>per month, agency, with client-branded reports</small></p>
          <p className="note">Planned pricing, not yet tested with buyers. Your own runner produces the frames, so the price does not grow with snapshot count.</p>
          <p className="note"><a href="/walkthrough">Two-minute walkthrough, no sign-in</a> · <Link to="/pricing">Pricing detail and pilot interest</Link> · <Link to="/activity">How the runner and the signed import work</Link></p>
        </div>
      </section>
      <footer className="note">Fernhill Supply is a fictional fixture shop built for this sample. Its builds, commits and people are synthetic. The frames, timings and results are real output of the runner in this repository ({tally(B).text} on the phone profile of build {B.build.id}). No explanation shown in the sample is a live analysis.</footer>
    </div>
  </>;
}
