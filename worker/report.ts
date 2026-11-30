// The shareable release report: an immutable sanitized snapshot, one HTML renderer used for both the token link
// and the static export folder, and a small store-only ZIP writer for that folder.
import { STATUS, pad, runVerdict, stepId, stepStatus, tally, type Mark, type Pair, type Status } from "../shared/verdict.ts";
import type { Explanation } from "./explain";

export type ReportStep = { n: number; name: string; assertion: string; a: Status | null; b: Status | null; b_error: string | null; b_attempts: { n: number; result: string; ms: number }[] };
export type ReportFrame = { run_id: string; frame_id: string } | null;
export type Report = {
  schema: "changeproof.report/1";
  generated_at: string;
  workspace_name: string;
  journey: { name: string; version: number; reviewed_on: string } | null;
  fixture_version: string | null;
  before: { build_id: string; commit_sha: string; committed_on: string };
  after: { build_id: string; commit_sha: string; committed_on: string; message: string };
  decision: { state: "approved" | "held"; by_name: string; at: string; reason: string | null } | null;
  runner_verdict: "pass" | "flaky" | "fail" | "incomplete";
  profiles: { id: string; viewport: string; comparable: boolean; why_not: string | null; tally_a: string | null; tally_b: string | null; steps: ReportStep[];
    key_frames: { n: number; name: string; a: ReportFrame; b: ReportFrame; marks_b: Mark[]; width: number; height: number }[] }[];
  explanations: { profile_id: string; recorded: boolean; model: string; prompt_version: string; data: Explanation }[];
  omitted: string;
};

type Rel = { build_id: string; commit_sha: string; committed_on: string; message: string; decision: "approved" | "held" | null; decided_name: string | null; decided_at: string | null; decision_reason: string | null };

// Sanitized by construction: only the fields named here leave the workspace. No console or network detail, no member
// emails, no commit author, no target address, no signature.
export function buildReport(workspaceName: string, before: Rel, after: Rel, pairs: Pair[], explanations: Report["explanations"], at: string): Report {
  const any = pairs.find((p) => p.b)?.b ?? null;
  const usable = pairs.filter((p) => p.a && p.b && !p.why_not);
  const verdicts = usable.map((p) => runVerdict(p.b!));
  return {
    schema: "changeproof.report/1", generated_at: at, workspace_name: workspaceName,
    journey: any ? { name: any.journey.name, version: any.journey.version, reviewed_on: any.journey.reviewed_on } : null,
    fixture_version: any?.fixture_version ?? null,
    before: { build_id: before.build_id, commit_sha: before.commit_sha, committed_on: before.committed_on },
    after: { build_id: after.build_id, commit_sha: after.commit_sha, committed_on: after.committed_on, message: after.message },
    decision: after.decision ? { state: after.decision, by_name: after.decided_name ?? "unknown", at: after.decided_at ?? at, reason: after.decision_reason } : null,
    runner_verdict: !usable.length || usable.length < pairs.length ? "incomplete" : verdicts.includes("fail") ? "fail" : verdicts.includes("flaky") ? "flaky" : "pass",
    profiles: pairs.map((p) => {
      const ref = p.b ?? p.a!;
      const steps: ReportStep[] = ref.steps.map((s) => {
        const sa = p.a?.steps[s.n - 1], sb = p.b?.steps[s.n - 1];
        return { n: s.n, name: s.name, assertion: s.assertion.text, a: sa ? stepStatus(sa.attempts) : null, b: sb ? stepStatus(sb.attempts) : null,
          b_error: sb && stepStatus(sb.attempts) === "fail" ? sb.attempts[sb.attempts.length - 1]!.error : null,
          b_attempts: sb && sb.attempts.length > 1 ? sb.attempts.map((x) => ({ n: x.n, result: x.result, ms: x.ms })) : [] };
      });
      // Key frames: every step that did not simply pass on the after build, or the final step when all passed.
      const odd = steps.filter((s) => s.b === "fail" || s.b === "flaky").map((s) => s.n);
      const keys = p.why_not ? [] : odd.length ? odd : [ref.steps.length];
      const fr = (run: typeof p.a, n: number): ReportFrame => (run?.steps[n - 1]?.frame ? { run_id: run.run_id, frame_id: stepId(run, n) } : null);
      return { id: p.profile_id, viewport: `${ref.profile.width}x${ref.profile.height}`, comparable: !p.why_not, why_not: p.why_not, tally_a: p.a ? tally(p.a).text : null, tally_b: p.b ? tally(p.b).text : null, steps,
        key_frames: keys.map((n) => ({ n, name: ref.steps[n - 1]!.name, a: fr(p.a, n), b: fr(p.b, n), marks_b: p.b?.steps[n - 1]?.marks ?? [], width: ref.profile.width, height: ref.profile.height })) };
    }),
    explanations,
    omitted: "Left out of this report on purpose: console and network detail, internal addresses, member email addresses, commit author details and import signatures.",
  };
}

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const st = (s: Status | null) => (s ? `<span class="st ${s}">${STATUS[s].glyph} ${STATUS[s].caps}</span>` : `<span class="st skip">no run</span>`);
const VERDICT: Record<Report["runner_verdict"], string> = {
  pass: "Every assertion passed on the after build.", flaky: "Every assertion passed on the after build, at least one only after a retry.",
  fail: "At least one assertion failed on the after build.", incomplete: "The two builds could not be fully compared: a run is missing or the environments differ." };

// One renderer for the token link and the export folder. Every value is escaped; model text is text.
export function reportHtml(r: Report, frameHref: (f: NonNullable<ReportFrame>) => string, fontBase: string | null): string {
  const fonts = fontBase === null ? "" : [400, 600].map((w) => `@font-face{font-family:Barlow;font-weight:${w};font-display:swap;src:url(${fontBase}/barlow-latin-${w}-normal.woff2) format("woff2")}`).join("") +
    `@font-face{font-family:"IBM Plex Mono";font-weight:400;font-display:swap;src:url(${fontBase}/ibm-plex-mono-latin-400-normal.woff2) format("woff2")}`;
  const d = r.decision;
  const fig = (f: ReportFrame, side: "A" | "B", build: string, marks: Mark[], w: number, h: number) => `<figure class="fr s${side}"><figcaption><b class="tag t${side}">${side}</b> ${side === "A" ? "before" : "after"} build ${esc(build)} <code>${esc(f?.frame_id ?? "no frame")}</code></figcaption>${
    f ? `<div class="shot"><img src="${esc(frameHref(f))}" alt="Frame ${esc(f.frame_id)}, ${side === "A" ? "before" : "after"} build" width="${w}" height="${h}" loading="lazy">${marks.map((m) =>
      `<i class="mk ${m.kind}" style="left:${(m.x / w) * 100}%;top:${(m.y / h) * 100}%;width:${(m.w / w) * 100}%;height:${(m.h / h) * 100}%"></i>`).join("")}</div>` : `<p class="none">No frame captured: the step was not reached.</p>`}</figure>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Release report: build ${esc(r.after.build_id)} compared with ${esc(r.before.build_id)} · ChangeProof</title>
<style>${fonts}
*{box-sizing:border-box}body{margin:0;background:#16181B;color:#ECEEF0;font:400 16px/24px Barlow,"Avenir Next","Segoe UI",system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 56px}code,.mono,.st,table{font-family:"IBM Plex Mono",ui-monospace,Menlo,monospace;font-size:13px}
h1{font:600 32px/36px inherit;font-family:inherit;margin:8px 0 16px}h2{font:600 20px/28px inherit;font-family:inherit;margin:36px 0 8px}h3{font:600 16px/24px inherit;font-family:inherit;margin:20px 0 4px}
p{margin:0 0 8px}.eyebrow{font:400 12px/16px "IBM Plex Mono",monospace;letter-spacing:.04em;text-transform:uppercase;color:#A3A9B1}.dim{color:#A3A9B1}
.dec{border:1px solid #ECEEF0;padding:12px 16px;margin:16px 0}.dec strong{font-size:20px}
.tag{display:inline-grid;place-items:center;width:18px;height:18px;font:500 12px/1 "IBM Plex Mono",monospace;color:#16181B;background:#6FA8E8}.tB{background:#F0934A;border-radius:50%}
.st{display:inline-block;padding:1px 6px;border:1px solid currentColor;white-space:nowrap}.st.fail{color:#FF8A7A;border-width:2px}.st.skip{color:#A3A9B1;border-style:dashed}.st.flaky{border-style:dotted}
table{width:100%;border-collapse:collapse;margin:8px 0}th,td{text-align:left;padding:6px 8px 6px 0;border-top:1px solid #3A3F46;vertical-align:top}th{color:#A3A9B1;font-weight:400}td.nm{font-family:Barlow,system-ui,sans-serif;font-size:15px}
.err{color:#A3A9B1;overflow-wrap:anywhere}.pair{display:flex;gap:12px;margin:8px 0 4px}.fr{flex:1;min-width:0;margin:0}.fr figcaption{padding:6px 0;font-size:13px;border-top:3px solid #6FA8E8}.sB figcaption{border-top:3px dashed #F0934A}
.shot{position:relative}.shot img{display:block;width:100%;height:auto}.mk{position:absolute;border:2px dashed #111;pointer-events:none}.mk.intercept{border:3px solid #B3261E}.none{border:1px dashed #A3A9B1;padding:24px 12px;color:#A3A9B1}
.phone .pair{max-width:520px}.ai{border:1px dashed #A3A9B1;background:#262A2F;padding:4px 16px 12px;margin-top:8px}.ai li{margin-bottom:4px}
footer{margin-top:40px;padding-top:12px;border-top:1px solid #3A3F46;font-size:13px;line-height:20px;color:#A3A9B1}
@media print{body{background:#fff;color:#111}.dim,.eyebrow,th,.err,footer,.none{color:#444}.ai{background:#f3f3f3}.tag{color:#fff;background:#235a9a}.tB{background:#a04a00}.st.fail{color:#a11}h2{break-after:avoid}figure,tr{break-inside:avoid}}
</style></head><body><main>
<p class="eyebrow">ChangeProof release report · sanitized copy · ${esc(r.workspace_name)}</p>
<h1>Build ${esc(r.after.build_id)} compared with build ${esc(r.before.build_id)}</h1>
<p><b class="tag tA">A</b> before <code>${esc(r.before.commit_sha)}</code> build #${esc(r.before.build_id)}, ${esc(r.before.committed_on)}<br><b class="tag tB">B</b> after <code>${esc(r.after.commit_sha)}</code> build #${esc(r.after.build_id)}, ${esc(r.after.committed_on)}, "${esc(r.after.message)}"</p>
<div class="dec"><p class="eyebrow">Release decision, made by a person</p>${d ? `<p><strong>${d.state === "approved" ? "Approved" : "Held"}</strong> by ${esc(d.by_name)} on ${esc(d.at.slice(0, 10))}.</p>${d.reason ? `<p>Reason given: ${esc(d.reason)}</p>` : ""}` : `<p><strong>No decision recorded</strong> for build ${esc(r.after.build_id)} when this report was made.</p>`}</div>
<h2>What the runner measured</h2>
<p>${esc(VERDICT[r.runner_verdict])} Pass and fail are set only by the runner's signed results.</p>
${r.journey ? `<p class="dim">Journey: ${esc(r.journey.name)}, version ${esc(r.journey.version)}, reviewed ${esc(r.journey.reviewed_on)}. Fixture ${esc(r.fixture_version)}.</p>` : ""}
${r.profiles.map((p) => `<section class="${p.id.startsWith("phone") ? "phone" : "desktop"}"><h3>${esc(p.id)} (${esc(p.viewport)})</h3>
${p.comparable ? `<p class="mono">A ${esc(p.tally_a)} · B ${esc(p.tally_b)}</p>` : `<p>Not compared: ${esc(p.why_not)}.</p>`}
<table><thead><tr><th>Step</th><th>Before</th><th>After</th></tr></thead><tbody>${p.steps.map((s) => `<tr><td class="nm">${pad(s.n)} ${esc(s.name)}${s.b_error ? `<div class="err mono">${esc(s.b_error)}</div>` : ""}${
    s.b_attempts.length ? `<div class="err mono">${s.b_attempts.map((a) => `attempt ${a.n}: ${esc(a.result)}, ${a.ms} ms`).join(" · ")} (all kept)</div>` : ""}</td><td>${st(s.a)}</td><td>${st(s.b)}</td></tr>`).join("")}</tbody></table>
${p.key_frames.map((k) => `<p class="dim">Step ${pad(k.n)}, ${esc(k.name)}</p><div class="pair">${fig(k.a, "A", r.before.build_id, [], k.width, k.height)}${fig(k.b, "B", r.after.build_id, k.marks_b, k.width, k.height)}</div>`).join("")}
${p.key_frames.some((k) => k.marks_b.length) ? `<p class="dim">Dashed box: the element the step acts on. Solid red box: the element the runner found on top of it.</p>` : ""}</section>`).join("")}
${r.explanations.length ? `<h2>AI explanation</h2><p class="dim">An interpretation, not a test result. It cannot change what the runner recorded.</p>${r.explanations.map((e) => `<div class="ai"><h3>${esc(e.profile_id)}${e.recorded ? " · Recorded example, not a live analysis" : ""}</h3>
${e.data.outcome === "insufficient_evidence" ? "<p><strong>Insufficient evidence</strong> to name a cause.</p>" : ""}<p><b>Observed failure.</b> ${esc(e.data.observed_failure.text)} <span class="dim mono">${e.data.observed_failure.evidence_ids.map(esc).join(" ")}</span></p>
${e.data.possible_explanation ? `<p><b>Possible explanation.</b> ${esc(e.data.possible_explanation.text)} <span class="dim mono">${e.data.possible_explanation.evidence_ids.map(esc).join(" ")}</span></p>` : ""}
<p><b>Confidence limits.</b></p><ul>${e.data.confidence_limits.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><p><b>Suggested next check.</b> ${esc(e.data.suggested_next_check)}</p></div>`).join("")}` : ""}
<footer><p>${esc(r.omitted)}</p><p>Generated ${esc(r.generated_at)}. This sample uses an owned fixture app, Fernhill Supply, which is fictional, as are the people and builds named here.</p></footer>
</main></body></html>`;
}

/* ---------- store-only ZIP (no compression: the frames are already WebP) ---------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// ponytail: CRC runs in the request (about 0.5 MB for a typical report). Past a few MB, build the folder in the browser instead.
export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  const head = (sig: number, fields: number[], sizes: number[]) => { const b = new Uint8Array(4 + sizes.reduce((a, c) => a + c, 0)), v = new DataView(b.buffer); v.setUint32(0, sig, true); let o = 4; fields.forEach((f, i) => { sizes[i] === 2 ? v.setUint16(o, f, true) : v.setUint32(o, f, true); o += sizes[i]!; }); return b; };
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
    const local = head(0x04034b50, [20, 0x0800, 0, 0, 0x21, crc, n, n, name.length, 0], [2, 2, 2, 2, 2, 4, 4, 4, 2, 2]);
    central.push(head(0x02014b50, [20, 20, 0x0800, 0, 0, 0x21, crc, n, n, name.length, 0, 0, 0, 0, 0, offset], [2, 2, 2, 2, 2, 2, 4, 4, 4, 2, 2, 2, 2, 2, 4, 4]), name);
    parts.push(local, name, f.data);
    offset += local.length + name.length + n;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const all = [...parts, ...central, head(0x06054b50, [0, 0, files.length, files.length, cdSize, offset, 0], [2, 2, 2, 2, 4, 4, 2])];
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}
