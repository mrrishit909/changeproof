// Seeds a disposable demo workspace on a running local server and proves the seed is repeatable.
// Usage: npm run dev (or preview) in one terminal, then: npm run seed [-- http://localhost:8789]
const base = process.argv[2] ?? "http://localhost:8789";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) { console.error("seed refuses anything but a local server"); process.exit(1); }
const start = await fetch(`${base}/api/demo/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
if (!start.ok) { console.error(`demo start failed: ${start.status} ${await start.text()}`); process.exit(1); }
const cookie = start.headers.get("set-cookie").split(";")[0];
const a = await start.json();
const reset = await fetch(`${base}/api/demo/reset`, { method: "POST", headers: { Cookie: cookie } });
const b = await reset.json();
const same = JSON.stringify(a.counts) === JSON.stringify(b.counts);
console.log(`workspace ${a.workspace_id}`, a.counts, same ? "seed is repeatable: reset gave the same counts" : "MISMATCH after reset");
process.exit(same ? 0 : 1);
