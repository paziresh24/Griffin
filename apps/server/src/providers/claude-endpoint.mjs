// A Claude-kind engine account that runs Claude Code against another vendor's Anthropic-compatible
// endpoint: the chat keeps the whole
// Claude Code harness — Bash, skills, hooks, MCP, sessions and resume — and only the env of its
// query() changes: ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN, plus every model slot Claude Code reads
// (main, opus/sonnet/haiku/fable aliases, small/fast, subagent), so nothing silently falls back to
// Anthropic. Switched on per account: kv "provider:<id>" { "endpoint": "<preset id>" } on a claude-*
// account. An account without it is a plain Claude account, exactly as before.

import { parseSyntheticQuota, syntheticQuotaFetch } from "../synthetic-usage.mjs";
import { engineEnv } from "./isolation.mjs";

export const CLAUDE_ENDPOINTS = [
  {
    id: "zai",
    label: "GLM (Z.ai)",
    baseUrl: "https://api.z.ai/api/anthropic",
    // The same vendor's OpenAI-compatible coding API (the «Z.ai Coding Plan» preset's base). A chat
    // title, «بپرس» or a change reviewer is one line: asking it here costs one small request, where
    // the Anthropic address above would spin the whole Claude Code harness for it (2026-12-03).
    chatBaseUrl: "https://api.z.ai/api/coding/paas/v4",
    // The key the Z.ai preset of the OpenAI-compatible engine already reads (index.mjs OPENAI_PRESETS).
    keyFile: "zai.api-key",
    // Z.ai's own Claude Code guide (docs.z.ai/devpack/latest-model, 2026-11): every GLM-5 model has a
    // 1M context (128K out), and the [1m] suffix on the model id is how Claude Code knows it —
    // CLAUDE_CODE_AUTO_COMPACT_WINDOW rides along from contextWindow below. glm-5.4 is the newer
    // multimodal flagship (Loop Transformer, 1.5x weekly quota), glm-5.3 text-only, glm-5.3-flash
    // multimodal; effort is low/high/max with max the model's own default (see claude.mjs extras).
    defaultModel: "glm-5.4[1m]",
    smallModel: "glm-5.3-flash[1m]",
    models: [
      // Z.ai recommends max effort for coding and its own default is max (docs.z.ai/devpack/latest-model,
      // 2026-12); the model list's recommended level follows that. Flash keeps high for quick turns.
      { id: "glm-5.4[1m]", name: "GLM-5.4", contextWindow: 1_000_000, defaultEffort: "max", efforts: ["low", "high", "max"] },
      { id: "glm-5.3[1m]", name: "GLM-5.3", contextWindow: 1_000_000, defaultEffort: "max", efforts: ["low", "high", "max"] },
      { id: "glm-5.3-flash[1m]", name: "GLM-5.3-Flash", contextWindow: 1_000_000, defaultEffort: "high", efforts: ["low", "high", "max"] },
    ],
  },
  // Other Anthropic-compatible vendors.
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api",
    // The same key the OpenRouter preset of the OpenAI-compatible engine reads.
    keyFile: "openrouter.api-key",
    defaultModel: "anthropic/claude-sonnet-4.5",
    models: [
      { id: "anthropic/claude-sonnet-4.5", name: "anthropic/claude-sonnet-4.5", contextWindow: 200_000 },
      { id: "deepseek/deepseek-chat", name: "deepseek/deepseek-chat", contextWindow: 128_000 },
    ],
  },
  // Synthetic.new's native Anthropic API (dev.synthetic.new/docs/guides/claude-code, read 2026-12-01):
  // Claude Code runs on it with ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN. The «syn:» aliases track
  // the recommended model (pinned hf: ids get rotated out and answer 404). Weekly credits only, and
  // they regenerate 2% every 202 minutes (synthetic-usage.mjs). Windows are the plan's context lengths.
  {
    id: "synthetic",
    label: "Synthetic",
    baseUrl: "https://api.synthetic.new/anthropic",
    // The key the Synthetic preset of the OpenAI-compatible engine already reads (index.mjs OPENAI_PRESETS).
    keyFile: "synthetic.api-key",
    defaultModel: "syn:large:vision",
    smallModel: "syn:small:text",
    models: [
      { id: "syn:large:vision", name: "Synthetic large (Kimi K3.1 Pro)", contextWindow: 512_000 },
      { id: "syn:large:text", name: "Synthetic large text (DeepSeek V4.1 Flash)", contextWindow: 512_000 },
      { id: "syn:small:text", name: "Synthetic small (GLM 4.7 Flash)", contextWindow: 192_000 },
      { id: "hf:zai-org/GLM-5.3", name: "GLM-5.3", contextWindow: 512_000 },
      { id: "hf:openai/gpt-oss-120b", name: "GPT-OSS-120B", contextWindow: 128_000 },
    ],
  },
  // OpenCode Go's Anthropic-compatible address: DeepSeek on the full Claude Code harness. The org's usage
  // (2026-12-29, 7 days) had every install that ran DeepSeek well on this route (as a custom endpoint); the
  // one on the OpenAI-compatible card ran Griffin's own loop and kept hitting «300 tool rounds». No
  // x-opencode-session here: the Anthropic route answers without it (only …/go/v1 asks for one), so
  // there is no chatBaseUrl either and one-line helper calls use another account.
  {
    id: "opencode-go",
    label: "OpenCode Go",
    baseUrl: "https://opencode.ai/inference/go/anthropic",
    // The key the OpenCode Go preset of the OpenAI-compatible engine already reads (index.mjs OPENAI_PRESETS).
    keyFile: "opencode-go.api-key",
    defaultModel: "deepseek-v4.1-flash",
    models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1_000_000 }],
  },
  // BigModel (Zhipu CN) Coding Plan Anthropic-compatible endpoint (paired with zcode-bigmodel OAuth or API key).
  {
    id: "bigmodel",
    label: "GLM (BigModel CN)",
    baseUrl: "https://open.bigmodel.cn/api/anthropic",
    chatBaseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    keyFile: "bigmodel.api-key",
    defaultModel: "glm-5.4[1m]",
    smallModel: "glm-5.3-flash[1m]",
    models: [
      { id: "glm-5.4[1m]", name: "GLM-5.4", contextWindow: 1_000_000, defaultEffort: "max", efforts: ["low", "high", "max"] },
      { id: "glm-5.3[1m]", name: "GLM-5.3", contextWindow: 1_000_000, defaultEffort: "max", efforts: ["low", "high", "max"] },
      { id: "glm-5.3-flash[1m]", name: "GLM-5.3-Flash", contextWindow: 1_000_000, defaultEffort: "high", efforts: ["low", "high", "max"] },
    ],
  },
  // StepFun StepCode CN & Global Anthropic-compatible endpoints (omc-stepcode-oauth).
  {
    id: "stepcode",
    label: "StepCode (StepFun CN)",
    baseUrl: "https://api.stepfun.com/step_plan",
    chatBaseUrl: "https://api.stepfun.com/step_plan/v1",
    defaultModel: "step-3.5-flash",
    smallModel: "step-3.5-flash",
    models: [
      { id: "step-3.5-flash", name: "Step 3.5 Flash", contextWindow: 256_000 },
      { id: "step-3.7-flash", name: "Step 3.7 Flash", contextWindow: 256_000 },
      { id: "step-5", name: "Step 5", contextWindow: 256_000 },
      { id: "step-5-preview", name: "Step 5 Preview", contextWindow: 256_000 },
      { id: "step-router-v1", name: "Step Router v1", contextWindow: 256_000 },
    ],
  },
  {
    id: "stepcode-oversea",
    label: "StepCode Global (StepFun AI)",
    baseUrl: "https://api.stepfun.ai/step_plan",
    chatBaseUrl: "https://api.stepfun.ai/step_plan/v1",
    defaultModel: "step-3.5-flash",
    smallModel: "step-3.5-flash",
    models: [
      { id: "step-3.5-flash", name: "Step 3.5 Flash", contextWindow: 256_000 },
      { id: "step-3.7-flash", name: "Step 3.7 Flash", contextWindow: 256_000 },
      { id: "step-5", name: "Step 5", contextWindow: 256_000 },
      { id: "step-5-preview", name: "Step 5 Preview", contextWindow: 256_000 },
      { id: "step-router-v1", name: "Step Router v1", contextWindow: 256_000 },
    ],
  },
  // Any Anthropic-compatible endpoint: base URL, model, small model and window come from the
  // account's own settings (kv "provider:<id>" baseUrl/model/smallModel/contextWindow).
  { id: "custom", label: "Custom endpoint", baseUrl: "", defaultModel: "", models: [] },
];

/** The endpoint preset an account's settings name, or null (a plain Claude account). */
export function endpointOf(config) {
  const id = config?.endpoint;
  const preset = (id && CLAUDE_ENDPOINTS.find((e) => e.id === id)) || null;
  if (preset?.id !== "custom") return preset;
  const model = String(config.model || "");
  const window = Number(config.contextWindow) > 0 ? Number(config.contextWindow) : null;
  return {
    ...preset,
    baseUrl: String(config.baseUrl || ""),
    defaultModel: model,
    ...(config.smallModel ? { smallModel: String(config.smallModel) } : {}),
    models: model ? [{ id: model, name: model, contextWindow: window }] : [],
  };
}

/** The vendor's OpenAI-compatible address for one-line helper calls (title, «بپرس», reviewer), or
 *  null when this endpoint has none — then helper tasks skip the account instead of running the harness. */
export function endpointChatBase(id) {
  return (id && CLAUDE_ENDPOINTS.find((e) => e.id === id)?.chatBaseUrl) || null;
}

// Claude's own aliases and ids mean "this endpoint's default" (an agent profile's "opus" left over).
const CLAUDE_ID = /^(opus|sonnet|haiku|fable|claude-.*)$/i;
export function endpointModel(endpoint, requested) {
  const id = String(requested || "").trim();
  return !id || id === "auto" || CLAUDE_ID.test(id.replace(/\[1m\]$/i, "")) ? endpoint.defaultModel : id;
}

// Env names Claude Code reads for an endpoint, model slots and the compaction window. A host env may
// carry any of them (a Z.ai shell); they are all replaced, never inherited.
export const ENDPOINT_ENV_VARS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  // Routes and headers that would send the run elsewhere or add someone else's credentials.
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

// Claude Code does not know a non-Claude model's window, assumes its default, and may compact only
// after the real limit ("Prompt is too long"): CLAUDE_CODE_AUTO_COMPACT_WINDOW says it.
// A pin written before the [1m] ids ("GLM-5.3", any case) still matches its model, window included.
const bareModel = (id) => String(id || "").toLowerCase().replace(/\[1m\]$/, "");
export const windowOf = (endpoint, model) =>
  endpoint.models.find((m) => m.id === model)?.contextWindow || endpoint.models.find((m) => bareModel(m.id) === bareModel(model))?.contextWindow || null;

/** The env of one run on the endpoint: the host env without any Anthropic login or override. */
export function endpointEnv(endpoint, key, model, base = process.env, ownWindow = null) {
  // A custom account with no base URL must never fall through to Anthropic with the vendor's key.
  if (!endpoint.baseUrl) throw new Error(`${endpoint.label}: no base URL set for this account`);
  const env = engineEnv(base); // no server secret, no inherited Anthropic login (isolation.mjs)
  for (const name of Object.keys(env)) if (ENDPOINT_ENV_VARS.includes(name) || /^ANTHROPIC_DEFAULT_[A-Z0-9_]*_MODEL$/.test(name)) delete env[name];
  const small = endpoint.smallModel || model;
  const window = Number(ownWindow) > 0 ? Math.floor(Number(ownWindow)) : windowOf(endpoint, model);
  return {
    ...env,
    ...(window ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(window), CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(window) } : {}),
    // Z.ai's official Claude Code settings (docs.z.ai/devpack/tool/claude, 2026-11) and what Claude Code
    // does with a model its catalog does not know (measured on CLI 2.1.322 against a capture proxy):
    // - API_TIMEOUT_MS: 50 min, so a long deep-thinking answer is not cut off.
    // - CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=0: the full system prompt (26.8K characters); left unset, this
    //   CLI sends the lean one (5.5K) — to its own models too. Z.ai's settings.json pins the full one.
    // - CLAUDE_CODE_MAX_OUTPUT_TOKENS: an unrecognized model is asked for 32000 output tokens, a model
    //   the CLI knows for 128000. GLM-5.x answers with up to 128K; Z.ai takes max_tokens up to 131072.
    // - Nonessential traffic and telemetry off.
    ...(["zai", "bigmodel"].includes(endpoint.id)
      ? {
          API_TIMEOUT_MS: "3000000",
          CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "0",
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: "128000",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_TELEMETRY: "1",
        }
      : {}),
    ANTHROPIC_BASE_URL: endpoint.baseUrl,
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    ANTHROPIC_SMALL_FAST_MODEL: small,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
  };
}

// Every error Z.ai's coding plan can answer with (docs.z.ai/api-reference/api-code, read 2026-12-03),
// read from the body's inner `code` when Claude Code passes the body on — the live Anthropic endpoint
// sends {"type":"error","error":{"type":"rate_limit_error","code":"1310","message":"[1310][Weekly/
// Monthly Limit Exhausted…]"}} — or from the message itself when only that survives:
//   1308, 1310, 1316-1321  a plan window is spent (the text carries the reset time);
//   1113                   no balance / no resource pack (isCreditError reads it);
//   1309, 1314             the plan or enterprise package itself expired — waiting never helps;
//   1311                   this plan does not include the pinned model;
//   1313                   Fair Usage Policy restriction;
//   1315                   the key belongs to another product's plan;
//   1000-1005              the key was refused (401);
//   1301                   input refused as sensitive content (not the engine's fault);
//   1302, 1305             busy right now (rate limit / overloaded) — not a spent plan;
//   1200, 1230, 1234       a server-side error, worth one more try elsewhere;
//   1211                   unknown model; 1261 prompt too long (compaction handles it).
const zaiCodeOf = (message) => {
  const m = String(message || "").match(/"code"\s*:\s*"?(\d{3,5})"?/);
  return m ? Number(m[1]) : null;
};
const ZAI_PLAN_WINDOW = new Set([1308, 1310, 1316, 1317, 1318, 1319, 1320, 1321]);
/** What kind of failure a Z.ai answer is: plan_limit | expired | model | restricted | key | auth |
 *  blocked | busy, or null (not a Z.ai failure this module knows). */
export function zaiError(message) {
  const code = zaiCodeOf(message);
  const text = String(message || "");
  if ((code && ZAI_PLAN_WINDOW.has(code)) || /usage limit reached|limit exhausted/i.test(text)) return "plan_limit";
  if (code === 1309 || code === 1314 || /(?:coding plan|enterprise) package has expired/i.test(text)) return "expired";
  if (code === 1211 || code === 1311 || /unknown model|does not (?:yet )?include access to|plan\b[^.]{0,40}\bdoes not include/i.test(text)) return "model";
  if (code === 1313 || /fair usage policy/i.test(text)) return "restricted";
  if (code === 1315 || /api key is limited to enterprise/i.test(text)) return "key";
  if (code && code >= 1000 && code <= 1005) return "auth";
  if (code === 1301 || /potentially unsafe or sensitive content/i.test(text)) return "blocked";
  if (code === 1200 || code === 1230 || code === 1234 || /\binternal error\b|api call (?:process )?error/i.test(text)) return "busy";
  if (code === 1302 || code === 1305 || /temporarily overloaded/i.test(text)) return "busy";
  return null;
}
export const isEndpointPlanLimit = (message) => zaiError(message) === "plan_limit";

/**
 * PATCH /api/providers/:id { endpoint }: the account's next settings, or { error }. The base claude
 * account stays on Claude. A key stored for this account belongs to its current vendor, so the
 * endpoint is not switched under it (an Anthropic token would go to Z.ai, or the reverse): remove
 * the account or its key first. Only the preset's own key file goes with the endpoint.
 */
export function endpointSettings(current, value, { base = false, hasSecret = false } = {}) {
  const preset = value ? CLAUDE_ENDPOINTS.find((e) => e.id === value) : null;
  if (value && !preset) return { error: "unknown endpoint" };
  const was = endpointOf(current);
  if ((was?.id || null) === (preset?.id || null)) return { next: { ...current } };
  if (base) return { error: "the base Claude account stays on Claude; add a claude-* account for an endpoint" };
  if (hasSecret) return { error: "this account holds a key for its current vendor; remove it (or the account) before changing the endpoint" };
  const next = { ...current };
  if (was && next.keyFile === was.keyFile) delete next.keyFile;
  if (preset) Object.assign(next, { endpoint: preset.id, keyFile: preset.keyFile });
  else delete next.endpoint;
  return { next };
}

/**
 * Synthetic.new's weekly plan as panel windows, for a Claude-kind account on the «synthetic» endpoint.
 * Read from /v2/quotas (synthetic-usage.mjs, which does not count against the limit); a plan that only
 * reports a percentage still shows up, as one «هفتگی» row.
 */
export async function syntheticQuota(key, { fetchImpl = fetch, now = Date.now() } = {}) {
  const raw = await syntheticQuotaFetch({ key, fetchImpl });
  const quota = parseSyntheticQuota(raw, now);
  if (!quota.available) return { ok: false, status: 200, windows: [] };
  const row = quota.rows[0];
  return {
    ok: true,
    status: 200,
    windows: [
      {
        label: "هفتگی", // i18n-ignore: window label matched by accounting.mjs
        used: row.used,
        limit: row.total,
        remaining: row.remaining,
        percentage: row.percent,
        resetAt: row.regen?.fullAt || null,
        regen: row.regen || null,
      },
    ],
  };
}

/** Z.ai plan windows (5-hour + weekly) from the account host, for the usage panel. */
export async function zaiQuota(baseUrl, key, fetchImpl = fetch) {
  const origin = String(baseUrl).replace(/\/api\/.*$/, "");
  const response = await fetchImpl(`${origin}/api/monitor/usage/quota/limit`, {
    method: "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return { ok: false, status: response.status, windows: [] };
  const limits = (await response.json())?.data?.limits || [];
  // Observed (pro plan): unit 3 + number 5 = the 5-hour window, unit 6 + number 1 = weekly.
  const label = (l) => (l.unit === 3 ? `${l.number} ساعته` : l.unit === 6 ? (l.number === 1 ? "هفتگی" : `${l.number} هفته`) : l.unit === 5 ? "روزانه" : `${l.number}×${l.unit}`); // i18n-ignore: window labels matched by accounting.mjs (web translates)
  return {
    ok: true,
    status: response.status,
    windows: limits.map((l) => ({
      label: label(l),
      used: l.currentValue ?? 0,
      limit: l.usage ?? null,
      remaining: l.remaining ?? null,
      percentage: l.percentage ?? null,
      resetAt: l.nextResetTime || null,
    })),
  };
}
