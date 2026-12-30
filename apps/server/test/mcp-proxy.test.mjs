import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { PROXY_TOOL_CALL, PROXY_TOOL_SEARCH, searchTools, startIsolatedMcpServer } from "../src/providers/mcp-bridge.mjs";

const mk = (name, description) => ({ description, inputSchema: { type: "object", properties: {} }, execute: async (a) => `${name}:${JSON.stringify(a)}` });
const tools = { repo_read: mk("repo_read", "read a file"), kube_get: mk("kube_get", "read a kubernetes object"), s3_list: mk("s3_list", "list objects in a bucket") };
const servers = [];
after(() => Promise.all(servers.map((s) => s.close())));

async function rpc(srv, method, params) {
  const res = await fetch(`http://127.0.0.1:${srv.port}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${srv.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await res.json()).result;
}

describe("MCP proxy exposure", () => {
  it("without proxy every tool is listed, as before", async () => {
    const srv = await startIsolatedMcpServer(tools);
    servers.push(srv);
    assert.deepEqual((await rpc(srv, "tools/list")).tools.map((t) => t.name).sort(), ["kube_get", "repo_read", "s3_list"]);
  });

  it("with proxy: the core plus tool_search and tool_call; the rest is found and run through them", async () => {
    const srv = await startIsolatedMcpServer(tools, { proxy: { core: ["repo_read"] } });
    servers.push(srv);
    assert.deepEqual((await rpc(srv, "tools/list")).tools.map((t) => t.name).sort(), [PROXY_TOOL_CALL, PROXY_TOOL_SEARCH, "repo_read"].sort());
    const found = JSON.parse((await rpc(srv, "tools/call", { name: PROXY_TOOL_SEARCH, arguments: { query: "bucket" } })).content[0].text);
    assert.deepEqual(found.map((t) => t.name), ["s3_list"]);
    const ran = await rpc(srv, "tools/call", { name: PROXY_TOOL_CALL, arguments: { name: "s3_list", arguments: { b: 1 } } });
    assert.equal(ran.content[0].text, 's3_list:{"b":1}');
    const unknown = await rpc(srv, "tools/call", { name: PROXY_TOOL_CALL, arguments: { name: "nope" } });
    assert.equal(unknown.isError, true);
  });

  it("searchTools ranks by matching words and caps the list", () => {
    const entries = Object.entries(tools);
    assert.equal(searchTools(entries, "kubernetes object")[0].name, "kube_get");
    assert.equal(searchTools(entries, "", 2).length, 2);
  });

  it("searchTools handles Claude Code select:name1,name2 syntax without crowding out exact matches", () => {
    const crowded = {};
    for (let i = 0; i < 12; i += 1) {
      const name = `aaa_tool_${String(i).padStart(2, "0")}`;
      crowded[name] = mk(name, "select an item by ref");
    }
    crowded.design_check = mk("design_check", "objective visual check");
    crowded.debug_exec = mk("debug_exec", "run shell in sandbox");
    const found = searchTools(Object.entries(crowded), "select:design_check,debug_exec");
    assert.deepEqual(found.map((t) => t.name), ["design_check", "debug_exec"]);
  });
});
