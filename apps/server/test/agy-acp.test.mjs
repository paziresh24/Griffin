import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { agyModelLabels, agyOrchestratorArgs, clearAgyLogin, createAgyAcpProvider, createAgyAuth, newSettleWatch, permissionOutcome, promptUsage, readAgyIdentity, removeAgyState, stopConnection, versionAtLeast, agyDirs } from "../src/providers/agy-acp.mjs";
import { classifyEngineError } from "../src/doctor.mjs";
import { probeVerdict } from "../src/engine-state.mjs";
import { createProviders, PROVIDER_OPENAI, SECURITY_TRUSTED, setAccounts } from "../src/providers/index.mjs";

const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-acp-test-"));
// The fake's switches ride on the spawn: the engine env keeps only the machine's part (isolation.mjs engineEnv).
const spawnWith = (knobs) => (_bin, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, ...knobs } });
const spawnImpl = spawnWith({ FAKE_SIGNED_IN: "1" });
const env = { ...process.env, GRIFFIN_DATA: dataDir };
const ids = [];
const idOf = (n) => (ids.push(n), n);
after(() => {
  for (const id of ids) stopConnection(id);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const tools = { echo: { description: "echo", inputSchema: { type: "object", properties: {} }, execute: async () => "hi" } };

describe("agy-acp provider", () => {
  // 2026-12-29: every picture sent to a Gemini chat on agy was dropped (the prompt was text only) and the
  // model kept answering «no picture was attached», though agy advertises promptCapabilities.image.
  it("the owner's pictures reach an agent that takes images; one that does not is told a picture came", async () => {
    const picture = { text: "PICTURE look", images: [{ data: "aGk=", mimeType: "image/jpeg" }] };
    const p = createAgyAcpProvider({ id: idOf("openai-img"), dataDir, spawnImpl, env });
    const events = [];
    await (await p.create({ cwd: dataDir }).send(picture, { onDelta: (d) => events.push(d.update) })).wait();
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "text:plain,image:image/jpeg:aGk=");

    const blind = createAgyAcpProvider({ id: idOf("openai-noimg"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_NO_IMAGES: "1" }), env });
    const seen = [];
    await (await blind.create({ cwd: dataDir }).send(picture, { onDelta: (d) => seen.push(d.update) })).wait();
    assert.equal(seen.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "text:told");
  });

  it("the owner's PDFs reach an agent that takes embedded context; a refused PDF is retried as a note", async () => {
    const pdf = { text: "PICTURE read this", files: [{ name: "report.pdf", mimeType: "application/pdf", data: "JVBERg==" }] };
    const text = (events) => events.filter((e) => e.type === "text-delta").map((e) => e.text).join("");
    const p = createAgyAcpProvider({ id: idOf("openai-pdf"), dataDir, spawnImpl, env });
    const events = [];
    await (await p.create({ cwd: dataDir }).send(pdf, { onDelta: (d) => events.push(d.update) })).wait();
    assert.equal(text(events), "text:plain,pdf:application/pdf:JVBERg==");

    const refusing = createAgyAcpProvider({ id: idOf("openai-pdf-refused"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_REFUSE_PDF: "1" }), env });
    const seen = [];
    assert.deepEqual(await (await refusing.create({ cwd: dataDir }).send(pdf, { onDelta: (d) => seen.push(d.update) })).wait(), { status: "finished" });
    assert.equal(text(seen), "text:told");
  });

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

  it("a turn the agent still holds is cancelled and the message goes again; a stuck agent still errors out", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-busy1"), dataDir, spawnImpl, env, settle: { busyRetryMs: 20 } });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("BUSYONCE", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "second try");
    const stuck = createAgyAcpProvider({ id: idOf("openai-busy2"), dataDir, spawnImpl, env, settle: { busyRetryMs: 20 } });
    const bad = await (await stuck.create({ cwd: dataDir }).send("BUSYALWAYS", { onDelta: () => {} })).wait();
    assert.equal(bad.status, "error");
    assert.match(bad.error.message, /another turn is already in progress/);
  });

  it("a session that keeps its turn is closed and a fresh session answers (Kimi after a restart)", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-busy3"), dataDir, spawnImpl, env, settle: { busyRetryMs: 20 } });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("BUSYWEDGED", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.equal(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), "fresh session");
  });

  it("a turn that goes silent is cut, the agent restarted, the session resumed and told to carry on", async () => {
    const mark = path.join(dataDir, `stall-${process.pid}-${Date.now()}`);
    const p = createAgyAcpProvider({ id: idOf("openai-stall1"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_STALL_FILE: mark }), env, settle: { stallMs: 400, stallCheckMs: 40 } });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("do the work", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.match(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), /continued after: \(سیستم\) اتصال مدل/);
    // A running tool is not silence: nothing is cut while one is open (the fake never answers; cancel ends the turn).
  });

  it("a turn that goes silent right after a whole reply ends as finished, not «went silent»", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-stall2"), dataDir, spawnImpl, env, settle: { stallMs: 300, stallCheckMs: 30 } });
    const events = [];
    const run = await p.create({ cwd: dataDir }).send("REPLYTHENSILENT", { onDelta: (d) => events.push(d.update) });
    assert.deepEqual(await run.wait(), { status: "finished" });
    assert.match(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), /waiting for your approval/);
    // Not restarted and told to carry on (the fake would answer that prompt with «hello» and a tool call).
    assert.doesNotMatch(events.filter((e) => e.type === "text-delta").map((e) => e.text).join(""), /hello/);
    assert.ok(!events.some((e) => e.type === "tool-call-started"));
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
    // The agent's own window (usage_update size) rides on the turn's usage for the gauge.
    assert.deepEqual(events.find((e) => e.type === "turn-ended").usage, { input: 100, output: 20, cacheRead: 60, cacheWrite: 0, summed: true, contextWindow: 100 });
  });

  it("an account that is not signed in fails with code auth, not a hang", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a2"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "0" }), env });
    assert.equal((await p.health()).ok, false);
    const res = await (await p.create({ cwd: dataDir }).send("hi")).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "auth");
  });

  it("reports a missing resumed session to the runner even if load is unsupported", async () => {
    const p = createAgyAcpProvider({
      id: idOf("openai-stale-session"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_MISSING_SESSION: "1" }),
      env,
      settle: { unlearnedLimitMs: 20, pollMs: 5 },
    });
    const stale = await (await p.resume("stale-session").send("hello")).wait();
    // agy restarts a session with no tool binding (restartLegacyMcp): it is reported gone before resume.
    assert.equal(stale.status, "error");
    assert.equal(stale.error.code, "agent_not_found");
    assert.match(stale.error.message, /^Session not found: stale-session/);
    assert.deepEqual(await (await p.create().send("hello")).wait(), { status: "finished" });
  });

  it("maps a quota error to plan_limit", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-a3"), dataDir, spawnImpl, env });
    const res = await (await p.create({ cwd: dataDir }).send("QUOTA")).wait();
    assert.equal(res.error.code, "plan_limit");
  });

  it("lists models from agy and selects a new model through its config option", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-models"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_LIVE_MODELS: "1" }), env, settle: { unlearnedLimitMs: 20, pollMs: 5 } });
    assert.deepEqual((await p.listModels()).map((m) => m.id), ["new-flash", "new-pro"]);
    assert.deepEqual(await (await p.create({ model: "new-pro" }).send("hello")).wait(), { status: "finished" });
    const invalid = await (await p.create({ model: "missing" }).send("hello")).wait();
    assert.match(invalid.error.message, /Unknown model choice/);
  });

  it("checks a real turn and detects a blocked account with valid credentials", async () => {
    const working = createAgyAcpProvider({ id: idOf("openai-working"), dataDir, spawnImpl, env });
    assert.equal((await working.probe()).ok, true);
    const quota = await working.usage({ fresh: true });
    assert.ok(quota.quotaUnavailable || Array.isArray(quota.windows));

    const blocked = createAgyAcpProvider({ id: idOf("openai-blocked"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_BLOCKED: "1" }), env });
    assert.equal((await blocked.health()).ok, true);
    const check = await blocked.probe();
    assert.equal(check.ok, false);
    assert.equal(check.status, 401);
    assert.match(check.detail, /violation of Terms of Service/);
    const run = await blocked.create().send("hello");
    assert.equal((await run.wait()).error.code, "auth");
  });

  it("an agy that cannot build its executor (no model plan, the VPN exit down) is an unavailable engine, not an answer", async () => {
    const down = createAgyAcpProvider({ id: idOf("openai-no-executor"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_NO_EXECUTOR: "1" }), env });
    const check = await down.probe();
    assert.equal(check.ok, false);
    assert.equal(check.status, 503, "no verdict on the login");
    const deltas = [];
    const res = await (await down.create().send("hello", { onDelta: (d) => deltas.push(d.update) })).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "engine_unavailable");
    assert.match(res.error.message, /failed to construct executor/);
    assert.equal(deltas.some((d) => d.type === "text-delta"), false, "the line is not shown as the answer");
  });

  it("a content-filter refusal after a thought is content_blocked: no plan limit, no «finished» with the banner as the answer", async () => {
    const { agyReplyError } = await import("../src/providers/agy-acp.mjs");
    const banner = "⚠ agent executor error: generating and executing: A response attempt was blocked by content safety filters\nOutput retries exhausted after 4 attempts";
    assert.equal(agyReplyError(banner, { sawThought: true }).code, "content_blocked");
    assert.equal(agyReplyError(banner).code, "content_blocked");
    const blocked = createAgyAcpProvider({ id: idOf("openai-content-blocked"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_CONTENT_BLOCKED: "1" }), env });
    const deltas = [];
    const res = await (await blocked.create().send("hello", { onDelta: (d) => deltas.push(d.update) })).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "content_blocked");
    assert.equal(deltas.some((d) => d.type === "text-delta" && /content safety/.test(d.text)), false);
  });

  it("detects ToS-disabled and #3501 license banners emitted as normal text with end_turn, without leaking text-delta", async () => {
    const blockedText = createAgyAcpProvider({ id: idOf("openai-blocked-text"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_BLOCKED_TEXT: "1" }), env });
    const check = await blockedText.probe();
    assert.equal(check.ok, false);
    assert.equal(check.status, 401);
    assert.match(check.detail, /violation of Terms of Service/);
    assert.equal(classifyEngineError({ status: check.status, text: check.detail }), "blocked");
    assert.equal(probeVerdict({ cause: "blocked" }), "auth");

    const deltas = [];
    const run = await blockedText.create().send("hello", { onDelta: (d) => deltas.push(d.update) });
    const res = await run.wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "auth");
    assert.match(res.error.message, /violation of Terms of Service/);
    assert.equal(deltas.some((d) => d.type === "text-delta"), false);

    const licenseText = createAgyAcpProvider({ id: idOf("openai-license-text"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_LICENSE_TEXT: "1" }), env });
    const licCheck = await licenseText.probe();
    assert.equal(licCheck.ok, false);
    assert.equal(licCheck.status, 401);
    assert.match(licCheck.detail, /#3501/);

    const licDeltas = [];
    const licRun = await licenseText.create().send("hello", { onDelta: (d) => licDeltas.push(d.update) });
    const licRes = await licRun.wait();
    assert.equal(licRes.status, "error");
    assert.equal(licRes.error.code, "license_required");
    assert.equal(licDeltas.some((d) => d.type === "text-delta"), false);

    const healthy = createAgyAcpProvider({ id: idOf("openai-quoted"), dataDir, spawnImpl, env, settle: { debounceMs: 50, quietLimitMs: 500, unlearnedLimitMs: 100, pollMs: 10 } });
    const qDeltas = [];
    const qRes = await (await healthy.create().send("QUOTED_BLOCK", { onDelta: (d) => qDeltas.push(d.update) })).wait();
    assert.equal(qRes.status, "finished", JSON.stringify(qRes));
    assert.match(qDeltas.filter((d) => d.type === "text-delta").map((d) => d.text).join(""), /Terms of Service/);

    // The exact vendor banner is an account error even after a thought, never a finished assistant answer.
    const { agyReplyError } = await import("../src/providers/agy-acp.mjs");
    const banner = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";
    assert.equal(agyReplyError(banner, { sawThought: true }).code, "auth");
    assert.equal(agyReplyError(banner, { toolCalls: 1 }).code, "auth");
    assert.equal(agyReplyError(`The error you quoted is: ${banner}`, { sawThought: true }), null);
  });

  it("turns agy's quota banner at the end of a turn into a plan-limit error with its pool and reset, also after tools", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-banner"), dataDir, spawnImpl, env, settle: { debounceMs: 50, quietLimitMs: 500, unlearnedLimitMs: 100, pollMs: 10 } });
    const cases = [
      ["BANNER_AFTER_TOOLS", "claude", 142 * 3600_000, "The build is still running."],
      ["BANNER_INLINE", "gemini", 3 * 3600_000, "Half an answer.\n"],
    ];
    for (const [prompt, pool, aboutMs, shown] of cases) {
      const deltas = [];
      const before = Date.now();
      const res = await (await p.create({ customTools: tools }).send(prompt, { onDelta: (d) => deltas.push(d.update) })).wait();
      assert.equal(res.status, "error", prompt);
      assert.equal(res.error.code, "plan_limit");
      assert.equal(res.error.pool, pool);
      assert.match(res.error.message, /^⚠ (Third-party|Individual) quota reached/);
      assert.ok(res.error.resetsAt > before + aboutMs && res.error.resetsAt < before + aboutMs + 3600_000, prompt);
      // The answer before it stays; the banner itself never becomes assistant text.
      assert.equal(deltas.filter((d) => d.type === "text-delta").map((d) => d.text).join(""), shown);
    }
    // A ⚠ line the model writes itself, with more answer after it, is text.
    const deltas = [];
    const ok = await (await p.create({ customTools: tools }).send("WARN_IN_ANSWER", { onDelta: (d) => deltas.push(d.update) })).wait();
    assert.equal(ok.status, "finished", JSON.stringify(ok));
    assert.equal(deltas.filter((d) => d.type === "text-delta").map((d) => d.text).join(""), "Steps:\n⚠ back up first\n⚠ The rate limit of your API is 10 req/s; stay under it. Then deploy.");
  });

  it("goes on in the same session when Google drops one model request mid-turn, and ends as an error when it keeps doing so", async () => {
    const p = createAgyAcpProvider({ id: idOf("openai-upstream"), dataDir, spawnImpl, env, settle: { debounceMs: 50, quietLimitMs: 500, unlearnedLimitMs: 100, pollMs: 10, upstreamRetryMs: 10 } });
    const send = async (prompt) => {
      const deltas = [];
      const res = await (await p.create({ customTools: tools }).send(prompt, { onDelta: (d) => deltas.push(d.update) })).wait();
      return { res, shown: deltas.filter((d) => d.type === "text-delta").map((d) => d.text).join("") };
    };
    const once = await send("UPSTREAM");
    assert.equal(once.res.status, "finished", JSON.stringify(once.res));
    assert.equal(once.shown, "carried on", "the vendor's line is not the assistant's text");
    const always = await send("UPSTREAM_ALWAYS");
    assert.equal(always.res.status, "error", "a dropped turn is never «finished»");
    assert.equal(always.res.error.code, "upstream");
    assert.match(always.res.error.message, /INVALID_ARGUMENT \(code 400\)/);
    assert.equal(always.shown, "");
  });

  it("keeps a license refusal distinct from a quota error, including at sign-in", async () => {
    for (const step of ["prompt", "authenticate"]) {
      const p = createAgyAcpProvider({ id: idOf(`openai-license-${step}`), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_LICENSE_AT: step }), env });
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
    const p = createAgyAcpProvider({ id: idOf("openai-a4"), dataDir, spawnImpl: spawnWith({ FAKE_SIGNED_IN: "1", FAKE_VERSION: "1.4.9" }), env });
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

  it("reads id_token_email without returning token, clears it on logout, and drops HOME on remove", async () => {
    const id = idOf("openai-a7");
    const tokenPath = path.join(agyDirs(id, env).home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, JSON.stringify({ token: "secret-oauth", auth_method: "oauth-personal", id_token_email: "user.one@example.com" }));
    assert.deepEqual(readAgyIdentity(id, env), { email: "user.one@example.com" });

    const auth = createAgyAuth({ dataDir, spawnImpl, env });
    assert.deepEqual(auth.identity(id), { email: "user.one@example.com", plan: null, method: "agy-acp" });

    await auth.logout(id);
    assert.equal(fs.existsSync(tokenPath), false);
    assert.equal(auth.identity(id), null);

    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, JSON.stringify({ token: "secret-2", id_token_email: "other@gmail.com" }));
    clearAgyLogin(id, env);
    assert.equal(fs.existsSync(tokenPath), false);

    auth.remove(id);
    assert.equal(fs.existsSync(agyDirs(id, env).root), false);
    removeAgyState(id, env);
    assert.equal(fs.existsSync(agyDirs(id, env).root), false);
  });
});

it("agyReplyError: verification banner keeps its link; plain limit text without ⚠ is a plan limit", async () => {
  const { agyReplyError } = await import("../src/providers/agy-acp.mjs");
  const v = agyReplyError("⚠ Verification Required\nVisit https://accounts.google.com/verify?x=1 to continue.");
  assert.equal(v.code, "auth");
  assert.equal(v.verifyUrl, "https://accounts.google.com/verify?x=1");
  assert.equal(agyReplyError("You have exhausted your capacity on this model. Resets in 3h.").code, "plan_limit");
  assert.equal(agyReplyError("Sure, here is the plan."), null);
});

describe("agy Orchestrator roles", () => {
  const labels = new Map([["gemini-4-neon-high", "Gemini Neon (High)"], ["gemini-helium-medium", "Gemini Helium (Medium)"], ["gemini-helium-low", "Gemini Helium (Low)"]]);
  const E = (o) => ({ ...o });
  it("builds --settings with display labels from the planner/executor models and efforts; empty = nothing", () => {
    assert.deepEqual(agyOrchestratorArgs(E({})), []);
    const args = agyOrchestratorArgs(E({ GRIFFIN_AGY_ORCH_PLANNER: "gemini-4-neon", GRIFFIN_AGY_ORCH_PLANNER_EFFORT: "high", GRIFFIN_AGY_ORCH_EXECUTOR: "gemini-helium", GRIFFIN_AGY_ORCH_EXECUTOR_EFFORT: "medium" }), labels);
    assert.equal(args[0], "--settings");
    assert.deepEqual(JSON.parse(args[1]), { orchestrator: { planner: "Gemini Neon (High)", executor: "Gemini Helium (Medium)" } });
    // a variant id that names its effort wins over the separate setting; a role may be set alone
    assert.deepEqual(JSON.parse(agyOrchestratorArgs(E({ GRIFFIN_AGY_ORCH_EXECUTOR: "gemini-helium-low", GRIFFIN_AGY_ORCH_EXECUTOR_EFFORT: "high" }), labels)[1]), { orchestrator: { executor: "Gemini Helium (Low)" } });
    // a label typed as is passes through; an unsafe value is dropped
    assert.deepEqual(JSON.parse(agyOrchestratorArgs(E({ GRIFFIN_AGY_ORCH_PLANNER: "Gemini Neon (Low)" }), labels)[1]), { orchestrator: { planner: "Gemini Neon (Low)" } });
    assert.deepEqual(agyOrchestratorArgs(E({ GRIFFIN_AGY_ORCH_PLANNER: "bad;rm" }), labels), []);
  });
  it("puts --settings before the acp subcommand", async () => {
    const { AGY_FLAVOR } = await import("../src/providers/agy-acp.mjs");
    assert.deepEqual(AGY_FLAVOR.args(["--settings", "{}"]), ["--settings", "{}", "acp", "--disable-telemetry"]);
    assert.deepEqual(AGY_FLAVOR.args(["--login"]), ["acp", "--login", "--disable-telemetry"]);
    assert.deepEqual(AGY_FLAVOR.args([]), ["acp", "--disable-telemetry"]);
  });
  it("reads labels from `agy models` output and tolerates a failing binary", () => {
    const run = () => "gemini-4-neon-low\tGemini Neon (Low)\nnoise line\n";
    assert.equal(agyModelLabels("openai-lab1", { bin: "agy", run }).get("gemini-4-neon-low"), "Gemini Neon (Low)");
    assert.equal(agyModelLabels("openai-lab2", { bin: "agy", run: () => { throw new Error("x"); } }).size, 0);
  });
});
