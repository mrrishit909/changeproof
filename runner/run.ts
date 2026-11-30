// ChangeProof runner. Executes the reviewed journey in runner/journeys/ against an allow-listed owned target,
// records every attempt, and writes a result bundle plus an HMAC signature. Run it locally (npm run runner)
// or from the manually triggered workflow in .github/workflows/runner.yml.
//
//   node runner/run.ts --build 2304 --profile phone-390                 writes runner/out/<run_id>/
//   node runner/run.ts --build 2305 --import local --workspace <id>     also posts the signed bundle to the app
//   node runner/run.ts --evidence-set                                   regenerates the committed evidence set
//
// It accepts no URL, script or command from anywhere. See parseArgs and resolveTarget in runner/lib.ts.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { DEMO_IMPORT_KEY } from "../shared/demo-key.ts";
import { allFrames, attemptFrameId, pad, stepId, stepStatus, tally, type Bundle, type Frame, type Mark, type Step } from "../shared/verdict.ts";
import { journey, type Ctx } from "./journeys/guest-checkout.ts";
import { PROFILES, RunnerRefusal, cleanError, parseArgs, pool, redactPath, redactText, resolveTarget, sameOrigin, signBody, type Config, type ProfileId } from "./lib.ts";

const root = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const config = JSON.parse(read("runner/config.json")) as Config;
const builds = JSON.parse(read("fixture-app/builds.json")) as { fixture_version: string; builds: Record<string, Omit<Bundle["build"], "id">> };
const journeySha = createHash("sha256").update(read("runner/journeys/guest-checkout.ts")).digest("hex");
const RUNNER_VERSION = "1.2.0";
// Only a reviewed journey runs: its source hash must match the review record committed beside it.
const reviews = JSON.parse(read("runner/journeys/reviews.json")) as Record<string, { sha256: string; version: number; reviewed_commit: string }>;
function assertReviewed() {
  const r = Object.prototype.hasOwnProperty.call(reviews, journey.id) ? reviews[journey.id] : undefined;
  if (!r || r.sha256 !== journeySha || r.version !== journey.version) throw new RunnerRefusal(`journey ${journey.id} does not match its review record in runner/journeys/reviews.json; it has not been reviewed in this form`);
}

type Job = { build: string; profile: ProfileId; runId: string };
type Result = { bundle: Bundle; frames: Map<string, Buffer> };

function buildMeta(targetKind: string, build: string): Bundle["build"] {
  if (targetKind === "fixture") {
    const b = Object.prototype.hasOwnProperty.call(builds.builds, build) ? builds.builds[build] : undefined;
    if (!b) throw new RunnerRefusal(`build ${build} is not listed in fixture-app/builds.json`);
    return { id: build, ...b };
  }
  // Owned preview: metadata comes from the CI environment, each value pattern-checked. It is recorded, never executed.
  const env = (k: string, re: RegExp) => { const v = process.env[k] ?? ""; if (!re.test(v)) throw new RunnerRefusal(`${k} is missing or malformed`); return v; };
  return { id: build, commit_sha: env("CHANGEPROOF_COMMIT_SHA", /^[0-9a-f]{7,40}$/), author_name: env("CHANGEPROOF_AUTHOR_NAME", /^[^\n]{1,80}$/), author_email: env("CHANGEPROOF_AUTHOR_EMAIL", /^[^\s@]{1,64}@[^\s@]{1,120}$/),
    committed_on: env("CHANGEPROOF_COMMITTED_ON", /^\d{4}-\d{2}-\d{2}$/), message: redactText(process.env.CHANGEPROOF_COMMIT_MESSAGE ?? "", 200), change_summary: redactText(process.env.CHANGEPROOF_CHANGE_SUMMARY ?? "", 1500) };
}

// Stored frames are bounded: downscaled to at most max_frame_width CSS pixels and encoded as WebP on a blank page
// of the runner's own browser. That page has no network access and receives nothing but the screenshot bytes.
type Shrink = (png: Buffer) => Promise<Buffer>;
async function makeShrink(browser: Browser): Promise<Shrink> {
  const ctx = await browser.newContext();
  await ctx.route("**/*", (r) => r.abort("blockedbyclient"));
  const page = await ctx.newPage();
  return async (png) => Buffer.from(await page.evaluate(async ([data, maxW, q]) => {
    const i = new Image(); i.src = `data:image/png;base64,${data}`; await i.decode();
    const w = Math.min(maxW as number, i.naturalWidth), c = document.createElement("canvas");
    c.width = w; c.height = Math.round((i.naturalHeight * w) / i.naturalWidth);
    const x = c.getContext("2d")!; x.imageSmoothingQuality = "high"; x.drawImage(i, 0, 0, c.width, c.height);
    return c.toDataURL("image/webp", q as number).split(",")[1]!;
  }, [png.toString("base64"), config.max_frame_width, config.frame_quality] as const), "base64");
}

async function runOne(browser: Browser, target: { key: string; origin: string; kind: string }, job: Job, shrink: Shrink): Promise<Result> {
  const p = PROFILES[job.profile];
  const meta = buildMeta(target.kind, job.build);
  const context = await browser.newContext({ viewport: { width: p.width, height: p.height }, deviceScaleFactor: p.dpr, hasTouch: p.touch, isMobile: p.touch, locale: "en-GB", timezoneId: "UTC" });
  let blocked = 0;
  // Nothing leaves the allow-listed origin, whatever the page asks for.
  await context.route("**/*", (route) => (sameOrigin(route.request().url(), target.origin) ? route.continue() : (blocked++, route.abort("blockedbyclient"))));
  const page = await context.newPage();
  const steps: Step[] = journey.steps.map((s, i) => ({ n: i + 1, name: s.name, short: s.short, action: { text: s.action, ms: null }, assertion: { text: s.assertion }, attempts: [], console: [], network: [], frame: null, marks: [] }));
  let cur = steps[0]!, attemptNo = 1;   // console lines and requests are stamped with the step and attempt in progress
  const seen: { method: string; path: string }[] = [];
  page.on("console", (m) => { if (cur.console.length < 20) cur.console.push({ attempt: attemptNo, level: m.type() === "warning" ? "warn" : m.type().slice(0, 12), text: redactText(m.text()) }); });
  const open = new Map<object, { row: Step["network"][number]; t0: number }>();
  page.on("request", (r) => {
    if (!["document", "fetch", "xhr"].includes(r.resourceType()) || !sameOrigin(r.url(), target.origin)) return;
    const row = { attempt: attemptNo, method: r.method().slice(0, 8), path: redactPath(r.url()), status: null as number | null, ms: null as number | null };
    seen.push({ method: r.method(), path: new URL(r.url()).pathname });
    if (cur.network.length < 30) { cur.network.push(row); open.set(r, { row, t0: Date.now() }); }
  });
  page.on("response", (r) => { const o = open.get(r.request()); if (o) { o.row.status = r.status(); o.row.ms = Date.now() - o.t0; } });

  const ctx: Ctx = { url: `${target.origin}/${target.kind === "fixture" ? `?build=${job.build}` : ""}`, actionTimeout: config.action_timeout_ms, assertTimeout: config.assert_timeout_ms,
    sent: (method, path) => seen.some((r) => r.method === method && r.path === path) };
  const frames = new Map<string, Buffer>();
  const started_at = new Date().toISOString();
  const bundleHead = { build: meta, profile: { id: p.id } };

  const snap = async (id: string): Promise<Frame | null> => {
    const png = await page.screenshot({ type: "png", scale: "css", animations: "disabled", mask: [page.locator("[data-sensitive]")], maskColor: "#8A8F96" });
    const img = await shrink(png);
    if (img.length > config.max_frame_bytes) { cur.console.push({ attempt: attemptNo, level: "runner", text: `frame ${id} not kept: ${img.length} bytes is over the ${config.max_frame_bytes} byte limit` }); return null; }
    frames.set(id, img);
    return { id, sha256: createHash("sha256").update(img).digest("hex"), bytes: img.length };
  };
  for (const [i, def] of journey.steps.entries()) {
    const step = (cur = steps[i]!);
    attemptNo = 1;
    let op = 0, actionMs = 0;
    for (let n = 1; n <= config.max_attempts; n++) {
      attemptNo = n;
      const at = new Date().toISOString(), t0 = Date.now();
      try {
        // Operations that already succeeded are not repeated: a retry resumes where the last attempt stopped.
        while (op < def.ops.length) { const a0 = Date.now(); try { await def.ops[op]!(page, ctx); } finally { actionMs += Date.now() - a0; } op++; }
        await def.check(page, ctx);
        const ms = Date.now() - t0;
        step.attempts.push({ n, result: "pass", error: null, ms, at, frame: n > 1 ? await snap(attemptFrameId(bundleHead, step.n, n)) : null });   // a pass after a failure gets its own frame too
        break;
      } catch (e) {
        // Every attempt is kept, with the screen as it stood when the attempt gave up.
        const ms = Date.now() - t0, error = cleanError(e);
        step.attempts.push({ n, result: "fail", error, ms, at, frame: await snap(attemptFrameId(bundleHead, step.n, n)) });
      }
    }
    step.action.ms = actionMs;
    if (def.mark) step.marks = await measure(page, def.mark, p.width, p.height);
    const id = stepId(bundleHead, step.n);
    step.frame = await snap(id);
    if (stepStatus(step.attempts) === "fail") break;   // later steps stay "not reached": no attempts, no frame
  }
  const browserVersion = browser.version();
  await context.close();
  const bundle: Bundle = {
    schema: "changeproof.bundle/1", run_id: job.runId,
    journey: { id: journey.id, name: journey.name, version: journey.version, sha256: journeySha, reviewed_by: journey.reviewed_by, reviewed_on: journey.reviewed_on },
    target: { key: target.key, origin: target.origin }, build: meta,
    fixture_version: target.kind === "fixture" ? builds.fixture_version : "preview",
    profile: { id: p.id, browser: "chromium", browser_version: browserVersion, width: p.width, height: p.height, dpr: p.dpr, touch: p.touch },
    runner: { version: RUNNER_VERSION, max_attempts: config.max_attempts, action_timeout_ms: config.action_timeout_ms, assert_timeout_ms: config.assert_timeout_ms, blocked_requests: blocked },
    started_at, finished_at: new Date().toISOString(), steps,
  };
  return { bundle, frames };
}

// Geometry measured in the page: where the step's target is, and which element is on top of its centre.
async function measure(page: import("playwright").Page, sel: string, vw: number, vh: number): Promise<Mark[]> {
  const found = await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect(), box = (q: DOMRect) => ({ x: q.x, y: q.y, w: q.width, h: q.height });
    let top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!top || el.contains(top) || top.contains(el)) return { target: box(r), cover: null };
    for (let a: Element | null = top; a && a !== document.body; a = a.parentElement) if (["fixed", "sticky", "absolute"].includes(getComputedStyle(a).position)) { top = a; break; }
    const cls = typeof top.className === "string" && top.className.trim() ? "." + top.className.trim().split(/\s+/)[0] : "";
    return { target: box(r), cover: { label: top.tagName.toLowerCase() + cls, ...box(top.getBoundingClientRect()) } };
  }, sel).catch(() => null);
  if (!found) return [];
  const clip = (m: { x: number; y: number; w: number; h: number }) => { const x = Math.max(0, m.x), y = Math.max(0, m.y); return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.min(vw, m.x + m.w) - x), h: Math.round(Math.min(vh, m.y + m.h) - y) }; };
  const marks: Mark[] = [{ kind: "target", label: `target ${sel}`, ...clip(found.target) }];
  if (found.cover) marks.push({ kind: "intercept", label: `on top: ${redactText(found.cover.label, 60)}`, ...clip(found.cover) });
  return marks.filter((m) => m.w > 0 && m.h > 0);
}

// The fixture app is ours: if nothing is listening on its allow-listed loopback port, start it for the duration of the run.
async function ensureFixture(origin: string): Promise<() => void> {
  const up = () => fetch(origin + "/", { signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.text() : "")).then((t) => t.includes("owned test fixture")).catch(() => false);
  if (await up()) return () => {};
  const child = spawn(process.execPath, [new URL("fixture-app/serve.mjs", root).pathname, new URL(origin).port], { stdio: "ignore" });
  for (let i = 0; i < 40; i++) { if (await up()) return () => child.kill(); await new Promise((r) => setTimeout(r, 100)); }
  child.kill();
  throw new RunnerRefusal(`the fixture app did not start on ${origin} (is another program using that port?)`);
}

const line = (b: Bundle) => `${b.run_id}  build ${b.build.id} ${b.profile.id}: ${tally(b).text}` + b.steps.filter((s) => s.attempts.length > 1).map((s) => `  [step ${pad(s.n)}: ${s.attempts.length} attempts kept]`).join("");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertReviewed();
  const target = resolveTarget(config, args.evidenceSet ? "fixture" : args.target);
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const profiles = (args.profile === "all" ? Object.keys(PROFILES) : [args.profile]) as ProfileId[];
  const short = (p: ProfileId) => (p === "phone-390" ? "p" : "d");
  let jobs: Job[];
  if (args.evidenceSet) jobs = ["2291", "2304", "2305"].flatMap((build) => (Object.keys(PROFILES) as ProfileId[]).map((profile) => ({ build, profile, runId: `r-${build}-${short(profile)}-01` })));
  else {
    if (!args.build) throw new RunnerRefusal("--build is required");
    if (args.runId && profiles.length > 1) throw new RunnerRefusal("--run-id needs a single --profile");
    jobs = profiles.map((profile) => ({ build: args.build!, profile, runId: args.runId ?? `r-${args.build}-${short(profile)}-${stamp}` }));
  }
  let importTo: { origin: string; secret: string; workspace: string } | null = null;
  if (args.importTo) {
    const origin = Object.prototype.hasOwnProperty.call(config.import_origins, args.importTo) ? config.import_origins[args.importTo] : undefined;
    if (!origin) throw new RunnerRefusal(`import destination "${args.importTo}" is not on the allow-list in runner/config.json`);
    const devVars = existsSync(new URL(".dev.vars", root)) ? read(".dev.vars") : "";
    const secret = process.env.CHANGEPROOF_IMPORT_SECRET ?? /^IMPORT_SECRET=(.+)$/m.exec(devVars)?.[1];
    if (!secret) throw new RunnerRefusal("no import secret: set CHANGEPROOF_IMPORT_SECRET or IMPORT_SECRET in .dev.vars");
    if (!args.workspace) throw new RunnerRefusal("--import needs --workspace <id>");
    importTo = { origin, secret, workspace: args.workspace };
  }

  const stop = target.kind === "fixture" ? await ensureFixture(target.origin) : () => {};
  const browser = await chromium.launch();
  let results: Result[];
  try { const shrink = await makeShrink(browser); results = await pool(jobs, config.concurrency, (j) => runOne(browser, target, j, shrink)); }
  finally { await browser.close(); stop(); }

  if (args.evidenceSet) {
    const runs = results.map(({ bundle, frames }) => {
      const dir = new URL(`public/evidence/${bundle.run_id}/`, root);
      rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
      for (const [id, img] of frames) writeFileSync(new URL(`${id}.webp`, dir), img);
      const body = JSON.stringify(bundle);
      return { body, signature: signBody(body, DEMO_IMPORT_KEY) };
    });
    const bytes = results.reduce((n, r) => n + [...r.frames.values()].reduce((m, f) => m + f.length, 0), 0);
    writeFileSync(new URL("fixtures/evidence.json", root), JSON.stringify({
      note: "Real output of runner/run.ts --evidence-set against the owned fixture app. Each body is the exact signed text; frames are in public/evidence/. Signed with the public demo key in shared/demo-key.ts, which only the demo seed accepts.",
      generated_at: new Date().toISOString(), frame_count: results.reduce((n, r) => n + allFrames(r.bundle).length, 0), frame_bytes: bytes, runs }, null, 1) + "\n");
    for (const r of results) console.log(line(r.bundle));
    console.log(`evidence set: ${results.length} runs, ${results.reduce((n, r) => n + r.frames.size, 0)} frames, ${bytes} bytes of WebP`);
    return;
  }
  for (const { bundle, frames } of results) {
    console.log(line(bundle));
    const dir = new URL(`runner/out/${bundle.run_id}/`, root);
    mkdirSync(dir, { recursive: true });
    for (const [id, img] of frames) writeFileSync(new URL(`${id}.webp`, dir), img);
    const secret = importTo?.secret ?? process.env.CHANGEPROOF_IMPORT_SECRET;
    // Frames travel inside the signed body so the signature covers the pixels as well as the results.
    const inline = (f: Frame | null | undefined) => (f ? { ...f, data: frames.get(f.id)!.toString("base64") } : f);
    const body = JSON.stringify({ ...bundle, steps: bundle.steps.map((s) => ({ ...s, frame: inline(s.frame) ?? null, attempts: s.attempts.map((a) => ({ ...a, frame: inline(a.frame) ?? null })) })) });
    writeFileSync(new URL("bundle.json", dir), body);
    if (secret) writeFileSync(new URL("signature.txt", dir), `sha256=${signBody(body, secret)}\n`);
    else console.log("  not signed: no import secret is set, so this bundle cannot be imported");
    if (importTo) {
      const res = await fetch(`${importTo.origin}/api/imports`, { method: "POST", body, headers: { "Content-Type": "application/json", "X-ChangeProof-Signature": `sha256=${signBody(body, importTo.secret)}`, "X-ChangeProof-Workspace": importTo.workspace } });
      console.log(`  import ${res.status}: ${(await res.text()).slice(0, 200)}`);
      if (!res.ok) process.exitCode = 1;
    }
  }
}

main().catch((e) => { console.error(e instanceof RunnerRefusal ? `refused: ${e.message}` : e); process.exit(e instanceof RunnerRefusal ? 2 : 1); });
