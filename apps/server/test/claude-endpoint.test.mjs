import test from "node:test";
import assert from "node:assert/strict";
import { createClaudeProvider, PROMPT_TOO_LONG, resolveModel } from "../src/providers/claude.mjs";
import { isCreditError } from "../src/engine-state.mjs";
import { createProviders, setAccounts } from "../src/providers/index.mjs";
import { CLAUDE_ENDPOINTS, endpointChatBase, endpointOf, endpointModel, endpointSettings } from "../src/providers/claude-endpoint.mjs";
import { splitModel, kindOf } from "../src/providers/ids.mjs";

// GLM (Z.ai) inside Claude Code: a claude-* account whose settings name an
// endpoint runs the same Claude Code — Bash, skills, hooks, MCP — with only the env of its query()
// changed. A fake Claude Code records the options it was started with and answers with `answer`.
// Claude Code's own switches a developer's shell may export pass through to a run (isolation.mjs
// engineEnv); the defaults asserted below must not depend on them.
for (const k of Object.keys(process.env)) if (/^(CLAUDE_CODE_|ANTHROPIC_)|^API_TIMEOUT_MS$/.test(k)) delete process.env[k];

const ZAI = CLAUDE_ENDPOINTS.find((e) => e.id === "zai");
function fakeClaude(answer = { subtype: "success", is_error: false, result: "ok" }) {
  const calls = [];
  const queryImpl = ({ prompt, options }) => {
    calls.push(options);
    const id = options.resume || options.sessionId;
    return (async function* () {
      for await (const _ of prompt) break;
      yield { type: "system", subtype: "init", session_id: id, mcp_servers: [] };
      yield { type: "result", session_id: id, ...answer };
    })();
  };
  return { queryImpl, calls };
}

async function runOnce(provider, sendOptions = {}, createOptions = { cwd: "/tmp" }) {
  const agent = provider.create(createOptions);
  return (await agent.send("سلام", sendOptions)).wait();
}

test("one-line helper calls use Z.ai's OpenAI-compatible address; an endpoint without one is skipped", () => {
  // Titles, «بپرس» and reviewers are one-liners: Z.ai answers them on its coding API instead of a
  // whole Claude Code harness run (same key, same plan).
  assert.equal(endpointChatBase("zai"), "https://api.z.ai/api/coding/paas/v4");
  assert.equal(endpointChatBase("openrouter"), null);
  assert.equal(endpointChatBase("custom"), null);
  assert.equal(endpointChatBase(null), null);
});

test("an endpoint account runs Claude Code on Z.ai: base URL, its key, every model slot, no Anthropic login", async () => {
  const saved = { ...process.env };
  // A host env with an Anthropic login and a stale override must not leak into the GLM run.
  Object.assign(process.env, { ANTHROPIC_API_KEY: "sk-ant-host", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-host", ANTHROPIC_DEFAULT_MYTHOS_MODEL: "claude-mythos-5-1", ANTHROPIC_CUSTOM_HEADERS: "x-api-key: sk-ant-host", CLAUDE_CODE_USE_BEDROCK: "1" });
  try {
    const fake = fakeClaude();
    const provider = createClaudeProvider({ apiKey: "zai-test-key", defaultModel: "", endpoint: ZAI, queryImpl: fake.queryImpl });
    assert.equal((await runOnce(provider, { model: { id: "glm-5.3[1m]" }, effort: "high", fast: true, onSuggestion: () => {} }, { cwd: "/tmp", fileAccess: { read: ["/"], write: ["/"], deny: [] }, claudeCode: true })).status, "finished");
    const o = fake.calls[0];
    assert.equal(o.model, "glm-5.3[1m]");
    assert.equal(o.env.ANTHROPIC_BASE_URL, "https://api.z.ai/api/anthropic");
    assert.equal(o.env.ANTHROPIC_AUTH_TOKEN, "zai-test-key");
    assert.equal(o.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(o.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(o.env.ANTHROPIC_DEFAULT_MYTHOS_MODEL, undefined);
    assert.equal(o.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
    assert.equal(o.env.CLAUDE_CODE_USE_BEDROCK, undefined);
    for (const slot of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) assert.equal(o.env[slot], "glm-5.3[1m]", slot);
    assert.equal(o.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "glm-5.3-flash[1m]");
    assert.equal(o.env.ANTHROPIC_SMALL_FAST_MODEL, "glm-5.3-flash[1m]");
    // GLM's window is 1M (docs.z.ai/devpack/latest-model): the [1m] id carries it into compaction,
    // and Z.ai's official Claude Code config pairs it with MAX_CONTEXT_TOKENS + a 50-min API timeout.
    assert.equal(o.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "1000000");
    assert.equal(o.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "1000000");
    assert.equal(o.env.API_TIMEOUT_MS, "3000000");
    assert.equal(o.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.equal(o.env.DISABLE_TELEMETRY, "1");
    // Z.ai's official settings.json also pins the full system prompt: left out, CLI 2.1.322 sends the
    // lean one (5.5K characters, measured against a capture proxy; 26.8K with it). And a model the CLI
    // does not know is asked for 32000 output tokens; GLM-5.x answers with up to 128K.
    assert.equal(o.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT, "0");
    assert.equal(o.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "128000");
    // Z.ai's endpoint reads Claude Code's effort (low→low, medium/high→high, xhigh/max→max), so it
    // is passed; fast mode and the next-message guess stay off, the full harness stays on.
    assert.equal(o.effort, "high");
    assert.equal(o.promptSuggestions, undefined);
    assert.equal(o.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, undefined);
    // settings.language is opt-in (off by default); Persian is still enforced by hooks/prompt.
    assert.deepEqual(o.settings, {});
    assert.equal(o.disallowedTools, undefined);
    assert.deepEqual(o.settingSources, ["user", "project", "local"]);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("a Claude alias or no model on an endpoint account means its default model, never a Claude id", async () => {
  assert.equal(endpointModel(ZAI, "opus"), "glm-5.4[1m]");
  assert.equal(endpointModel(ZAI, "claude-sonnet-5-5[1m]"), "glm-5.4[1m]");
  assert.equal(endpointModel(ZAI, ""), "glm-5.4[1m]");
  assert.equal(endpointModel(ZAI, "auto"), "glm-5.4[1m]");
  assert.equal(endpointModel(ZAI, "GLM-5.3"), "GLM-5.3");
  const fake = fakeClaude();
  await runOnce(createClaudeProvider({ apiKey: "k", defaultModel: "sonnet", endpoint: ZAI, queryImpl: fake.queryImpl }), { model: { id: "opus" } });
  assert.equal(fake.calls[0].model, "glm-5.4[1m]");
  assert.equal(fake.calls[0].env.ANTHROPIC_MODEL, "glm-5.4[1m]");
});

// A pin written before the [1m] ids ("GLM-5.3") runs as it did, but its model's real
// window is still found for compaction: the match ignores case and the [1m] suffix.
test("a pre-[1m] model pin keeps its window and passes through unchanged", async () => {
  const fake = fakeClaude();
  await runOnce(createClaudeProvider({ apiKey: "k", endpoint: ZAI, queryImpl: fake.queryImpl }), { model: { id: "GLM-5.3" } });
  const o = fake.calls[0];
  assert.equal(o.model, "GLM-5.3");
  assert.equal(o.env.ANTHROPIC_MODEL, "GLM-5.3");
  assert.equal(o.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "1000000");
});

test("a plain Claude account is unchanged: its own login, no endpoint, Claude ids", async () => {
  const fake = fakeClaude();
  const provider = createClaudeProvider({ apiKey: "sk-ant-api-test", queryImpl: fake.queryImpl });
  await runOnce(provider, { model: { id: "opus" }, effort: "high" });
  const o = fake.calls[0];
  assert.equal(o.model, resolveModel("opus"));
  assert.equal(o.effort, "high");
  assert.equal(o.env.ANTHROPIC_API_KEY, "sk-ant-api-test");
  assert.notEqual(o.env.ANTHROPIC_BASE_URL, "https://api.z.ai/api/anthropic");
  assert.equal(o.env.ANTHROPIC_MODEL, process.env.ANTHROPIC_MODEL);
  assert.deepEqual((await provider.listModels()).map((m) => m.id).filter((id) => !id.startsWith("claude-")), ["opus", "sonnet", "haiku"]);
  assert.ok(!provider.endpoint);
  // No suggestion asked: Claude Code's own default stands, and Z.ai-only env vars are absent.
  assert.equal(o.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, undefined);
  assert.equal(o.env.API_TIMEOUT_MS, undefined);
  assert.equal(o.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, undefined);
  // Claude Code's own system-prompt and output-cap defaults stand for a Claude model.
  assert.equal(o.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT, undefined);
  assert.equal(o.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, undefined);
});

// Past the account's warning line Claude Code stopped suggesting by itself (2026-10-22): asked, it is forced on.
test("a Claude chat that wants a suggestion forces Claude Code's own switch on", async () => {
  const fake = fakeClaude();
  const provider = createClaudeProvider({ apiKey: "sk-ant-api-test", queryImpl: fake.queryImpl });
  await runOnce(provider, { model: { id: "opus" }, onSuggestion: () => {} });
  assert.equal(fake.calls[0].promptSuggestions, true);
  assert.equal(fake.calls[0].env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, "true");
});

test("Z.ai's spent plan (1308, 1310) is a plan limit with its reset time, so ask mode asks; a plain rate limit is not", async () => {
  const end = async (result) => {
    const fake = fakeClaude({ subtype: "success", is_error: true, result });
    return runOnce(createClaudeProvider({ apiKey: "k", endpoint: ZAI, queryImpl: fake.queryImpl }));
  };
  const spent = await end('API Error: 429 {"type":"error","error":{"type":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-10-15 18:00:00"}}');
  assert.equal(spent.status, "error");
  assert.equal(spent.error.code, "plan_limit");
  assert.equal(spent.error.autoFallback, true);
  assert.equal(spent.error.resetsAt, Date.parse("2026-10-15T18:00:00+08:00"));
  const weekly = await end('API Error: 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-10-20 09:00:00"}}');
  assert.equal(weekly.error.code, "plan_limit");
  const busy = await end('API Error: 429 {"error":{"code":"1302","message":"Rate limit reached for requests"}}');
  assert.notEqual(busy.error?.code, "plan_limit");
  // Busy is a two-minute rest, not an hour: the turn goes elsewhere and the next message is back on GLM.
  assert.equal(busy.error.code, "engine_unavailable");
  assert.ok(busy.error.resetsAt > Date.now() && busy.error.resetsAt <= Date.now() + 3 * 60_000);
});

// Every other answer in Z.ai's error table (docs.z.ai/api-reference/api-code, read 2026-12-03) is
// handled by name too, not left as a raw English failure with the account still «ok».
test("Z.ai's other errors: an expired plan is credit, a plan that lacks the model or a busy server rests two minutes, a wrong key or a refused login is auth, Fair Usage and extra-usage windows are limits", async () => {
  const end = async (result) => {
    const fake = fakeClaude({ subtype: "success", is_error: true, result });
    return runOnce(createClaudeProvider({ apiKey: "k", endpoint: ZAI, queryImpl: fake.queryImpl }));
  };
  const expired = await end('API Error: 429 {"type":"error","error":{"type":"rate_limit_error","code":"1309","message":"Your GLM Coding Plan package has expired and is temporarily unavailable. You can resume using it after renewing the subscription on the official website. https://z.ai/subscribe。"}}');
  assert.equal(expired.error.code, "plan_limit");
  assert.ok(isCreditError(expired.error.message), expired.error.message);
  assert.match(expired.error.message, /تمدید/);
  const restricted = await end('API Error: 429 {"error":{"code":"1313","message":"Your account\'s current usage pattern does not comply with the Fair Usage Policy, and your request frequency has been limited."}}');
  assert.equal(restricted.error.code, "plan_limit");
  assert.match(restricted.error.message, /استفادهٔ منصفانه/);
  const inPlan = await end('API Error: 429 {"error":{"code":"1316","message":"Usage limit reached for the past 5 hours. Insufficient balance for extra usage. Resets at 2026-12-05 03:00:00."}}');
  assert.equal(inPlan.error.code, "plan_limit");
  assert.equal(inPlan.error.resetsAt, Date.parse("2026-12-05T03:00:00+08:00"));
  const notInPlan = await end('API Error: 429 {"error":{"code":"1311","message":"Your current subscription plan does not yet include access to glm-5.4"}}');
  assert.equal(notInPlan.error.code, "engine_unavailable");
  assert.match(notInPlan.error.message, /GLM-5\.4/);
  assert.ok(notInPlan.error.resetsAt <= Date.now() + 3 * 60_000);
  const unknown = await end('API Error: 400 {"error":{"code":"1211","message":"Unknown Model, please check the model code."}}');
  assert.equal(unknown.error.code, "engine_unavailable");
  assert.match(unknown.error.message, /GLM-5\.3-Flash/);
  const wrongKey = await end('API Error: 429 {"error":{"code":"1315","message":"This API Key is limited to enterprise coding package scenarios. Please go to the official website to replace the API Key of the corresponding product type."}}');
  assert.equal(wrongKey.error.code, "auth_failed");
  const refused = await end('API Error: 401 {"error":{"code":"1001","message":"Authentication parameter not received in Header, unable to authenticate"}}');
  assert.equal(refused.error.code, "auth_failed");
  assert.match(refused.error.message, /کلید GLM \(Z\.ai\) پذیرفته نشد/);
  // A content refusal is neither a spent plan nor the engine's health: the owner sees why, nothing moves.
  const blocked = await end('API Error: 400 {"error":{"code":"1301","message":"System detected potentially unsafe or sensitive content in input or generation."}}');
  assert.equal(blocked.error?.code, undefined);
  assert.match(blocked.error.message, /محتوای حساس/);
  // 1000–1005 is a refused key read from the code itself, not from wording an English regex may miss.
  const tokenRefused = await end('API Error: 401 {"error":{"code":"1003","message":"Invalid token"}}');
  assert.equal(tokenRefused.error.code, "auth_failed");
  assert.match(tokenRefused.error.message, /کلید GLM \(Z\.ai\) پذیرفته نشد/);
});

test("Z.ai's «Prompt too long» (1261) is the same compaction trigger as Claude's", () => {
  assert.ok(PROMPT_TOO_LONG.test("Prompt is too long"));
  assert.ok(PROMPT_TOO_LONG.test('API Error: 400 {"error":{"code":"1261","message":"Prompt too long"}}'));
});

test("models, plan windows and health of an endpoint account come from Z.ai with its key", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, auth: init.headers.authorization });
    return { ok: true, status: 200, json: async () => ({ data: { limits: [{ unit: 3, number: 5, currentValue: 10, usage: 100, remaining: 90, percentage: 10, nextResetTime: 1760536800000 }, { unit: 6, number: 1, percentage: 40 }] } }) };
  };
  const provider = createClaudeProvider({ apiKey: "zai-test-key", endpoint: ZAI, fetchImpl, queryImpl: fakeClaude().queryImpl });
  assert.deepEqual((await provider.listModels()).map((m) => m.id), ["glm-5.4[1m]", "glm-5.3[1m]", "glm-5.3-flash[1m]"]);
  // The model's own effort levels ride along for the effort panel (low/high/max); Z.ai recommends
  // max for coding, so 5.4 and 5.3 carry it as their default, flash stays high.
  assert.deepEqual(await provider.listModels(), [
    { id: "glm-5.4[1m]", name: "GLM-5.4", provider: "claude", defaultEffort: "max", efforts: ["low", "high", "max"], contextWindow: 1_000_000 },
    { id: "glm-5.3[1m]", name: "GLM-5.3", provider: "claude", defaultEffort: "max", efforts: ["low", "high", "max"], contextWindow: 1_000_000 },
    { id: "glm-5.3-flash[1m]", name: "GLM-5.3-Flash", provider: "claude", defaultEffort: "high", efforts: ["low", "high", "max"], contextWindow: 1_000_000 },
  ]);
  assert.equal(provider.defaultModel, "glm-5.4[1m]");
  const usage = await provider.usage();
  assert.deepEqual(usage.windows.map((w) => [w.label, w.percentage]), [["5 ساعته", 10], ["هفتگی", 40]]);
  assert.equal((await provider.health()).ok, true);
  assert.equal(seen[0].url, "https://api.z.ai/api/monitor/usage/quota/limit");
  assert.equal(seen[0].auth, "Bearer zai-test-key");
  assert.equal((await createClaudeProvider({ apiKey: "", endpoint: ZAI }).health()).ok, false);
});

test("the engine account: kind claude, settings { endpoint: 'zai' }, pinnable as claude-zai:<model>", () => {
  assert.equal(endpointOf({ endpoint: "zai" }), ZAI);
  assert.equal(endpointOf({}), null);
  assert.equal(endpointOf({ endpoint: "nope" }), null);
  setAccounts([{ id: "claude-zai" }]);
  try {
    assert.equal(kindOf("claude-zai"), "claude");
    assert.deepEqual(splitModel("claude-zai:GLM-5.3"), { provider: "claude-zai", model: "GLM-5.3" });
    const providers = createProviders({ accounts: [{ id: "claude", apiKey: "sk-ant-api-test" }, { id: "claude-zai", apiKey: "k", endpoint: ZAI }] });
    assert.equal(providers.claude.endpoint, null);
    assert.equal(providers["claude-zai"].endpoint, ZAI);
    assert.equal(providers["claude-zai"].defaultModel, "glm-5.4[1m]");
    assert.equal(providers["claude-zai"].kind, "claude");
  } finally {
    setAccounts([]);
  }
});

test("switching an account's endpoint never carries one vendor's stored key to the other", () => {
  // No key stored yet: the endpoint and the preset's key file are set, and cleared together.
  const on = endpointSettings({ model: "GLM-5.3" }, "zai", { hasSecret: false });
  assert.deepEqual(on.next, { model: "GLM-5.3", endpoint: "zai", keyFile: "zai.api-key" });
  assert.deepEqual(endpointSettings(on.next, "", { hasSecret: false }).next, { model: "GLM-5.3" });
  // A key stored for the current vendor (an Anthropic token, or the Z.ai key): the switch is refused.
  assert.match(endpointSettings({}, "zai", { hasSecret: true }).error, /holds a key/);
  assert.match(endpointSettings({ endpoint: "zai" }, "", { hasSecret: true }).error, /holds a key/);
  // The same endpoint again is no switch, whatever is stored.
  assert.deepEqual(endpointSettings({ endpoint: "zai", keyFile: "zai.api-key" }, "zai", { hasSecret: true }).next, { endpoint: "zai", keyFile: "zai.api-key" });
  // Another key file the account had stays when the endpoint goes.
  assert.deepEqual(endpointSettings({ endpoint: "zai", keyFile: "older.api-key" }, "", {}).next, { keyFile: "older.api-key" });
  assert.match(endpointSettings({}, "zai", { base: true }).error, /base Claude account/);
  assert.deepEqual(endpointSettings({}, "", { base: true }).next, {}, "a no-op on the base account is no error");
  assert.match(endpointSettings({}, "nope", {}).error, /unknown endpoint/);
});

test("Synthetic runs Claude Code on its native Anthropic API with syn: aliases and its own window", async () => {
  const { CLAUDE_ENDPOINTS, endpointEnv, endpointOf, endpointModel } = await import("../src/providers/claude-endpoint.mjs");
  const preset = endpointOf({ endpoint: "synthetic" });
  assert.equal(preset.baseUrl, "https://api.synthetic.new/anthropic");
  assert.ok(CLAUDE_ENDPOINTS.some((e) => e.id === "synthetic" && e.keyFile === "synthetic.api-key"));
  // Claude's own aliases fall back to the endpoint default instead of reaching Synthetic as «opus».
  assert.equal(endpointModel(preset, "opus"), "syn:large:vision");
  const env = endpointEnv(preset, "KEY", "syn:large:vision", { ANTHROPIC_API_KEY: "x" });
  assert.equal(env.ANTHROPIC_BASE_URL, "https://api.synthetic.new/anthropic");
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, "KEY");
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "syn:small:text");
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "512000");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  // The account's own window (windowOf: the owner's number) beats the preset's in Claude Code's env.
  const own = endpointEnv(preset, "KEY", "syn:large:vision", {}, 300_000);
  assert.equal(own.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "300000");
  assert.equal(own.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "300000");
});

test("OpenCode Go runs DeepSeek on Claude Code through its Anthropic route, with the Go key and a 1M window", async () => {
  const { CLAUDE_ENDPOINTS, endpointEnv, endpointOf, endpointModel, endpointChatBase } = await import("../src/providers/claude-endpoint.mjs");
  const preset = endpointOf({ endpoint: "opencode-go" });
  assert.equal(preset.baseUrl, "https://opencode.ai/inference/go/anthropic");
  assert.ok(CLAUDE_ENDPOINTS.some((e) => e.id === "opencode-go" && e.keyFile === "opencode-go.api-key"));
  assert.equal(endpointModel(preset, "opus"), "deepseek-v4.1-flash");
  // Helper calls never go to …/go/v1 without the session header it asks for.
  assert.equal(endpointChatBase("opencode-go"), null);
  const env = endpointEnv(preset, "KEY", "deepseek-v4.1-flash", {});
  assert.equal(env.ANTHROPIC_BASE_URL, "https://opencode.ai/inference/go/anthropic");
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "deepseek-v4.1-flash");
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "1000000");
});
