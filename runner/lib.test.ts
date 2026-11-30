import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RunnerRefusal, cleanError, parseArgs, pool, resolveTarget, sameOrigin, type Config } from "./lib";

const config = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8")) as Config;

describe("acceptance: an off-allow-list target is refused (runner)", () => {
  it("resolves only keys that are configured; a URL, an unknown key or an unconfigured preview is refused", () => {
    expect(resolveTarget(config, "fixture")).toMatchObject({ origin: "http://127.0.0.1:8799", kind: "fixture" });
    for (const bad of ["https://example.com", "http://127.0.0.1:8799", "production", "__proto__", "constructor", "preview"]) expect(() => resolveTarget(config, bad)).toThrow(RunnerRefusal);
    expect(() => resolveTarget({ ...config, targets: { x: { origin: "https://shop.example/path", kind: "owned-preview" } } }, "x")).toThrow(/bare http/);
  });
  it("the command line cannot carry a URL, a script or an unknown flag", () => {
    expect(parseArgs(["--build", "2304", "--profile", "phone-390"])).toMatchObject({ target: "fixture", build: "2304", profile: "phone-390" });
    for (const argv of [["--target", "https://evil.example"], ["--url", "http://x"], ["--build", "2304; rm -rf /"], ["--import", "http://localhost:8789"], ["--script", "alert(1)"], ["--profile", "tablet"], ["--workspace", "a b"], ["--build"]])
      expect(() => parseArgs(argv)).toThrow(RunnerRefusal);
  });
  it("the browser-level check keeps every request on the allowed origin", () => {
    expect(sameOrigin("http://127.0.0.1:8799/api/orders", "http://127.0.0.1:8799")).toBe(true);
    for (const u of ["http://127.0.0.1:8800/", "https://127.0.0.1:8799/", "http://localhost:8799/", "http://127.0.0.1:8799.evil.example/", "not a url"]) expect(sameOrigin(u, "http://127.0.0.1:8799")).toBe(false);
  });
});

describe("runner limits", () => {
  it("never runs more browsers at once than the bound, and caps the bound itself at 4", async () => {
    let active = 0, peak = 0;
    const work = async () => { peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 5)); active--; };
    await pool(Array.from({ length: 12 }), 2, work);
    expect(peak).toBe(2);
    peak = 0;
    await pool(Array.from({ length: 12 }), 99, work);
    expect(peak).toBe(4);
  });
  it("keeps the first line of a browser error and the line naming the intercepting element", () => {
    const e = new Error('page.click: Timeout 2000ms exceeded.\nCall log:\n  - waiting for locator\n  - <div class="promo-bar">…</div> intercepts pointer events\n  - retrying click action');
    expect(cleanError(e)).toBe('page.click: Timeout 2000ms exceeded. <div class="promo-bar">…</div> intercepts pointer events');
  });
});

describe("only a reviewed journey runs", () => {
  it("the committed journey source matches its review record", async () => {
    const { createHash } = await import("node:crypto");
    const reviews = JSON.parse(readFileSync(new URL("./journeys/reviews.json", import.meta.url), "utf8"));
    const r = reviews["guest-checkout-1-item-card"];
    expect(createHash("sha256").update(readFileSync(new URL(`../${r.file}`, import.meta.url))).digest("hex")).toBe(r.sha256);
    expect(r.reviewed_commit).toMatch(/^[0-9a-f]{7,40}$/);
  });
});

describe("walkthrough", () => {
  it("the standalone file is the served page with its assets inlined, and makes no network request", async () => {
    // @ts-expect-error plain .mjs build script, no types
    const { standalone } = await import("../scripts/build-walkthrough.mjs");
    const file = readFileSync(new URL("../walkthrough/standalone.html", import.meta.url), "utf8");
    expect(file).toBe(standalone());
    expect(file).not.toMatch(/https?:\/\/|fetch\(|XMLHttpRequest|WebSocket|localStorage|<link|src=/);
  });
});
