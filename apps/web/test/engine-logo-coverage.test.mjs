// Every brand mark the UI or the server names must exist: a name with no mark drew an empty square on the
// «Google AI Ultra» card (owner 2026-12-17: «چرا لوگو نداره؟»), and nothing caught it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ACP_LOGO, ENGINE_LOGOS, engineLogoId } from "../src/engine-logos.js";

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
  const src = read("apps/web/src/components/EngineLogo.jsx");
  assert.match(src, /replace\(\/\\s\(\?:width\|height\)="\[\^"\]\*"\/g/);
});
