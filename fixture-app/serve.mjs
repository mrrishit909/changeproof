// Static server plus canned API for the owned fixture app. Binds to loopback only. Usage: node fixture-app/serve.mjs [port]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 8799);
const dir = new URL("./", import.meta.url);
const FILES = { "/": ["index.html", "text/html"], "/style.css": ["style.css", "text/css"], "/app.js": ["app.js", "text/javascript"] };
const API = {
  "GET /api/stock/KET-16-MOSS": [200, { stock: 12 }],
  "POST /api/basket/lines": [201, { lines: 1 }],
  "GET /api/basket": [200, { lines: [{ sku: "KET-16-MOSS", qty: 1, total: 3400 }] }],
  "POST /api/address/validate": [200, { ok: true }],
  "GET /api/delivery/options": [200, { options: [
    { id: "standard", label: "Standard, 3 to 5 working days", price: 450, available: true },
    { id: "next", label: "Next working day", price: 795, available: true },
    { id: "locker", label: "Locker collection (not available for FX1)", price: null, available: false }] }],
  "PUT /api/basket/delivery": [200, { ok: true }],
  "POST /api/pay/tokenize": [200, { token: "tok_fixture_stub" }],
  "POST /api/orders": [201, { id: "FX-000418" }, 900],   // canned processing delay so the Processing state is observable
  "GET /api/promo/active": [200, { threshold: 4000 }],
};
createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://fixture");
  const file = FILES[pathname];
  if (file) { res.writeHead(200, { "Content-Type": `${file[1]}; charset=utf-8`, "Cache-Control": "no-store" }); return res.end(readFileSync(new URL(file[0], dir))); }
  const hit = API[`${req.method} ${pathname}`];
  req.resume();
  if (!hit) { res.writeHead(404, { "Content-Type": "application/json" }); return res.end('{"error":"not found"}'); }
  setTimeout(() => {
    res.writeHead(hit[0], { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(hit[1]));
  }, hit[2] ?? 0);
}).listen(port, "127.0.0.1", () => console.log(`fixture app (owned test fixture) on http://127.0.0.1:${port}`));
