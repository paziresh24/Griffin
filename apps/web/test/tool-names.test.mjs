import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatToolQuery, isolateBidi, parseMcpToolName, resolveToolMeta } from "../src/tool-names.js";

const TOOLS = {
  preview_stop: { icon: "stop", label: "توقف پیش‌نمایش" },
  later: { icon: "clock", label: "یادآوری برای بعد" },
};

test("parseMcpToolName strips mcp__<server>__ prefix cleanly", () => {
  assert.deepEqual(parseMcpToolName("mcp__griffin__preview_stop"), { server: "griffin", tool: "preview_stop" });
  assert.deepEqual(parseMcpToolName("mcp__my_srv__run_job"), { server: "my_srv", tool: "run_job" });
  assert.equal(parseMcpToolName("preview_stop"), null);
});

test("resolveToolMeta maps known MCP tools to Persian labels and prettifies unknown ones", () => {
  assert.equal(resolveToolMeta("mcp__griffin__preview_stop", TOOLS, "srv").label, "توقف پیش‌نمایش");
  assert.equal(resolveToolMeta("mcp__acme__list_widgets", TOOLS, "srv").label, "acme · list_widgets");
  assert.equal(resolveToolMeta("preview_stop", TOOLS, "srv").label, "توقف پیش‌نمایش");
  assert.equal(resolveToolMeta("custom_tool", TOOLS, "srv").label, "custom_tool");
});

test("formatToolQuery turns select:mcp__griffin__... queries into Persian labels", () => {
  assert.equal(formatToolQuery("select:mcp__griffin__preview_stop", TOOLS, "، "), "توقف پیش‌نمایش");
  assert.equal(formatToolQuery("select:mcp__griffin__preview_stop,mcp__griffin__later", TOOLS, "، "), "توقف پیش‌نمایش، یادآوری برای بعد");
  assert.equal(formatToolQuery("select:mcp__acme__list_widgets", TOOLS, "، "), "acme · list_widgets");
  assert.equal(formatToolQuery("gitlab pipeline", TOOLS, "، "), "gitlab pipeline");
});

test("isolateBidi wraps IDs in Unicode LTR isolate", () => {
  assert.equal(isolateBidi("5b48057f-6c60-476c-9116-1aab180904e7"), "\u20665b48057f-6c60-476c-9116-1aab180904e7\u2069");
  assert.equal(isolateBidi("  "), "");
});

test("shimmer and title-shimmer reverse animation direction in RTL", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");
  for (const name of ["shimmer", "title-shimmer"]) {
    for (const selector of [`\\.${name}\\[dir="rtl"\\]`, `\\.${name}:dir\\(rtl\\)`]) {
      assert.match(css, new RegExp(`(^|\\})\\s*(/\\*[^*]*\\*/\\s*)?${selector}\\s*\\{\\s*animation-direction:\\s*reverse;\\s*\\}`, "m"));
    }
  }
});

test("default griffin tool card uses targetLook for subtitles instead of hardcoded ltr font-mono", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/components/Tool.jsx", import.meta.url)), "utf8");
  const card = src.slice(src.indexOf("function GenericToolCard"), src.indexOf("export function SourceBadge"));
  assert.match(card, /dir=\{targetLook\(subtitle\)\.dir\}/);
  assert.doesNotMatch(card, /\{subtitle \? <span className="ltr /);
});
