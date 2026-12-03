// One scripted pilot journey through the interface, for the operator to run once against a deployed site.
// Usage: node scripts/live-pilot-journey.mjs <base URL> <screenshot dir> [--go]
//   It creates a pilot workspace (scripts/create-pilot.mjs, --remote unless the base URL is localhost), signs in, reads the
//   workspace's runner secret from the Runs screen, runs the real runner twice (builds 2291 and 2304, phone-390) against the
//   owned fixture app and imports both signed results, then opens the comparison.
//   Without --go it stops before the paid step. With --go it presses "Request explanation" exactly ONCE (the only paid call),
//   waits for the answer, records a hold by name and signs out.
// The invite code and the runner secret stay in memory and in the runner's environment: never printed, written or put in a URL.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const [base0, dir] = process.argv.slice(2).filter((a) => !a.startsWith("--")), go = process.argv.includes("--go");
if (!base0 || !dir) { console.error("usage: node scripts/live-pilot-journey.mjs <base URL> <screenshot dir> [--go]"); process.exit(64); }
const base = base0.replace(/\/+$/, ""), local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base);
mkdirSync(dir, { recursive: true });
const secrets = [];
const scrub = (s) => secrets.reduce((t, x) => t.split(x).join("[redacted]"), String(s));
let stepName = "start";
const step = async (name, fn) => { stepName = name; console.log(`- ${name}`); return fn(); };
const one = (s) => s.replace(/\s+/g, " ").trim();

let browser;
try {
  const { ws, code } = await step("create the pilot workspace", () => {
    const out = execFileSync("node", ["scripts/create-pilot.mjs", "Fernhollow Studio (pilot)", "Tamsin Okonjo-Reyes", ...(local ? [] : ["--remote"])], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const w = /Workspace ID:\s+(\S+)/.exec(out)?.[1], c = /Invite code:\s+(\S+)/.exec(out)?.[1];
    if (!w || !c) throw new Error("create-pilot did not report a workspace ID and an invite code");
    secrets.push(c);
    return { ws: w, code: c };
  });
  console.log(`  workspace ID: ${ws} (${local ? "local" : "REMOTE"} database)`);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: base, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  const shot = (name, fullPage = false) => page.screenshot({ path: join(dir, `${name}.png`), fullPage });
  const rail = page.locator("aside, .rail").first();

  await step("sign in", async () => {
    await page.goto("/login");
    await page.getByLabel("Workspace ID").fill(ws);
    await page.getByLabel("Invite code").fill(code);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/activity$/, { timeout: 20_000 });
    if (page.url().includes(code)) throw new Error("the invite code appeared in a URL");
    await shot("01-runs-empty");
  });

  const secret = await step("read the runner secret for this workspace", async () => {
    await page.getByRole("button", { name: "Show runner secret" }).click();
    const s = await page.getByLabel("Runner secret for this workspace").inputValue();
    if (!/^[0-9a-f]{64}$/.test(s)) throw new Error("the runner secret was not shown in the expected form");
    secrets.push(s);
    await page.getByRole("button", { name: "Hide" }).click();
    return s;
  });

  await step("run the real runner on builds 2291 and 2304 and import the signed results", async () => {
    for (const build of ["2291", "2304"]) {
      const out = execFileSync("node", ["runner/run.ts", "--build", build, "--profile", "phone-390", "--import", local ? "local" : "production", "--workspace", ws],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CHANGEPROOF_IMPORT_SECRET: secret }, timeout: 180_000 });
      console.log(`  build ${build}: ${scrub(one(out)).slice(-220)}`);
    }
  });

  await step("open the comparison", async () => {
    await page.getByRole("link", { name: "Releases", exact: true }).click();
    await page.locator(".rels li").nth(1).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Compare these builds" }).click();
    await page.locator("#strip").waitFor({ timeout: 30_000 });
    console.log(`  runner fact: ${one(await page.locator(".fact").first().innerText()).slice(0, 200)}`);
  });

  const ai = page.locator(".ai").first();
  const enabled = await step("read the live control", async () => {
    const btn = ai.getByRole("button", { name: "Request explanation" });
    await btn.waitFor({ timeout: 20_000 });
    const on = (await btn.getAttribute("aria-disabled")) !== "true";
    console.log(`  live control enabled: ${on ? "yes" : "no"}`);
    console.log(`  the panel says: ${one(await ai.innerText()).slice(0, 300)}`);
    await shot("02-before-live-step");
    return on;
  });

  if (!go) {
    console.log("Stopped before the paid step (no --go). Nothing was sent for analysis.");
  } else {
    if (!enabled) throw new Error("the live control is not enabled, so the paid step was not attempted");
    await step("request the explanation (the one paid call)", async () => {
      const [res] = await Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/explanations", { timeout: 30_000 }),
        ai.getByRole("button", { name: "Request explanation" }).click()]);
      console.log(`  POST /api/explanations answered ${res.status()}`);
      const until = Date.now() + 120_000;
      for (;;) {
        const text = one(await ai.innerText());
        if (/Live explanation|claude-|could not|failed|refused/i.test(text) && !/Requesting|Waiting|running/i.test(text)) break;
        if (Date.now() > until) throw new Error("no explanation shown within 120 seconds; it was not retried");
        await page.waitForTimeout(2000);
      }
    });
    await step("read the explanation as the page shows it", async () => {
      await page.waitForTimeout(1500);
      const text = one(await ai.innerText());
      console.log(`  recorded-example label present: ${/Recorded example/.test(text) ? "YES (wrong for a live run)" : "no"}`);
      console.log(`  explanation panel: ${text.slice(0, 2400)}`);
      console.log(`  runner fact afterwards: ${one(await page.locator(".fact").first().innerText()).slice(0, 200)}`);
      await shot("03-explanation-1440x900");
      await shot("03-explanation-1440-full", true);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(page.url());
      await page.waitForTimeout(2000);
      await shot("03-explanation-390x844");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(page.url());
      await page.locator("#strip").waitFor({ timeout: 30_000 });
    });
    await step("record a hold by name", async () => {
      await page.getByRole("button", { name: /Record hold on/ }).first().click();
      await page.locator("#decState").filter({ hasText: "Held by" }).waitFor({ timeout: 20_000 });
      console.log(`  ${one(await page.locator("#decState").innerText())}`);
      await shot("04-held");
    });
  }

  await step("sign out and confirm the session is gone", async () => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/$/, { timeout: 20_000 });
    const r = await ctx.request.get(`${base}/api/session`);
    console.log(`  GET /api/session after sign out: ${r.status()}`);
    if (r.status() !== 401) throw new Error(`expected 401 after sign out, got ${r.status()}`);
  });
  await browser.close();
  console.log(`Done. Workspace ${ws}; screenshots in ${dir}.`);
} catch (e) {
  try { await browser?.close(); } catch { /* already closed */ }
  console.error(`FAILED at step: ${stepName}\n${scrub(e?.stderr ?? "")}\n${scrub(e?.message ?? e).split("\n").slice(0, 10).join("\n")}`);
  process.exit(1);
}
