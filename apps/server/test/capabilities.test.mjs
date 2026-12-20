import assert from "node:assert/strict";
import test from "node:test";
import { buildCapabilities, inspectMcpServers } from "../src/capabilities.mjs";

test("inspectMcpServers flags duplicate Playwright MCP and missing executables", () => {
  const mcpServers = {
    list: () => [
      { name: "tracker", type: "http", url: "https://tracker.example/mcp" },
      { name: "browser", type: "stdio", command: "npx", args: ["-y", "@playwright/mcp"] },
      { name: "broken", type: "stdio", command: "/opt/nonexistent/mcp-bin", args: [] },
      { name: "bad-chrome", type: "stdio", command: "node", args: ["server.js", "--executable-path", "/usr/bin/google-chrome"] },
    ],
  };
  const r = inspectMcpServers(mcpServers, { exists: () => false, hasBuiltinBrowser: true });
  assert.equal(r.total, 4);
  assert.equal(r.healthy, 1);
  assert.deepEqual(
    r.issues.map((i) => [i.name, i.issue]),
    [
      ["browser", "duplicate_browser"],
      ["broken", "missing_binary"],
      ["bad-chrome", "missing_browser"],
    ],
  );
});

test("buildCapabilities merges engines, broker capabilities, built-in browser, messengers and MCP issues", () => {
  const res = buildCapabilities({
    engines: [{ id: "claude", ok: true }, { id: "openai", ok: false }],
    integrations: [{ name: "تلگرام", enabled: true, status: { state: "connected" } }],
    mcpServers: {
      list: () => [{ name: "browser", type: "stdio", command: "npx", args: ["@playwright/mcp"] }],
    },
    brokerCaps: {
      ok: true,
      restricted: false,
      brokerTools: [],
      capabilities: [
        { id: "sandbox", label: "سندباکس", status: "ready", optional: false, summary: "آماده" },
        { id: "gitlab", label: "گیت‌لب", status: "missing_secret", optional: false, secret: "gitlab__token", summary: "کلید gitlab__token تنظیم نشده است" },
      ],
    },
    networkPeers: [{ id: "peer-1", status: { state: "ready" } }],
    exists: () => true,
  });

  const byId = Object.fromEntries(res.items.map((i) => [i.id, i]));
  assert.equal(res.ok, false); // gitlab missing_secret is non-optional
  assert.equal(byId.engines.status, "ready");
  assert.equal(byId.sandbox.status, "ready");
  assert.equal(byId.browser.status, "ready");
  assert.equal(byId.gitlab.status, "warn");
  assert.equal(byId.gitlab.action.href, "#/settings/secrets");
  assert.equal(byId.messengers.status, "ready");
  assert.equal(byId.mcp.status, "warn");
  assert.equal(res.mcpIssues.length, 1);
  assert.equal(byId.network_agents.status, "ready");
});
