// Writes walkthrough/standalone.html: the /walkthrough page with its stylesheet and script inlined, so the one file
// opens from disk with no network requests. Run after editing public/walkthrough.{html,css,js}: node scripts/build-walkthrough.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), "utf8");
export function standalone() {
  return read("walkthrough.html")
    .replace('<link rel="stylesheet" href="/walkthrough.css">', () => `<style>\n${read("walkthrough.css")}</style>`)
    .replace('<script src="/walkthrough.js"></script>', () => `<script>\n${read("walkthrough.js")}</script>`);
}
if (import.meta.url === `file://${process.argv[1]}`) { writeFileSync(new URL("../walkthrough/standalone.html", import.meta.url), standalone()); console.log("wrote walkthrough/standalone.html"); }
