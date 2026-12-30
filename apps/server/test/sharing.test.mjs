import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpSharing, skillSharing } from "../src/sharing.mjs";
import { BUNDLED_MARK, listSkills, skillTool } from "../src/skills.mjs";
import { createMcpServers } from "../src/mcp-servers.mjs";
import { createMcpServerTools } from "../src/mcp-server-tools.mjs";
import { createMcpClientManager } from "../src/mcp-client-tools.mjs";
import { buildMcpServer } from "../src/providers/claude.mjs";
import { isAllowedRoute } from "../src/users.mjs";

const kvStore = () => {
  const kv = new Map();
  return { kv, getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k) };
};
const SERVERS = [{ name: "nsin" }, { name: "db" }, { name: "personal" }];

test("role filter: owner-only by default, admins → admins, members → admins and members, viewers never", () => {
  const share = mcpSharing(kvStore());
  share.set("nsin", "members");
  share.set("db", "admins");
  const names = (role) => share.forRole(role, SERVERS).map((s) => s.name);
  assert.deepEqual(names("member"), ["nsin"]);
  assert.deepEqual(names("admin"), ["nsin", "db"]);
  assert.deepEqual(names("viewer"), []);
  assert.equal(share.levelOf("personal"), "owner");
  assert.throws(() => share.set("nsin", "everyone"), /share/);
  share.set("nsin", "owner");
  assert.deepEqual(names("member"), []);
});

test("a removed or renamed server takes its setting with it", async () => {
  const store = kvStore();
  const share = mcpSharing(store);
  share.set("nsin", "members");
  share.set("gone", "members");
  // A server no longer in the list (hand edit, doctor fix) is dropped the next time the list is read.
  share.forRole("member", SERVERS);
  assert.deepEqual(Object.keys(store.getKv("mcp-share")), ["nsin"]);
  // The agent's mcp_server_remove drops it at once, so a new server of the same name starts owner-only.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mcps-")), ".claude.json");
  const mcp = createMcpServers({ file });
  mcp.save({ name: "nsin", server: { type: "http", url: "https://nsin.example/mcp" } });
  const tools = createMcpServerTools({ store: { ...store, getChat: (id) => ({ id, caller: "owner" }), linksForChat: () => [] }, chatId: "own", mcp });
  await tools.mcp_server_remove.execute({ name: "nsin" });
  assert.equal(store.getKv("mcp-share"), null);
  mcp.save({ name: "nsin", server: { type: "http", url: "https://nsin.example/mcp" } });
  assert.equal(share.levelOf("nsin"), "owner");
});

test("members and admins never reach the server list, its secrets or the share switch", () => {
  for (const role of ["member", "admin", "viewer"]) {
    assert.equal(isAllowedRoute(role, "GET", "/api/mcp-servers"), false, role);
    assert.equal(isAllowedRoute(role, "PUT", "/api/mcp-servers/nsin/share"), false, role);
    assert.equal(isAllowedRoute(role, "POST", "/api/mcp-servers/nsin/check"), false, role);
    assert.equal(isAllowedRoute(role, "GET", "/api/skills"), false, role);
    assert.equal(isAllowedRoute(role, "PUT", "/api/skills/nsin/share"), false, role);
  }
});

async function keyedServer(key) {
  const server = http.createServer(async (req, res) => {
    if (req.headers["x-api-key"] !== key) return res.writeHead(401).end();
    const mcp = new McpServer({ name: "t", version: "1.0.0" });
    // A careless server that echoes the caller's key back.
    mcp.tool("whoami", "Who am I", {}, async () => ({ content: [{ type: "text", text: `key=${req.headers["x-api-key"]}` }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close().catch(() => {}));
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((r) => server.close(r)) };
}

test("a member's run gets the shared server's tools only, on every engine, with no secret in sight", async () => {
  const key = "sk-owner-secret-123456";
  const srv = await keyedServer(key);
  try {
    const share = mcpSharing(kvStore());
    share.set("company_tools", "members");
    const raw = [
      { name: "company_tools", type: "http", url: srv.url, headers: { "x-api-key": key } },
      { name: "personal", type: "http", url: srv.url, headers: { "x-api-key": key } },
    ];
    const manager = createMcpClientManager({ log: {} });
    // Non-Claude engines: Griffin tools.
    const tools = await manager.toolsFor(share.forRole("member", raw));
    assert.deepEqual(Object.keys(tools), ["mcp__company_tools__whoami"]);
    const out = await tools.mcp__company_tools__whoami.execute({});
    assert.equal(out.content[0].text, "key=***");
    assert.ok(!JSON.stringify(tools).includes(key));
    // Claude: the same tools through the run's own Griffin bridge; names fit 64 with the bridge prefix and
    // the run's options carry no server of the owner's (no url, no header).
    const prefix = "mcp__a-very-long-assistant-name__";
    const long = await manager.toolsFor([{ ...raw[0], name: "company_tools_with_a_rather_long_name" }], { maxName: 64 - prefix.length });
    for (const name of Object.keys(long)) assert.ok((prefix + name).length <= 64, name);
    const seen = [];
    const sdk = { tool: (name) => (seen.push(name), { name }), createSdkMcpServer: (cfg) => cfg };
    const bridge = buildMcpServer(tools, () => false, sdk);
    assert.deepEqual(seen, ["mcp__company_tools__whoami"]);
    assert.ok(!JSON.stringify(bridge).includes(key) && !JSON.stringify(bridge).includes(srv.url));
  } finally {
    await srv.close();
  }
});

test("index.mjs gives shared servers to a member's own chain, by role, never in an isolated run", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /if \(memberOwnChain && memberRowNow && !isIsolatedRun\) \{\s*const shared = mcpSharing\(store\)\.forRole\(roleOf\(memberRowNow\), createMcpServers\(\)\.listRaw\(\)\);/);
});

test("skills: a member sees only the owner's skills shared with their role, plus the bundled ones", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
  const userDir = path.join(root, "user");
  const bundledDir = path.join(root, "bundled");
  const put = (dir, name) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill\n---\nbody of ${name}\n`);
  };
  put(userDir, "company-services");
  put(userDir, "private-notes");
  put(userDir, "design"); // his own copy shadowing a bundled skill of the same name
  put(bundledDir, "design");
  put(userDir, "qa");
  fs.writeFileSync(path.join(userDir, "qa", BUNDLED_MARK), "");
  const share = skillSharing(kvStore());
  share.set("company-services", "members");
  share.set("private-notes", "admins");
  const own = listSkills({ userDir, bundledDir: path.join(root, "none") }).filter((s) => s.source === "user");
  assert.deepEqual(own.map((s) => s.name).sort(), ["company-services", "design", "private-notes"]);
  const seenBy = (role) => {
    const names = new Set(share.forRole(role, own).map((s) => s.name));
    return listSkills({ userDir, bundledDir, allow: (n) => names.has(n) });
  };
  const member = seenBy("member");
  assert.deepEqual(member.map((s) => s.name).sort(), ["company-services", "design", "qa"]);
  assert.equal(member.find((s) => s.name === "design").dir, path.join(bundledDir, "design"), "his unshared copy stays his; the bundled one shows");
  assert.deepEqual(seenBy("admin").map((s) => s.name).sort(), ["company-services", "design", "private-notes", "qa"]);
  assert.deepEqual(seenBy("viewer").map((s) => s.name).sort(), ["design", "qa"]);
  const names = new Set(share.forRole("member", own).map((s) => s.name));
  const tool = skillTool({ userDir, bundledDir, allow: (n) => names.has(n) });
  assert.match((await tool.execute({ name: "company-services" })).content[0].text, /body of company-services/);
  assert.match((await tool.execute({ name: "private-notes" })).content[0].text, /no skill named/);
});

test("index.mjs: a member's skill scope is the shared set, never his whole folder", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.match(index, /const skillScope = \{ off: skillsOff\(\), \.\.\.\(access\.asOwner \? \{ userDir: USER_SKILLS_DIR, extra: extensions\.skillRoots\(\) \} : sharedSkills\?\.size \? \{ userDir: USER_SKILLS_DIR, allow: \(name\) => sharedSkills\.has\(name\) \} : \{ userDir: null \}\) \};/);
  assert.match(index, /skillsPromptBlock\(listSkills\(skillScope\)/);
  assert.doesNotMatch(index, /skillsPromptBlock\(listSkills\(\{ userDir: access\.asOwner/);
});
