import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_TOOL_NAMES } from "../../server/src/agents/profiles.mjs";

// Tool names are API ids (English, snake_case); the UI row must say them in Persian. A new tool
// without a TOOLS entry in Tool.jsx would show its raw id, so this fails until it gets a label.
const source = readFileSync(fileURLToPath(new URL("../src/components/Tool.jsx", import.meta.url)), "utf8");
const toolsBlock = source.slice(source.indexOf("const TOOLS = {"), source.indexOf("\n};", source.indexOf("const TOOLS = {")));
const allKeys = [...toolsBlock.matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*):\s*\{\s*(?:icon|get)\b/gm)].map((m) => m[1]);
const labeled = new Set(allKeys);

test("every app tool has a Persian label in Tool.jsx", () => {
  const missing = APP_TOOL_NAMES.filter((name) => !labeled.has(name));
  assert.deepEqual(missing, []);
});

test("every broker tool (tools.mjs and module files) has a Persian label in Tool.jsx", () => {
  const brokerDir = fileURLToPath(new URL("../../broker/src/", import.meta.url));
  const files = readdirSync(brokerDir).filter((f) => f.endsWith(".mjs"));
  const names = new Set();
  for (const file of files) {
    const content = readFileSync(new URL(`../../broker/src/${file}`, import.meta.url), "utf8");
    const matches = file === "tools.mjs"
      ? content.matchAll(/^ {4}([a-z][a-z0-9_]+): \{$/gm)
      : content.matchAll(/^ {4}((?:arvan|nsin|gitlab|kube|infisical|mikrotik|vcenter|grafana|metrics|alerts|pg|s3|dns|http|tls|ssh|debug|repo|git|telegram|cnpg)_[a-z0-9_]+): \{$/gm);
    for (const m of matches) names.add(m[1]);
  }
  assert.ok(names.size > 40);
  assert.deepEqual([...names].filter((name) => !labeled.has(name)).sort(), []);
});

test("every capability-map tool and server module TOOL constant has a Persian label in Tool.jsx", () => {
  const capSrc = readFileSync(fileURLToPath(new URL("../../server/src/capability-map.mjs", import.meta.url)), "utf8");
  const missing = [];
  for (const m of capSrc.matchAll(/names:\s*\[([^\]]+)\]/g)) {
    for (const q of m[1].matchAll(/"([a-z][a-z0-9_]+)"/g)) {
      if (!labeled.has(q[1])) missing.push(q[1]);
    }
  }
  assert.deepEqual([...new Set(missing)].sort(), []);
  for (const name of ["design_check", "design_critique", "skill", "upgrade_model", "workspace_list", "workspace_read", "workspace_search", "tool_output_read", "tool_search", "tool_call", "handoff_to_owner", "request_shell", "case_link", "case_post", "case_unlink", "forward_to_chat"]) {
    assert.ok(labeled.has(name), `missing label for ${name}`);
  }
});

test("TOOLS has no duplicate keys", () => {
  const seen = new Set();
  const dupes = [];
  for (const key of allKeys) {
    if (seen.has(key)) dupes.push(key);
    seen.add(key);
  }
  assert.deepEqual(dupes, []);
});

test("labels are Persian text", () => {
  const labels = [...source.matchAll(/^\s{2}([a-z][a-z0-9_]*):\s*\{[^}\n]*?label:\s*(?:t\()?"([^"]+)"/gm)];
  assert.ok(labels.length > 120);
  for (const [, name, label] of labels) assert.match(label, /[\u0600-\u06FF]/, `${name}: «${label}» has no Persian`);
});
