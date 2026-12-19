import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acpToolResult, toolView } from "../src/providers/acp-core.mjs";

describe("acp toolView: the row's name and arguments", () => {
  it("a bridged tool run through agy's tool_call proxy is that tool, not «Run mcp_griffin_<id>_tool_call»", () => {
    const v = toolView({ title: "Run mcp_griffin_85c278e9_tool_call", kind: "other", rawInput: { name: "metrics_query", arguments: { query: "up" } } });
    assert.equal(v.name, "metrics_query");
    assert.deepEqual(v.args, { query: "up" });
  });

  it("tool_search keeps its own name", () => {
    assert.equal(toolView({ title: "Run mcp_griffin_85c278e9_tool_search", rawInput: { query: "kube" } }).name, "tool_search");
  });

  it("a bridged tool with the id in its title is plain", () => {
    assert.equal(toolView({ title: "Run mcp_griffin_85c278e9_http_check", rawInput: { url: "x" } }).name, "http_check");
    assert.equal(toolView({ title: "mcp__griffin__http_check", rawInput: {} }).name, "http_check");
  });

  it("the agent's own shell, read, edit, search and fetch get Claude's names", () => {
    const sh = toolView({ title: "ls -la /tmp", kind: "execute" });
    assert.equal(sh.name, "Bash");
    assert.equal(sh.args.command, "ls -la /tmp");
    const rd = toolView({ title: "File ../workspace/repos/x/package.json", kind: "read" });
    assert.equal(rd.name, "Read");
    assert.equal(rd.args.file_path, "../workspace/repos/x/package.json");
    assert.equal(toolView({ title: "Edit a.js", kind: "edit", locations: [{ path: "/w/a.js" }] }).args.file_path, "/w/a.js");
    assert.equal(toolView({ title: "Search foo", kind: "search" }).name, "Grep");
    assert.equal(toolView({ title: "Fetch https://x.y", kind: "fetch" }).args.url, "https://x.y");
  });

  it("an update fills in what the first message lacked", () => {
    const first = toolView({ title: "Run mcp_griffin_85c278e9_tool_call", rawInput: {} });
    assert.equal(first.name, "tool_call");
    const later = toolView({ rawInput: { name: "dns_lookup", arguments: { name: "a.b" } } }, first);
    assert.equal(later.name, "dns_lookup");
    assert.deepEqual(later.args, { name: "a.b" });
  });

  it("an unknown shape falls back to the title", () => {
    assert.equal(toolView({ title: "Think hard", kind: "think" }).name, "Think hard");
    assert.equal(toolView({}).name, "tool");
  });
});

describe("acp tool result: one part per real result", () => {
  it("Antigravity's JSON-stringified MCP content array is flattened to the summary JSON", () => {
    const summary = { title: "ویدیو", media: { mediaId: "m1", mimeType: "video/mp4", name: "a.mp4", bytes: 10 } };
    const wrapped = JSON.stringify([{ type: "text", text: JSON.stringify(summary) }]);
    const out = acpToolResult({ status: "completed", content: [{ type: "content", content: { type: "text", text: wrapped } }] });
    assert.equal(out.status, "success");
    assert.equal(out.value.content.length, 1);
    assert.deepEqual(JSON.parse(out.value.content[0].text), summary);
  });

  it("plain text parts stay their own parts, and a failure is an error", () => {
    const out = acpToolResult({ status: "completed", content: [{ type: "content", content: { type: "text", text: '{"ok":1}' } }, { type: "content", content: { type: "text", text: "more" } }] });
    assert.deepEqual(out.value.content.map((p) => p.text), ['{"ok":1}', "more"]);
    assert.equal(acpToolResult({ status: "failed", content: [] }).status, "error");
  });
});
