// Checks every local href/src in docs/**/*.html resolves to a file (X.html may come from X.md: Jekyll
// renders docs/*.md on GitHub Pages) and every same-page #anchor exists. Exits 1 on a broken link.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const docs = fileURLToPath(new URL("../../docs/", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const exists = (p) => existsSync(p) && (statSync(p).isFile() || existsSync(join(p, "index.html")))
  || (p.endsWith(".html") && existsSync(p.slice(0, -5) + ".md"));

let bad = 0, n = 0;
for (const file of walk(docs).filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(file, "utf8");
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, url] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    if (/^(https?:|mailto:|data:|\/\/)/.test(url)) continue;
    n++;
    const [path, hash] = url.split("#");
    const target = path ? join(path.startsWith("/") ? docs : dirname(file), path.split("?")[0]) : file;
    if (!exists(target)) { bad++; console.log(`${relative(docs, file)}: missing ${url}`); continue; }
    if (hash && !path && !ids.has(hash)) { bad++; console.log(`${relative(docs, file)}: no #${hash}`); }
  }
}
console.log(`${n} local links checked, ${bad} broken`);
process.exit(bad ? 1 : 0);
