// Creates .dev.vars with random local SESSION_SECRET and IMPORT_SECRET values when they are missing. Never writes an API key.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const f = new URL("../.dev.vars", import.meta.url);
const have = existsSync(f) ? readFileSync(f, "utf8") : "";
for (const name of ["SESSION_SECRET", "IMPORT_SECRET"]) if (!new RegExp(`^${name}=`, "m").test(have)) { appendFileSync(f, `${name}=${randomBytes(32).toString("hex")}\n`); console.log(`added a local ${name} to .dev.vars`); }
