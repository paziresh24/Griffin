import test from "node:test";
import assert from "node:assert/strict";
import { byToolName, sortedToolNames, sortedToolEntries } from "../src/tool-order.mjs";
import { buildMcpServer } from "../src/providers/claude.mjs";

const defs = (...names) => Object.fromEntries(names.map((name) => [name, { description: name, inputSchema: { type: "object", properties: {} }, execute: async () => name }]));

test("the same tools in any insertion order give the same list", () => {
  const a = defs("b_tool", "a_tool", "Z_tool", "a_tool2", "_x");
  const b = defs("_x", "a_tool2", "Z_tool", "a_tool", "b_tool");
  assert.deepEqual(sortedToolNames(a), sortedToolNames(b));
  assert.deepEqual(sortedToolNames(a), ["Z_tool", "_x", "a_tool", "a_tool2", "b_tool"]); // code-point order: upper case first
});

test("order is by code point, never by locale", () => {
  assert.equal(byToolName("a", "B"), 1); // "B" (66) sorts before "a" (97) whatever the host's locale says
  assert.equal(byToolName("a", "a"), 0);
  assert.equal(byToolName("a", "b"), -1);
});

test("entries carry their definitions; nothing or garbage gives an empty list", () => {
  const tools = defs("two", "one");
  assert.deepEqual(sortedToolEntries(tools).map(([name]) => name), ["one", "two"]);
  assert.equal(sortedToolEntries(tools)[0][1], tools.one);
  assert.deepEqual(sortedToolNames(null), []);
  assert.deepEqual(sortedToolNames(undefined), []);
});

test("the rules text is byte-identical whatever order the run's tools arrive in (the cached prefix)", async () => {
  const { buildRules } = await import("../src/prompt.mjs");
  const names = ["kube_get", "alerts_active", "telegram_read", "http_check", "dns_lookup", "pg_query"];
  const descriptions = Object.fromEntries(names.map((name) => [name, `does ${name}`]));
  const a = buildRules({ agent: "griffin", caller: "owner", tools: names, toolDescriptions: descriptions });
  const b = buildRules({ agent: "griffin", caller: "owner", tools: names.slice().reverse(), toolDescriptions: descriptions });
  assert.equal(a, b);
  assert.ok(a.length > 5000);
});

test("the Claude MCP server registers its tools in sorted order whatever order the object has", () => {
  const seen = [];
  const sdk = {
    tool: (name) => {
      seen.push(name);
      return { name };
    },
    createSdkMcpServer: (config) => config,
  };
  const server = buildMcpServer(defs("zeta", "alpha", "mid"), () => false, sdk);
  assert.deepEqual(seen, ["alpha", "mid", "zeta"]);
  assert.deepEqual(server.tools.map((t) => t.name), ["alpha", "mid", "zeta"]);
  assert.equal(buildMcpServer({}, () => false, sdk), null);
});
