// First-load budget: the entry script, its modulepreloads and the stylesheets index.html names,
// brotli-compressed (what the server sends). Fails CI when they outgrow BUDGET_KB, so a heavy library
// pulled back into the main graph (streamdown, shiki, vega, an i18n file) is caught there, not by users.
// The budget is today's size plus a little room (524 KB on 2026-12-21, from 699 KB): lower it as more
// leaves the first load. node scripts/bundle-budget.mjs [dist]
import { readFileSync } from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const BUDGET_KB = 550;
const dist = path.resolve(process.argv[2] || new URL("../dist", import.meta.url).pathname);
const html = readFileSync(path.join(dist, "index.html"), "utf8");
const files = [...html.matchAll(/<(?:script[^>]+src|link[^>]+href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
let raw = 0;
let br = 0;
for (const f of files) {
  const data = readFileSync(path.join(dist, f));
  raw += data.length;
  br += brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 10 } }).length;
}
const kb = (n) => Math.round(n / 1024);
console.log(`first load: ${files.length} files, ${kb(raw)} KB raw, ${kb(br)} KB brotli (budget ${BUDGET_KB} KB)`);
if (kb(br) > BUDGET_KB) {
  console.error("over budget: something heavy joined the first-load graph (vite build output lists the chunks)");
  process.exit(1);
}
