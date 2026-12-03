import { test } from "@playwright/test";
test("dbg", async ({ page }) => {
  test.setTimeout(120_000);
  const t0 = Date.now(), open = new Map<string, number>();
  page.on("request", (r) => open.set(r.url(), Date.now()));
  page.on("requestfinished", (r) => { const d = Date.now() - (open.get(r.url()) ?? 0); open.delete(r.url()); if (d > 1500) console.log("SLOW", d, r.method(), r.url().replace("http://localhost:8789", "")); });
  page.on("requestfailed", (r) => { console.log("FAILED", r.failure()?.errorText, r.url().replace("http://localhost:8789", "")); open.delete(r.url()); });
  page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 200)); });
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message.slice(0, 300)));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open this comparison" }).click();
  await page.waitForTimeout(70000);
  console.log("after 8s pending:", [...open.keys()].map((u) => u.replace("http://localhost:8789", "")).join(" | "), "elapsed", Date.now() - t0);
  console.log("h1:", await page.locator("main h1").allTextContents(), "| state:", (await page.locator(".state").allTextContents()).join(" / ").slice(0, 200));
});
