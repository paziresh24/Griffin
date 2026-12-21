#!/usr/bin/env node
// What is still one-language in the UI. Counts (and with --list, every place) of:
//   a  web t("…") keys with no English entry
//   b  English entries (web and server) that still hold Persian letters
//   c  Persian literals in apps/web/src and apps/server/src that reach no t()/tr() — a prompt for a
//      model, a pattern that parses typed text, a log line or a line marked «i18n-ignore» do not count
//   d  English words the Persian UI shows as they are: JSX text, title/placeholder/aria-label/label
//      props and t() keys with no Persian (product and tech names allowed)
// Usage: node scripts/i18n-audit.mjs [--list[=a,b,c,d]] [--json] [--files=<substring>]
// Marks in code: «i18n-ignore» on a line (or the line's literal spans it), «i18n-ignore-start/-end»
// around a block, «i18n-ignore-file» near the top of a file (a prompt module); «i18n-dynamic-start/-end»
// around a table translated where it is used (each value must have its English entry).
// The CI checks live in apps/web/test/i18n.test.mjs and apps/server/test/i18n.test.mjs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "rolldown/parseAst";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PERSIAN = /[\u0600-\u06FF]/;
const args = process.argv.slice(2);
const listArg = args.find((a) => a.startsWith("--list"));
const listed = listArg ? new Set((listArg.split("=")[1] || "a,b,c,d").split(",")) : new Set();

function files(dir, re = /\.(jsx?|mjs)$/) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "i18n" ? [] : files(p, re);
    return re.test(e.name) ? [p] : [];
  });
}
const rel = (f) => path.relative(root, f).split(path.sep).join("/");
const readMap = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => [rel(path.join(dir, f)), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))]) : []);

const webSrc = path.join(root, "apps/web/src");
const serverSrc = path.join(root, "apps/server/src");
const modulesDir = path.join(root, "modules");
const webFiles = [...files(webSrc), ...(fs.existsSync(modulesDir) ? fs.readdirSync(modulesDir).flatMap((m) => files(path.join(modulesDir, m, "web"))) : [])];
const only = args.find((x) => x.startsWith("--files="))?.slice(8);
const serverFiles0 = [...files(serverSrc), ...(fs.existsSync(modulesDir) ? fs.readdirSync(modulesDir).flatMap((m) => files(path.join(modulesDir, m, "server"))) : [])];
const serverFiles = only ? serverFiles0.filter((f) => rel(f).includes(only)) : serverFiles0;
const webMaps = readMap(path.join(webSrc, "i18n/en"));
const serverMaps = readMap(path.join(serverSrc, "i18n/en"));
const webEn = Object.assign({}, ...webMaps.map(([, m]) => m));
const serverEn = Object.assign({}, ...serverMaps.map(([, m]) => m));

// Names and words that are the same in both languages, and language names shown in their own script.
export const ALLOW_PERSIAN_IN_EN = ["فارسی"];
const TECH = new Set(("Griffin Claude Code Anthropic OpenAI ChatGPT Codex GPT Gemini Google Antigravity Ultra Pro Max Plus Business Kimi Kiro Qwen DeepSeek GLM Ollama OpenRouter OpenCode Go Zen Cursor Qoder Synthetic MiMo Xiaomi Flash vLLM LM Studio Telegram Bale Bot Telethon GitLab GitHub Git Infisical Grafana Prometheus Kubernetes Docker NSIN Arvan Vazirmatn Nova MCP API ACP SDK CLI SSH HTTP HTTPS SOCKS URL JSON YAML CSV PDF PNG SVG DNS VPN IP TLS SSL OAuth TOTP WebAuthn Passkey PWA iOS Android macOS Windows Linux Chrome Firefox Safari Haiku Sonnet Opus Fable Hydrogen Neon Carbon Lite Auto Ultimate Performance Efficient Enter Shift Tab Esc Ctrl Cmd Alt Space Backspace Whisper Groq Jira Confluence Slack Notion Sentry Vega Lite KB MB GB TB ms OK Mermaid Markdown README CLAUDE.md AGENTS.md").split(" "));

// What a literal sits in: walk the AST keeping the ancestor chain.
function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== "string") return;
  visit(node, parents);
  const next = [...parents, node];
  for (const key of Object.keys(node)) {
    if (key === "start" || key === "end" || key === "type") continue;
    const v = node[key];
    if (Array.isArray(v)) v.forEach((x) => x && typeof x === "object" && walk(x, visit, next));
    else if (v && typeof v === "object" && typeof v.type === "string") walk(v, visit, next);
  }
}
const calleeName = (n) => (n.callee?.type === "Identifier" ? n.callee.name : n.callee?.type === "MemberExpression" ? `${n.callee.object?.name || ""}.${n.callee.property?.name || ""}` : "");
const TRANSLATE = new Set(["t", "tr"]);
// Not shown to a person: logs, errors thrown for code, patterns.
const QUIET = /^(console\.\w+|RegExp|\.test|\.match|\.replace|\.includes|\.startsWith|\.endsWith|\.split|\.indexOf)$/;

function lineOf(text, offset) {
  let n = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

const dynamicKeys = [];
/** Persian literals of one file that no t()/tr() covers. */
function untranslated(file) {
  const text = fs.readFileSync(file, "utf8");
  if (!PERSIAN.test(text)) return [];
  const lines = text.split("\n");
  if (/i18n-ignore-file/.test(lines.slice(0, 40).join("\n"))) return [];
  let ast;
  try {
    ast = parseAst(text, { lang: file.endsWith(".jsx") ? "jsx" : "js" });
  } catch (error) {
    return [{ file: rel(file), line: 0, text: `parse error: ${error.message.slice(0, 80)}` }];
  }
  // Regions between «i18n-ignore-start» and «i18n-ignore-end» comments (a prompt, a table of patterns).
  // Regions between «i18n-dynamic-start» and «i18n-dynamic-end»: a table whose values are translated
  // where they are used (tr(LABELS[k])); each value still needs its English entry (reported under a).
  const regions = (tag) => {
    const out = [];
    let open = null;
    lines.forEach((l, i) => {
      if (l.includes(`${tag}-start`)) open = i + 1;
      if (l.includes(`${tag}-end`) && open) out.push([open, i + 1]), (open = null);
    });
    return out;
  };
  const ignored = regions("i18n-ignore");
  const dynamic = regions("i18n-dynamic");
  const out = [];
  walk(ast, (node, parents) => {
    let value = null;
    if (node.type === "Literal" && typeof node.value === "string") value = node.value;
    else if (node.type === "TemplateLiteral") value = node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("${}");
    else if (node.type === "JSXText") value = node.value;
    else if (node.type === "Literal" && node.regex) return;
    if (!value || !PERSIAN.test(value)) return;
    if (parents.some((p) => p.type === "TemplateLiteral")) return; // counted as its template
    const line = lineOf(text, node.start);
    const endLine = lineOf(text, node.end);
    for (let l = line; l <= endLine; l++) if (/i18n-ignore/.test(lines[l - 1] || "")) return;
    if (/i18n-ignore/.test(lines[line - 2] || "") && /i18n-ignore-next/.test(lines[line - 2] || "")) return;
    if (ignored.some(([a, b]) => line >= a && line <= b)) return;
    if (dynamic.some(([a, b]) => line >= a && line <= b)) {
      if (node.type === "Literal") dynamicKeys.push({ file: rel(file), line, text: node.value });
      return;
    }
    for (let i = parents.length - 1; i >= 0; i--) {
      const p = parents[i];
      if (p.type === "CallExpression" || p.type === "NewExpression") {
        const name = calleeName(p);
        if (TRANSLATE.has(name)) return;
        if (QUIET.test(name) || QUIET.test(name.replace(/^[^.]*/, ""))) return;
      }
      if (p.type === "ImportDeclaration" || p.type === "ExportAllDeclaration") return;
    }
    out.push({ file: rel(file), line, text: value.replace(/\s+/g, " ").trim().slice(0, 100) });
  });
  return out;
}

// a: t("…") keys with no English.
const T_CALL = /\bt\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)(?:\s*,\s*\{\s*ctx:\s*"(\w+)")?/g;
const TR_CALL = /\btr\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)(?:\s*,\s*\{\s*ctx:\s*"(\w+)")?/g;
const unquote = (lit) => (lit[0] === "`" ? lit.slice(1, -1) : JSON.parse(lit[0] === "'" ? `"${lit.slice(1, -1).replace(/"/g, '\\"')}"` : lit));
function missingKeys(list, re, map) {
  const out = [];
  for (const file of list) {
    for (const [, lit, ctx] of fs.readFileSync(file, "utf8").matchAll(re)) {
      const key = unquote(lit) + (ctx ? `|${ctx}` : "");
      if (PERSIAN.test(key) && !map[key]) out.push({ file: rel(file), text: key });
    }
  }
  return out;
}
const a = [...missingKeys(webFiles, T_CALL, webEn), ...missingKeys(serverFiles, TR_CALL, serverEn)];
const missingDynamic = () => dynamicKeys.filter((k) => !(k.file.startsWith("apps/web") || k.file.includes("/web/") ? webEn : serverEn)[k.text]);

// b: English values with Persian letters.
const b = [...webMaps, ...serverMaps].flatMap(([file, map]) =>
  Object.entries(map)
    .filter(([, v]) => PERSIAN.test(ALLOW_PERSIAN_IN_EN.reduce((s, w) => s.split(w).join(""), String(v))))
    .map(([k, v]) => ({ file, text: `${k} → ${v}` })),
);

// c: Persian literals outside translation.
const cWeb = webFiles.filter((f) => !f.endsWith(path.join("src", "i18n.js"))).flatMap(untranslated);
const cServer = serverFiles.filter((f) => !f.endsWith(path.join("src", "i18n.mjs"))).flatMap(untranslated);
a.push(...missingDynamic());

// d: English shown to a Persian reader.
const UI_PROPS = new Set(["title", "placeholder", "aria-label", "label", "alt"]);
const englishWords = (s) => (String(s).match(/[A-Za-z][A-Za-z'’]+/g) || []).filter((w) => !TECH.has(w) && w.length > 2);
const looksLikeCode = (s) => /[_/\\=<>{}$#@]|\.\w|^\W*$|^[a-z]+(-[a-z]+)+$|^[a-z]+[A-Z]/.test(s);
function englishInFa(file) {
  const text = fs.readFileSync(file, "utf8");
  if (!/\.jsx$/.test(file)) {
    return [...text.matchAll(T_CALL)].map(([, lit]) => unquote(lit)).filter((k) => !PERSIAN.test(k) && englishWords(k).length && !looksLikeCode(k)).map((k) => ({ file: rel(file), line: 0, text: k }));
  }
  let ast;
  try {
    ast = parseAst(text, { lang: "jsx" });
  } catch {
    return [];
  }
  const out = [];
  walk(ast, (node, parents) => {
    let value = null;
    if (node.type === "JSXText") value = node.value.trim();
    else if (node.type === "Literal" && typeof node.value === "string" && parents.at(-1)?.type === "JSXAttribute" && UI_PROPS.has(parents.at(-1).name?.name)) value = node.value;
    else if (node.type === "Literal" && typeof node.value === "string" && parents.at(-1)?.type === "CallExpression" && calleeName(parents.at(-1)) === "t" && parents.at(-1).arguments[0] === node && !PERSIAN.test(node.value)) value = node.value;
    if (!value || PERSIAN.test(value) || looksLikeCode(value) || !englishWords(value).length) return;
    const line = lineOf(text, node.start);
    if (/i18n-ignore/.test(text.split("\n")[line - 1] || "")) return;
    out.push({ file: rel(file), line, text: value.slice(0, 80) });
  });
  return out;
}
const d = webFiles.flatMap(englishInFa);

const counts = { a: a.length, b: b.length, cWeb: cWeb.length, cServer: cServer.length, d: d.length };
if (args.includes("--json")) {
  console.log(JSON.stringify({ counts, a, b, cWeb, cServer, d }, null, 1));
} else {
  console.log(`a  t() keys without English        ${counts.a}`);
  console.log(`b  English values with Persian      ${counts.b}`);
  console.log(`c  untranslated Persian, web        ${counts.cWeb}`);
  console.log(`c  untranslated Persian, server     ${counts.cServer}  (${new Set(cServer.map((x) => x.file)).size} files)`);
  console.log(`d  English words in the Persian UI  ${counts.d}`);
  const show = (tag, rows) => listed.has(tag) && rows.forEach((r) => console.log(`${tag} ${r.file}${r.line ? `:${r.line}` : ""}  ${r.text}`));
  show("a", a);
  show("b", b);
  show("c", [...cWeb, ...cServer]);
  show("d", d);
}
