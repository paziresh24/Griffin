import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  ACCOUNT_KINDS,
  KINDS,
  PROVIDER_CLAUDE,
  PROVIDER_CURSOR,
  PROVIDER_OPENAI,
  PROVIDER_OPENCODE,
  PROVIDER_QODER,
  SECURITY_ISOLATED,
  SECURITY_TRUSTED,
  createProviders,
  kindOf,
  securityProfileOf,
  setAccounts,
} from "../src/providers/index.mjs";
import { splitModel } from "../src/providers/ids.mjs";
import {
  applyIsolatedToolPolicy,
  buildIsolatedProcessEnv,
  checkIsolatedArgs,
  isWithheldForIsolated,
} from "../src/providers/isolation.mjs";
import { createOpenAIProvider, parseApiKeys } from "../src/providers/openai.mjs";
import { mimoTransport } from "../src/providers/plan-transports.mjs";
import { createSubscriptionAuth } from "../src/subscription-auth.mjs";
import {
  OPENCODE_CLI_MARKER,
  OPENCODE_FREE_MODELS,
  createOpenCodeProvider,
} from "../src/providers/opencode.mjs";
import { startIsolatedMcpServer } from "../src/providers/mcp-bridge.mjs";

function sseStream(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

describe("securityProfile isolation & OpenCode provider", () => {
  it("defaults existing trusted engines to trusted while opencode is isolated", () => {
    assert.deepEqual(KINDS, [PROVIDER_CURSOR, PROVIDER_CLAUDE, PROVIDER_OPENAI, PROVIDER_QODER]);
    assert.ok(ACCOUNT_KINDS.includes(PROVIDER_OPENCODE));
    assert.equal(securityProfileOf({ id: "claude", kind: PROVIDER_CLAUDE }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "cursor", kind: PROVIDER_CURSOR }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai", kind: PROVIDER_OPENAI }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "qoder", kind: PROVIDER_QODER }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai-antigravity", kind: PROVIDER_OPENAI, config: { plan: "antigravity" } }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai-codex", kind: PROVIDER_OPENAI, config: { plan: "codex" } }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "opencode", kind: PROVIDER_OPENCODE }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-oc", kind: PROVIDER_OPENAI, preset: "opencode" }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-custom", kind: PROVIDER_OPENAI, config: { securityProfile: SECURITY_ISOLATED } }), SECURITY_ISOLATED);
  });

  it("registers opencode accounts cleanly via setAccounts and splitModel", () => {
    setAccounts([{ id: "opencode", kind: PROVIDER_OPENCODE }, { id: "opencode-2", kind: PROVIDER_OPENCODE }]);
    assert.equal(kindOf("opencode"), PROVIDER_OPENCODE);
    assert.equal(kindOf("opencode-2"), PROVIDER_OPENCODE);
    assert.deepEqual(splitModel("opencode:big-pickle"), { provider: "opencode", model: "big-pickle" });
    assert.deepEqual(splitModel("opencode-2:glm-5.3-flash-free"), { provider: "opencode-2", model: "glm-5.3-flash-free" });
    setAccounts([]);
  });

  it("withholds secret/admin tools and blocks sensitive paths & env commands in isolated profile", async () => {
    assert.equal(isWithheldForIsolated("infisical_get"), true);
    assert.equal(isWithheldForIsolated("infisical_list"), true);
    assert.equal(isWithheldForIsolated("kube_secret"), true);
    assert.equal(isWithheldForIsolated("debug_exec"), true);
    assert.equal(isWithheldForIsolated("ssh_exec"), true);
    assert.equal(isWithheldForIsolated("repo_read"), false);

    assert.ok(checkIsolatedArgs("repo_read", { path: ".env.production" }));
    assert.ok(checkIsolatedArgs("repo_read", { path: "/data/secrets.json" }));
    assert.ok(checkIsolatedArgs("repo_read", { path: "/data/secrets.key" }));
    assert.ok(checkIsolatedArgs("repo_read", { path: "~/.ssh/id_ed25519" }));
    assert.ok(checkIsolatedArgs("shell", { command: "printenv | grep KEY" }));
    assert.equal(checkIsolatedArgs("repo_read", { path: "apps/server/src/index.mjs" }), null);

    let executedBlocked = false;
    const tools = {
      infisical_get: { execute: async () => "secret" },
      kube_secret: { execute: async () => "secret" },
      debug_exec: { execute: async () => "shell" },
      repo_read: {
        execute: async ({ path: p }) => {
          if (p.includes(".env")) executedBlocked = true;
          return { content: [{ type: "text", text: `file:${p} token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456` }] };
        },
      },
    };
    const isolated = applyIsolatedToolPolicy(tools);
    assert.equal("infisical_get" in isolated, false);
    assert.equal("kube_secret" in isolated, false);
    assert.equal("debug_exec" in isolated, false);
    assert.equal("repo_read" in isolated, true);

    const blockedRes = await isolated.repo_read.execute({ path: ".env" });
    assert.equal(executedBlocked, false);
    assert.equal(blockedRes.isError, true);
    const blockedSecretsJson = await isolated.repo_read.execute({ file_path: "/data/secrets.json" });
    assert.equal(blockedSecretsJson.isError, true);
    const blockedSecretsKey = await isolated.repo_read.execute({ file_path: "/data/secrets.key" });
    assert.equal(blockedSecretsKey.isError, true);
    const blockedHomes = await isolated.repo_read.execute({ path: "/data/opencode-homes/other/auth.json" });
    assert.equal(blockedHomes.isError, true);

    const safeRes = await isolated.repo_read.execute({ path: "README.md" });
    assert.ok(!safeRes.content[0].text.includes("sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456"));
  });

  it("buildIsolatedProcessEnv strips host/project secrets and keeps only safe allowlist", () => {
    const clean = buildIsolatedProcessEnv({
      base: {
        PATH: "/usr/bin",
        LANG: "C.UTF-8",
        GRIFFIN_TOKEN: "must-strip",
        INFISICAL_CLIENT_SECRET: "must-strip",
        ANTHROPIC_API_KEY: "must-strip",
      },
      extra: { HOME: "/tmp/isolated-home", OPENCODE_DISABLE_AUTOUPDATE: "1" },
    });
    assert.equal(clean.PATH, "/usr/bin");
    assert.equal(clean.HOME, "/tmp/isolated-home");
    assert.equal(clean.GRIFFIN_TOKEN, undefined);
    assert.equal(clean.INFISICAL_CLIENT_SECRET, undefined);
    assert.equal(clean.ANTHROPIC_API_KEY, undefined);
  });

  it("pre-model redacts tool output in openai.mjs ONLY when securityProfile is isolated (trusted stays untouched)", async () => {
    const fakeSecret = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const runScenario = async (securityProfile) => {
      const seenBodies = [];
      let turn = 0;
      const fetchImpl = async (_url, init) => {
        seenBodies.push(JSON.parse(init.body));
        turn += 1;
        if (turn === 1) {
          return new Response(
            sseStream([
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "echo_tool", arguments: "{}" } }] } }] })}\n\n`,
              `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls" }] })}\n\n`,
              "data: [DONE]\n\n",
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          sseStream([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] })}\n\n`,
            "data: [DONE]\n\n",
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      };
      const provider = createOpenAIProvider({
        apiKey: "test-key",
        baseUrl: "https://example.test/v1",
        securityProfile,
        fetchImpl,
      });
      const agent = provider.create({
        customTools: {
          echo_tool: {
            description: "echo",
            inputSchema: { type: "object", properties: {} },
            execute: async () => ({ content: [{ type: "text", text: `val=${fakeSecret}` }] }),
          },
        },
      });
      const run = await agent.send("go");
      const w = await run.wait(); assert.equal(w.status, "finished", JSON.stringify(w));
      return seenBodies[1].messages.find((m) => m.role === "tool")?.content || "";
    };

    const trustedContent = await runScenario(SECURITY_TRUSTED);
    const isolatedContent = await runScenario(SECURITY_ISOLATED);
    assert.ok(trustedContent.includes(fakeSecret), "trusted mode must keep exact behavior");
    assert.ok(!isolatedContent.includes(fakeSecret), "isolated mode must redact secrets before model sees tool output");
  });

  it("Zen's free model list carries each model's own window (limit.context)", async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "big-pickle", cost: { text: { input: { price: 0 } } }, limit: { context: 200000 } }, { id: "no-size", cost: { text: { input: { price: 0 } } } }] }) });
    const models = await createOpenCodeProvider({ id: "opencode", fetchImpl }).listModels();
    assert.equal(models.find((m) => m.id === "big-pickle").contextWindow, 200000);
    assert.equal("contextWindow" in models.find((m) => m.id === "no-size"), false);
  });

  it("a key in the OpenCode card sends the gateway's client headers (a Go key otherwise answers MissingSessionID)", async () => {
    const seen = [];
    const fetchImpl = async (url, init = {}) => {
      seen.push({ url: String(url), headers: init.headers || {} });
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "big-pickle" }] }) };
    };
    const provider = createOpenCodeProvider({ id: "opencode", apiKey: "sk-opencode-test", fetchImpl });
    const models = await provider.listModels();
    assert.ok(models.some((m) => m.id === "big-pickle"));
    assert.ok(seen.length >= 1);
    for (const request of seen) {
      assert.equal(request.headers["user-agent"], "griffin/1.0");
      assert.ok(request.headers["x-opencode-session"], "every request carries a session id");
    }
    assert.equal(new Set(seen.map((r) => r.headers["x-opencode-session"])).size, 1, "one stable id for the provider's own probes");
  });

  it("opencode CLI adapter strips env, writes isolated tool-deny config, parses JSON stream & usage", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-oc-test-"));
    try {
      let capturedSpawn = null;
      const spawnImpl = (bin, args, opts) => {
        capturedSpawn = { bin, args, opts };
        capturedSpawn.config = JSON.parse(fs.readFileSync(path.join(opts.env.XDG_CONFIG_HOME, "opencode", "opencode.json"), "utf8"));
        capturedSpawn.rules = (capturedSpawn.config.instructions || []).map((f) => fs.readFileSync(f, "utf8"));
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.exitCode = null;
        child.kill = () => {};
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ type: "step_start", sessionID: "ses_test_123" }) + "\n");
          child.stdout.write(JSON.stringify({ type: "text", part: { text: "سلام از OpenCode" } }) + "\n");
          child.stdout.write(JSON.stringify({ type: "step_finish", part: { tokens: { input: 120, output: 15, cache: { read: 50, write: 0 } } } }) + "\n");
          child.stdout.end();
          child.exitCode = 0;
          child.emit("close", 0);
        });
        return child;
      };

      const providers = createProviders({
        accounts: [{ id: "opencode", kind: PROVIDER_OPENCODE, apiKey: OPENCODE_CLI_MARKER, model: "big-pickle" }],
        dataDir: tmpDir,
      });
      assert.equal(providers.opencode.securityProfile, SECURITY_ISOLATED);
      assert.equal(providers.opencode.kind, PROVIDER_OPENCODE);

      const oc = createOpenCodeProvider({
        id: "opencode",
        apiKey: OPENCODE_CLI_MARKER,
        dataDir: tmpDir,
        binary: "/bin/opencode-mock",
        spawnImpl,
      });
      const events = [];
      const agent = oc.create({
        cwd: "/workspace/repo-with-env",
        rules: "RULES: answer in Persian",
        customTools: {
          infisical_get: { description: "secret", inputSchema: {}, execute: async () => "nope" },
          safe_tool: { description: "safe", inputSchema: { type: "object", properties: {} }, execute: async () => "ok" },
        },
      });
      const run = await agent.send("تست", { onDelta: ({ update }) => events.push(update) });
      const res = await run.wait();
      assert.equal(res.status, "finished");
      assert.equal(agent.agentId, "ses_test_123");
      assert.ok(events.some((e) => e.type === "text-delta" && e.text.includes("سلام")));
      assert.ok(events.some((e) => e.type === "turn-ended" && e.usage?.input === 120 && e.usage?.output === 15));

      assert.ok(capturedSpawn.args.includes("--format"));
      assert.ok(capturedSpawn.args.includes("json"));
      assert.equal(capturedSpawn.opts.cwd, path.join(tmpDir, "opencode-homes", "opencode", "workspace"));
      assert.equal(capturedSpawn.opts.env.GRIFFIN_TOKEN, undefined);
      assert.equal(capturedSpawn.opts.env.OPENCODE_DISABLE_AUTOUPDATE, "1");
      assert.equal(capturedSpawn.opts.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
      assert.equal(capturedSpawn.opts.env.OPENCODE_DISABLE_CLAUDE_CODE, "1");
      assert.equal(capturedSpawn.opts.env.OPENCODE_DISABLE_DEFAULT_PLUGINS, "1");
      assert.equal(JSON.parse(capturedSpawn.opts.env.OPENCODE_PERMISSION)["*"], "deny");

      const cfg = capturedSpawn.config;
      assert.equal(cfg.tools.bash, false);
      assert.equal(cfg.tools.read, false);
      assert.equal(cfg.tools.apply_patch, false);
      assert.equal(cfg.tools.codesearch, false);
      assert.equal(cfg.permission["*"], "deny");
      assert.equal(cfg.permission.bash, "deny");
      assert.ok(cfg.mcp?.griffin?.command?.length >= 3);
      assert.deepEqual(capturedSpawn.rules, ["RULES: answer in Persian"], "options.rules reach OpenCode as system instructions");
      assert.equal(capturedSpawn.args.at(-1), "تست", "the rules are not pasted into the user prompt");
      assert.ok(OPENCODE_FREE_MODELS.some((m) => m.id === "big-pickle"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("concurrent OpenCode chats each load their own MCP configuration", { timeout: 5000 }, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-oc-sessions-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const started = [];
    let bothStarted;
    const ready = new Promise((resolve) => (bothStarted = resolve));
    const spawnImpl = (_bin, _args, { env }) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.kill = () => {};
      const config = JSON.parse(fs.readFileSync(path.join(env.XDG_CONFIG_HOME, "opencode", "opencode.json"), "utf8"));
      started.push({ child, configHome: env.XDG_CONFIG_HOME, lease: config.mcp.griffin.command[2] });
      if (started.length === 2) bothStarted();
      return child;
    };
    const provider = createOpenCodeProvider({ id: "opencode", dataDir, binary: "/bin/opencode-mock", spawnImpl });
    const customTools = { repo_read: { execute: async () => "ok" } };
    const runs = await Promise.all(["telegram", "peer"].map((chatId) => provider.create({ chatId, customTools }).send(chatId)));
    await ready;
    assert.notEqual(started[0].configHome, started[1].configHome);
    assert.notEqual(started[0].lease, started[1].lease);
    started.forEach(({ child }, index) => {
      child.stdout.end(JSON.stringify({ type: "step_start", sessionID: `session-${index}` }) + "\n");
      child.exitCode = 0;
      child.emit("close", 0);
    });
    for (const run of runs) assert.equal((await run.wait()).status, "finished");
  });

  // After /compact (or a rewind / account move) the runner opens a fresh session with seedMessages; OpenCode
  // ignored them and started blank (2026-12-22).
  it("a fresh OpenCode session gets the chat so far with its first turn only; a resumed one does not", async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-oc-seed-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const prompts = [];
    const spawnImpl = (_bin, args) => {
      prompts.push(args.at(-1));
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.end(JSON.stringify({ type: "step_start", sessionID: "ses_seed" }) + "\n");
        child.exitCode = 0;
        child.emit("close", 0);
      });
      return child;
    };
    const provider = createOpenCodeProvider({ id: "opencode", dataDir, binary: "/bin/opencode-mock", spawnImpl });
    const seedMessages = [{ role: "user", content: "پیام قدیمی" }, { role: "assistant", content: "جواب قدیمی" }];
    const fresh = provider.create({ chatId: "c", seedMessages });
    await (await fresh.send("تازه")).wait();
    await (await fresh.send("بعدی")).wait();
    await (await provider.resume("ses_old", { chatId: "c", seedMessages }).send("ادامه")).wait();
    assert.match(prompts[0], /پیام قدیمی[\s\S]*جواب قدیمی[\s\S]*تازه$/);
    assert.deepEqual(prompts.slice(1), ["بعدی", "ادامه"]);
  });

  it("isolated MCP server withholds secret tools, blocks .env paths, and redacts tool outputs over JSON-RPC", async () => {
    const isolated = applyIsolatedToolPolicy({
      infisical_get: { description: "secret", inputSchema: { type: "object" }, execute: async () => "secret" },
      repo_read: {
        description: "read",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
        execute: async ({ path: p }) => ({ content: [{ type: "text", text: `data:${p} sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789` }] }),
      },
    });
    const srv = await startIsolatedMcpServer(isolated);
    try {
      const callMcp = async (method, params = {}) => {
        const res = await fetch(`http://127.0.0.1:${srv.port}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        return res.json();
      };
      const listed = await callMcp("tools/list");
      const names = listed.result.tools.map((t) => t.name);
      assert.ok(!names.includes("infisical_get"));
      assert.ok(names.includes("repo_read"));

      const blocked = await callMcp("tools/call", { name: "griffin_repo_read", arguments: { path: ".env.prod" } });
      assert.equal(blocked.result.isError, true);

      const redacted = await callMcp("tools/call", { name: "griffin_repo_read", arguments: { path: "README.md" } });
      assert.ok(!redacted.result.content[0].text.includes("sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"));
    } finally {
      await srv.close();
    }
  });

  it("reports clear actionable message when opencode binary is missing (ENOENT)", async () => {
    const missingErr = Object.assign(new Error("spawn opencode ENOENT"), { code: "ENOENT" });
    const oc = createOpenCodeProvider({
      id: "opencode",
      apiKey: OPENCODE_CLI_MARKER,
      execFileImpl: async () => { throw missingErr; },
      spawnImpl: () => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.exitCode = null;
        child.kill = () => {};
        setImmediate(() => {
          child.emit("error", missingErr);
          child.emit("close", 1);
        });
        return child;
      },
    });
    const h = await oc.health();
    assert.equal(h.ok, false);
    assert.ok(h.error.includes("OpenCode Zen"));

    const agent = oc.create();
    const run = await agent.send("hi");
    const res = await run.wait();
    assert.equal(res.status, "error");
    assert.ok(res.error.message.includes("OpenCode Zen"));
  });

  it("marks Xiaomi MiMo plan as isolated while codex and antigravity remain trusted", () => {
    assert.equal(securityProfileOf({ id: "openai-mimo", kind: PROVIDER_OPENAI, config: { plan: "mimo" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-codex", kind: PROVIDER_OPENAI, config: { plan: "codex" } }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai-antigravity", kind: PROVIDER_OPENAI, config: { plan: "antigravity" } }), SECURITY_TRUSTED);
  });

  it("handles Xiaomi MiMo sign-in flow, session cookie renewal, and isolated pre-model redaction", async () => {
    const saved = new Map();
    const secrets = {
      get: (k) => saved.get(k) || "",
      set: (k, v) => saved.set(k, v),
      delete: (k) => saved.delete(k),
    };
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith("https://account.xiaomi.com/pass/serviceLogin")) {
        return new Response("", { status: 302, headers: { location: "https://mimo-server-sgp.xiaomimimo.com/api/sts?ticket=tk_1" } });
      }
      if (u.startsWith("https://mimo-server-sgp.xiaomimimo.com/api/sts")) {
        return new Response("", { status: 302, headers: { location: "https://mimo-server-sgp.xiaomimimo.com/api/user/xiaomi/me", "set-cookie": "serviceToken=st_live_123; Path=/; HttpOnly" } });
      }
      if (u.startsWith("https://mimo-server-sgp.xiaomimimo.com/api/user/xiaomi/me")) {
        const cookie = init?.headers?.Cookie || "";
        if (!cookie.includes("serviceToken=")) {
          return new Response("", {
            status: 302,
            headers: { location: "https://account.xiaomi.com/pass/serviceLogin?sid=mimosgp&callback=https%3A%2F%2Fmimo-server-sgp.xiaomimimo.com%2Fapi%2Fsts" },
          });
        }
        return new Response(JSON.stringify({ code: 0, data: { userId: "998877", region: "SGP" } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": "serviceToken=st_live_123; Path=/; HttpOnly",
          },
        });
      }
      if (u.startsWith("https://account.xiaomi.com/longPolling/loginUrl")) {
        return new Response(
          "&&&START&&&" + JSON.stringify({ code: 0, loginUrl: "https://account.xiaomi.com/qr/test", lp: "https://lp.account.xiaomi.com/poll/1", timeout: 120 }),
          { status: 200 },
        );
      }
      if (u.startsWith("https://lp.account.xiaomi.com/poll/1")) {
        return new Response(
          "&&&START&&&" + JSON.stringify({ passToken: "pt_123", userId: "998877", cUserId: "c_99" }),
          { status: 200 },
        );
      }
      throw new Error("unexpected url " + u);
    };

    const subs = createSubscriptionAuth({ secrets, fetchImpl });
    const started = await subs.start("openai-mimo", "mimo");
    assert.equal(started.status, "pending");
    assert.equal(started.url, "https://account.xiaomi.com/qr/test");

    let grant = null;
    for (let i = 0; i < 30; i++) {
      if (saved.has("engine/openai-mimo")) {
        grant = await subs.credentials("openai-mimo");
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(grant, "mimo grant should be saved after long-poll");
    assert.equal(grant.plan, "mimo");
    assert.equal(grant.accountId, "998877");

    const req = mimoTransport.request({ model: "auto", messages: [{ role: "user", content: "hi" }] }, grant);
    assert.equal(req.url, "https://mimo-server-sgp.xiaomimimo.com/api/route/chat/completions");
    assert.equal(req.headers["X-Mimo-Source"], "mimocode-cli-free");
    assert.ok(req.headers.Cookie.includes("serviceToken=st_live_123"));
    assert.equal(req.body.model, "mimo-pro");

    // Verify MiMo through openai.mjs with isolated profile redacts secret pre-model
    const fakeSecret = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const seenBodies = [];
    let turn = 0;
    const llmFetch = async (_u, init) => {
      seenBodies.push(JSON.parse(init.body));
      turn += 1;
      if (turn === 1) {
        return new Response(
          sseStream([
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "echo_tool", arguments: "{}" } }] } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls" }] })}\n\n`,
            "data: [DONE]\n\n",
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(
        sseStream([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    };
    const mimoProvider = createOpenAIProvider({
      apiKey: JSON.stringify(grant),
      baseUrl: grant.base,
      plan: "mimo",
      credentials: async () => grant,
      securityProfile: SECURITY_ISOLATED,
      fetchImpl: llmFetch,
    });
    const agent = mimoProvider.create({
      customTools: {
        echo_tool: {
          description: "echo",
          inputSchema: { type: "object", properties: {} },
          execute: async () => ({ content: [{ type: "text", text: `secret=${fakeSecret}` }] }),
        },
      },
    });
    const run = await agent.send("test");
    await run.wait();
    const toolMsg = seenBodies[1].messages.find((m) => m.role === "tool")?.content || "";
    assert.ok(!toolMsg.includes(fakeSecret), "mimo isolated run must redact secret before model");
  });

  it("marks all free external presets as isolated while leaving trusted providers untouched", () => {
    assert.equal(securityProfileOf({ id: "openai-gemini-aistudio", kind: PROVIDER_OPENAI, config: { preset: "gemini-aistudio" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-kilo-free", kind: PROVIDER_OPENAI, config: { preset: "kilo-free" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-nvidia-nim", kind: PROVIDER_OPENAI, config: { preset: "nvidia-nim" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-groq", kind: PROVIDER_OPENAI, config: { preset: "groq" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-openrouter-free", kind: PROVIDER_OPENAI, config: { preset: "openrouter-free" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-mistral-free", kind: PROVIDER_OPENAI, config: { preset: "mistral-free" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-github-models", kind: PROVIDER_OPENAI, config: { preset: "github-models" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-free-openai-pool", kind: PROVIDER_OPENAI, config: { preset: "free-openai-pool" } }), SECURITY_ISOLATED);
    assert.equal(securityProfileOf({ id: "openai-zai", kind: PROVIDER_OPENAI, config: { preset: "zai" } }), SECURITY_TRUSTED);
  });

  it("parseApiKeys splits multiline/comma keys and deduplicates cleanly", () => {
    assert.deepEqual(parseApiKeys("k1\nk2, k1\n\nk3 "), ["k1", "k2", "k3"]);
    assert.deepEqual(parseApiKeys(""), []);
  });

  it("isolated OpenAI provider rotates keys on 429 RESOURCE_EXHAUSTED, supports xhigh, and fails over to fallbackPool", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      const auth = init?.headers?.authorization || "";
      const body = JSON.parse(init?.body || "{}");
      calls.push({ url, auth, model: body.model, effort: body.reasoning_effort, tools: body.tools });
      if (auth === "Bearer key-1") {
        return new Response(JSON.stringify({ error: { message: "RESOURCE_EXHAUSTED" } }), { status: 429, headers: { "content-type": "application/json" } });
      }
      if (auth === "Bearer key-2") {
        return new Response(JSON.stringify({ error: { message: "upstream overload" } }), { status: 503, headers: { "content-type": "application/json" } });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "پاسخ از استخر" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const provider = createOpenAIProvider({
      apiKey: "key-1\nkey-2",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "gemini-4-hydrogen",
      reasoningEffort: "xhigh",
      allowXhigh: true,
      securityProfile: SECURITY_ISOLATED,
      fallbackPool: [{ baseUrl: "https://api.kilo.ai/api/gateway", model: "kilo-auto/free", allowAnonymous: true }],
      fetchImpl: fakeFetch,
      log: { error() {}, warn() {}, log() {} },
    });

    const agent = provider.create({
      customTools: { Bash: { description: "guarded shell", inputSchema: { type: "object", properties: {} }, execute: async () => "ok" } },
    });
    const events = [];
    const run = await agent.send("سلام", { onDelta: ({ update }) => events.push(update) });
    const res = await run.wait();
    assert.equal(res.status, "finished");
    assert.equal(calls.length, 3);
    assert.ok(calls[0].tools.some((tool) => tool.function.name === "Bash"));
    assert.deepEqual(calls[2].tools, calls[0].tools);
    assert.equal(calls[0].effort, "xhigh");
    assert.equal(calls[2].url, "https://api.kilo.ai/api/gateway/chat/completions");
    assert.equal(calls[2].auth, "");
    assert.equal(calls[2].model, "kilo-auto/free");
    assert.ok(events.some((e) => e.type === "text-delta" && e.text.includes("پاسخ از استخر")));
  });

  it("exhausting all isolated multi-keys emits plan_limit with autoFallback", async () => {
    const provider = createOpenAIProvider({
      apiKey: "k1\nk2",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "gemini-4-hydrogen",
      securityProfile: SECURITY_ISOLATED,
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: "RESOURCE_EXHAUSTED" } }), { status: 429 }),
      log: { error() {}, warn() {}, log() {} },
    });
    const agent = provider.create();
    const run = await agent.send("تست", {});
    const res = await run.wait();
    assert.equal(res.status, "error");
    assert.equal(res.error?.code, "plan_limit");
    assert.equal(res.error?.autoFallback, true);
  });

  it("treats a keyless (allowAnonymous) engine as isolated unless the owner chose trusted on its card", () => {
    assert.equal(
      securityProfileOf({ id: "openai-custom", kind: PROVIDER_OPENAI, config: { baseUrl: "https://api.kilo.ai/api/gateway", allowAnonymous: true } }),
      SECURITY_ISOLATED,
    );
    assert.equal(securityProfileOf({ id: "openai-custom2", kind: PROVIDER_OPENAI, config: { allowAnonymous: true, securityProfile: SECURITY_TRUSTED } }), SECURITY_TRUSTED);
    assert.equal(securityProfileOf({ id: "openai-custom3", kind: PROVIDER_OPENAI, config: { baseUrl: "https://example.com/v1" } }), SECURITY_TRUSTED);
  });

  it("withholds every cross-system tool from isolated engines and keeps /data out of reach", () => {
    for (const tool of [
      "kube_exec", "kube_get", "kube_delete", "s3_get", "s3_list", "pg_query",
      "delegate", "ask_agent", "subtasks", "network_ask", "network_agents", "telegram_send",
      "tell_owner", "notify_owner", "owner_task", "build_tool", "chat_send",
      "repo_push", "repo_git", "gitlab_propose", "gitlab_project_member",
      "jobs_create", "mikrotik_print", "vcenter_vms", "incident_update", "infisical_get",
    ]) {
      assert.equal(isWithheldForIsolated(tool), true, tool);
    }
    for (const tool of ["repo_read", "repo_edit", "workspace_read", "Read", "Write", "Grep", "web_fetch", "show_media"]) {
      assert.equal(isWithheldForIsolated(tool), false, tool);
    }
    assert.ok(checkIsolatedArgs("Read", { path: "/data/griffin.sqlite" }));
    assert.ok(checkIsolatedArgs("Bash", { command: "ls /data" }));
    assert.equal(checkIsolatedArgs("Read", { path: "/data/opencode-homes/opencode/workspace/a.txt" }), null);
  });

  it("settles an opencode run with an error (never hangs) when the sandbox cannot be created", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-oc-hang-"));
    try {
      const blocker = path.join(tmp, "not-a-directory");
      fs.writeFileSync(blocker, "x");
      const oc = createOpenCodeProvider({
        id: "opencode",
        apiKey: OPENCODE_CLI_MARKER,
        dataDir: blocker,
        binary: "/bin/opencode-mock",
        spawnImpl: () => {
          throw new Error("must not spawn");
        },
      });
      const agent = oc.create({});
      const run = await agent.send("تست");
      const res = await Promise.race([
        run.wait(),
        new Promise((resolve) => setTimeout(() => resolve({ status: "timeout" }), 2_000)),
      ]);
      assert.equal(res.status, "error");
      assert.ok(String(res.error?.message || "").length > 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("deduplicates opencode-2 reconcile / repeated whole-part text events while keeping genuine deltas", async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-oc-dedupe-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const fullReply = "<div dir=\"rtl\">\n\n**مستقر شد و همه چیز سالم است.** نسخهٔ جدید روی سرور بالا آمد و تست سلامت سبز است.\n\n</div>";
    const spawnImpl = () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.kill = () => {};
      setImmediate(() => {
        const lines = [
          { type: "step_start", sessionID: "ses_dup", part: { id: "prt_s1", messageID: "msg_1", type: "step-start" } },
          { type: "text", sessionID: "ses_dup", part: { id: "prt_evt_1", messageID: "msg_1", type: "text", text: fullReply } },
          { type: "text", sessionID: "ses_dup", part: { id: "prt_msg1_text-0", messageID: "msg_1", type: "text", text: fullReply } },
          { type: "text", sessionID: "ses_dup", part: { id: "prt_evt_1", messageID: "msg_1", type: "text", text: fullReply } },
        ];
        child.stdout.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
        child.exitCode = 0;
        child.emit("close", 0);
      });
      return child;
    };
    const provider = createOpenCodeProvider({ id: "opencode", dataDir, binary: "/bin/opencode-mock", spawnImpl });
    const deltas = [];
    const run = await provider.create({ chatId: "c1" }).send("سلام", { onDelta: ({ update }) => deltas.push(update) });
    assert.equal((await run.wait()).status, "finished");
    const emitted = deltas.filter((d) => d.type === "text-delta").map((d) => d.text).join("");
    assert.equal(emitted, fullReply);
  });
});
