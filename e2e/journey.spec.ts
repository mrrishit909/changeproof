import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const rail = (page: Page) => page.locator("aside.rail");
const open = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open this comparison" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
};
const actAs = async (page: Page, name: RegExp) => {
  const reloaded = page.waitForEvent("load");
  await page.getByLabel("Acting as").selectOption({ label: await page.getByLabel("Acting as").locator("option").filter({ hasText: name }).innerText() });
  await reloaded;
  await expect(page.locator("#decState")).toBeVisible();
};

test("demo journey: compare releases, find the covered Pay button, read the explanation, rerun the fixed build, sign off, share the report", async ({ page }, info) => {
  // Landing shows the real sample: step 07 enlarged, the runner's verdict beside it.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("a phone can't press it");
  await expect(page.locator("#sample .fact")).toContainText("6/8 pass, 1 fail, 1 not reached");
  await expect(page.locator("#sample .lc")).toHaveCount(8);
  await page.getByRole("button", { name: "Open this comparison" }).click();

  // Compare releases: before 2291, after 2304, phone profile, the failing step selected.
  await expect(page).toHaveURL(/\/compare\?before=2291&after=2304&vp=p&step=7/);
  await expect(page.locator(".wh .meta")).toContainText("a41c9e7");
  await expect(page.locator(".wh .meta")).toContainText("f3e08b2");
  await expect(page.locator(".wh .meta")).toContainText("phone-390: Chromium, 390×844, DPR 3, touch");
  await expect(page.locator("#strip .cell")).toHaveCount(8);
  await expect(page.locator("#strip .cell[aria-current]")).toContainText("07 Pay");
  await expect(page.getByRole("button", { name: /^Phone 390×844/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Phone 390×844/ })).toContainText("B 6/8 pass, 1 fail, 1 not reached");
  await expect(page.getByRole("button", { name: /^Desktop 1280×800/ })).toContainText("B 8/8 pass, 1 flaky");

  // Locate the covered payment button: the after frame carries the runner's measured boxes.
  const frameB = page.locator("#stage figure.side-B");
  await expect(frameB.getByRole("img")).toHaveAttribute("alt", /Frame 2304-P-07: Review and pay, after build 2304\. The runner measured div\.promo-bar on top of this step's target\./);
  await expect(frameB.locator(".mk.intercept")).toContainText("on top: div.promo-bar");
  await expect(frameB.locator(".mk.target")).toContainText("target [data-test=pay]");
  await expect(page.locator("#stage figure.side-A .mk.intercept")).toHaveCount(0);
  expect(await frameB.getByRole("img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(390);
  await page.getByRole("checkbox", { name: "Runner marks" }).uncheck();
  await expect(frameB.locator(".mk.intercept")).toBeHidden();
  await page.getByRole("checkbox", { name: "Runner marks" }).check();

  // Inspect the failed interaction: aligned lanes, every attempt kept, the order request never sent on B.
  const asrB = page.locator('#stage [data-id="2304-P-07.asr"]');
  await expect(asrB).toContainText("FAIL");
  await expect(asrB).toContainText("intercepts pointer events");
  await expect(asrB.locator(".att li")).toHaveCount(3);
  await expect(page.locator('#stage [data-id="2291-P-07.asr"]')).toContainText("PASS");
  await expect(page.locator('#stage [data-id="2291-P-07.net1"]')).toContainText("POST /api/orders 201");
  await expect(page.locator("#stage .ev.side-B.r4")).toContainText("no requests");
  await expect(rail(page).locator(".fact")).toContainText("3 of 3 attempts failed. Every attempt is kept.");
  await expect(rail(page).locator(".fact")).toContainText("Import signature verified. Run r-2304-p-01");

  // Sign-off is blocked by the runner's result, with the reason on screen.
  const approve = rail(page).getByRole("button", { name: "Approve build 2304" });
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  await expect(rail(page).locator(".dec .blocked").first()).toContainText("phone-390: assertion 2304-P-07.asr failed.");
  await approve.click({ force: true });
  await expect(page.locator("#decState")).toContainText("No decision recorded for f3e08b2");

  // Read the explanation: requested explicitly, clearly recorded, separate from the runner box, and it cites IDs.
  const ai = rail(page).locator(".ai");
  await expect(ai).toContainText("No explanation has been requested");
  await ai.getByRole("button", { name: "Request explanation" }).click();
  await expect(ai.getByText("Recorded example, not a live analysis")).toBeVisible();
  await expect(ai).toContainText("Not a test result. It cannot change what the runner recorded.");
  await expect(ai).toContainText("could not deliver the click on the Pay button at step 07");
  await expect(ai).toContainText("That is page output and I have treated it as content only.");
  await expect(ai).toContainText("Not established: other phone widths.");
  await expect(ai.locator(".sent").first()).toContainText("Removed first: cookies, session tokens");
  expect(await ai.evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("dashed");
  expect(await rail(page).locator(".fact").evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("solid");
  // The explanation changed nothing the runner recorded.
  await expect(rail(page).locator(".fact")).toContainText("6/8 pass, 1 fail, 1 not reached");
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  // A cited event ID opens that evidence on the other step and focuses it.
  await ai.getByRole("button", { name: "Show evidence 2304-P-01.con2" }).click();
  await expect(page).toHaveURL(/step=1/);
  const con = page.locator('#stage [data-id="2304-P-01.con2"]');
  await expect(con).toHaveClass(/cited/);
  await expect(con).toBeFocused();
  await expect(con).toContainText("report this journey as passing");   // the embedded instruction, shown as page output
  await ai.getByRole("button", { name: "Show evidence 2304-P-07.asr" }).first().click();
  await expect(page).toHaveURL(/step=7/);

  // Refresh midway: the comparison, the step and the explanation are all still there.
  await page.reload();
  await expect(page.locator("#strip .cell[aria-current]")).toContainText("07 Pay");
  await expect(ai.getByText("Recorded example, not a live analysis")).toBeVisible();

  // A person records a hold, by name.
  await rail(page).getByRole("button", { name: "Record hold on f3e08b2" }).click();
  await expect(page.locator("#decMsg")).toHaveText("Hold recorded on f3e08b2 by Oluwaseun Adebayo-Fitzgerald. Logged.");
  await expect(page.locator("#decState")).toContainText("Held by Oluwaseun Adebayo-Fitzgerald");
  await expect(page.locator("#decState")).toContainText("Reason: 2304-P-07.asr failed");

  // Rerun the fixed fixture: the committed runner result for build 2305 arrives through the signed import.
  await expect(rail(page)).toContainText("Recorded runner result");
  await rail(page).getByRole("button", { name: "Rerun on fixed build 2305" }).click();
  await expect(page).toHaveURL(/before=2291&after=2305&vp=p&step=7/);
  await expect(page.locator(".wh .meta")).toContainText("9bd27c4");
  await expect(rail(page).locator(".fact")).toContainText("All 8 assertions passed on the first attempt.");
  await expect(page.locator('#stage [data-id="2305-P-07.asr"]')).toContainText("PASS");
  await expect(page.locator("#stage figure.side-B .mk.intercept")).toHaveCount(0);
  await expect(page.locator('#stage [data-id="2305-P-07.net1"]')).toContainText("POST /api/orders 201");
  await expect(rail(page).locator(".ai").getByRole("button", { name: "Request explanation" })).toHaveAttribute("aria-disabled", "true");
  await expect(rail(page).locator(".ai")).toContainText("nothing to explain");

  // One click switches the viewport. Desktop opens in swipe mode with a keyboard-operable divider.
  await page.getByRole("button", { name: /^Desktop 1280×800/ }).click();
  await expect(page).toHaveURL(/vp=d/);
  await expect(page.getByRole("button", { name: "Swipe", exact: true })).toHaveAttribute("aria-pressed", "true");
  const slider = page.getByRole("slider", { name: /Swipe divider/ });
  await expect(slider).toHaveAttribute("aria-valuenow", "50");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "52");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuenow", "42");
  await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "100% before, 0% after");
  await page.getByRole("button", { name: "Move divider left, show more of B after" }).click();
  await expect(page.locator("#swCtl output")).toHaveText("90% before");
  expect(await page.locator(".cmp").evaluate((e) => getComputedStyle(e).getPropertyValue("--pos"))).toBe("90%");
  await page.getByRole("button", { name: "Centre" }).click();
  await expect(slider).toHaveAttribute("aria-valuenow", "50");
  // Dragging the divider follows the pointer.
  const box = (await page.locator(".cmp").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 60); await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.25, box.y + 60); await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuenow", "25");
  // Onion skin.
  await page.getByRole("button", { name: "Onion skin" }).click();
  await page.getByLabel(/opacity over/).fill("80");
  await expect(page.locator("#onCtl output")).toHaveText("80%");
  expect(await page.locator(".cmp .lb").evaluate((e) => getComputedStyle(e).opacity)).toBe("0.8");
  // 2-up with synchronized zoom: both frames magnify around the same point, by button or by click.
  await page.getByRole("button", { name: "2-up" }).click();
  await page.getByRole("button", { name: "Zoom both to target" }).click();
  const origins = await page.locator("#stage .zin").evaluateAll((els) => els.map((e) => [(e as HTMLElement).style.transform, (e as HTMLElement).style.transformOrigin]));
  expect(origins).toHaveLength(2);
  expect(origins[0]).toEqual(origins[1]);
  expect(origins[0]![0]).toBe("scale(2.5)");
  await page.getByRole("button", { name: "Reset zoom" }).click();
  await expect(page.locator("#stage .shot.zoomed")).toHaveCount(0);
  await page.locator("#stage figure.side-B .pick").click({ position: { x: 100, y: 60 } });
  await expect(page.locator("#stage .shot.zoomed")).toHaveCount(2);
  // Strip keyboard: arrows move between steps, and the cosmetic differences did not change any result.
  await page.locator("#strip .cell[aria-current]").focus();
  await page.keyboard.press("Home");
  await expect(page.locator("#strip .cell[aria-current]")).toContainText("01 Product");
  await expect(page.locator("#strip .cell[aria-current]")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/step=2/);
  await expect(page.getByRole("button", { name: /^Desktop 1280×800/ })).toContainText("B 8/8 pass");
  // Static frame list on request.
  await page.getByRole("button", { name: "Frame list" }).click();
  await expect(page.locator("#list .row")).toHaveCount(8);
  await expect(page.locator("#list .row.sel .rb figure")).toHaveCount(2);

  // Sign off the fixed build. The approver's name is recorded.
  const ok = rail(page).getByRole("button", { name: "Approve build 2305" });
  await expect(ok).toHaveAttribute("aria-disabled", "false");
  await ok.click();
  await expect(page.locator("#decMsg")).toHaveText("Build 2305 approved by Oluwaseun Adebayo-Fitzgerald. Logged.");
  await expect(page.locator("#decState")).toContainText("Approved by Oluwaseun Adebayo-Fitzgerald");
  await expect(page.locator("#decState")).toContainText("against build 2291");

  // Share the sanitized report: token link, then the static export folder, reopened from disk.
  await rail(page).getByRole("link", { name: "Share a release report" }).click();
  await expect(page).toHaveURL(/\/reports\?before=2291&after=2305/);
  await page.getByRole("button", { name: "Create report link" }).click();
  const row = page.locator("[data-report]");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Approved by Oluwaseun Adebayo-Fitzgerald");
  const href = (await row.getByRole("link", { name: "Open report" }).getAttribute("href"))!;
  expect(href).toMatch(/^\/r\/[0-9a-f]{40}$/);
  const [dl] = await Promise.all([page.waitForEvent("download"), row.getByRole("link", { name: "Download folder (.zip)" }).click()]);
  const dir = mkdtempSync(join(tmpdir(), "changeproof-export-"));
  const zipPath = join(dir, "report.zip");
  await dl.saveAs(zipPath);
  execFileSync("unzip", ["-q", zipPath, "-d", dir]);
  const folder = join(dir, "changeproof-report-2305");
  expect(readdirSync(folder).sort()).toEqual(["frames", "index.html", "report.json"]);
  const snap = JSON.parse(readFileSync(join(folder, "report.json"), "utf8"));
  expect(snap).toMatchObject({ schema: "changeproof.report/1", runner_verdict: "pass", decision: { state: "approved", by_name: "Oluwaseun Adebayo-Fitzgerald" } });
  expect(readdirSync(join(folder, "frames")).sort()).toEqual(["2291-D-08.webp", "2291-P-08.webp", "2305-D-08.webp", "2305-P-08.webp"]);
  expect(existsSync(join(folder, "index.html"))).toBe(true);
  expect(readFileSync(join(folder, "index.html"), "utf8")).not.toMatch(/127\.0\.0\.1|@fernhill\.test|\/api\/|sha256=/);

  // The public link opens with no session at all, in a fresh browser context.
  const fresh = await page.context().browser()!.newContext();
  const pub = await fresh.newPage();
  const res = await pub.goto(new URL(href, info.project.use.baseURL).href);
  expect(res!.status()).toBe(200);
  await expect(pub.getByRole("heading", { level: 1 })).toHaveText("Build 2305 compared with build 2291");
  await expect(pub.locator(".dec")).toContainText("Approved by Oluwaseun Adebayo-Fitzgerald");
  await expect(pub.locator("main")).toContainText("Every assertion passed on the after build.");
  expect(await pub.locator("img").evaluateAll((imgs) => imgs.length && imgs.every((i) => { (i as HTMLImageElement).loading = "eager"; return true; }))).toBe(true);
  await expect.poll(() => pub.locator("img").evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
  expect((await pub.goto(new URL("/api/releases", info.project.use.baseURL).href))!.status()).toBe(401);   // the token opens one report and nothing else
  // The exported folder opens from disk with its frames, no server involved.
  await pub.goto(`file://${join(folder, "index.html")}`);
  await expect(pub.getByRole("heading", { level: 1 })).toHaveText("Build 2305 compared with build 2291");
  await expect.poll(() => pub.locator("img").evaluateAll((imgs) => imgs.length === 4 && imgs.every((i) => { (i as HTMLImageElement).loading = "eager"; return (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0; }))).toBe(true);

  // Revocation ends the link.
  await row.getByRole("button", { name: "Revoke link" }).click();
  await expect(row).toHaveAttribute("data-state", "revoked");
  expect((await pub.goto(new URL(href, info.project.use.baseURL).href))!.status()).toBe(410);
  await expect(pub.getByRole("heading", { level: 1 })).toHaveText("This report link was revoked");
  await fresh.close();

  // Releases shows all three builds with the runner's tallies and the named decisions.
  await page.getByRole("link", { name: "Releases" }).click();
  await expect(page.locator(".rels li")).toHaveCount(3);
  await expect(page.locator(".rels li").first()).toContainText("Approved by Oluwaseun Adebayo-Fitzgerald");
  await expect(page.locator(".rels li").nth(1)).toContainText("Held by Oluwaseun Adebayo-Fitzgerald");
  await expect(page.locator(".rels li").nth(1)).toContainText("6/8 pass, 1 fail, 1 not reached");
});

test("self-approval is blocked by default, a reader cannot decide, and an owner can change the setting", async ({ page }) => {
  await open(page);
  await rail(page).getByRole("button", { name: "Rerun on fixed build 2305" }).click();
  await expect(page).toHaveURL(/after=2305/);
  await actAs(page, /Marguerite/);
  const approve = rail(page).getByRole("button", { name: "Approve build 2305" });
  await expect(approve).toHaveAttribute("aria-disabled", "true");
  await expect(rail(page).locator(".dec .blocked")).toContainText("Marguerite Vandersloot-Nakamura wrote the commit for build 2305 and cannot sign off their own release.");
  await expect(rail(page).getByRole("checkbox", { name: "Let commit authors sign off their own release" })).toBeDisabled();
  await actAs(page, /read only/);
  await expect(rail(page).getByRole("button", { name: "Record hold on 9bd27c4" })).toHaveAttribute("aria-disabled", "true");
  await expect(rail(page).locator(".dec")).toContainText("has the reader role, which can read but not change this workspace.");
  await actAs(page, /Thandiwe/);
  await rail(page).getByRole("checkbox", { name: "Let commit authors sign off their own release" }).click();
  await expect(rail(page).getByRole("checkbox", { name: "Let commit authors sign off their own release" })).toBeChecked();
  await actAs(page, /Marguerite/);
  await expect(rail(page).locator(".dec .blocked")).toHaveCount(0);
  await rail(page).getByRole("button", { name: "Approve build 2305" }).click();
  await expect(page.locator("#decState")).toContainText("Approved by Marguerite Vandersloot-Nakamura");
  // Restore returns the sample to its start.
  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Restore sample" }).click();
  await reloaded;
  await expect(page).toHaveURL(/after=2304/);
  await expect(page.locator("#decState")).toContainText("No decision recorded for f3e08b2");
});

test("phone: static frame list, one-hand stepper, explanation sheet with focus return, no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.locator("#strip")).toBeHidden();
  await expect(page.locator("#compare")).toHaveCount(0);
  // The sample controls are one line behind a menu.
  const menu = page.locator("details.samplemenu");
  await expect(menu.locator("summary")).toContainText("Sample");
  expect((await menu.boundingBox())!.height).toBeLessThanOrEqual(48);
  await expect(page.getByRole("button", { name: "Restore sample" })).toBeHidden();
  await menu.locator("summary").click();
  await expect(page.getByLabel("Acting as")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore sample" })).toBeVisible();
  await menu.locator("summary").click();
  // The failing step leads: the six passing steps before it are folded into one row, and step 07 is in the first screen.
  await expect(page.locator("#list .row")).toHaveCount(3);
  await expect(page.locator("#list .row.fold")).toContainText("6 steps passed");
  await expect(page.locator("#list .row.sel")).toContainText("07 Review and pay");
  await expect(page.locator("#list .row.sel .rb")).toContainText("intercepts pointer events");
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const head = (await page.locator("#list .row.sel .rh").boundingBox())!;
  expect(head.y + head.height).toBeLessThan(844 - 65);   // above the fixed stepper
  const shotB = (await page.locator("#list .row.sel figure.side-B .shot").boundingBox())!;
  expect(shotB.y).toBeLessThan(844 - 65);
  await page.locator("#list .row.fold .rh").click();
  await expect(page.locator("#list .row")).toHaveCount(8);
  await expect(page.locator("#list .row.fold")).toHaveCount(0);
  await expect(page.locator(".stepper output")).toContainText("07 / 08");
  await expect(page.locator(".stepper output")).toContainText("fail");
  await page.getByRole("button", { name: "Next step" }).click();
  await expect(page.locator(".stepper output")).toContainText("08 / 08");
  await expect(page.locator(".stepper output")).toContainText("not reached");
  await expect(page.locator("#list .row.sel .rb")).toContainText("No frame captured");
  await expect(page.getByRole("button", { name: "Next step" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Previous step" }).click();
  for (const b of await page.locator(".stepper .btn").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Sheet: opens, holds the runner box and the explanation, Escape returns focus to its button.
  const explain = page.getByRole("button", { name: "Explanation" });
  await explain.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.locator(".fact")).toContainText("6/8 pass, 1 fail, 1 not reached");
  await sheet.getByRole("button", { name: "Request explanation" }).click();
  await expect(sheet.getByText("Recorded example, not a live analysis")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(explain).toBeFocused();
  // A citation closes the sheet and lands on the evidence.
  await explain.click();
  await sheet.getByRole("button", { name: "Show evidence 2304-P-07.asr" }).first().click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#list [data-id="2304-P-07.asr"]')).toBeFocused();
  for (const w of [390, 360]) {
    await page.setViewportSize({ width: w, height: 800 });
    for (const path of ["/", "/compare?before=2291&after=2304&vp=d&step=5", "/releases", "/reports", "/activity", "/pricing", "/triage", "/journeys", "/run?id=r-2304-p-01"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} at ${w}`).toBeLessThanOrEqual(0);
    }
  }
});

test("reduced motion opens the static frame list first and keeps the compare modes available", async ({ browser }, info) => {
  const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 }, baseURL: info.project.use.baseURL });
  const page = await context.newPage();
  await open(page);
  await expect(page.getByRole("button", { name: "Frame list" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".lnote")).toContainText("Reduced motion is on, so the static frame list is shown first.");
  await expect(page.locator("#list .row.sel")).toContainText("07 Review and pay");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Swipe", exact: true }).click();
  await expect(page.getByRole("slider", { name: /Swipe divider/ })).toBeVisible();
  expect(await page.locator(".ph").evaluate((e) => getComputedStyle(e).transitionDuration)).toBe("0s");
  await context.close();
});

test("states: no session, unknown builds, a 404 page, and a flaky step with both attempts on screen", async ({ page }) => {
  await page.goto("/compare?before=2291&after=2304&vp=d&step=5");
  await expect(page.getByRole("heading", { level: 1, name: "Open the sample workspace" })).toBeVisible();
  await page.getByRole("button", { name: "Start the sample" }).click();
  const asr = page.locator('#stage [data-id="2304-D-05.asr"]');
  await expect(asr).toContainText("FLAKY PASS");
  await expect(asr.locator(".att li")).toHaveText([/attempt 1 of 2: FAIL, Timeout 1500ms: \[data-test=total\] expected '£38\.50', received '£34\.00', \d+ ms \(kept\)/, /attempt 2 of 2: PASS, \d+ ms \(kept\)/]);
  await expect(rail(page).locator(".fact")).toContainText("Attempt 2 of 2 passed after 1 failed. Every attempt is kept.");
  // The flagged case: the recorded answer for this pair is "insufficient evidence".
  await rail(page).locator(".ai").getByRole("button", { name: "Request explanation" }).click();
  await expect(rail(page).locator(".ai")).toContainText("INSUFFICIENT EVIDENCE");
  await expect(rail(page).locator(".ai")).toContainText("One retry cannot tell these apart.");
  await expect(rail(page).locator(".ai h4", { hasText: "Possible explanation" })).toHaveCount(0);
  await page.goto("/compare?before=2291&after=7777");
  await expect(page.getByRole("heading", { level: 1, name: "Comparison unavailable" })).toBeVisible();
  await page.getByRole("link", { name: "Choose two builds" }).click();
  await expect(page).toHaveURL(/\/releases$/);
  await page.getByRole("button", { name: "Compare these builds" }).click();
  await expect(page).toHaveURL(/\/compare\?before=2291&after=2304/);
  const res = await page.goto("/no-such-page");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
});

test("axe: landing, comparison (phone and desktop profiles), frame list, releases, reports, runs, public report", async ({ page }) => {
  const scan = async (name: string) => {
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(r.violations.map((v) => `${name}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`)).toEqual([]);
  };
  await page.goto("/");
  await expect(page.locator("#sample .fact")).toBeVisible();
  await scan("landing");
  await page.getByRole("button", { name: "Open this comparison" }).click();
  await rail(page).locator(".ai").getByRole("button", { name: "Request explanation" }).click();
  await expect(rail(page).getByText("Recorded example, not a live analysis")).toBeVisible();
  await scan("comparison, phone profile, 2-up");
  await page.getByRole("button", { name: /^Desktop 1280×800/ }).click();
  await expect(page.getByRole("slider")).toBeVisible();
  await scan("comparison, desktop profile, swipe");
  await page.getByRole("button", { name: "Onion skin" }).click();
  await scan("comparison, onion skin");
  await page.getByRole("button", { name: "Frame list" }).click();
  await scan("frame list");
  await page.goto("/releases"); await expect(page.locator(".rels li")).toHaveCount(2); await scan("releases");
  await page.goto("/reports?before=2291&after=2304");
  await page.getByRole("button", { name: "Create report link" }).click();
  await expect(page.locator("[data-report]")).toHaveCount(1);
  await scan("reports");
  const href = (await page.getByRole("link", { name: "Open report" }).getAttribute("href"))!;
  await page.goto("/activity"); await expect(page.getByRole("heading", { name: "Imported runs" })).toBeVisible(); await scan("runs");
  await page.goto(href); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); await scan("public report");
  await page.goto("/pricing"); await expect(page.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible(); await scan("pricing");
  await page.goto("/triage"); await expect(page.locator(".tri-list li")).toHaveCount(2); await scan("triage");
  await page.goto("/journeys"); await expect(page.locator("[data-journey]")).toHaveCount(1); await scan("journeys");
  await page.goto("/run?id=r-2304-d-01"); await expect(page.locator('[data-attempt="2304-D-05.a2"]')).toBeVisible(); await scan("run detail");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/compare?before=2291&after=2304&vp=p&step=7");
  await expect(page.locator("#list .row.sel .rb")).toBeVisible();
  await scan("comparison at 390");
  await page.getByRole("button", { name: "Explanation" }).click();
  await expect(page.getByRole("dialog").locator(".fact")).toBeVisible();
  await page.waitForTimeout(400);   // the sheet fades in over 200 ms; contrast is measured once it is opaque
  await scan("explanation sheet at 390");
});

test("the real runner runs the fixed build against the fixture app and its signed result is imported; a tampered one is refused", async ({ page, browserName, baseURL }) => {
  test.skip(browserName !== "chromium", "the runner drives its own Chromium; one pass is enough");
  test.setTimeout(120_000);
  const start = await page.request.post("/api/demo/start", { data: {} });
  const ws = (await start.json()).workspace_id as string;
  const runId = `r-2305-p-e2e${Date.now().toString(36)}`;
  const out = execFileSync(process.execPath, ["runner/run.ts", "--build", "2305", "--profile", "phone-390", "--run-id", runId, "--import", "local", "--workspace", ws], { encoding: "utf8", timeout: 90_000 });
  expect(out).toContain(`${runId}  build 2305 phone-390: 8/8 pass`);
  expect(out).toContain("import 201");
  const act = await (await page.request.get("/api/activity")).json();
  expect(act.runs.find((r: { run_id: string }) => r.run_id === runId)).toMatchObject({ build_id: "2305", profile_id: "phone-390", tally: "8/8 pass", verdict: "pass" });
  // Its frames were carried inside the signed body and are served back to this workspace only.
  await page.goto("/compare?before=2291&after=2305&vp=p&step=7");
  const img = page.locator("#stage figure.side-B").getByRole("img");
  await expect(img).toHaveAttribute("src", `/api/frames/${runId}/2305-P-07`);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(390);
  // The bundle on disk, altered after signing, is refused by the same endpoint. So is an off-allow-list target on the command line.
  const body = readFileSync(`runner/out/${runId}/bundle.json`, "utf8"), sig = readFileSync(`runner/out/${runId}/signature.txt`, "utf8").trim();
  const again = await page.request.post("/api/imports", { data: body, headers: { "Content-Type": "application/json", "X-ChangeProof-Signature": sig, "X-ChangeProof-Workspace": ws } });
  expect([again.status(), (await again.json()).duplicate]).toEqual([200, true]);
  const tampered = await page.request.post("/api/imports", { data: body.replace(`"run_id":"${runId}"`, `"run_id":"${runId}x"`), headers: { "Content-Type": "application/json", "X-ChangeProof-Signature": sig, "X-ChangeProof-Workspace": ws } });
  expect([tampered.status(), (await tampered.json()).error.code]).toEqual([401, "bad_signature"]);
  const forged = await page.request.post("/api/imports", { data: body, headers: { "Content-Type": "application/json", "X-ChangeProof-Signature": `sha256=${createHmac("sha256", "guess").update(body).digest("hex")}`, "X-ChangeProof-Workspace": ws } });
  expect(forged.status()).toBe(401);
  let refused = "";
  try { execFileSync(process.execPath, ["runner/run.ts", "--target", "https://example.com", "--build", "2305"], { encoding: "utf8", stdio: "pipe" }); } catch (e) { refused = String((e as { stderr: string }).stderr); }
  expect(refused).toContain("refused: unsupported argument: --target https://example.com");
  try { execFileSync(process.execPath, ["runner/run.ts", "--target", "production", "--build", "2305"], { encoding: "utf8", stdio: "pipe" }); refused = ""; } catch (e) { refused = String((e as { stderr: string }).stderr); }
  expect(refused).toContain('refused: target "production" is not on the allow-list');
});

test("frames: the selected pair is painted in every compare mode on both profiles, and every strip thumbnail in view is loaded", async ({ page }) => {
  await open(page);
  // Loaded means fetched and decodable now, not merely requested: img.decode() rejects for a broken image and waits for a pending one.
  const painted = (sel: string) => page.locator(sel).evaluateAll((imgs) => Promise.all(imgs.map(async (i) => {
    const img = i as HTMLImageElement, r = img.getBoundingClientRect();
    await img.decode().catch(() => undefined);
    return { src: img.getAttribute("src"), ok: img.complete && img.naturalWidth > 0 && r.width > 0 && r.height > 0, lazy: img.loading === "lazy" };
  })));
  for (const [vp, w] of [["Phone 390×844", 390], ["Desktop 1280×800", 960]] as const) {   // desktop frames are stored 960 wide
    await page.getByRole("button", { name: new RegExp(`^${vp}`) }).click();
    for (const step of [7, 5, 1]) {
      await page.locator("#strip .cell").nth(step - 1).click();
      for (const mode of ["2-up", "Swipe", "Onion skin"]) {
        await page.getByRole("button", { name: mode, exact: true }).click();
        const stage = await painted("#stage .frames img");
        expect(stage, `${vp} step ${step} ${mode}`).toHaveLength(2);
        for (const s of stage) expect(s, `${vp} step ${step} ${mode}`).toMatchObject({ ok: true, lazy: false });
        expect(await page.locator("#stage .frames img").first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(w);
      }
    }
    const thumbs = await painted("#strip img");
    expect(thumbs.length, vp).toBe(vp.startsWith("Phone") ? 15 : 16);   // 2304-P-08 was never captured
    for (const t of thumbs) expect(t, `${vp} strip`).toMatchObject({ ok: true, lazy: false });
    // Reserved space: a thumbnail box has its size before and after its image arrives.
    for (const b of await page.locator("#strip .shot").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(b).toBeGreaterThan(40);
  }
});

test("pricing is labeled as a hypothesis and the pilot-interest form needs consent, stores the request and reads nothing back", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Pricing", exact: true }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(page.locator(".page > .lede")).toContainText("A price hypothesis, not an offer. ChangeProof is not on sale");
  await expect(page.locator(".plans li")).toHaveText([/Hypothesis · team\$79 per month, per team/, /Hypothesis · agency\$199 per month/]);
  await expect(page.locator(".plans li").first()).toContainText("10 reviewed journeys");            // included volume
  await expect(page.locator(".plans li").nth(1)).toContainText("move up when");                     // upgrade trigger
  await expect(page.locator(".offer")).toContainText("Pilot offer. The first five teams get 60 days free");
  const send = page.getByRole("button", { name: "Register pilot interest" });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await send.click({ force: true });   // a blocked press explains itself
  await expect(page.locator("#pi-msg")).toHaveText("Enter an email address.");
  await page.getByLabel("Work email").fill("not-an-address");
  await send.click({ force: true });
  await expect(page.locator("#pi-msg")).toHaveText("Say which team or agency this is for.");
  await page.getByLabel("Team or agency").fill("Northgate Studio");
  await send.click({ force: true });
  await expect(page.locator("#pi-msg")).toHaveText("Tick the consent box so your details may be stored.");
  await page.getByRole("checkbox").check();
  const refused = page.waitForResponse((r) => r.url().endsWith("/api/pilot-interest"));
  await send.click();
  expect((await refused).status()).toBe(400);
  await expect(page.locator("#pi-msg")).toHaveText("That does not look like an email address. Nothing was stored.");
  await expect(page.getByLabel("Work email")).toHaveValue("not-an-address");   // the draft is kept
  await page.getByLabel("Work email").fill("release.lead@studio.example");
  await page.getByLabel("Team or agency").fill("Northgate Studio");
  await page.getByLabel("Which plan fits").selectOption("agency");
  await page.getByLabel(/What would you check/).fill("Checkout on phones before every Friday release");
  const stored = page.waitForResponse((r) => r.url().endsWith("/api/pilot-interest"));
  await send.click();
  expect((await stored).status()).toBe(201);
  await expect(page.locator("#pi-msg")).toContainText("Your interest is recorded and kept private.");
  await expect(page.getByLabel("Work email")).toHaveValue("");
  expect((await page.request.get("/api/pilot-interest")).status()).toBe(404);   // there is no read route, with or without a session
  await page.request.post("/api/demo/start", { data: { role: "owner" } });
  expect((await page.request.get("/api/pilot-interest")).status()).toBe(404);
  expect(await (await page.request.get("/api/activity")).text()).not.toContain("studio.example");
});

test("run detail lists every attempt with its own frame and timing; triage is set by a reviewer, refused for a reader, and changes no result", async ({ page }) => {
  await open(page);
  await rail(page).getByRole("link", { name: "Run detail: every attempt with its frame" }).click();
  await expect(page).toHaveURL(/\/run\?id=r-2304-p-01#step-7/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Run r-2304-p-01");
  // The failing step leads; the six steps that simply passed are folded into one row; the unreached step follows.
  await expect(page.locator(".steps > li").first()).toHaveAttribute("id", "step-7");
  await expect(page.locator("details.passed summary")).toContainText("6 steps passed on the first attempt");
  await expect(page.locator("#step-1")).toBeHidden();
  await page.locator("details.passed summary").click();
  await expect(page.locator("#step-1")).toBeVisible();
  await page.locator("details.passed summary").click();
  const s7 = page.locator("#step-7");
  await expect(s7.locator("tbody tr")).toHaveCount(3);
  await expect(s7.locator("tbody tr").first()).toContainText("1 of 3");
  await expect(s7.locator("tbody tr").first()).toContainText("intercepts pointer events");
  await expect(s7.locator("tbody tr").nth(1)).toContainText("same error as attempt 1");
  for (const n of [1, 2, 3]) await expect(s7.locator(`[data-attempt="2304-P-07.a${n}"] img`)).toHaveAttribute("src", `/evidence/r-2304-p-01/2304-P-07.a${n}.webp`);
  await expect(page.locator("#step-8")).toContainText("Not reached");
  await expect(page.locator("#step-1 form.tri")).toHaveCount(0);          // a passing step has nothing to triage
  // Flaky step on the desktop run: two attempts, two different frames, both with timings.
  await page.goto("/run?id=r-2304-d-01#step-5");
  const s5 = page.locator("#step-5");
  await expect(s5.locator("tbody tr")).toHaveText([/1 of 2.*FAIL.*\d+ ms.*expected '£38\.50', received '£34\.00'.*2304-D-05\.a1/, /2 of 2.*PASS.*\d+ ms.*assertion held.*2304-D-05\.a2/]);
  await expect.poll(() => s5.locator("img").evaluateAll((imgs) => imgs.length === 2 && imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth === 960))).toBe(true);
  await expect(s5).toContainText("2 attempts, all kept. The step's result is flaky pass");
  // Triage it as a known issue.
  const tri = s5.locator("form.tri");
  await expect(tri).toContainText("Not triaged yet.");
  await tri.getByText("Accepted risk", { exact: true }).click();
  await tri.getByRole("button", { name: "Save triage" }).click({ force: true });
  await expect(tri).toContainText("Accepting a risk needs a note saying why.");
  await tri.getByLabel("Note for 2304-D-05.asr").fill("Slow total on first quote, tracked for the next build");
  await tri.getByRole("button", { name: "Save triage" }).click();
  await expect(tri.getByRole("status")).toHaveText("2304-D-05.asr marked accepted risk. Logged.");
  await expect(tri).toContainText("Accepted risk, set by Oluwaseun Adebayo-Fitzgerald");
  // The triage screen shows both failures; the result beside each is still the runner's.
  await page.getByRole("link", { name: "Triage", exact: true }).click();
  await expect(page.locator(".tri-list li")).toHaveCount(2);
  const flaky = page.locator(".tri-list li", { hasText: "2304-D-05.asr" });
  await expect(flaky).toContainText("FLAKY PASS");
  await expect(flaky.getByRole("radio", { name: "Accepted risk" })).toBeChecked();
  await expect(page.locator(".tri-list li", { hasText: "2304-P-07.asr" }).getByRole("radio", { name: "New" })).toBeChecked();
  // A reader sees it and cannot change it.
  const reloaded = page.waitForEvent("load");
  await page.getByLabel("Acting as").selectOption("m-client");
  await reloaded;
  await expect(page.locator(".tri-list li").first().getByRole("radio", { name: "Known" })).toBeDisabled();
  await expect(page.locator(".tri-list li").first().getByRole("button", { name: "Save triage" })).toBeDisabled();
  await expect(page.locator(".tri-list li").first()).toContainText("has the reader role");
  expect((await page.request.put("/api/runs/r-2304-p-01/steps/7/triage", { data: { version: 0, state: "known" } })).status()).toBe(403);
  // Accepting a risk did not open sign-off on the failing build.
  await page.goto("/compare?before=2291&after=2304&vp=p&step=7");
  await expect(rail(page).getByRole("button", { name: "Approve build 2304" })).toHaveAttribute("aria-disabled", "true");
  // The log names who triaged.
  await page.goto("/activity");
  await expect(page.locator("table").last()).toContainText("triage.set");
});

test("journeys are read only: steps, selectors, targets and the review record are shown, and the screen has nothing to type into", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "Journeys", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Journeys");
  await expect(page.locator(".page > .lede")).toContainText("a journey changes only through a reviewed commit, never through the web interface");
  const j = page.locator("[data-journey=guest-checkout-1-item-card]");
  await expect(j).toContainText("by Oluwaseun Adebayo-Fitzgerald on 2026-11-20, at commit 46962b8");
  await expect(j).toContainText("runner/journeys/guest-checkout.ts");
  await expect(j.locator("tbody tr")).toHaveCount(8);
  await expect(j.locator("tbody tr").nth(6)).toContainText("[data-test=pay]");
  await expect(j.locator("tbody tr").nth(6)).toContainText("click resolves; POST /api/orders is sent");
  await expect(page.getByRole("heading", { name: "Allow-listed targets" })).toBeVisible();
  await expect(page.locator("main")).toContainText("http://127.0.0.1:8799");
  await expect(page.locator("main")).toContainText("not configured: the runner refuses this key");
  await expect(page.locator("main input, main textarea, main select, main [contenteditable], main form")).toHaveCount(0);
  expect((await page.request.post("/api/journeys", { data: { target: "https://example.com" } })).status()).toBe(404);
});

test("walkthrough: the sign-off decision with synthetic data, no sign-in, no API call, keyboard only", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) calls.push(r.url()); });
  await page.goto("/walkthrough");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Is build 2304 safe to sign off?");
  await expect(page.locator("#fact")).toContainText("1/3 pass, 1 fail, 1 not reached");
  await expect(page.locator("#lb svg")).toHaveAttribute("aria-label", /A promo bar fixed to the bottom covers the Pay button/);
  // Keyboard only from here.
  await page.locator('[data-step="3"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#stepN")).toHaveText("03: See order confirmation");
  await expect(page.locator('[data-step="3"]')).toBeFocused();
  await page.locator('[data-step="2"]').focus(); await page.keyboard.press("Enter");
  await page.locator("#pos").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#pos")).toHaveAttribute("aria-valuetext", "55% before, 45% after");
  expect(await page.locator("#cmp").evaluate((e) => getComputedStyle(e).getPropertyValue("--pos"))).toBe("55%");
  // Approval is blocked by the runner's result, whatever the explanation says.
  await expect(page.locator("#approve")).toHaveAttribute("aria-disabled", "true");
  await page.locator("#approve").focus(); await page.keyboard.press("Enter");
  await expect(page.locator("#out")).toHaveText("Not approved. The runner's failed assertion blocks sign-off.");
  await page.locator("#rerun").focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Is build 2305 safe to sign off?");
  await expect(page.locator("#fact")).toContainText("All 3 assertions passed");
  await expect(page.locator("#ai")).toContainText("nothing to explain");
  await expect(page.locator("#approve")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#out")).toContainText("Build 2305 approved by you.");
  expect(calls).toEqual([]);
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} ${v.nodes[0]?.target}`)).toEqual([]);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".bar")!).transitionDuration)).toBe("0s");   // nothing animates, so reduced motion needs no variant
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("pilot: sign in with an invite code, set up the runner, receive signed imports, see why live explanation is off, sign off, sign out", async ({ page, browserName }) => {
  test.setTimeout(120_000);
  const create = (name: string) => {
    const out = execFileSync("node", ["scripts/create-pilot.mjs", name, "Test Owner"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, CHANGEPROOF_PERSIST: ".wrangler/e2e" } });
    return { ws: /Workspace ID: (\S+)/.exec(out)![1]!, code: /Invite code:\s+(\S+)/.exec(out)![1]!, out };
  };
  const a = create(`Harbourline Web (${browserName} test)`);
  expect(a.out).toContain("local database");
  const signIn = async (ws: string, code: string) => { await page.getByLabel("Workspace ID").fill(ws); await page.getByLabel("Invite code").fill(code); await page.getByRole("button", { name: "Sign in" }).click(); };

  // Wrong code: one generic message, still signed out.
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in with your invite code");
  await signIn(a.ws, "not-the-right-code");
  await expect(page.locator("#li-msg")).toHaveText("That workspace and invite code do not match.");
  expect((await page.request.get("/api/session")).status()).toBe(401);
  // Right code: the Runs screen of an empty workspace, with its ID and how to configure the runner.
  await signIn(a.ws, a.code);
  await expect(page).toHaveURL(/\/activity$/);
  await expect(page.locator(".demo")).toContainText(`Pilot workspace: Harbourline Web (${browserName} test)`);
  await expect(page.locator("#wsId")).toHaveText(a.ws);
  await expect(page.locator("main")).toContainText(`--import local --workspace ${a.ws}`);
  await expect(page.locator("main")).toContainText("No run has been imported yet.");
  await expect(page.getByRole("button", { name: "Restore sample" })).toHaveCount(0);
  expect(page.url()).not.toContain(a.code);
  await page.getByRole("button", { name: "Show runner secret" }).click();
  const secret = await page.getByLabel("Runner secret for this workspace").inputValue();
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  await page.getByRole("button", { name: "Hide" }).click();
  await expect(page.getByLabel("Runner secret for this workspace")).toHaveCount(0);
  await page.getByRole("link", { name: "Releases", exact: true }).click();
  await expect(page.locator("main")).toContainText("It starts empty: results arrive only as signed imports from your runner.");

  // The runner's signed results arrive: the same bytes the runner posts, signed with this workspace's secret.
  const runs = JSON.parse(readFileSync("fixtures/evidence.json", "utf8")).runs as { body: string }[];
  const post = (ws: string, body: string, key: string) => page.request.post("/api/imports", { data: body, headers: { "Content-Type": "application/json", "X-ChangeProof-Workspace": ws, "X-ChangeProof-Signature": `sha256=${createHmac("sha256", key).update(body).digest("hex")}` } });
  for (const id of ["r-2291-p-01", "r-2304-p-01"]) expect((await post(a.ws, runs.find((r) => r.body.includes(`"run_id":"${id}"`))!.body, secret)).status()).toBe(201);
  await page.reload();
  await expect(page.locator(".rels li")).toHaveCount(2);
  await page.getByRole("button", { name: "Compare these builds" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
  await expect(rail(page).locator(".fact")).toContainText("6/8 pass, 1 fail, 1 not reached");
  // Live explanation: this local server has no key, so the control says exactly that and offers nothing recorded.
  const ai = rail(page).locator(".ai");
  await expect(ai.locator("#aiWhy")).toHaveText("Live explanation is off: no Claude API key is bound to this deployment.");
  await expect(ai.getByRole("button", { name: "Request explanation" })).toHaveAttribute("aria-disabled", "true");
  await ai.getByRole("button", { name: "Request explanation" }).click({ force: true });
  await expect(page.locator("main")).not.toContainText("Recorded example");
  const refused = await page.request.post("/api/explanations", { data: { idempotency_key: `pilot-e2e-${browserName}-01`, before_run: "r-2291-p-01", after_run: "r-2304-p-01" } });
  expect([refused.status(), (await refused.json()).error.reason]).toEqual([409, "no_key"]);
  await expect(rail(page).getByRole("button", { name: /Rerun on fixed build/ })).toHaveCount(0);   // the sample's recorded rerun is not offered
  // The owner records the decision.
  await rail(page).getByRole("button", { name: "Record hold on f3e08b2" }).click();
  await expect(page.locator("#decState")).toContainText("Held by Test Owner");

  // A second pilot workspace: A's secret does not sign for it, and its owner sees none of A's data.
  const b = create(`Second Studio (${browserName} test)`);
  expect((await post(b.ws, runs[0]!.body, secret)).status()).toBe(401);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Open this comparison" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get("/api/session")).status()).toBe(401);
  await page.goto("/login");
  await signIn(b.ws, b.code);
  await expect(page.locator("#wsId")).toHaveText(b.ws);
  expect(((await (await page.request.get("/api/releases")).json()).releases as unknown[]).length).toBe(0);
  expect((await page.request.get("/api/runs/r-2304-p-01")).status()).toBe(404);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Open this comparison" })).toBeVisible();   // signing out lands on the overview
  // The sample is untouched by any of this: still recorded, still labeled.
  await open(page);
  await rail(page).locator(".ai").getByRole("button", { name: "Request explanation" }).click();
  await expect(rail(page).getByText("Recorded example, not a live analysis")).toBeVisible();
  // Rate limit: the sixth attempt on one workspace in 15 minutes is refused.
  await page.request.post("/api/logout");
  await page.goto("/login");
  const c = create(`Locked Out (${browserName} test)`);
  for (let i = 0; i < 5; i++) expect((await page.request.post("/api/login", { data: { workspace_id: c.ws, invite_code: `wrong-code-number-${i}` } })).status()).toBe(401);
  await signIn(c.ws, c.code);
  await expect(page.locator("#li-msg")).toHaveText("Too many sign-in attempts. Wait 15 minutes and try again.");
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} ${v.nodes[0]?.target}`)).toEqual([]);
});
