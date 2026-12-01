#!/usr/bin/env bash
# First deploy and redeploy of ChangeProof to Cloudflare (one Worker with static assets, one D1 database).
# Idempotent: safe to run again. Never prints a secret value. Makes no model call and sets no API key.
# Usage: scripts/deploy.sh            (needs `npx wrangler login` first)
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=changeproof
say() { printf '%s\n' "$*"; }

# 1. Refuse to run when not logged in.
if ! npx wrangler whoami >/dev/null 2>&1; then
  say "Not logged in to Cloudflare. Run: npx wrangler login"; exit 1
fi

# 2. Tests gate the release. Fixtures only.
npm run typecheck
npm test
npm run build

# 3. Create the D1 database if it is missing and write its id into wrangler.jsonc.
DB_ID=$(npx wrangler d1 list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).find(x=>x.name===process.argv[1]);process.stdout.write(d?d.uuid:"")})' "$NAME")
if [ -z "$DB_ID" ]; then
  say "Creating D1 database $NAME"
  npx wrangler d1 create "$NAME" >/dev/null
  DB_ID=$(npx wrangler d1 list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=JSON.parse(s).find(x=>x.name===process.argv[1]);process.stdout.write(d?d.uuid:"")})' "$NAME")
fi
[ -n "$DB_ID" ] || { say "Could not find or create the D1 database."; exit 1; }
node -e 'const fs=require("fs"),f="wrangler.jsonc",s=fs.readFileSync(f,"utf8"),n=s.replace(/"database_id": "[0-9a-f-]{36}"/,`"database_id": "${process.argv[1]}"`);if(n!==s)fs.writeFileSync(f,n);' "$DB_ID"
say "D1 database $NAME: $DB_ID"

# 4. Apply migrations remotely. Already-applied ones are skipped by wrangler.
npx wrangler d1 migrations apply "$NAME" --remote

# 5. Deploy the Worker first (a secret needs an existing Worker), then set missing secrets without echoing them.
npx wrangler deploy
HAVE=$(npx wrangler secret list 2>/dev/null || true)
for SECRET in SESSION_SECRET IMPORT_SECRET; do
  if printf '%s' "$HAVE" | grep -q "\"$SECRET\""; then
    say "$SECRET is already set (left unchanged)"
  else
    node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' | npx wrangler secret put "$SECRET" >/dev/null
    sleep 30 # a new secret is a new version: let it reach every edge before the route checks
    say "$SECRET was missing: a random value was generated and stored. It was not printed."
  fi
done
# ANTHROPIC_API_KEY is never set here. Live mode is a separate, deliberate step (see DEPLOYMENT.md).

# 6. Check the deployed URL. Pass it as DEPLOY_URL, or it is read from the deployment list.
URL=${DEPLOY_URL:-$(npx wrangler deployments list --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const m=s.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/);process.stdout.write(m?m[0]:"")}catch{}})')}
if [ -z "$URL" ]; then say "Deployed. Set DEPLOY_URL=https://<your-subdomain> and rerun to check the routes."; exit 0; fi
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
say "GET  $URL/                      $(code "$URL/")            (expect 200)"
say "GET  $URL/compare               $(code "$URL/compare")     (expect 200, app shell)"
say "GET  $URL/no-such-page          $(code "$URL/no-such-page") (expect 404)"
say "GET  $URL/api/session           $(code "$URL/api/session") (expect 401 without a session)"
say "POST $URL/api/imports unsigned  $(code -X POST -H 'Content-Type: application/json' -d '{}' "$URL/api/imports") (expect 401)"
say "Done. Record the commit, URL and migration state. No paid call was made."
