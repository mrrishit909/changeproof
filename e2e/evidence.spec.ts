// Writes real screenshots of the built app into evidence/, and checks for console errors and sideways overflow. Chromium only.
import { expect, test, type Page } from "@playwright/test";

test.skip(({ browserName }) => browserName !== "chromium", "screenshots are taken once");

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// Fonts ready and every image that is on screen fetched and decoded, so no screenshot shows an unpainted frame.
const settle = async (page: Page) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(async () => {
    const seen = [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; });
    await Promise.all(seen.map((i) => i.decode().catch(() => undefined)));
    return seen.every((i) => i.complete && i.naturalWidth > 0);
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};

for (const [w, h] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [360, 740]] as const) {
  test(`screenshots at ${w}x${h}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name: string, fullPage = false) => {
      if (fullPage) { await page.evaluate(async () => { for (const i of document.images) { i.loading = "eager"; await i.decode().catch(() => undefined); } }); }
      await settle(page); expect(await overflow(page), `${name}: horizontal overflow`).toBeLessThanOrEqual(0); await page.screenshot({ path: `evidence/${name}-${w}x${h}.png`, fullPage }); };
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await settle(page);
    await shot("landing");
    if (w === 1440 || w === 390) await shot("landing-full", true);
    await page.getByRole("button", { name: "Open this comparison" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
    await settle(page);
    await shot("workspace-phone-profile");
    if (w <= 760) {
      await page.getByRole("button", { name: "Explanation" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Request explanation" }).click();
      await expect(page.getByRole("dialog").getByText("Recorded example, not a live analysis")).toBeVisible();
      await page.waitForTimeout(300);
      await shot("workspace-sheet");
      await page.getByRole("button", { name: "Close" }).click();
    } else {
      await page.getByRole("button", { name: "Request explanation" }).click();
      await expect(page.getByText("Recorded example, not a live analysis")).toBeVisible();
      await shot("workspace-explained", true);
      await page.getByRole("button", { name: /^Desktop/ }).click();
      await expect(page.getByRole("slider", { name: /Swipe divider/ })).toBeVisible();
      await settle(page);
      await shot("workspace-desktop-swipe");
      await page.getByRole("button", { name: "2-up" }).click();
      await page.getByRole("button", { name: "Zoom both to target" }).click();
      await page.waitForTimeout(300);
      await shot("workspace-desktop-2up-zoom");
      await page.getByRole("button", { name: "Onion skin" }).click();
      await shot("workspace-desktop-onion");
      await page.getByRole("button", { name: "Frame list" }).click();
      await shot("workspace-frame-list");
    }
    if (w >= 768 || w === 390) {
      await page.goto("/triage"); await expect(page.locator(".tri-list li")).toHaveCount(2); await shot("triage", true);
      await page.goto("/run?id=r-2304-d-01#step-5"); await expect(page.locator('[data-attempt="2304-D-05.a2"]')).toBeVisible(); await shot("run-detail-flaky");
      await page.goto("/run?id=r-2304-p-01"); await expect(page.locator('[data-attempt="2304-P-07.a3"]')).toBeVisible(); await shot("run-detail", true);
      await page.goto("/journeys"); await expect(page.locator("[data-journey]")).toHaveCount(1); await shot("journeys", true);
    }
    if (w === 1440 || w === 390) {
      await page.goto("/releases"); await expect(page.locator(".rels li")).toHaveCount(2); await settle(page); await shot("releases");
      // Operational states, each through the real code path: a slow response, a failed one with retry, and a list with nothing in it.
      await page.route("**/api/compare*", async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.continue(); });
      await page.goto("/compare?before=2291&after=2304&vp=p&step=7");
      await expect(page.getByText("Loading the comparison")).toBeVisible();
      await shot("state-loading");
      await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
      await page.unroute("**/api/compare*");
      await page.route("**/api/compare*", (r) => r.abort());
      await page.goto("/compare?before=2291&after=2304&vp=p&step=7");
      await expect(page.getByRole("heading", { level: 1, name: "Comparison unavailable" })).toBeVisible();
      await expect(page.getByText("The server could not be reached.")).toBeVisible();
      await shot("state-error-retry");
      await page.unroute("**/api/compare*");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
      await page.goto("/reports?before=2291&after=2304");
      await expect(page.getByText("No report has been shared from this workspace yet.")).toBeVisible();
      await shot("state-empty");
      await page.goto("/reports?before=2291&after=2304");
      await page.getByRole("button", { name: "Create report link" }).click();
      await expect(page.locator("[data-report]")).toHaveCount(1);
      await shot("reports");
      await page.goto(await page.getByRole("link", { name: "Open report" }).getAttribute("href") as string);
      await settle(page);
      await shot("report-public", true);
      await page.goto("/activity"); await expect(page.getByRole("heading", { name: "Imported runs" })).toBeVisible(); await shot("activity", true);
      await page.goto("/pricing"); await expect(page.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible(); await shot("pricing", true);
      await page.goto("/no-such-page"); await shot("404");
    }
    // A visitor with no session gets 401 from /api/session, and the 404 page is a real 404: both are expected. So is the one request this test aborts on purpose.
    expect(errors.filter((e) => !/status of (401|404)|ERR_FAILED/.test(e))).toEqual([]);
  });
}

// WCAG 1.4.10 reflow and 1.4.4 resize: the two main screens at 320 CSS px wide, and at 200% zoom of a 1440x900 window
// (which is a 720x450 CSS px viewport at twice the pixel density).
for (const [name, opts] of [["reflow-320", { viewport: { width: 320, height: 640 } }], ["zoom-200", { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 }]] as const) {
  test(`${name}: landing and workspace stay usable with no sideways scroll`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ ...opts, baseURL });
    const page = await context.newPage();
    await page.goto("/");
    await settle(page);
    expect(await overflow(page), "landing").toBeLessThanOrEqual(0);
    await page.screenshot({ path: `evidence/${name}-landing.png` });
    await page.getByRole("button", { name: "Open this comparison" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Guest checkout, 1 item, card payment" })).toBeVisible();
    await expect(page.locator("#list .row.sel")).toContainText("07 Review and pay");
    await settle(page);
    expect(await overflow(page), "workspace").toBeLessThanOrEqual(0);
    await page.screenshot({ path: `evidence/${name}-workspace.png` });
    await page.locator("#list .row.sel").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `evidence/${name}-workspace-step.png` });
    await context.close();
  });
}
