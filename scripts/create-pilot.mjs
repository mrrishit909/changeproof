// Creates a pilot workspace with one owner and prints the invite code ONCE. Only its SHA-256 hash is stored.
// Usage: node scripts/create-pilot.mjs "Workspace name" "Owner name" [--origin https://preview.customer.example] [--remote]
// --origin: an owned preview deployment this workspace's runs may have targeted (the fixture app is always allowed).
// Local D1 by default. --remote writes to the deployed database and needs wrangler to be signed in.
// Follows bidpilot's scripts/create-pilot.mjs.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2), remote = args.includes("--remote");
const oi = args.indexOf("--origin"), originArg = oi >= 0 ? args[oi + 1] : null;
const [name, owner] = args.filter((a, i) => !a.startsWith("--") && !(oi >= 0 && i === oi + 1));
if (!name || !owner || (oi >= 0 && !originArg)) { console.error('usage: node scripts/create-pilot.mjs "Workspace name" "Owner name" [--origin https://preview.customer.example] [--remote]'); process.exit(1); }
let origins = null;
if (originArg) {
  let u; try { u = new URL(originArg); } catch { u = null; }
  if (!u || u.origin !== originArg || u.protocol !== "https:") { console.error("--origin must be a bare https origin, for example https://preview.customer.example"); process.exit(1); }
  origins = JSON.stringify([u.origin]);
}
const q = (s) => (s === null ? "NULL" : `'${String(s).slice(0, 200).replace(/'/g, "''")}'`);   // SQL string literal
const ws = `pilot_${randomBytes(6).toString("hex")}`, member = `m_${randomBytes(6).toString("hex")}`;
const code = randomBytes(18).toString("base64url");                    // 144 bits
const hash = createHash("sha256").update(code).digest("hex");
const now = new Date().toISOString();
const sql = `INSERT INTO workspaces (id, name, kind, created_at, expires_at, allowed_origins) VALUES (${q(ws)}, ${q(name)}, 'pilot', ${q(now)}, NULL, ${q(origins)});
INSERT INTO members (workspace_id, id, display_name, role, invite_hash) VALUES (${q(ws)}, ${q(member)}, ${q(owner)}, 'owner', ${q(hash)});`;
try {
  // CHANGEPROOF_PERSIST points a local run at a specific wrangler state directory.
  const where = remote ? ["--remote"] : ["--local", ...(process.env.CHANGEPROOF_PERSIST ? ["--persist-to", process.env.CHANGEPROOF_PERSIST] : [])];
  execFileSync("npx", ["wrangler", "d1", "execute", "changeproof", ...where, "--yes", "--command", sql], { stdio: ["ignore", "pipe", "pipe"] });
} catch (e) { console.error("wrangler d1 execute failed:\n" + (e.stderr?.toString() || e.message)); process.exit(1); }
console.log(`Pilot workspace created in the ${remote ? "REMOTE" : "local"} database.
  Workspace ID: ${ws}
  Owner:        ${owner}
  Invite code:  ${code}
  Extra origin: ${originArg ?? "none (fixture app only)"}
The invite code is shown only now. Send both values to the owner; they sign in at /login.
The workspace starts empty. Its runner secret is shown to the owner on the Runs screen after sign-in.`);
