import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";

// The provider runs without a CLI: a fake daemon (startDaemonImpl) and a fake query (queryImpl).
const {
  createQoderProvider,
  PROVIDER_QODER,
  QODER_MODELS,
  withQoderModels,
  qoderConfigDir,
  qoderDaemonEnv,
  stopQoderDaemon,
  stopAllQoderDaemons,
} = await import("../src/providers/qoder.mjs");
const { createProviders, kindOf, KINDS, setAccounts } = await import("../src/providers/index.mjs");
const { ACCOUNT_ID, splitModel } = await import("../src/providers/ids.mjs");
const { forEngine } = await import("../src/attachments.mjs");
const { createDoctor } = await import("../src/doctor.mjs");

function tmpDir(prefix = "qoder-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeDaemon(overrides = {}) {
  let stopped = false;
  return {
    get stopped() { return stopped; },
    async auth() { return true; },
    async accountInfo() { return { email: "dev@example.com", name: "Dev", subscriptionType: "Pro" }; },
    async getModels() { return [{ value: "glm51", displayName: "GLM-5.1", description: "fast", isEnabled: true }, { value: "disabled-m", displayName: "Off", isEnabled: false }]; },
    async stop() { stopped = true; },
    ...overrides,
  };
}

test("qoder id kind, splitModel and factory routing", () => {
  assert.ok(KINDS.includes(PROVIDER_QODER));
  assert.equal(kindOf("qoder"), "qoder");
  assert.ok(ACCOUNT_ID.test("qoder"));
  assert.ok(ACCOUNT_ID.test("qoder-2"));
  setAccounts([{ id: "qoder-work" }]);
  assert.equal(kindOf("qoder-work"), "qoder");
  assert.deepEqual(splitModel("qoder-work:ultimate"), { provider: "qoder-work", model: "ultimate" });

  const built = createProviders({ accounts: [{ id: "qoder", apiKey: "pat-1", model: "performance" }] });
  assert.equal(built.qoder.kind, "qoder");
  assert.equal(built.qoder.defaultModel, "performance");

  assert.equal(forEngine({ text: "x", files: [{ name: "a.pdf", data: "AA==" }] }, "qoder").files.length, 1);
});

test("withQoderModels keeps tiers first, adds enabled catalog models and drops disabled", () => {
  const list = withQoderModels(QODER_MODELS, [
    { value: "default", displayName: "Default", isEnabled: true },
    { value: "glm51", displayName: "GLM-5.1", description: "Fast", isEnabled: true },
    { value: "auto", displayName: "Auto dup", isEnabled: true },
    { value: "hidden", displayName: "Hidden", isEnabled: false },
  ]);
  assert.deepEqual(list.slice(0, 5).map((m) => m.id), ["auto", "ultimate", "performance", "efficient", "lite"]);
  // Backend models are real models of the account, not older ones: they show in the picker's main list.
  assert.deepEqual(list.slice(5).map((m) => [m.id, Boolean(m.more)]), [["glm51", false]]);
});

test("listModels without key returns static tiers; with key merges daemon catalog", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const anon = createQoderProvider({ id: "qoder", apiKey: "" });
    const statics = await anon.listModels();
    assert.deepEqual(statics.map((m) => [m.id, m.provider]), QODER_MODELS.map((m) => [m.id, "qoder"]));

    const p = createQoderProvider({ id: "qoder-cat", apiKey: "pat-x", startDaemonImpl: async () => fakeDaemon() });
    const full = await p.listModels();
    assert.ok(full.some((m) => m.id === "glm51" && m.provider === "qoder-cat"));
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listModels asks the daemon for the live catalog (the cache holds only the tiers)", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const seen = [];
    const d = fakeDaemon({
      async getModels(opts) {
        seen.push(opts?.fetchStrategy || "cache");
        return opts?.fetchStrategy === "live"
          ? [{ value: "auto", displayName: "Auto", isEnabled: true }, { value: "glm51", displayName: "GLM-5.1", isEnabled: true }]
          : [{ value: "auto", displayName: "Auto", isEnabled: true }];
      },
    });
    const p = createQoderProvider({ id: "qoder-live", apiKey: "pat-x", startDaemonImpl: async () => d });
    const full = await p.listModels();
    assert.equal(seen[0], "live");
    assert.ok(full.some((m) => m.id === "glm51"));
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a live catalog that lands after the request's wait is kept, not thrown away", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const seen = [];
    const d = fakeDaemon({
      async getModels(opts) {
        seen.push(opts?.fetchStrategy || "cache");
        if (opts?.fetchStrategy === "live") {
          // The first auth landing plus the daemon start: slower than the picker's own wait.
          await new Promise((resolve) => setTimeout(resolve, 150));
          return [{ value: "auto", displayName: "Auto", isEnabled: true }, { value: "glm51", displayName: "GLM-5.1", isEnabled: true }];
        }
        return [{ value: "auto", displayName: "Auto", isEnabled: true }];
      },
    });
    const p = createQoderProvider({ id: "qoder-slow", apiKey: "pat-x", startDaemonImpl: async () => d });
    const first = await p.listModels({ waitMs: 20 });
    assert.equal(first.some((m) => m.id === "glm51"), false);
    assert.equal(first.provisional, true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const second = await p.listModels({ waitMs: 20 });
    assert.ok(second.some((m) => m.id === "glm51"));
    assert.equal(second.provisional, undefined);
    assert.equal(seen.filter((s) => s === "live").length, 1);
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the live catalog is asked only after the PAT has landed (auth first)", async () => {
  // A get_models before the first auth landing answers AUTH_REQUIRED; that read as "no models".
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const calls = [];
    const d = fakeDaemon({
      async auth() { calls.push("auth"); return true; },
      async getModels(opts) { calls.push(opts?.fetchStrategy || "cache"); return [{ value: "glm51", displayName: "GLM-5.1", isEnabled: true }]; },
    });
    const p = createQoderProvider({ id: "qoder-auth-order", apiKey: "pat-x", startDaemonImpl: async () => d });
    const full = await p.listModels();
    assert.deepEqual(calls.slice(0, 2), ["auth", "live"]);
    assert.ok(full.some((m) => m.id === "glm51"));
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a tiers-only live answer is not held as the hour-long catalog", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const seen = [];
    let withBackend = false;
    const d = fakeDaemon({
      async getModels(opts) {
        seen.push(opts?.fetchStrategy || "cache");
        const tiers = [{ value: "auto", displayName: "Auto", isEnabled: true }];
        return opts?.fetchStrategy === "live" && withBackend ? [...tiers, { value: "glm51", displayName: "GLM-5.1", isEnabled: true }] : tiers;
      },
    });
    const p = createQoderProvider({ id: "qoder-tiers", apiKey: "pat-x", startDaemonImpl: async () => d });
    const first = await p.listModels({ waitMs: 100 });
    assert.deepEqual(first.map((m) => m.id), QODER_MODELS.map((m) => m.id));
    // Provisional: the route re-reads it in ~30s instead of caching the five tiers for ten minutes, and
    // the provider itself forgets it after a minute rather than an hour.
    assert.equal(first.provisional, true);
    assert.equal((await p.listModels({ waitMs: 100 })).provisional, true);
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("health uses daemon auth() and rejects bad PAT; account() formats method=qoder", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const pBad = createQoderProvider({ id: "qoder-bad", apiKey: "bad", startDaemonImpl: async () => fakeDaemon({ auth: async () => false }) });
    const hBad = await pBad.health();
    assert.equal(hBad.ok, false);
    assert.equal(hBad.status, 401);

    const pOk = createQoderProvider({ id: "qoder-ok", apiKey: "good", startDaemonImpl: async () => fakeDaemon() });
    const hOk = await pOk.health();
    assert.equal(hOk.ok, true);
    assert.equal(hOk.status, 200);
    assert.deepEqual(await pOk.account(), { email: "dev@example.com", name: "Dev", plan: "Pro", method: "qoder" });
    assert.equal(await pOk.probe(), null);
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("daemon registry: reuses across calls, restarts on key change, stops on delete", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const starts = [];
    const startDaemonImpl = async (opts) => {
      const d = fakeDaemon();
      starts.push({ opts, d });
      return d;
    };
    const p1 = createQoderProvider({ id: "qoder-life", apiKey: "pat-A", startDaemonImpl });
    await p1.health();
    await p1.account();
    assert.equal(starts.length, 1);
    assert.equal(starts[0].d.stopped, false);
    assert.equal(starts[0].opts.env.QODER_CONFIG_DIR, qoderConfigDir("qoder-life"));
    assert.equal(starts[0].opts.env.QODER_PERSONAL_ACCESS_TOKEN, undefined);

    // Same credential across a second provider instance (e.g. reconfigureProviders) reuses the daemon.
    const p2 = createQoderProvider({ id: "qoder-life", apiKey: "pat-A", startDaemonImpl });
    await p2.health();
    assert.equal(starts.length, 1);

    // Credential rotated -> stops old daemon and starts a new one.
    const p3 = createQoderProvider({ id: "qoder-life", apiKey: "pat-B", startDaemonImpl });
    await p3.health();
    assert.equal(starts.length, 2);
    assert.equal(starts[0].d.stopped, true);
    assert.equal(starts[1].d.stopped, false);

    stopQoderDaemon("qoder-life");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(starts[1].d.stopped, true);
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("daemon env pins account egress proxy + TZ and strips telemetry", () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const env = qoderDaemonEnv("qoder-eg", { proxyUrl: "http://127.0.0.1:8899", timezone: "Europe/Berlin" }, { PATH: "/usr/bin", QODER_PERSONAL_ACCESS_TOKEN: "secret" });
    assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:8899");
    assert.equal(env.TZ, "Europe/Berlin");
    assert.equal(env.QODER_PERSONAL_ACCESS_TOKEN, undefined);
    assert.equal(env.DISABLE_TELEMETRY, "1");
    assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
  } finally {
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("create & resume run through makeAgent with daemon-bound query and no process-only options", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const daemon = fakeDaemon();
    const seen = [];
    const queryImpl = ({ prompt, options }) => {
      seen.push({ prompt, options });
      async function* stream() {
        yield { type: "system", subtype: "init", session_id: "q-sess-1", mcp_servers: [] };
        yield { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "سلام از Qoder" } } };
        yield { type: "assistant", message: { content: [{ type: "text", text: "سلام از Qoder" }] } };
        yield { type: "result", subtype: "success", is_error: false, session_id: "q-sess-1" };
      }
      const gen = stream();
      gen.supportedCommands = async () => [];
      return gen;
    };

    const provider = createQoderProvider({ id: "qoder-run", apiKey: "pat-1", defaultModel: "auto", startDaemonImpl: async () => daemon, queryImpl });
    const agent = provider.create({ cwd: dir, mode: "agent", rules: "be helpful" });
    const deltas = [];
    const run = await agent.send("hi", { onDelta: ({ update }) => deltas.push(update) });
    const result = await run.wait();
    assert.equal(result.status, "finished");
    assert.equal(agent.agentId, "q-sess-1");
    assert.equal(seen[0].options.daemon, daemon);
    assert.equal(seen[0].options.env, undefined);
    assert.equal(seen[0].options.spawnClaudeCodeProcess, undefined);
    assert.equal(seen[0].options.settings, undefined);
    assert.equal(seen[0].options.allowDangerouslySkipPermissions, true);
    assert.equal(seen[0].options.systemPrompt?.preset, "qodercli");
    assert.ok(deltas.some((u) => u.type === "text-delta" && u.text.includes("سلام از Qoder")));

    const resumed = provider.resume("q-sess-1", { cwd: dir, mode: "agent" });
    const r2 = await resumed.send("again", {});
    const res2 = await r2.wait();
    assert.equal(res2.status, "finished");
    assert.equal(seen[1].options.resume, "q-sess-1");
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an owner chat (claudeCode + backgroundTasks) stays daemon-bound, never the kept-process path", async () => {
  // index.mjs hands every owner chat claudeCode/backgroundTasks/steer. The kept-process machinery is
  // Claude-CLI-specific and its query bypasses prepareOptions: a Qoder run there reached the SDK
  // without a daemon («The auth option is required when calling query()», owner 2026-11-28).
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const daemon = fakeDaemon();
    const seen = [];
    const queryImpl = ({ prompt, options }) => {
      seen.push(options);
      async function* stream() {
        yield { type: "system", subtype: "init", session_id: "q-owner-1", mcp_servers: [] };
        yield { type: "result", subtype: "success", is_error: false, session_id: "q-owner-1" };
      }
      return stream();
    };
    const provider = createQoderProvider({ id: "qoder-owner", apiKey: "pat-1", defaultModel: "auto", startDaemonImpl: async () => daemon, queryImpl });
    const owner = { cwd: dir, mode: "agent", rules: "R", fileAccess: { read: [dir], write: [dir], deny: [] }, claudeCode: true, backgroundTasks: true, steer: true };
    const a = provider.create(owner);
    const result = await (await a.send("first", {})).wait();
    assert.equal(result.status, "finished");
    assert.equal(seen.at(-1).daemon, daemon, "the owner chat's query is daemon-bound");
    const b = provider.create(owner);
    const result2 = await (await b.send("second", {})).wait();
    assert.equal(result2.status, "finished");
    assert.equal(seen.at(-1).daemon, daemon, "the next send is daemon-bound too");
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("forkSession sets account QODER_CONFIG_DIR and restores previous env", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const prevQ = process.env.QODER_CONFIG_DIR;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  process.env.QODER_CONFIG_DIR = "/prev/qoder";
  try {
    let seenDir = null;
    const provider = createQoderProvider({
      id: "qoder-fork",
      apiKey: "pat-1",
      forkImpl: async (sid, opts) => {
        seenDir = process.env.QODER_CONFIG_DIR;
        return { sessionId: `${sid}-child`, ...opts };
      },
    });
    const child = await provider.forkSession("s1", { upToMessageId: "u1", cwd: dir });
    assert.equal(child, "s1-child");
    assert.equal(seenDir, qoderConfigDir("qoder-fork"));
    assert.equal(process.env.QODER_CONFIG_DIR, "/prev/qoder");
  } finally {
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    if (prevQ === undefined) delete process.env.QODER_CONFIG_DIR;
    else process.env.QODER_CONFIG_DIR = prevQ;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor checks qoder via providers[id].health() rather than listModels()", async () => {
  const dir = tmpDir();
  try {
    let healthCalled = 0;
    const doctor = createDoctor({
      store: { kv: () => new Map(), getKv: () => null, setKv() {} },
      runner: { cancel: async () => {} },
      providers: {
        qoder: {
          kind: "qoder",
          async health() { healthCalled += 1; return { ok: false, status: 401, error: "توکن Qoder پذیرفته نشد" }; },
          async listModels() { throw new Error("should not call listModels"); },
        },
      },
      providerKey: () => "pat-bad",
      providerConfig: () => ({}),
      engineIds: ["qoder"],
      dataDir: dir,
      fetchImpl: async () => new Response("{}", { status: 200 }),
    });
    const entry = await doctor.probeEngine("qoder");
    assert.equal(healthCalled, 1);
    assert.equal(entry.ok, false);
    assert.equal(entry.status, 401);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a spent Qoder plan (403 pricingUrl) reaches the runner as plan_limit, and zeroed usage is filled", async () => {
  const { qoderResult, qoderLimitText } = await import("../src/providers/qoder.mjs");
  const prev = process.env.GRIFFIN_DATA;
  const dir = tmpDir();
  process.env.GRIFFIN_DATA = dir;
  try {
    const limitText = 'inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}';
    assert.match(qoderLimitText(limitText), /usage limit reached/);
    assert.equal(qoderLimitText("other failure"), "other failure");
    const filled = qoderResult({ type: "result", subtype: "success", usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: { m: { inputTokens: 100, outputTokens: 7, cacheReadInputTokens: 20, cacheCreationInputTokens: 0 } } });
    assert.deepEqual(filled.usage, { input_tokens: 100, output_tokens: 7, cache_read_input_tokens: 20, cache_creation_input_tokens: 0 });

    const daemon = fakeDaemon();
    let call = 0;
    const queryImpl = () => {
      call += 1;
      const n = call;
      async function* stream() {
        yield { type: "system", subtype: "init", session_id: `q-${n}`, mcp_servers: [] };
        if (n === 1) {
          yield { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 50, output_tokens: 5 } } };
          yield { type: "result", subtype: "success", is_error: false, session_id: "q-1", result: "ok", usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 } };
        } else {
          yield { type: "result", subtype: "success", is_error: true, session_id: `q-${n}`, result: limitText, usage: { input_tokens: 0, output_tokens: 0 } };
        }
      }
      const gen = stream();
      gen.supportedCommands = async () => [];
      return gen;
    };
    const provider = createQoderProvider({ id: "qoder-limit", apiKey: "pat-1", defaultModel: "auto", startDaemonImpl: async () => daemon, queryImpl });
    const updates = [];
    const ok = await (await provider.create({ cwd: dir, mode: "agent" }).send("hi", { onDelta: ({ update }) => updates.push(update) })).wait();
    assert.equal(ok.status, "finished");
    const ended = updates.find((u) => u.type === "turn-ended");
    assert.ok(ended && JSON.stringify(ended).includes("50"), `usage carried: ${JSON.stringify(updates.map((u) => u.type))} ${JSON.stringify(ended)}`);
    const res = await (await provider.create({ cwd: dir, mode: "agent" }).send("hi", {})).wait();
    assert.equal(res.status, "error");
    assert.equal(res.error.code, "plan_limit");
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
