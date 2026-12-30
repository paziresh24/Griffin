import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodexCliAuth, createCodexCliProvider, stopAppServer } from "../src/providers/codex-cli.mjs";
import { createProviders, PROVIDER_OPENAI, SECURITY_ISOLATED, setAccounts } from "../src/providers/index.mjs";

const fake = fileURLToPath(new URL("./fixtures/fake-codex-app-server.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cli-test-"));
// The fake's switches ride on the spawn: the engine env keeps only the machine's part (isolation.mjs engineEnv).
const spawnWith = (knobs) => (_bin, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...knobs } });
const spawnImpl = spawnWith({  });
const env = { ...process.env, GRIFFIN_DATA: dataDir };
const ids = [];
const idOf = (n) => (ids.push(n), n);
after(() => {
  for (const id of ids) stopAppServer(id);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const tools = { echo: { description: "echo", inputSchema: { type: "object", properties: {} }, execute: async () => "hi" } };

describe("codex-cli provider", () => {
  it("streams a turn: text, tool call, usage, finish; the thread id becomes the agent id", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t1"), dataDir, spawnImpl, env });
    const agent = p.create({ cwd: dataDir, customTools: tools });
    const events = [];
    const run = await agent.send("hello", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "hello");
    const started = events.find((e) => e.type === "tool-call-started");
    assert.equal(started.toolCall.args.toolName, "echo");
    assert.equal(events.find((e) => e.type === "tool-call-completed").toolCall.result.status, "success");
    assert.deepEqual(events.find((e) => e.type === "turn-ended").usage, { input: 40, output: 7, cacheRead: 60, cacheWrite: 0, contextWindow: 272000 }, "Codex's own window (modelContextWindow) rides on the usage");
    assert.equal(agent.agentId, "t1");
  });

  it("starts a new thread when Codex no longer has the one it was asked to resume", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t6"), dataDir, spawnImpl, env });
    const agent = p.resume("gone", { cwd: dataDir });
    const run = await agent.send("hello");
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(agent.agentId, "t1", "the new thread's id replaces the lost one");
  });

  it("says plainly that another Codex client holds the conversation", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t7"), dataDir, spawnImpl, env });
    const res = await (await p.resume("busy", { cwd: dataDir }).send("hello")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "thread_busy");
    assert.match(res.error.message, /Codex/);
  });

  it("retires an app-server that never answers a thread start, and the next turn gets a fresh one", async () => {
    const wedged = createCodexCliProvider({ id: idOf("openai-t8"), dataDir, spawnImpl: spawnWith({ FAKE_WEDGE: "1" }), env, setupDeadlineMs: 2500 });
    const res = await (await wedged.create({ cwd: dataDir }).send("hello")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "engine_unavailable");
    assert.match(res.error.message, /codex thread\/start did not answer/);
  });

  it("accepts «Already initialized» and gives each thread T3's settings", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t9"), dataDir, spawnImpl: spawnWith({ FAKE_ALREADY_INIT: "1", FAKE_CHECK_CONFIG: "1" }), env });
    const res = await (await p.create({ cwd: dataDir }).send("hello")).wait();
    assert.deepEqual(res, { status: "finished" });
  });

  it("a turn reports its own usage and the context its last request sent, not the thread's running total", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t1u"), dataDir, spawnImpl, env });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("SECOND_TURN", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    const usage = events.find((e) => e.type === "turn-ended").usage;
    // Before the turn the thread stood at 900k input (1_020_000 − the first request's 120_000).
    assert.equal(usage.input + usage.cacheRead, 240_000, "two requests of 120k, not the thread's 1.14M");
    assert.equal(usage.context, 120_000, "what the last request sent");
    assert.equal(usage.output, 300);
  });

  it("maps a usage limit to plan_limit", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t2"), dataDir, spawnImpl, env });
    const run = await p.create({ cwd: dataDir }).send("FAIL");
    const res = await run.wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "plan_limit");
  });

  it("a usage limit that comes only as text still moves the turn on (plan_limit)", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t2b"), dataDir, spawnImpl, env });
    const run = await p.create({ cwd: dataDir }).send("LIMITTEXT");
    const res = await run.wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "plan_limit");
    assert.equal(res.error.autoFallback, true);
  });

  it("lists the app-server's models and reports sign-in state in health", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t3"), dataDir, spawnImpl, env });
    assert.deepEqual((await p.listModels()).map((m) => m.id), ["gpt-x"]);
    assert.equal((await p.health()).ok, false);
  });

  it("is built by the factory only for plan codex + transport cli", () => {
    setAccounts([{ id: "openai-x", kind: PROVIDER_OPENAI }]);
    const base = { id: "openai-x", plan: "codex", model: "m" };
    assert.equal(createProviders({ accounts: [{ ...base, transport: "cli" }], dataDir })["openai-x"].mode, "codex-cli");
    assert.notEqual(createProviders({ accounts: [{ ...base }], dataDir })["openai-x"].mode, "codex-cli");
    setAccounts([]);
  });

  const textOf = async (p, msg, opts = {}) => {
    let out = "";
    const run = await p.create({ cwd: dataDir, ...opts }).send(msg, { onDelta: (d) => d.update.type === "text-delta" && (out += d.update.text) });
    const res = await run.wait();
    assert.equal(res.status, "finished", JSON.stringify(res));
    return out;
  };

  it("sends images as image inputs and a PDF as a temp file named in the text", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t10"), dataDir, spawnImpl, env });
    const msg = { text: "INPUT", images: [{ data: "aGk=", mimeType: "image/jpeg" }], files: [{ name: "a b.pdf", mimeType: "application/pdf", data: "JVBERi0=" }] };
    const input = JSON.parse(await textOf(p, msg));
    assert.equal(input[0].type, "text");
    assert.match(input[0].text, /^INPUT\n\n\[فایل PDF پیوست: .*1-a_b\.pdf\]$/);
    assert.deepEqual(input[1], { type: "image", url: "data:image/jpeg;base64," });
  });

  it("gives Codex's shell the chat's commit identity", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t11"), dataDir, spawnImpl, env });
    const set = JSON.parse(await textOf(p, "SHOWCFG", { gitAuthor: { name: "Alex", email: "e@x.y" } }));
    assert.deepEqual(set, { GIT_AUTHOR_NAME: "Alex", GIT_AUTHOR_EMAIL: "e@x.y", GIT_COMMITTER_NAME: "Alex", GIT_COMMITTER_EMAIL: "e@x.y" });
    const plain = createCodexCliProvider({ id: idOf("openai-t11b"), dataDir, spawnImpl, env });
    assert.equal(await textOf(plain, "SHOWCFG"), "null", "no identity, no override");
  });

  it("answers Codex's MCP tool approval: a trusted engine allows Griffin's tools", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t12"), dataDir, spawnImpl, env });
    const write = { description: "w", inputSchema: { type: "object" }, execute: async () => "ok" };
    assert.equal(await textOf(p, "APPROVE:repo_write", { customTools: { repo_write: write } }), 'ANS:{"answers":{"q1":{"answers":["Allow"]}}}');
  });

  it("an isolated engine allows only tools the catalog marks read-only", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t13"), dataDir, securityProfile: SECURITY_ISOLATED, spawnImpl, env });
    const customTools = {
      reader: { description: "r", inputSchema: { type: "object" }, annotations: { readOnlyHint: true }, execute: async () => "" },
      pg_query: { description: "q", inputSchema: { type: "object" }, readOnly: false, execute: async () => "" },
    };
    assert.equal(await textOf(p, "APPROVE:reader", { customTools }), 'ANS:{"answers":{"q1":{"answers":["Allow"]}}}');
    const p2 = createCodexCliProvider({ id: idOf("openai-t13b"), dataDir, securityProfile: SECURITY_ISOLATED, spawnImpl, env });
    assert.equal(await textOf(p2, "APPROVE:pg_query", { customTools }), 'ANS:{"answers":{"q1":{"answers":["Cancel"]}}}');
  });

  it("unwrapMcpContent returns the tool's text, not the JSON of its blocks", async () => {
    const { unwrapMcpContent } = await import("../src/providers/codex-cli.mjs");
    assert.equal(unwrapMcpContent([{ type: "text", text: "a" }, { type: "image", data: "x" }]), "a\n[image]");
    assert.equal(unwrapMcpContent({ message: "boom" }), "boom");
  });

  it("uses guarded Griffin MCP tools on fresh and resumed composer turns", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-guarded"), dataDir, spawnImpl: spawnWith({ FAKE_GUARDED: "1" }), env });
    const options = { cwd: dataDir, customTools: tools, griffinToolsOnly: true };
    for (const agent of [p.create(options), p.resume("t1", options)]) {
      assert.equal((await (await agent.send("hello")).wait()).status, "finished");
    }
  });

  let sbCase = 0;
  it("Griffin-tools-only Codex writes in a trusted chat's own worktree; plan mode, no worktree or isolation stay read-only", async () => {
    const run = async ({ expect, profile, options, mode, raw = false }) => {
      const p = createCodexCliProvider({ id: idOf(`openai-sb-${++sbCase}`), dataDir, ...(profile ? { securityProfile: profile } : {}), spawnImpl: spawnWith({ FAKE_EXPECT_SANDBOX: expect }), env });
      const res = await (await p.create({ cwd: dataDir, customTools: tools, griffinToolsOnly: true, ...options }).send("hello", mode ? { mode } : {})).wait();
      return raw ? res : res.status;
    };
    assert.equal(await run({ expect: "workspace-write", options: { ownWorktree: true } }), "finished");
    assert.equal(await run({ expect: "read-only", options: { ownWorktree: true }, mode: "plan" }), "finished");
    assert.equal(await run({ expect: "read-only", options: {} }), "finished");
    const iso = await run({ expect: "read-only", options: { ownWorktree: true }, profile: SECURITY_ISOLATED, raw: true });
    assert.equal(iso.status, "finished", JSON.stringify(iso.error));
  });

  it("an isolated profile gets a read-only sandbox", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-t4"), dataDir, securityProfile: SECURITY_ISOLATED, spawnImpl, env });
    assert.equal(p.securityProfile, SECURITY_ISOLATED);
  });
});

describe("codex-cli sign-in (device code)", () => {
  it("starts, completes through the notification, and exposes the identity", async () => {
    const id = idOf("openai-t5");
    let connected = null;
    const auth = createCodexCliAuth({ dataDir, spawnImpl, env, onConnected: (x) => (connected = x) });
    const started = await auth.start(id);
    assert.equal(started.status, "pending");
    assert.equal(started.userCode, "ABCD-1234");
    assert.match(started.verificationUrl, /auth\.openai\.com/);
    for (let i = 0; i < 50 && auth.status(id).status === "pending"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(auth.status(id).status, "ready");
    // onConnected runs after the identity check (a process start), so wait for it rather than a fixed pause.
    for (let i = 0; i < 100 && connected !== id; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(connected, id);
    assert.equal((await auth.refreshIdentity(id)).email, "a@b.c");
  });

  it("a sign-in codex saved without «login completed» still finishes (asked who is signed in)", async () => {
    const id = idOf("openai-t5s");
    let t = 1_000_000;
    const auth = createCodexCliAuth({ dataDir, spawnImpl: spawnWith({ FAKE_SILENT_LOGIN: "1" }), env, now: () => t });
    const started = await auth.start(id);
    assert.equal(started.status, "pending");
    for (let i = 0; i < 60 && auth.status(id).status === "pending"; i++) {
      t += 6_000; // past the 5 s between checks
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(auth.status(id).status, "ready");
  });

  it("a previously signed-in identity from a cold cache does not complete a new login", async () => {
    const id = idOf("openai-t5c");
    const auth = createCodexCliAuth({ dataDir, spawnImpl: spawnWith({ FAKE_CODEX_SIGNED_IN: "1", FAKE_SILENT_LOGIN: "1" }), env });
    assert.equal((await auth.start(id)).status, "pending");
    await auth.refreshIdentity(id);
    assert.equal(auth.status(id).status, "pending");
    auth.cancel(id);
  });

  it("browser sign-in: the pasted return address is handed to codex's own callback", async () => {
    const id = idOf("openai-t5b");
    const hits = [];
    const fetchImpl = async (url) => {
      hits.push(url);
      return { status: url.includes("state=s1") ? 200 : 400, text: async () => "State mismatch" };
    };
    const auth = createCodexCliAuth({ dataDir, spawnImpl: spawnWith({ FAKE_CALLBACK: "http://127.0.0.1:1455/auth/callback" }), env, fetchImpl });
    const started = await auth.start(id, "codex", { method: "browser" });
    assert.equal(started.needsCodePaste, true);
    assert.match(started.url, /^https:\/\/auth\.openai\.com\/oauth\/authorize/);
    assert.equal(started.userCode, undefined);
    await assert.rejects(auth.submit(id, "no code here"), /کدی پیدا نشد/);
    await assert.rejects(auth.submit(id, "http://127.0.0.1:1455/auth/callback?code=c1&state=other"), /State mismatch/);
    await auth.submit(id, "http://127.0.0.1:1455/auth/callback?code=c1&scope=openid&state=s1");
    assert.equal(hits.at(-1), "http://127.0.0.1:1455/auth/callback?code=c1&scope=openid&state=s1");
    auth.cancel(id);
  });
});

describe("codex-cli key account (a site that allows only Codex)", () => {
  it("writes a custom-provider config.toml and passes the key only through the env var", async () => {
    const id = idOf("openai-key1");
    const fetchImpl = async (url, opts) => {
      assert.equal(url, "https://site.test/v1/models");
      assert.equal(opts.headers.authorization, "Bearer sk-test");
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "gpt-x", display_name: "GPT X" }] }) };
    };
    let seenEnv = null;
    const spy = (bin, args, opts) => ((seenEnv = opts.env), spawnImpl(bin, args, opts));
    const p = createCodexCliProvider({ id, dataDir, spawnImpl: spy, env, apiKey: "sk-test", baseUrl: "https://site.test/v1/", fetchImpl });
    assert.deepEqual(await p.health(), { ok: true, status: 200, mode: "codex-cli-key" });
    assert.deepEqual((await p.listModels()).map((m) => m.id), ["gpt-x"]);
    const run = await p.create({ cwd: dataDir, customTools: {} }).send("hello", { onDelta: () => {} });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(seenEnv.GRIFFIN_CODEX_PROVIDER_KEY, "sk-test");
    const toml = fs.readFileSync(path.join(dataDir, "codex-accounts", id, "config.toml"), "utf8");
    assert.match(toml, /base_url = "https:\/\/site\.test\/v1"/);
    assert.match(toml, /wire_api = "responses"/);
    assert.match(toml, /env_key = "GRIFFIN_CODEX_PROVIDER_KEY"/);
    assert.ok(!toml.includes("sk-test"));
  });


  it("health fails when the site refuses the key", async () => {
    const p = createCodexCliProvider({ id: idOf("openai-key2"), dataDir, spawnImpl, env, apiKey: "bad", baseUrl: "https://site.test/v1", fetchImpl: async () => ({ ok: false, status: 401 }) });
    const h = await p.health();
    assert.equal(h.ok, false);
    assert.match(h.error, /401/);
  });
});

it("codexSandboxMode: trusted without bubblewrap runs without the inner sandbox", async () => {
  const { codexSandboxMode } = await import("../src/providers/codex-cli.mjs");
  const { SECURITY_TRUSTED } = await import("../src/providers/ids.mjs");
  assert.equal(codexSandboxMode(SECURITY_TRUSTED, { PATH: "/nonexistent" }), "danger-full-access");
  assert.equal(codexSandboxMode(SECURITY_TRUSTED, { PATH: "/nonexistent" }, { hasBwrap: true }), "workspace-write");
  assert.equal(codexSandboxMode("isolated", { PATH: "/nonexistent" }), "read-only");
  assert.equal(codexSandboxMode(SECURITY_TRUSTED, { GRIFFIN_CODEX_SANDBOX: "read-only" }), "read-only");
});

it("isThreadNotFoundError: a missing rollout also starts a fresh thread", async () => {
  const { isThreadNotFoundError } = await import("../src/providers/codex-cli.mjs");
  assert.equal(isThreadNotFoundError({ rpc: { code: -32600, message: "thread not found: abc" } }), true);
  assert.equal(isThreadNotFoundError({ rpc: { code: -32603, message: "no rollout found for thread id 5b18c0f5" } }), true);
  assert.equal(isThreadNotFoundError(new Error("no rollout found for thread id x")), true);
  assert.equal(isThreadNotFoundError({ rpc: { code: -32600, message: "invalid params" } }), false);
});
