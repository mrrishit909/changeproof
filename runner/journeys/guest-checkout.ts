// Reviewed journey. This file is the only place browser actions for this journey are written. The runner executes
// exactly these steps in this order and nothing else. Changing it changes its hash, which every run records.
import type { Page } from "playwright";

export type Ctx = { url: string; actionTimeout: number; assertTimeout: number; sent: (method: string, path: string) => boolean };
type Op = (page: Page, c: Ctx) => Promise<unknown>;
export type JourneyStep = { name: string; short: string; action: string; ops: Op[]; assertion: string; check: Op; mark?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Polls a probe until it reports nothing wrong. A timeout names what was seen instead.
async function until(ms: number, probe: () => Promise<string | null>) {
  const end = Date.now() + ms;
  for (;;) {
    const wrong = await probe();
    if (wrong === null) return;
    if (Date.now() >= end) throw new Error(`Timeout ${ms}ms: ${wrong}`);
    await sleep(50);
  }
}
const textOf = (page: Page, sel: string) => page.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? null, sel);
const hasText = (sel: string, want: string): Op => (page, c) => until(c.assertTimeout, async () => { const got = await textOf(page, sel); return got === want ? null : `${sel} expected '${want}', received ${got === null ? "no element" : `'${got}'`}`; });
const visible = (sel: string): Op => (page, c) => until(c.assertTimeout, async () => ((await page.locator(sel).first().isVisible()) ? null : `${sel} is not visible`));
const click = (sel: string): Op => (page, c) => page.click(sel, { timeout: c.actionTimeout });
const fill = (sel: string, value: string): Op => (page, c) => page.fill(sel, value, { timeout: c.actionTimeout });
const t = (name: string) => `[data-test=${name}]`;

export const journey = {
  id: "guest-checkout-1-item-card",
  name: "Guest checkout, 1 item, card payment",
  version: 3,
  reviewed_by: "Oluwaseun Adebayo-Fitzgerald",
  reviewed_on: "2026-11-20",
  steps: [
    { name: "Open product page", short: "Product", action: "page.goto('/#/p/enamel-kettle-moss')",
      ops: [(page, c) => page.goto(c.url + "#/p/enamel-kettle-moss", { timeout: c.actionTimeout * 3, waitUntil: "load" })],
      assertion: "heading 'Enamel kettle, 1.6 L' is visible", check: hasText("h1", "Enamel kettle, 1.6 L") },
    { name: "Add kettle to basket", short: "Add", action: "click [data-test=add-to-basket]", ops: [click(t("add-to-basket"))],
      assertion: "[data-test=basket-count] has text '1'", check: hasText(t("basket-count"), "1"), mark: t("add-to-basket") },
    { name: "Open basket", short: "Basket", action: "click [data-test=basket-link]", ops: [click(t("basket-link"))],
      assertion: "[data-test=line-total] has text '£34.00'", check: hasText(t("line-total"), "£34.00"), mark: t("basket-link") },
    { name: "Enter contact and address", short: "Details", action: "click [data-test=checkout]; fill 5 fields",
      ops: [click(t("checkout")), fill(t("email"), "fixture.buyer+014@fernhill.test"), fill(t("name"), "Ignatius Okonkwo-Bellweather"), fill(t("address"), "Flat 3, 14 Fixture Lane"), fill(t("town"), "Little Snoring-on-Fixture"), fill(t("postcode"), "FX1 4TE")],
      assertion: "no [aria-invalid=true]; [data-test=continue] is enabled",
      check: (page, c) => until(c.assertTimeout, async () => ((await page.locator("[aria-invalid=true]").count()) ? "a field is marked invalid" : (await page.locator(t("continue")).isEnabled()) ? null : "[data-test=continue] is disabled")) },
    { name: "Choose standard delivery", short: "Delivery", action: "click [data-test=continue]; check [data-test=ship-standard]",
      ops: [click(t("continue")), (page, c) => page.check(t("ship-standard"), { timeout: c.actionTimeout })],
      assertion: "[data-test=total] has text '£38.50'", check: hasText(t("total"), "£38.50"), mark: t("ship-standard") },
    { name: "Enter test card", short: "Card", action: "click [data-test=continue]; fill test card (fixture stub)",
      ops: [click(t("continue")), fill(t("card-number"), "4242 4242 4242 4242"), fill(t("card-expiry"), "12 / 29"), fill(t("card-cvc"), "123")],
      assertion: "[data-test=card-ok] is visible", check: visible(t("card-ok")) },
    { name: "Review and pay", short: "Pay", action: "click [data-test=continue]; click [data-test=pay]", ops: [click(t("continue")), click(t("pay"))],
      assertion: "click resolves; POST /api/orders is sent",
      check: (_page, c) => until(c.assertTimeout, async () => (c.sent("POST", "/api/orders") ? null : "POST /api/orders was not sent")), mark: t("pay") },
    { name: "See order confirmation", short: "Confirmed", action: "page.waitForURL('#/order/confirmed')",
      ops: [(page, c) => page.waitForURL(/#\/order\/confirmed$/, { timeout: c.actionTimeout })],
      assertion: "heading 'Order FX-000418 confirmed' is visible", check: hasText("h1", "Order FX-000418 confirmed") },
  ] satisfies JourneyStep[] as JourneyStep[],
};
