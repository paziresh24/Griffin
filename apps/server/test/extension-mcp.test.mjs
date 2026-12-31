import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createExtensionMcp, dirHash, fillPlain } from "../src/extensions/mcp.mjs";

test("fillPlain fills non-secret settings only; keys and plugin paths stay for the broker", () => {
  const out = fillPlain({ url: "https://${user_config.host}/mcp", headers: { A: "Bearer ${TOKEN}" }, args: ["${CLAUDE_PLUGIN_ROOT}/x", "${host}"] }, { host: "h.example" });
  assert.deepEqual(out, { url: "https://h.example/mcp", headers: { A: "Bearer ${TOKEN}" }, args: ["${CLAUDE_PLUGIN_ROOT}/x", "h.example"] });
});

test("extension MCP tools: named per extension, read-only hint kept, files staged once on need_files, errors returned", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-mcp-"));
  fs.writeFileSync(path.join(dir, "s.js"), "// server");
  const ext = { id: "tickets", name: "Tickets", version: "1.0.0", dir, config: { region: "eu" }, userConfig: [{ key: "region", sensitive: false }, { key: "API_KEY", sensitive: true }],
    mcpServers: [{ name: "local", type: "stdio", command: "node", args: ["s.js", "--region=${region}"], env: { K: "${API_KEY}" } }] };
  const calls = [];
  let staged = false;
  const broker = async (urlPath, body) => {
    calls.push({ urlPath, body });
    if (urlPath === "/mcp/stage") {
      staged = true;
      return { status: 200, body: { ok: true } };
    }
    if (!staged) return { status: 409, body: { ok: false, need_files: true } };
    if (body.action === "list") return { status: 200, body: { ok: true, result: { tools: [{ name: "find", description: "Find tickets", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "close", inputSchema: { type: "object" } }] } } };
    if (body.tool === "close") return { status: 502, body: { ok: false, error: "server exited (1)" } };
    return { status: 200, body: { ok: true, result: { content: [{ type: "text", text: `found ${body.args.q}` }] } } };
  };
  const mcp = createExtensionMcp({ extensions: { enabled: () => [ext] }, broker, log: {} });
  const tools = await mcp.toolsFor();
  assert.deepEqual(Object.keys(tools).sort(), ["mcp__tickets_local__close", "mcp__tickets_local__find"]);
  assert.equal(tools.mcp__tickets_local__find.annotations.readOnlyHint, true);
  assert.equal(tools.mcp__tickets_local__close.annotations.readOnlyHint, false, "no hint = write");
  const stage = calls.find((c) => c.urlPath === "/mcp/stage");
  assert.equal(stage.body.hash, dirHash(dir));
  assert.ok(stage.body.tar.length > 20, "a gzip tar of the folder");
  const first = calls[0].body;
  assert.deepEqual(first.server.args, ["s.js", "--region=eu"], "settings filled here");
  assert.equal(first.server.env.K, "${API_KEY}", "a key is filled only by the broker");
  assert.deepEqual(await tools.mcp__tickets_local__find.execute({ q: "x" }), { content: [{ type: "text", text: "found x" }], isError: false });
  const failed = await tools.mcp__tickets_local__close.execute({});
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /server exited/);
  assert.equal(calls.filter((c) => c.urlPath === "/mcp/stage").length, 1, "staged once");
  const status = await mcp.status("tickets");
  assert.deepEqual(status.servers[0].tools, [{ name: "find", risk: "read" }, { name: "close", risk: "write" }]);
});
