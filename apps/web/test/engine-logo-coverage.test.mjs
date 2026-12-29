// Every brand mark the UI or the server names must exist: a name with no mark drew an empty square on the
// «Google AI Ultra» card (owner 2026-12-17: «چرا لوگو نداره؟»), and nothing caught it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACP_LOGO, ENGINE_LOGOS, engineIconSrc, engineLogoId } from "../src/engine-logos.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const named = (text) => [...text.matchAll(/\blogo: "([a-z0-9-]+)"/g)].map((m) => m[1]);

test("every logo the engine wizard, the first-run setup and the server name is a real mark", () => {
  const missing = [];
  for (const file of ["apps/web/src/components/AddEngineDrawer.jsx", "apps/web/src/components/Setup.jsx", "apps/server/src/index.mjs"]) {
    for (const id of named(read(file))) if (!Object.hasOwn(ENGINE_LOGOS, id) && engineLogoId({ logo: id, plan: id }) === null) missing.push(`${file}: ${id}`);
  }
  for (const [agent, id] of Object.entries(ACP_LOGO)) if (!Object.hasOwn(ENGINE_LOGOS, id)) missing.push(`ACP_LOGO.${agent}: ${id}`);
  assert.deepEqual(missing, []);
});

test("every subscription plan of the server shows a mark", () => {
  const plans = [...read("apps/server/src/subscription-auth.mjs").matchAll(/^  "?([a-z0-9-]+)"?: \{ id: "([a-z0-9-]+)", label:/gm)].map((m) => m[2]);
  assert.ok(plans.includes("google-ultra"));
  const blank = plans.filter((plan) => !Object.hasOwn(ENGINE_LOGOS, engineLogoId({ plan }) || ""));
  assert.deepEqual(blank, []);
});

test("Google AI Ultra wears Google's Gemini mark, Gemini CLI keeps its own", () => {
  assert.equal(engineLogoId({ plan: "google-ultra", logo: "gemini" }), "gemini");
  assert.equal(engineLogoId({ plan: "gemini-cli", logo: "geminicli" }), "geminicli");
});

test("sized color SVGs in EngineLogo never emit duplicate width/height XML attributes", () => {
  const src = read("apps/web/src/engine-logos.js");
  assert.match(src, /replace\(\/\\s\(\?:width\|height\)="\[\^"\]\*"\/g/);
});

// Owner 2026-12-22: «هیچ موتور و پروایدری نشه اصلا که آیکون نداشته باشه». Built-ins wear a mark; an API gateway without
// one here asks its own site for its icon (engineIconSrc → /api/engines/:id/icon).
test("every preset the server ships wears a mark or asks its site for an icon, never OpenAI's mark by default", () => {
  const src = read("apps/server/src/index.mjs");
  const block = src.slice(src.indexOf("const OPENAI_PRESETS = ["), src.indexOf("\n];", src.indexOf("const OPENAI_PRESETS = [")));
  const presets = [...block.matchAll(/^\s+(?:\{ )?id: ("[a-z0-9-]+"|[A-Z0-9_]+),[^]*?baseUrl: ("[^"]+"|geminiWebBaseUrl\([^)]*\))/gm)].map((m) => ({ id: m[1].startsWith('"') ? JSON.parse(m[1]) : null, raw: m[1], baseUrl: m[2].startsWith('"') ? JSON.parse(m[2]) : "http://127.0.0.1:4990/v1" }));
  const webPresets = { GEMINI_WEB_PRESET: "gemini-web", GEMINI_WEB2API_PRESET: "gemini-web2api", GEMINI_WEB3_PRESET: "gemini-web3" };
  assert.ok(presets.length >= 18, `found ${presets.length} presets`);
  const blank = [];
  for (const p of presets) {
    const preset = p.id || webPresets[p.raw];
    const account = { id: `openai-${preset}`, kind: "openai", preset, baseUrl: p.baseUrl };
    const mark = engineLogoId(account);
    const local = /127\.0\.0\.1|localhost|host\.docker\.internal/.test(p.baseUrl);
    if (mark ? !Object.hasOwn(ENGINE_LOGOS, mark) : local || !engineIconSrc(account)) blank.push(preset);
  }
  assert.deepEqual(blank, []);
});

test("GET /api/usage rows (logo = the ACP agent, the claude endpoint, no OpenAI default) map to real marks", () => {
  assert.equal(engineLogoId({ id: "openai-kimicode", kind: "openai", plan: "acp", logo: "kimi-code" }), "kimi");
  for (const [agent, mark] of Object.entries(ACP_LOGO)) assert.equal(engineLogoId({ kind: "openai", plan: "acp", logo: agent }), mark, agent);
  assert.equal(engineLogoId({ kind: "openai", logo: null, baseUrl: "https://api.subq.ai/v1" }), null);
  assert.equal(engineIconSrc({ id: "openai-subq", kind: "openai", logo: null, baseUrl: "https://api.subq.ai/v1" }), "/api/engines/openai-subq/icon");
  assert.equal(engineLogoId({ kind: "openai", preset: "opencode-go", baseUrl: "https://opencode.ai/inference/go/v1" }), "opencode");
  assert.equal(engineLogoId({ kind: "claude", endpoint: "opencode-go" }), "opencode");
  assert.equal(engineLogoId({ kind: "claude", endpoint: "synthetic", logo: "synthetic" }), "synthetic");
  for (const kind of ["claude", "cursor", "opencode", "qoder"]) assert.ok(Object.hasOwn(ENGINE_LOGOS, engineLogoId({ id: kind, kind })), kind);
});
