// The server speaks the reader's language (src/i18n.mjs): what it says to a person has English, the
// English has no Persian left in it, and a new Persian line that reaches a person cannot slip in untranslated.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideInstallLanguage, preferredLang, requestLang, tr, withLang } from "../src/i18n.mjs";
import { langShell } from "../src/shell.mjs";
import { setConfigOverrides } from "../src/env.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "..", "src");
const repo = path.join(here, "..", "..", "..");
const PERSIAN = /[؀-ۿ]/;
// Language names are written in their own script on purpose.
const ALLOW = ["فارسی"];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "i18n" ? [] : files(path.join(dir, e.name))) : /\.mjs$/.test(e.name) ? [path.join(dir, e.name)] : []);
}
const enDir = path.join(src, "i18n", "en");
const enFiles = fs.readdirSync(enDir).filter((f) => f.endsWith(".json")).map((f) => [f, JSON.parse(fs.readFileSync(path.join(enDir, f), "utf8"))]);
const en = Object.assign({}, ...enFiles.map(([, map]) => map));
const TR_CALL = /\btr\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)(?:\s*,\s*\{\s*ctx:\s*"(\w+)")?/g;
const unquote = (lit) => (lit[0] === "`" ? lit.slice(1, -1) : JSON.parse(lit[0] === "'" ? `"${lit.slice(1, -1).replace(/"/g, '\\"')}"` : lit));

test("tr: Persian is the key, English when the reader's language is English, placeholders filled", () => {
  const [key] = Object.keys(en);
  assert.equal(tr(key, undefined, "fa"), key);
  assert.equal(tr(key, undefined, "en"), en[key]);
  assert.equal(tr("نامعلوم {x}", { x: 3 }, "en"), "نامعلوم 3"); // no entry: the Persian, never a blank
  assert.equal(withLang("en", () => tr(key)), en[key]);
  assert.equal(withLang("fa", () => tr(key)), key);
});

test("language of a request, a browser and the first setup", () => {
  assert.equal(preferredLang("fa-IR,fa;q=0.9,en-US;q=0.8"), "fa");
  assert.equal(preferredLang("en-US,en;q=0.9,fa;q=0.8"), "en");
  assert.equal(preferredLang("de-DE,de;q=0.9"), null);
  assert.equal(preferredLang("de;q=0.9,fa;q=0.5"), "fa");
  assert.equal(preferredLang(""), null);
  const req = (cookie) => ({ req: { header: (h) => (h === "cookie" ? cookie : undefined) } });
  assert.equal(requestLang(req("a=1; griffin.lang=en")), "en");
  assert.equal(requestLang(req("")), "fa"); // no pick, no LANGUAGE: Persian, as before

  let saved = {};
  setConfigOverrides(() => saved);
  const config = { set: (patch) => (saved = { ...saved, ...patch }) };
  try {
    assert.equal(decideInstallLanguage({ config, tz: "Asia/Tehran" }), "fa");
    saved = {};
    assert.equal(decideInstallLanguage({ config, tz: "UTC", setupDone: true }), "fa"); // set up before: stays Persian
    saved = {};
    assert.equal(decideInstallLanguage({ config, tz: "UTC" }), null); // waits for the first browser
    assert.equal(decideInstallLanguage({ config, tz: "UTC", acceptLanguage: "de-DE" }), "en");
    assert.equal(decideInstallLanguage({ config, tz: "Asia/Tehran" }), null); // decided once
    assert.equal(saved.LANGUAGE, "en");
    assert.equal(requestLang(req("")), "en");
  } finally {
    setConfigOverrides(null);
  }
  assert.match(langShell('<html lang="fa" dir="rtl" class="dark">', "en"), /<html lang="en" dir="ltr" class="dark">/);
});

test("every tr() key and every value of a translated table has English", () => {
  const missing = [];
  for (const file of files(src)) {
    const text = fs.readFileSync(file, "utf8");
    for (const [, lit, ctx] of text.matchAll(TR_CALL)) {
      const key = unquote(lit) + (ctx ? `|${ctx}` : "");
      if (PERSIAN.test(key) && !en[key]) missing.push(`${path.relative(src, file)}: ${key}`);
    }
    // i18n-dynamic-start … -end: a table translated where it is used (tr(LABELS[k])).
    for (const [, block] of text.matchAll(/i18n-dynamic-start([\s\S]*?)i18n-dynamic-end/g)) {
      for (const [lit] of block.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
        const key = JSON.parse(lit);
        if (PERSIAN.test(key) && !en[key]) missing.push(`${path.relative(src, file)} (table): ${key}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("English has no Persian letters left (web and server)", () => {
  const web = path.join(repo, "apps", "web", "src", "i18n", "en");
  const maps = [...enFiles.map(([f, m]) => [`server/${f}`, m]), ...fs.readdirSync(web).filter((f) => f.endsWith(".json")).map((f) => [`web/${f}`, JSON.parse(fs.readFileSync(path.join(web, f), "utf8"))])];
  const bad = maps.flatMap(([file, map]) => Object.entries(map).filter(([, v]) => PERSIAN.test(ALLOW.reduce((s, w) => s.split(w).join(""), String(v)))).map(([k]) => `${file}: ${k}`));
  assert.deepEqual(bad, []);
});

test("no Persian key has two different English values", () => {
  const seen = new Map();
  const clashes = [];
  for (const [file, map] of enFiles) {
    for (const [key, value] of Object.entries(map)) {
      const prev = seen.get(key);
      if (prev && prev.value !== value) clashes.push(`${key}: ${prev.file} "${prev.value}" ≠ ${file} "${value}"`);
      else if (!prev) seen.set(key, { file, value });
    }
  }
  assert.deepEqual(clashes, []);
});

// Every Persian literal on the server either goes through tr() or says why not (a prompt, a pattern
// that reads typed text: «i18n-ignore»). scripts/i18n-audit.mjs parses the code; it needs rolldown,
// which the web build installs.
test("no Persian text reaches a person untranslated", (t) => {
  let report;
  try {
    report = JSON.parse(execFileSync(process.execPath, [path.join(repo, "scripts", "i18n-audit.mjs"), "--json"], { encoding: "utf8", maxBuffer: 64 << 20 }));
  } catch (error) {
    if (/rolldown/.test(String(error.stderr || error.message))) return t.skip("rolldown is not installed");
    throw error;
  }
  assert.deepEqual(report.cServer.map((r) => `${r.file}:${r.line} ${r.text}`), []);
  assert.deepEqual(report.a.map((r) => `${r.file} ${r.text}`), []);
});
