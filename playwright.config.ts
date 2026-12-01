import { defineConfig, devices } from "@playwright/test";

// Runs against the production build served by the real Worker with local D1. Fixture mode only: no API key is ever set here.
// The local database keeps sample workspaces for a day and refuses new ones past 400, so each run starts by clearing them.
// Ports: the app on 8789 (wrangler inspector 9239). The runner test starts the owned fixture app on 8799 itself.
const PORT = 8789;
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  timeout: 60_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
  // E2E_BASE_URL points the same tests at a deployed site (no local server is started).
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: `node scripts/ensure-dev-vars.mjs && npm run build && npm run migrate:local && npm run e2e:clean && wrangler dev --port ${PORT} --inspector-port 9239`,
    url: `http://localhost:${PORT}/`, reuseExistingServer: !!process.env.CP_REUSE, timeout: 120_000,
  },
});
