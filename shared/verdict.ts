// The one place that turns runner records into a status, a tally, a pairing and a sign-off gate.
// Used by the runner, the Worker and the frontend. Pure: no I/O, no model text, no dependencies.

export type Frame = { id: string; sha256: string; bytes: number; data?: string; url?: string };
// frame: what the screen showed when this attempt ended. Kept for every attempt of a step that needed more than one.
export type Attempt = { n: number; result: "pass" | "fail"; error: string | null; ms: number; at: string; frame?: Frame | null };
export type Mark = { kind: "target" | "intercept"; label: string; x: number; y: number; w: number; h: number };
export type Step = {
  n: number; name: string; short: string;
  action: { text: string; ms: number | null };
  assertion: { text: string };
  attempts: Attempt[];
  // Each console line and request names the attempt it happened in, so the attempts of a retried step can be compared.
  // The runner always records it. null means "not recorded": a bundle from before attempts were stamped, never a guess.
  console: { attempt: number | null; level: string; text: string }[];
  network: { attempt: number | null; method: string; path: string; status: number | null; ms: number | null }[];
  frame: Frame | null;
  marks: Mark[];
};
export type Profile = { id: string; browser: string; browser_version: string; width: number; height: number; dpr: number; touch: boolean };
export type Bundle = {
  schema: "changeproof.bundle/1";
  run_id: string;
  journey: { id: string; name: string; version: number; sha256: string; reviewed_by: string; reviewed_on: string };
  target: { key: string; origin: string };
  build: { id: string; commit_sha: string; author_name: string; author_email: string; committed_on: string; message: string; change_summary: string };
  fixture_version: string;
  profile: Profile;
  runner: { version: string; max_attempts: number; action_timeout_ms: number; assert_timeout_ms: number; blocked_requests: number };
  started_at: string; finished_at: string;
  steps: Step[];
};

export type Status = "pass" | "flaky" | "fail" | "skip";
export const STATUS: Record<Status, { glyph: string; word: string; caps: string }> = {
  pass: { glyph: "✓", word: "pass", caps: "PASS" },
  flaky: { glyph: "↻", word: "flaky pass", caps: "FLAKY PASS" },
  fail: { glyph: "✕", word: "fail", caps: "FAIL" },
  skip: { glyph: "○", word: "not reached", caps: "NOT REACHED" },
};

// A status is derived from the attempts every time it is needed. Nothing stores one, so nothing can overwrite one.
export function stepStatus(attempts: readonly Pick<Attempt, "result">[]): Status {
  if (!attempts.length) return "skip";
  if (attempts[attempts.length - 1]!.result !== "pass") return "fail";
  return attempts.some((a) => a.result === "fail") ? "flaky" : "pass";
}

export const pad = (n: number) => String(n).padStart(2, "0");
export const vpLetter = (profileId: string) => (profileId.startsWith("phone") ? "P" : "D");
export const attemptFrameId = (b: { build: { id: string }; profile: { id: string } }, n: number, attempt: number) => `${stepId(b, n)}.a${attempt}`;
export const stepId = (b: { build: { id: string }; profile: { id: string } }, n: number) => `${b.build.id}-${vpLetter(b.profile.id)}-${pad(n)}`;

// Every ID a person or the model may cite for this run: frames that were captured, and each recorded event.
export function evidenceIds(b: Bundle): Set<string> {
  const ids = new Set<string>();
  for (const s of b.steps) {
    const id = stepId(b, s.n);
    if (s.frame) ids.add(id);
    for (const a of s.attempts) if (a.frame) ids.add(a.frame.id);
    ids.add(`${id}.act`).add(`${id}.asr`);
    s.console.forEach((_, i) => ids.add(`${id}.con${i + 1}`));
    s.network.forEach((_, i) => ids.add(`${id}.net${i + 1}`));
  }
  return ids;
}

export function tally(b: Bundle) {
  const c = { pass: 0, flaky: 0, fail: 0, skip: 0 };
  for (const s of b.steps) c[stepStatus(s.attempts)]++;
  const text = `${c.pass + c.flaky}/${b.steps.length} pass` + (c.flaky ? `, ${c.flaky} flaky` : "") + (c.fail ? `, ${c.fail} fail` : "") + (c.skip ? `, ${c.skip} not reached` : "");
  return { ...c, text };
}
export type Verdict = "pass" | "flaky" | "fail";
export function runVerdict(b: Bundle): Verdict {
  const t = tally(b);
  return t.fail || t.skip ? "fail" : t.flaky ? "flaky" : "pass";
}

// Two runs are compared only when they came from the same environment and the same reviewed journey.
export function notComparable(a: Bundle, b: Bundle): string | null {
  const p = (x: Bundle) => `${x.profile.id}|${x.profile.browser}|${x.profile.width}x${x.profile.height}|${x.profile.dpr}|${x.profile.touch}`;
  if (p(a) !== p(b)) return "different device profile";
  if (a.fixture_version !== b.fixture_version) return `different fixture version (${a.fixture_version} and ${b.fixture_version})`;
  if (a.journey.id !== b.journey.id || a.journey.version !== b.journey.version || a.journey.sha256 !== b.journey.sha256) return "different journey or journey version";
  return null;
}

export type Pair = { profile_id: string; a: Bundle | null; b: Bundle | null; why_not: string | null };
const latest = (runs: Bundle[]) => runs.reduce<Bundle | null>((m, r) => (!m || r.started_at > m.started_at ? r : m), null);

// One pair per device profile: the latest imported run of each build.
export function pairProfiles(before: Bundle[], after: Bundle[]): Pair[] {
  const ids = [...new Set([...before, ...after].map((r) => r.profile.id))].sort();
  return ids.map((id) => {
    const a = latest(before.filter((r) => r.profile.id === id)), b = latest(after.filter((r) => r.profile.id === id));
    const why_not = !a ? "no run of the before build on this profile" : !b ? "no run of the after build on this profile" : notComparable(a, b);
    return { profile_id: id, a, b, why_not };
  });
}

export type Gate = { ok: boolean; reasons: string[]; cautions: string[] };

// Whether a person may record "approved" for the after build. Inputs are imported runner data and who is asking; never model text.
export function gate(pairs: Pair[], who: { role: string; email: string | null; name: string }, release: { author_email: string; author_name: string; id: string }, allowSelfApproval: boolean): Gate {
  const reasons: string[] = [], cautions: string[] = [];
  if (who.role === "reader") reasons.push(`${who.name} has the reader role, which can read but not decide.`);
  if (!allowSelfApproval && who.email && who.email === release.author_email) reasons.push(`${who.name} wrote the commit for build ${release.id} and cannot sign off their own release. An owner can change this setting.`);
  const usable = pairs.filter((p) => p.a && p.b && !p.why_not);
  if (!usable.length) reasons.push("No comparable pair of runs has been imported for these two builds.");
  for (const p of pairs) {
    if (!p.b) { reasons.push(`No run of build ${release.id} has been imported for ${p.profile_id}.`); continue; }
    if (p.why_not && p.a) reasons.push(`${p.profile_id}: not comparable, ${p.why_not}.`);
    for (const s of p.b.steps) {
      const st = stepStatus(s.attempts), id = `${stepId(p.b, s.n)}.asr`;
      if (st === "fail") reasons.push(`${p.profile_id}: assertion ${id} failed.`);
      else if (st === "skip") reasons.push(`${p.profile_id}: step ${pad(s.n)} was not reached (${id}).`);
      else if (st === "flaky") cautions.push(`${p.profile_id}: ${id} passed only on attempt ${s.attempts.length} of ${s.attempts.length}.`);
    }
  }
  return { ok: reasons.length === 0, reasons, cautions };
}

export function allFrames(b: Bundle): Frame[] {
  return b.steps.flatMap((s) => [...(s.frame ? [s.frame] : []), ...s.attempts.flatMap((a) => (a.frame ? [a.frame] : []))]);
}
