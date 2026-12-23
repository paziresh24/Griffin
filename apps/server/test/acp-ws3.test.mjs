import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bareProxyCall, createAcpProvider, nativeAccessOf, nativeAccessSessions, permissionOutcome, stopConnection, toolView } from "../src/providers/acp-core.mjs";
import { kimiUsage, KIMI_QUIRKS } from "../src/providers/kimi-acp.mjs";
import { AGENT_WAIT_EARLY, geminiSafeSchema, PERSON_WAIT_EARLY, startIsolatedMcpServer, stillRunning, toolAnnotations } from "../src/providers/mcp-bridge.mjs";
import { SECURITY_TRUSTED } from "../src/providers/ids.mjs";
import { AGY_FLAVOR } from "../src/providers/agy-acp.mjs";

const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-ws3-test-"));
// The fake's switches ride on the spawn: the engine env keeps only the machine's part (isolation.mjs engineEnv).
const spawnWith = (knobs) => (_bin, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...knobs } });
const spawnImpl = spawnWith({ FAKE_SIGNED_IN: "1" });
const env = { ...process.env, GRIFFIN_DATA: dataDir };
const flavor = (over = {}) => ({ key: "fakews3", label: "Fake", plan: "fake", mode: "fake-acp", stateDir: "acp-state", binary: { name: "fake", fallbacks: [] }, args: () => [], models: [], defaultModel: "", settle: false, ...over });
const ids = [];
after(() => {
  for (const id of ids) stopConnection("fakews3", id);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const provider = (id, over = {}, opts = {}) => {
  ids.push(id);
  return createAcpProvider(flavor(over), { id, binary: fake, dataDir, spawnImpl, env, securityProfile: SECURITY_TRUSTED, settle: { unlearnedLimitMs: 20, pollMs: 5, debounceMs: 5 }, ...opts });
};

describe("acp native tools follow the run's file access", () => {
  const req = (kind) => ({ params: { options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }], toolCall: { title: "run", kind } } });
  it("an owner chat keeps them, a read-only side reads only, a chain without access gets none", () => {
    assert.equal(nativeAccessOf({ fileAccess: { read: ["/"], write: ["/w"] } }), true);
    assert.equal(nativeAccessOf({ fileAccess: { read: ["/"], write: [] } }), "read");
    assert.equal(nativeAccessOf({ fileAccess: null }), false);
    assert.equal(nativeAccessOf({}), true, "no fileAccess key at all keeps the trusted default");
    assert.equal(permissionOutcome(req("execute"), { trusted: true, allowNative: "read" }).outcome.optionId, "r");
    assert.equal(permissionOutcome(req("read"), { trusted: true, allowNative: "read" }).outcome.optionId, "a");
    assert.equal(permissionOutcome(req("execute"), { trusted: true, allowNative: false }).outcome.optionId, "r");
  });

  it("a chain without access is told so in its rules, and the session map is empty once the turn ends", async () => {
    const p = provider("openai-ws3-native");
    const seen = [];
    const run = await p.create({ cwd: dataDir, fileAccess: null, rules: "RULES" }).send("ECHOPROMPT", { onDelta: (d) => seen.push(d.update) });
    assert.equal((await run.wait()).status, "finished");
    const text = seen.filter((u) => u.type === "text-delta").map((u) => u.text).join("");
    assert.match(text, /<system-rules>\nRULES\n\nYour own built-in shell and file tools are turned off/);
    assert.match(text, /ECHOPROMPT$/);
    assert.equal(nativeAccessSessions(), 0);
  });

  it("an agent with a system channel gets the rules there, not in the message", async () => {
    const p = provider("openai-ws3-meta", { sessionMeta: (rules) => ({ antigravity: { systemPrompt: { append: rules } } }) });
    const seen = [];
    const run = await p.create({ cwd: dataDir, rules: "RULES" }).send("ECHOPROMPT", { onDelta: (d) => seen.push(d.update) });
    await run.wait();
    assert.equal(seen.filter((u) => u.type === "text-delta").map((u) => u.text).join(""), "ECHOPROMPT");
  });
});

describe("acp proxy rows and usage", () => {
  it("a bare «Run mcp_griffin_tool_call» row waits for the real tool's name; Kimi usage_update is counted", async () => {
    const p = provider("openai-ws3-proxy", { usage: kimiUsage });
    const seen = [];
    const run = await p.create({ cwd: dataDir }).send("BAREPROXY", { onDelta: (d) => seen.push(d.update) });
    assert.equal((await run.wait()).status, "finished");
    const started = seen.filter((u) => u.type === "tool-call-started");
    assert.equal(started.length, 1);
    assert.equal(started[0].toolCall.args.toolName, "http_check");
    assert.deepEqual(started[0].toolCall.args.args, { url: "https://x" });
    const usage = seen.find((u) => u.type === "turn-ended")?.usage;
    assert.equal(usage.input, 1234);
    assert.equal(usage.contextWindow, 262144);
  });

  it("the hash in agy's prefix is optional", () => {
    assert.equal(toolView({ title: "Run mcp_griffin_tool_call", rawInput: { name: "kube_get", arguments: { a: 1 } } }).name, "kube_get");
    assert.equal(bareProxyCall(toolView({ title: "Run mcp_griffin_tool_call", rawInput: {} })), true);
    assert.equal(toolView({ title: "Run mcp_griffin_http_check", rawInput: {} }).name, "http_check");
  });

  it("kimiUsage keeps real token counts first and ignores an empty update", () => {
    assert.deepEqual(kimiUsage({ inputTokens: 5, outputTokens: 2 }), { input: 5, output: 2, cacheRead: 0, cacheWrite: 0 });
    assert.equal(kimiUsage({ used: 0, size: 100 }), null);
    assert.equal(KIMI_QUIRKS.mcpCallTimeoutMs, 60_000);
  });
});

describe("acp cancel that the agent ignores", () => {
  it("ends the turn locally after the grace period", async () => {
    const p = provider("openai-ws3-cancel", {}, { settle: { cancelGraceMs: 50, stallMs: 0 } });
    const run = await p.create({ cwd: dataDir }).send("IGNORECANCEL");
    await new Promise((r) => setTimeout(r, 300));
    await run.cancel();
    assert.deepEqual(await run.wait(), { status: "cancelled" });
  });
});

describe("the Telegram inbox fence on non-Claude engines", () => {
  it("an HTTP engine and an ACP agent keep the inbox's tools; a CLI with its own tools does not", async () => {
    const { fencedWithoutFileAccess } = await import("../src/providers/isolation.mjs");
    assert.equal(fencedWithoutFileAccess({ cli: false }), true);
    assert.equal(fencedWithoutFileAccess({ cli: true, mode: "agy-acp" }), true);
    assert.equal(fencedWithoutFileAccess({ cli: true, mode: "codex-cli" }), false);
    assert.equal(fencedWithoutFileAccess(null, { claude: true }), true);
    assert.equal(fencedWithoutFileAccess(null), false);
  });
});

describe("mcp bridge", () => {
  const call = async (srv, body) => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/mcp`, { method: "POST", headers: { authorization: `Bearer ${srv.token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
    return (await res.json()).result;
  };
  it("read-only comes from the catalog, not the name: pg_query is not read-only", () => {
    assert.equal(toolAnnotations("pg_query", { execute() {} }).readOnlyHint, false);
    assert.equal(toolAnnotations("kube_get", { execute() {} }).readOnlyHint, true);
    assert.equal(toolAnnotations("ask_owner", { execute() {} }).readOnlyHint, false);
  });

  it("Gemini-safe schemas: no empty enum, one type, first union branch", () => {
    const s = geminiSafeSchema({
      type: "object",
      $schema: "x",
      properties: {
        where: { type: "string", enum: ["", "a"] },
        empty: { type: "string", enum: [""] },
        deliverTo: { anyOf: [{ type: "null" }, { type: "object", properties: { chat: { type: ["string", "null"] } } }], description: "d" },
        n: { type: "integer", enum: [1, 2] },
      },
      required: ["where", "gone"],
    });
    assert.equal(s.$schema, undefined);
    assert.deepEqual(s.properties.where.enum, ["a"]);
    assert.equal(s.properties.empty.enum, undefined);
    assert.equal(s.properties.deliverTo.type, "object");
    assert.equal(s.properties.deliverTo.description, "d");
    assert.equal(s.properties.deliverTo.properties.chat.type, "string");
    assert.deepEqual(s.properties.n, { type: "string", enum: ["1", "2"] });
    assert.deepEqual(s.required, ["where"]);
  });

  it("the proxy's tool_search names every hidden tool; agy uses Gemini-safe schemas", async () => {
    const tools = Object.fromEntries(["repo_read", "kube_get", "mikrotik_print"].map((n) => [n, { description: n, inputSchema: { type: "object", properties: { w: { type: "string", enum: [""] } } }, execute: async () => "ok" }]));
    const srv = await startIsolatedMcpServer(tools, { proxy: {}, schema: "gemini" });
    try {
      const listed = (await call(srv, { method: "tools/list" })).tools;
      const search = listed.find((t) => t.name === "tool_search");
      assert.match(search.description, /kube_get, mikrotik_print/);
      assert.equal(listed.find((t) => t.name === "repo_read").inputSchema.properties.w.enum, undefined);
      assert.equal(AGY_FLAVOR.mcpSchema, "gemini");
      assert.equal(AGY_FLAVOR.restartLegacyMcp, true);
    } finally {
      await srv.close();
    }
  });

  it("under a client cut, Bash stops before it and says its limit; other tools say they are still running", async () => {
    const seen = [];
    const tools = {
      Bash: { description: "Run.", inputSchema: { type: "object", properties: { command: { type: "string" }, timeout: { type: "integer", description: "max 600000" } } }, execute: async (a) => (seen.push(a.timeout), "ok") },
      kube_delete: { description: "del", execute: () => new Promise(() => {}) },
    };
    const srv = await startIsolatedMcpServer(tools, { waitLimitMs: 6_050 });
    try {
      const bash = (await call(srv, { method: "tools/list" })).tools.find((t) => t.name === "Bash");
      assert.match(bash.description, /stops after 1\.05 s: .*nohup/);
      assert.match(bash.inputSchema.properties.timeout.description, /at most 1050/);
      assert.equal(bash.inputSchema.properties.command.type, "string");
      await call(srv, { method: "tools/call", params: { name: "Bash", arguments: { command: "x" } } });
      await call(srv, { method: "tools/call", params: { name: "Bash", arguments: { command: "x", timeout: 300_000 } } });
      await call(srv, { method: "tools/call", params: { name: "Bash", arguments: { command: "x", timeout: 500 } } });
      assert.deepEqual(seen, [1050, 1050, 500]);
    } finally {
      await srv.close();
    }
    const quick = await startIsolatedMcpServer(tools, { waitLimitMs: 30 });
    try {
      const result = await call(quick, { method: "tools/call", params: { name: "kube_delete", arguments: {} } });
      assert.equal(result.isError, true);
      assert.equal(result.content[0].text, stillRunning("kube_delete", 30));
    } finally {
      await quick.close();
    }
    const plain = await startIsolatedMcpServer(tools);
    try {
      assert.equal((await call(plain, { method: "tools/list" })).tools.find((t) => t.name === "Bash").description, "Run.");
    } finally {
      await plain.close();
    }
  });

  it("ask_owner is answered before the agent's MCP client would cut it, and the real answer is handed over", async () => {
    let answer;
    const tools = { ask_owner: { description: "ask", execute: () => new Promise((r) => (answer = r)) } };
    const srv = await startIsolatedMcpServer(tools, { waitLimitMs: 30 });
    try {
      const result = await call(srv, { method: "tools/call", params: { name: "ask_owner", arguments: { question: "OK?" } } });
      assert.equal(result.content[0].text, PERSON_WAIT_EARLY);
      const waits = srv.takeWaits();
      assert.equal(waits.length, 1);
      assert.equal(waits[0].question, "OK?");
      answer({ answered: true, answer: "بله" });
      assert.deepEqual(await waits[0].answer, { answered: true, answer: "بله" });
      assert.equal(srv.takeWaits().length, 0);
    } finally {
      await srv.close();
    }
  });

  it("ask_agent and request_full_access too: Antigravity cuts a call at 180 s and the answer was lost", async () => {
    assert.equal(AGY_FLAVOR.mcpCallTimeoutMs, 180_000);
    const done = {};
    const wait = (name) => ({ description: name, execute: () => new Promise((r) => (done[name] = r)) });
    const srv = await startIsolatedMcpServer({ ask_agent: wait("ask_agent"), request_full_access: wait("request_full_access") }, { waitLimitMs: 30 });
    try {
      const peer = await call(srv, { method: "tools/call", params: { name: "ask_agent", arguments: { agent: "ops", request: "status?" } } });
      assert.equal(peer.content[0].text, AGENT_WAIT_EARLY);
      assert.ok(!peer.isError);
      const access = await call(srv, { method: "tools/call", params: { name: "request_full_access", arguments: { why: "a deploy" } } });
      assert.equal(access.content[0].text, PERSON_WAIT_EARLY);
      const waits = srv.takeWaits();
      assert.deepEqual(waits.map((w) => [w.name, w.question]), [["ask_agent", "status?"], ["request_full_access", "a deploy"]]);
      done.ask_agent({ status: "finished" });
      assert.deepEqual(await waits[0].answer, { status: "finished" });
    } finally {
      await srv.close();
    }
  });
});
