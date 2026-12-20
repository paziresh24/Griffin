import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { classifyEngineError, createDoctor } from "../src/doctor.mjs";
import { setAccounts } from "../src/providers/ids.mjs";

test("engine errors are classified by cause", () => {
  assert.equal(classifyEngineError({ status: 401, text: "invalid x-api-key" }), "bad_key");
  assert.equal(classifyEngineError({ status: 403, text: "Cursor is not available in your region" }), "region");
  assert.equal(classifyEngineError({ status: 403, text: "Request not allowed" }), "forbidden");
  assert.equal(classifyEngineError({ status: 402, text: "insufficient credits" }), "quota");
  assert.equal(classifyEngineError({ status: 429, text: "Rate limit reached for requests" }), "busy");
  assert.equal(classifyEngineError({ network: true, text: "ENOTFOUND" }), "network");
  assert.equal(classifyEngineError({ status: 404, text: "model not found" }), "model");
  assert.equal(classifyEngineError({ status: 401, text: "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product." }), "blocked");
  // Other vendors' ban words are persistent too, not a plain 403 probed again every pass.
  assert.equal(classifyEngineError({ status: 403, text: "This organization has been disabled." }), "blocked");
  assert.equal(classifyEngineError({ status: 403, text: "PERMISSION_DENIED: account suspended for violating our usage policies" }), "blocked");
  assert.equal(classifyEngineError({ status: 403, text: "Request not allowed" }), "forbidden");
});

test("an agent on a rejected engine moves to a working engine of its own family, keeps its model, and goes back once it heals", async (t) => {
  setAccounts([{ id: "claude-2", kind: "claude" }]);
  t.after(() => setAccounts([]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const [agent, other] = store.listAgentProfiles();
  store.updateAgentProfile(agent.id, { provider: "claude", model: "opus" });
  if (other) store.updateAgentProfile(other.id, { provider: "openai", model: "m" });
  const keys = { claude: "sk-ant-api-bad", "claude-2": "sk-ant-api-good", openai: "sk-good", cursor: "" };
  let claudeOk = false;
  const fetchImpl = async (url, init = {}) => {
    if (String(url).includes("anthropic")) return claudeOk || init.headers?.["x-api-key"] === keys["claude-2"] ? new Response("{}", { status: 200 }) : new Response("invalid x-api-key", { status: 401 });
    return new Response("{}", { status: 200 });
  };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { cursor: { listModels: async () => [] }, openai: { kind: "openai", defaultModel: "m" }, claude: { kind: "claude" }, "claude-2": { kind: "claude" } },
    providerKey: (id) => keys[id],
    providerConfig: () => ({}),
    engineIds: ["cursor", "openai", "claude", "claude-2"],
    dataDir: dir,
    fetchImpl,
  });
  const first = await doctor.heal();
  assert.equal(first.engines.find((e) => e.id === "claude").cause, "bad_key");
  assert.equal(store.getAgentProfile(agent.id).provider, "claude-2", "same family, not the first engine that answered");
  assert.equal(store.getAgentProfile(agent.id).model, "opus", "the model is kept");
  if (other) assert.equal(store.getAgentProfile(other.id).provider, "openai", "an agent on a working engine is not touched");
  assert.ok(first.applied.some((line) => line.startsWith(`agent ${agent.id}:`)));

  claudeOk = true;
  await doctor.heal();
  assert.equal(store.getAgentProfile(agent.id).provider, "claude");
  assert.equal(store.getAgentProfile(agent.id).model, "opus");
});

test("a move to another family is offered by hand only, and maps the model to the target's default", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const agent = store.listAgentProfiles()[0];
  store.updateAgentProfile(agent.id, { provider: "claude", model: "opus" });
  const keys = { claude: "sk-ant-api-bad", openai: "sk-good" };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { openai: { kind: "openai", defaultModel: "gpt-x" }, claude: { kind: "claude" } },
    providerKey: (id) => keys[id],
    providerConfig: () => ({}),
    engineIds: ["openai", "claude"],
    dataDir: dir,
    fetchImpl: async (url) => (String(url).includes("anthropic") ? new Response("invalid x-api-key", { status: 401 }) : new Response("{}", { status: 200 })),
  });
  const r = await doctor.heal();
  assert.equal(store.getAgentProfile(agent.id).provider, "claude", "not moved by itself");
  const check = r.checks.find((c) => c.id === `agent:${agent.id}`);
  assert.equal(check.fix.auto, false);
  await doctor.fix(check.fix.id);
  assert.deepEqual([store.getAgentProfile(agent.id).provider, store.getAgentProfile(agent.id).model], ["openai", "gpt-x"]);
  await doctor.fix(`restore:${agent.id}`);
  assert.deepEqual([store.getAgentProfile(agent.id).provider, store.getAgentProfile(agent.id).model], ["claude", "opus"]);
});

test("a subscription engine is probed through its own sign-in, never sent to api.openai.com as a key (2026-11-22)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const urls = [];
  let health = { ok: true, status: 200 };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { "openai-ag": { kind: "openai", plan: "antigravity", defaultModel: "gemini-3-flash", health: async () => health } },
    providerKey: () => '{"plan":"antigravity","refresh":"x"}',
    providerConfig: () => ({ plan: "antigravity" }),
    engineIds: ["openai-ag"],
    dataDir: dir,
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response("Incorrect API key provided", { status: 401 });
    },
  });
  const ok = await doctor.probeEngine("openai-ag");
  assert.equal(ok.ok, true);
  assert.deepEqual(urls, []);
  health = { ok: false, status: null, error: "http_401" };
  assert.equal((await doctor.probeEngine("openai-ag")).cause, "bad_key");
  health = { ok: false, error: "ECONNRESET" };
  assert.equal((await doctor.probeEngine("openai-ag")).cause, "network");
  assert.deepEqual(urls, []);
});

test("the «تست» button on a subscription account spends one real turn: a dead account is not reported «سالم» (2026-12-03)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  let probeResult = { ok: false, status: 404, detail: "Requested entity was not found", model: "gemini-4-hydrogen" };
  let probed = 0;
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: {
      "openai-ag": {
        kind: "openai",
        plan: "antigravity",
        defaultModel: "gemini-4-hydrogen",
        // The model list answers 200 even for a dead account — the exact trap.
        health: async () => ({ ok: true, status: 200 }),
        probe: async () => {
          probed += 1;
          return probeResult;
        },
      },
    },
    providerKey: () => '{"plan":"antigravity","refresh":"x"}',
    providerConfig: () => ({ plan: "antigravity" }),
    engineIds: ["openai-ag"],
    dataDir: dir,
  });
  // A passive probe (no person pressed «تست») keeps using the cheap health().
  assert.equal((await doctor.probeEngine("openai-ag")).ok, true);
  assert.equal(probed, 0);
  // The button spends a real turn and reports the real answer.
  const dead = await doctor.probeEngine("openai-ag", { optIn: true });
  assert.equal(probed, 1);
  assert.equal(dead.ok, false);
  assert.equal(dead.cause, "model");
  assert.match(dead.detail, /Requested entity was not found/);
  probeResult = { ok: true, status: 200, model: "gemini-4-hydrogen" };
  const alive = await doctor.probeEngine("openai-ag", { optIn: true });
  assert.equal(alive.ok, true);
  assert.equal(alive.status, 200);
});

test("an ACP agent is probed through its own sign-in, not reported as a missing key (2026-12-03)", async () => {
  // The Kimi account keeps its login in the agent's HOME: with no key of ours it was «no_key» while it was
  // signed in, so the Engines page said the account was not connected.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  let health = { ok: true, status: 200 };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { "openai-kimi": { kind: "openai", plan: { id: "acp" }, health: async () => health } },
    providerKey: () => "",
    providerConfig: () => ({ acpAgent: "kimi-code" }),
    engineIds: ["openai-kimi"],
    dataDir: dir,
  });
  const ok = await doctor.probeEngine("openai-kimi");
  assert.equal(ok.ok, true);
  assert.notEqual(ok.cause, "no_key");
  health = { ok: false, status: 401, error: "not_signed_in" };
  assert.equal((await doctor.probeEngine("openai-kimi")).cause, "bad_key");
});

test("a Google AI Ultra card is probed through opencode's own sign-in, not as a missing key (2026-12-17)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  let health = { ok: true, status: 200, mode: "google-ultra" };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { "openai-gu": { kind: "openai", plan: "google-ultra", mode: "google-ultra", health: async () => health } },
    providerKey: () => "",
    providerConfig: () => ({ plan: "google-ultra" }),
    engineIds: ["openai-gu"],
    dataDir: dir,
  });
  assert.equal((await doctor.probeEngine("openai-gu")).ok, true);
  health = { ok: false, status: 401, mode: "google-ultra", error: "not_signed_in" };
  assert.equal((await doctor.probeEngine("openai-gu")).cause, "bad_key");
});

test("cancel_stuck leaves a run alone by age: only the sweep decides, and heal never does it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const chat = store.createChat({ title: "t" });
  const runId = store.startRun(chat.id);
  store.db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 60 * 60_000).toISOString(), runId);
  const cancelled = [];
  const runner = { cancel: async (id) => cancelled.push(id), sweepStale: async () => [] };
  const doctor = createDoctor({ store, runner, providers: {}, providerKey: () => "", providerConfig: () => ({}), engineIds: [], dataDir: dir });
  const r = await doctor.report();
  const stuck = r.checks.find((c) => c.id === "stuck");
  assert.equal(stuck.fix.id, "cancel_stuck");
  assert.ok(!stuck.fix.auto);
  assert.match((await doctor.fix("cancel_stuck")).done, /^0 /);
  assert.deepEqual(cancelled, []);
});

function healSetup(integrationList, notify, onUpdate = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const updates = [];
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {}, sweepStale: async () => [] },
    providers: { openai: { defaultModel: "m" } },
    providerKey: () => "sk-good",
    providerConfig: () => ({}),
    engineIds: ["openai"],
    dataDir: dir,
    fetchImpl: async () => new Response("{}", { status: 200 }),
    integrations: { list: integrationList, update: (id, patch) => {
      updates.push([id, patch]);
      onUpdate();
    } },
    notify,
  });
  return { store, doctor, updates };
}

test("heal tells the owner once after two passes, then when it comes back; a failed send is retried", async () => {
  const sent = [];
  let fail = false;
  let down = true;
  const list = () => (down ? [{ id: "a", kind: "telegram_account", name: "حساب", enabled: true, status: { state: "error", error: "AUTH_KEY_UNREGISTERED sk-ant-api03-abcdefghijklmnopqrstuvwxyz" } }] : []);
  const { doctor, updates } = healSetup(list, async (text) => {
    if (fail) throw new Error("fetch failed");
    sent.push(text);
  });
  await doctor.heal();
  assert.equal(sent.length, 0, "one pass may be a blip");
  fail = true;
  await doctor.heal();
  assert.equal(sent.length, 0);
  fail = false;
  await doctor.heal();
  assert.equal(sent.length, 1, "the unsent message goes out on the next pass");
  assert.match(sent[0], /اتصال حساب وصل نیست/);
  assert.match(sent[0], /راه: ورود دوباره/);
  assert.doesNotMatch(sent[0], /sk-ant-api03/);
  await doctor.heal();
  assert.equal(sent.length, 1, "not told twice");
  assert.deepEqual(updates, [], "a login that must be redone is not restarted");
  down = false;
  await doctor.heal();
  assert.equal(sent.length, 2);
  assert.match(sent[1], /✅ درست شد: اتصال حساب/);
  await doctor.heal();
  assert.equal(sent.length, 2);
});

test("a connection that stays down after the restart is told once as a problem, with no «fixed» line", async () => {
  const sent = [];
  let down = true;
  const list = () => (down ? [{ id: "b", kind: "telegram_bot", name: "ربات", enabled: true, status: { state: "error", error: "fetch failed" } }] : []);
  const { doctor, updates } = healSetup(list, async (text) => sent.push(text));
  await doctor.heal();
  await doctor.heal();
  await doctor.heal();
  assert.equal(updates.length, 6, "each pass tries again");
  assert.equal(sent.length, 1);
  assert.match(sent[0], /اتصال ربات وصل نیست/);
  assert.doesNotMatch(sent[0], /🔧/);
  down = false;
  await doctor.heal();
  assert.equal(sent.length, 2);
  assert.match(sent[1], /✅ درست شد: اتصال ربات/);
});

test("heal reconnects a dropped connection and says so; a long run alone is no message", async () => {
  const sent = [];
  let down = true;
  const list = () => (down ? [{ id: "b", kind: "telegram_bot", name: "ربات", enabled: true, status: { state: "error", error: "fetch failed" } }] : []);
  const { store, doctor, updates } = healSetup(list, async (text) => sent.push(text), () => {
    down = false;
  });
  const chat = store.createChat({ title: "t" });
  store.db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 60 * 60_000).toISOString(), store.startRun(chat.id));
  const r = await doctor.heal();
  assert.deepEqual(updates, [["b", { enabled: false }], ["b", { enabled: true }]]);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /🔧 خودکار انجام شد: integration b restarted/);
  assert.doesNotMatch(sent[0], /ران/);
  assert.ok(r.applied.length);
  await doctor.heal();
  assert.equal(sent.length, 1, "a problem he was never told about has no «back» line");
});

test("no engine at all is told at once", async () => {
  const sent = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const doctor = createDoctor({
    store: openStore(path.join(dir, "t.sqlite")),
    runner: {},
    providers: {},
    providerKey: () => "",
    providerConfig: () => ({}),
    engineIds: [],
    dataDir: dir,
    notify: async (text) => sent.push(text),
  });
  await doctor.heal();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /هیچ موتوری کار نمی‌کند/);
});

test("an engine connected by a CLI sign-in is not «no engine»", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const doctor = createDoctor({
    store: openStore(path.join(dir, "t.sqlite")),
    runner: {},
    providers: {},
    providerKey: () => "",
    providerConfig: () => ({}),
    engineIds: ["codex"],
    engineConnected: () => true,
    dataDir: dir,
  });
  const r = await doctor.report();
  assert.equal(r.checks.find((c) => c.id === "engines"), undefined);
});

test("endpoint health probe strips [1m] context suffix before calling v1/messages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const bodies = [];
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { "claude-2": { kind: "claude", defaultModel: "glm-5.3[1m]", endpoint: { baseUrl: "https://api.z.ai/api/anthropic", defaultModel: "glm-5.3[1m]" } } },
    providerKey: () => "sk-zai-test",
    providerConfig: () => ({}),
    engineIds: ["claude-2"],
    dataDir: dir,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    },
  });
  const res = await doctor.probeEngine("claude-2");
  assert.equal(res.ok, true);
  assert.equal(bodies[0]?.model, "glm-5.3");
});

test("a Claude account whose live probe is off is read passively, never «no answer»", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const doctor = createDoctor({
    store,
    runner: {},
    providers: {
      "claude-9": { kind: "claude", probe: async () => null, health: async () => ({ ok: true, status: 200, login: "claude-login" }) },
      "claude-8": { kind: "claude", probe: async () => null, health: async () => ({ ok: false, status: 401, error: "ورود این حساب معتبر نیست" }) },
    },
    providerKey: () => "claude-login-dir:/tmp/x",
    providerConfig: () => ({}),
    engineIds: ["claude-9", "claude-8"],
    dataDir: dir,
  });
  const passive = await doctor.probeEngine("claude-9");
  assert.equal(passive.ok, true);
  assert.equal(passive.passive, true);
  const report = await doctor.report();
  const line = report.checks.find((c) => c.id === "engine:claude-9");
  assert.equal(line?.level, "ok");
  assert.match(line?.title || "", /بررسی زنده خاموش/);
  // A login that is really gone is still a bad key, not an unknown error.
  assert.equal((await doctor.probeEngine("claude-8")).cause, "bad_key");
});

test("passive doctor check surfaces stored agy-license and authfinal blocks as errors, not healthy", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-agy-passive-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  store.setKv("agy-license:openai-agy1", "1");
  store.setKv("authfinal:openai-agy3", "1");
  const doctor = createDoctor({
    store,
    runner: {},
    providers: {
      "openai-agy1": { kind: "openai", plan: "antigravity", mode: "agy-acp", health: async () => ({ ok: true, status: 200 }) },
      "openai-agy3": { kind: "openai", plan: "antigravity", mode: "agy-acp", health: async () => ({ ok: true, status: 200 }) },
    },
    providerKey: () => "",
    providerConfig: () => ({}),
    engineIds: ["openai-agy1", "openai-agy3"],
    dataDir: dir,
  });
  const rep = await doctor.report();
  const c1 = rep.checks.find((c) => c.id === "engine:openai-agy1");
  const c3 = rep.checks.find((c) => c.id === "engine:openai-agy3");
  assert.equal(c1?.level, "error");
  assert.equal(c1?.cause, "license");
  assert.equal(c3?.level, "error");
  assert.equal(c3?.cause, "blocked");
});

test("doctor report includes capabilities and offers one-click remove_mcp for duplicate/broken MCPs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const removed = [];
  const mcpServers = {
    remove: (name) => { removed.push(name); return name === "browser"; },
  };
  const doctor = createDoctor({
    store,
    runner: { cancel: async () => {} },
    providers: { openai: { kind: "openai" } },
    providerKey: () => "sk-test",
    providerConfig: () => ({}),
    engineIds: ["openai"],
    dataDir: dir,
    mcpServers,
    getCapabilities: async () => ({
      ok: true,
      items: [{ id: "sandbox", label: "سندباکس", status: "ready", optional: false, summary: "آماده" }],
      mcpIssues: [{ name: "browser", issue: "duplicate_browser", message: "تکراری با مرورگر داخلی" }],
    }),
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });

  const rep = await doctor.report();
  assert.equal(rep.capabilities.items.length, 1);
  const mcpCheck = rep.checks.find((c) => c.id === "mcp:browser");
  assert.ok(mcpCheck);
  assert.equal(mcpCheck.level, "warn");
  assert.equal(mcpCheck.fix.id, "remove_mcp:browser");

  const fixed = await doctor.fix("remove_mcp:browser");
  assert.equal(fixed.ok, true);
  assert.deepEqual(removed, ["browser"]);
});

test("gemini-web3 passive probe uses /healthz?check=session (no quota spend) and maps 401 to bad_key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-gw3-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const seen = [];
  let status = 200;
  const doctor = createDoctor({
    store,
    runner: {},
    providers: { "openai-gw3": { kind: "openai", defaultModel: "gemini-4-hydrogen" } },
    providerKey: () => "__Secure-1PSID=a; __Secure-1PSIDTS=b",
    providerConfig: () => ({ preset: "gemini-web3", baseUrl: "http://127.0.0.1:4992/v1" }),
    engineIds: ["openai-gw3"],
    dataDir: dir,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init?.method || "GET" });
      return new Response(status === 200 ? '{"ok":true,"signedIn":true}' : '{"error":{"message":"session expired"}}', { status });
    },
  });

  const ok = await doctor.probeEngine("openai-gw3");
  assert.equal(ok.ok, true);
  assert.deepEqual(seen[0], { url: "http://127.0.0.1:4992/healthz?check=session", method: "GET" });

  status = 401;
  const expired = await doctor.probeEngine("openai-gw3");
  assert.equal(expired.ok, false);
  assert.equal(expired.cause, "bad_key");

  status = 200;
  const manual = await doctor.probeEngine("openai-gw3", { optIn: true });
  assert.equal(manual.ok, true);
  assert.deepEqual(seen[2], { url: "http://127.0.0.1:4992/v1/chat/completions", method: "POST" });
});


