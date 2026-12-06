import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createAgyAcpProvider, createAgyAuth, newSettleWatch, permissionOutcome, promptUsage, stopConnection, versionAtLeast, agyDirs } from "../src/providers/agy-acp.mjs";
import { classifyEngineError } from "../src/doctor.mjs";
import { probeVerdict } from "../src/engine-state.mjs";
import { createProviders, PROVIDER_OPENAI, SECURITY_TRUSTED, setAccounts } from "../src/providers/index.mjs";

const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-acp-test-"));
const spawnImpl = (_bin, args, opts) => spawn(process.execPath, [fake, ...args], opts);
const env = { ...process.env, GRIFFIN_DATA: dataDir, FAKE_SIGNED_IN: "1" };
const ids = [];
const idOf = (n) => (ids.push(n), n);
after(() => {
  for (const id of ids) stopConnection(id);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const tools = { echo: { description: "echo", inputSchema: { type: "object", properties: {} }, execute: async () => "hi" } };

describe("agy-acp provider", () => {
  it("streams a turn: thinking, text, tool call, finish; the session id becomes the agent id", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a1"), dataDir, spawnImpl, env });
    const agent = p.create({ cwd: dataDir, customTools: tools, rules: "be brief" });
    const events = [];
    const run = await agent.send("hello", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "hello");
    assert.equal(events.find((e) => e.type === "thinking-delta").text, "hmm");
    assert.equal(events.find((e) => e.type === "tool-call-started").toolCall.args.toolName, "griffin echo");
    assert.equal(events.find((e) => e.type === "tool-call-completed").toolCall.result.status, "success");
    assert.match(agent.agentId, /^s1-\d+-1$/);
  });

  it("shows a bridged tool by its plain name, not mcp__server__tool", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a8"), dataDir, spawnImpl, env });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("MCPNAME", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    const names = events.filter((e) => e.type.startsWith("tool-call")).map((e) => e.toolCall.args.toolName);
    assert.deepEqual(names, ["http_check", "http_check"]);
  });

  it("holds the turn until the reply and the tool it started are done, then reports usage", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a7"), dataDir, spawnImpl, env, settle: { debounceMs: 120, quietLimitMs: 2_000, unlearnedLimitMs: 1_500, pollMs: 20 } });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("LATE", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "start late");
    assert.equal(events.find((e) => e.type === "tool-call-completed").callId, "bg1");
    assert.deepEqual(events.find((e) => e.type === "turn-ended").usage, { input: 100, output: 20, cacheRead: 60, cacheWrite: 0 });
  });

  it("an account that is not signed in fails with code auth, not a hang", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a2"), dataDir, spawnImpl, env: { ...env, FAKE_SIGNED_IN: "0" } });
    assert.equal((await p.health()).ok, false);
    const res = await (await p.create({ cwd: dataDir }).send("hi")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "auth");
  });

  it("reports a missing resumed session to the runner even if load is unsupported", async () => {
    const p = createAgyAcpProvider({
      id: idOf("openai-stale-session"), dataDir, spawnImpl,
      env: { ...env, FAKE_MISSING_SESSION: "1" },
      settle: { unlearnedLimitMs: 20, pollMs: 5 },
    });
    const stale = await (await p.resume("stale-session").send("hello")).wait();
    assert.deepEqual(stale, {
      status: "error",
      error: { message: "Session not found: stale-session", code: "agent_not_found" },
    });
    assert.deepEqual(await (await p.create().send("hello")).wait(), { status: "finished" });
  });

  it("maps a quota error to plan_limit", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a3"), dataDir, spawnImpl, env });
    const res = await (await p.create({ cwd: dataDir }).send("QUOTA")).wait();
    assert.equal(res.error.code, "plan_limit");
  });

  it("lists models from agy and selects a new model through its config option", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-models"), dataDir, spawnImpl, env: { ...env, FAKE_LIVE_MODELS: "1" }, settle: { unlearnedLimitMs: 20, pollMs: 5 } });
    assert.deepEqual((await p.listModels()).map((m) => m.id), ["new-flash", "new-pro"]);
    assert.deepEqual(await (await p.create({ model: "new-pro" }).send("hello")).wait(), { status: "finished" });
    const invalid = await (await p.create({ model: "missing" }).send("hello")).wait();
    assert.match(invalid.error.message, /Unknown model choice/);
  });

  it("checks a real turn and detects a blocked account with valid credentials", async () => {
    const working = createAgyAcpProvider({ id: idOf("openai-working"), dataDir, spawnImpl, env });
    assert.equal((await working.probe()).ok, true);
    assert.deepEqual(await working.usage(), { quotaUnavailable: true, windows: [] });

    const blocked = createAgyAcpProvider({ id: idOf("openai-blocked"), dataDir, spawnImpl, env: { ...env, FAKE_BLOCKED: "1" } });
    assert.equal((await blocked.health()).ok, true);
    const check = await blocked.probe();
    assert.equal(check.ok, false);
    assert.equal(check.status, 401);
    assert.match(check.detail, /violation of Terms of Service/);
    const run = await blocked.create().send("hello");
    assert.equal((await run.wait()).error.code, "auth");
  });

  it("keeps a license refusal distinct from a quota error, including at sign-in", async () => {
    for (const step of ["prompt", "authenticate"]) {
      const p = createAgyAcpProvider({ id: idOf(`openai-license-${step}`), dataDir, spawnImpl, env: { ...env, FAKE_LICENSE_AT: step } });
      const run = await p.create().send("hello");
      const result = await run.wait();
      assert.equal(result.status, "error");
      assert.equal(result.error.code, "license_required");
      assert.match(result.error.message, /#3501/);
      const check = await p.probe();
      const cause = classifyEngineError({ status: check.status, text: check.detail });
      assert.equal(cause, "license");
      assert.equal(probeVerdict({ cause }), "auth");
    }
  });

  it("refuses a runtime older than 1.5.1", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a4"), dataDir, spawnImpl, env: { ...env, FAKE_VERSION: "1.4.9" } });
    const res = await (await p.create({ cwd: dataDir }).send("hi")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "engine_unavailable");
    assert.equal(versionAtLeast("1.5.1"), true);
    assert.equal(versionAtLeast("1.4.9"), false);
    assert.equal(versionAtLeast("2.0.0"), true);
  });

  it("keeps each account's state under its own HOME", () => {
    assert.notEqual(agyDirs("a", env).home, agyDirs("b", env).home);
  });

  it("always builds the official ACP provider for existing and new Antigravity accounts", () => {
    setAccounts([{ id: "openai-y", kind: PROVIDER_OPENAI }]);
    const a = { id: "openai-y", plan: "antigravity", model: "m" };
    assert.equal(createProviders({ accounts: [{ ...a, transport: "cli" }], dataDir })["openai-y"].mode, "agy-acp");
    assert.equal(createProviders({ accounts: [a], dataDir })["openai-y"].mode, "agy-acp");
    assert.equal(createProviders({ accounts: [{ ...a, transport: "direct" }], dataDir })["openai-y"].mode, "agy-acp");
    setAccounts([]);
  });
});

describe("agy-acp permissions", () => {
  const options = [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }];
  it("a trusted engine allows, an isolated one only Griffin's own tools", () => {
    const shell = { params: { options, toolCall: { title: "run shell", kind: "execute", rawInput: { command: "ls" } } } };
    const ours = { params: { options, toolCall: { title: "griffin echo", kind: "other" } } };
    assert.equal(permissionOutcome(shell, { trusted: true }).outcome.optionId, "a");
    assert.equal(permissionOutcome(shell, { trusted: false }).outcome.optionId, "r");
    assert.equal(permissionOutcome(ours, { trusted: false }).outcome.optionId, "a");
    assert.equal(permissionOutcome({ params: { options: [] } }, { trusted: false }).outcome.outcome, "cancelled");
  });
});

describe("agy-acp sign-in (agy acp --login)", () => {
  it("gives the Google link, takes the pasted code, and goes ready", async () => {
    const id = idOf("openai-a5");
    let connected = null;
    const auth = createAgyAuth({ dataDir, spawnImpl, env, onConnected: (x) => (connected = x) });
    const started = await auth.start(id);
    assert.equal(started.status, "pending");
    assert.match(started.url, /^https:\/\/accounts\.google\.com\//);
    const done = await auth.submit(id, "good-code");
    assert.equal(done.status, "ready");
    // onConnected runs after the identity check (a process start), so wait for it rather than a fixed pause.
    for (let i = 0; i < 100 && connected !== id; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(connected, id);
  });

  it("a wrong code fails with the agent's message", async () => {
    const id = idOf("openai-a6");
    const auth = createAgyAuth({ dataDir, spawnImpl, env });
    await auth.start(id);
    await assert.rejects(() => auth.submit(id, "nope"), /bad code/);
    assert.equal(auth.status(id).status, "failed");
  });
});

describe("agy-acp settle watch and usage", () => {
  it("waits longer while a reply is open or a tool runs, shorter after a usage_update", () => {
    let now = 0;
    const w = newSettleWatch(() => now);
    const cfg = { debounceMs: 3_000, quietLimitMs: 120_000, unlearnedLimitMs: 15_000 };
    assert.equal(w.holdMs(cfg), 3_000);
    w.seen({ sessionUpdate: "agent_message_chunk" });
    assert.equal(w.holdMs(cfg), 15_000, "an open reply before any usage_update was seen is a guess");
    w.seen({ sessionUpdate: "usage_update" });
    assert.equal(w.holdMs(cfg), 3_000);
    w.seen({ sessionUpdate: "tool_call", toolCallId: "t", status: "in_progress" });
    assert.equal(w.holdMs(cfg), 120_000);
    w.seen({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" });
    assert.equal(w.holdMs(cfg), 3_000);
    w.seen({ sessionUpdate: "agent_message_chunk" });
    assert.equal(w.holdMs(cfg), 120_000, "after one usage_update the reply end is known");
    now = 500;
    assert.equal(w.quietFor(), 500);
  });

  it("maps agy 1.5 usage (input without cache reads, output with thoughts)", () => {
    assert.deepEqual(promptUsage({ inputTokens: 10, outputTokens: 4, cachedReadTokens: 6, thoughtTokens: 2 }), { input: 10, output: 4, cacheRead: 6, cacheWrite: 0 });
    assert.equal(promptUsage(undefined), null);
    assert.equal(promptUsage({}), null);
  });
});
