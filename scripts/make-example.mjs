// Produces the committed example output: the demo's release report export for the fixed build, from a LOCAL server.
// Usage: npm run preview (in another terminal), then: node scripts/make-example.mjs [http://localhost:8789]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
const base = process.argv[2] ?? "http://localhost:8789";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) { console.error("refuses anything but a local server"); process.exit(1); }
let cookie = "";
const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
};
cookie = (await call("POST", "/api/demo/start", {})).headers.get("set-cookie").split(";")[0];
const wait = async (id) => { for (let i = 0; i < 50; i++) { const j = (await (await call("GET", `/api/jobs/${id}`)).json()).job; if (!["queued", "running"].includes(j.status)) return j; await new Promise((r) => setTimeout(r, 100)); } throw new Error("job did not finish"); };
await wait((await (await call("POST", "/api/reruns", { idempotency_key: "example-rerun-0001", build: "2305" })).json()).job.id);
await call("POST", "/api/releases/2305/decision", { version: 1, decision: "approved", baseline_build: "2291" });
await call("POST", "/api/reports", { idempotency_key: "example-report-0001", before: "2291", after: "2305", expires_in_days: 1 });
const zip = Buffer.from(await (await call("GET", "/api/reports/example-report-0001/export.zip")).arrayBuffer());
const out = new URL("../examples/", import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("changeproof-report-2305.zip", out), zip);
rmSync(new URL("changeproof-report-2305/", out), { recursive: true, force: true });
execFileSync("unzip", ["-q", "-o", new URL("changeproof-report-2305.zip", out).pathname, "-d", out.pathname]);
console.log(`wrote examples/changeproof-report-2305.zip (${zip.length} bytes) and the same folder unpacked`);
