import { defineConfig } from "vitest/config";

// Static frontend only. The Worker (worker/index.ts) is bundled by wrangler and serves dist/.
export default defineConfig({
  build: { outDir: "dist", target: "es2022" },
  test: { include: ["worker/**/*.test.ts", "shared/**/*.test.ts", "runner/**/*.test.ts"] },
});
