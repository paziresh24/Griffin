import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createMcpRunner, extUid, fillVars, NeedFiles } from "../src/mcp.mjs";
import { createBrokerServer } from "../src/server.mjs";
import { createAudit, createUsage } from "../src/usage.mjs";
import { ToolInputError } from "../src/kube.mjs";

const vaultOf = (items) => ({ async item(slug) { if (!(slug in items)) throw new Error(`secret ${slug} is not set`); return items[slug]; } });
const box = { host: "127.0.0.1", port: 2223, user: "root", keyFile: "/k" };

// Stands in for `ssh box <wrapper>`: reads the launch line, then speaks MCP over stdio.
const FAKE = `let buf="",launch=null;process.stdin.on("data",d=>{buf+=d;let i;while((i=buf.indexOf("\\n"))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);
if(!launch){launch=JSON.parse(line);if(launch.root.includes("missing")){console.log(JSON.stringify({griffin:"need_files"}));process.exit(3)}continue}
const m=JSON.parse(line);if(m.id===undefined)continue;let result;
if(m.method==="initialize")result={protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"fake",version:"1"}};
else if(m.method==="tools/list")result={tools:[{name:"whoami",description:"d",inputSchema:{type:"object"},annotations:{readOnlyHint:true}}]};
else if(m.method==="tools/call")result={content:[{type:"text",text:"key="+launch.env.API_KEY+" uid="+launch.uid+" root="+launch.root+" arg="+m.params.arguments.x}]};
console.log("a log line on stdout");console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}))}})`;

test("fillVars: plugin paths, a key from the vault (as user_config or a bare name), a default, a missing key", async () => {
  const used = new Set();
  const vault = vaultOf({ "ext__gh__TOKEN": "ghp_secret_1234", "ext__gh__region": "eu" });
  const paths = { root: "/srv/ext/gh/abc", data: "/srv/data/gh" };
  const out = await fillVars({ args: ["${CLAUDE_PLUGIN_ROOT}/s.js", "--data=${CLAUDE_PLUGIN_DATA}"], env: { A: "Bearer ${TOKEN}", R: "${user_config.region}", P: "${PORT:-8080}" } }, { id: "gh", vault, paths, used });
  assert.deepEqual(out, { args: ["/srv/ext/gh/abc/s.js", "--data=/srv/data/gh"], env: { A: "Bearer ghp_secret_1234", R: "eu", P: "8080" } });
  assert.deepEqual([...used].sort(), ["TOKEN", "region"]);
  await assert.rejects(fillVars("${NOPE}", { id: "gh", vault, paths, used }), /«NOPE» is not set/);
  // An extension reads only its own keys: the id is part of the item name.
  await assert.rejects(fillVars("${TOKEN}", { id: "other", vault, paths, used: new Set() }), /not set/);
});

test("stdio: the server runs under its extension's uid, gets its key on stdin (never on a command line), lists and calls", async () => {
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => {
    spawned.push([cmd, ...args].join(" "));
    return spawn(process.execPath, ["-e", FAKE], opts);
  };
  const run = createMcpRunner({ vault: vaultOf({ "ext__gh__API_KEY": "sk-live-abcdef" }), boxes: { secure: box, shared: null }, spawnImpl });
  const server = { name: "gh", type: "stdio", command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.js"], env: { API_KEY: "${API_KEY}" } };
  const listed = await run.run({ ext: "gh", hash: "abcdef123456", server, action: "list" });
  assert.equal(listed.tools[0].name, "whoami");
  assert.equal(listed.tools[0].annotations.readOnlyHint, true);
  const called = await run.run({ ext: "gh", hash: "abcdef123456", server, action: "call", tool: "whoami", args: { x: 7 } });
  assert.equal(called.content[0].text, `key=sk-live-abcdef uid=${extUid("gh")} root=/srv/ext/gh/abcdef123456 arg=7`);
  assert.ok(spawned.length === 2 && spawned.every((s) => s.startsWith("ssh ") && !s.includes("sk-live")), "the key is not on the ssh command line");
  assert.notEqual(extUid("gh"), extUid("gl"));
});

test("stdio: files not in the box yet → NeedFiles; a server that needs a key does not run without the isolated box", async () => {
  const spawnImpl = (cmd, args, opts) => spawn(process.execPath, ["-e", FAKE], opts);
  const run = createMcpRunner({ vault: vaultOf({ "ext__x__K": "v-123456789" }), boxes: { secure: box, shared: null }, spawnImpl });
  // A path containing «missing» makes the fake answer like the wrapper does for an unstaged folder.
  await assert.rejects(run.run({ ext: "missing", hash: "abcdef123456", server: { name: "s", command: "node" }, action: "list" }), NeedFiles);
  const shared = createMcpRunner({ vault: vaultOf({ "ext__x__K": "v-123456789" }), boxes: { secure: null, shared: box }, spawnImpl });
  await assert.rejects(shared.run({ ext: "x", hash: "abcdef123456", server: { name: "s", command: "node", env: { K: "${K}" } }, action: "list" }), (e) => e instanceof ToolInputError && /isolated «mcp» box/.test(e.message));
  // No key: the shared sandbox is fine.
  assert.equal((await shared.run({ ext: "x", hash: "abcdef123456", server: { name: "s", command: "node" }, action: "list" })).tools.length, 1);
});

// A streamable-HTTP MCP server: JSON answers, one event-stream answer, a session id, and a bearer key.
function httpServer(expectAuth) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method === "DELETE") return res.writeHead(200).end();
      seen.push({ auth: req.headers.authorization, session: req.headers["mcp-session-id"] || null });
      if (req.headers.authorization !== expectAuth) return res.writeHead(401).end("no");
      const m = JSON.parse(body);
      if (m.id === undefined) return res.writeHead(202).end();
      if (m.method === "initialize") return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }));
      if (m.method === "tools/list") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] } }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\n`);
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `you sent ${m.params.arguments.q} with ${req.headers.authorization}` }] } })}\n\n`);
    });
  });
  return { server, seen };
}

test("http: headers filled from the vault, session kept, an event-stream answer read; the route masks the key and audits the call", async () => {
  const { server: mcpSrv, seen } = httpServer("Bearer tok-very-secret-1");
  await new Promise((r) => mcpSrv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${mcpSrv.address().port}/mcp`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-"));
  const usage = createUsage();
  const vault = usage.watch(vaultOf({ "ext__lin__TOKEN": "tok-very-secret-1" }));
  const audit = createAudit({ dir });
  const broker = createBrokerServer({ tools: {}, usage, audit, mcp: createMcpRunner({ vault, boxes: { secure: null, shared: null } }), log: {} });
  const socketPath = path.join(dir, "b.sock");
  await new Promise((r) => broker.listen(socketPath, r));
  const post = (urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method: "POST", path: urlPath, headers: { "content-type": "application/json" } }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(d) }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
  try {
    const server = { name: "linear", type: "http", url, headers: { Authorization: "Bearer ${TOKEN}" } };
    const listed = await post("/mcp", { ext: "lin", server, action: "list" });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.result.tools[0].name, "echo");
    const called = await post("/mcp", { ext: "lin", server, action: "call", tool: "echo", args: { q: "hi" } });
    assert.equal(called.body.result.content[0].text, "you sent hi with Bearer ***", "a key the server echoes is masked");
    assert.ok(seen.slice(1).some((s) => s.session === "s1"), "the session id is sent after initialize");
    const log = audit.recent({ limit: 5 });
    assert.equal(log.length, 1, "lists are not audited, calls are");
    assert.equal(log[0].tool, "mcp:lin/linear/echo");
    assert.deepEqual(log[0].items, ["ext__lin__TOKEN"]);
    assert.ok(!fs.readFileSync(path.join(dir, "audit.jsonl"), "utf8").includes("tok-very-secret"));
    const bad = await post("/mcp", { ext: "lin", server: { ...server, headers: { Authorization: "Bearer ${MISSING}" } }, action: "list" });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /«MISSING» is not set/);
  } finally {
    broker.close();
    mcpSrv.close();
  }
});
