// Real context window sizes (in tokens) per model family so non-Claude engines report accurate
// context gauges and trigger proactive compaction at the right threshold instead of a hardcoded 200k.

import { accountModel } from "./providers/ids.mjs";

const DEFAULT_WINDOW = 200_000;

// Per-model windows the owner set on an engine (Engines page -> context window, kv
// provider:<id> contextWindows): { "subq-savant-1.4": 4000000 }. A model id is matched exactly,
// then case-insensitively, then by its bare name (a vendor prefix like "openai/" or an effort
// suffix like "[1m]" is not part of the model a person means). Empty or bad entries are ignored.
export function parseContextWindows(value) {
  if (value == null) return {};
  let raw = value;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return {};
    try {
      raw = JSON.parse(text);
    } catch {
      // "model=4000000" lines, what a person types in a plain field.
      raw = Object.fromEntries(
        text.split(/[\r\n,]+/).map((line) => {
          const [id, size] = line.split(/[=:]/);
          return [String(id || "").trim(), String(size || "").trim()];
        }),
      );
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, size] of Object.entries(raw)) {
    const id = String(key || "").trim();
    const tokens = Number(String(size ?? "").replace(/[,_\s]/g, "").replace(/k$/i, "000"));
    if (!id || id.toLowerCase() === "auto") continue;
    if (!Number.isFinite(tokens) || tokens <= 0) continue;
    out[id] = Math.floor(tokens);
  }
  return out;
}

const bareModelName = (id) => String(id || "").trim().toLowerCase().split("/").pop().replace(/\[[^\]]*\]$/, "");

// The owner's own number for this model, if he set one on this engine.
export function configuredWindow(contextWindows, model) {
  const map = contextWindows && typeof contextWindows === "object" ? contextWindows : {};
  const id = String(model || "").trim();
  if (!id) return null;
  if (Number(map[id]) > 0) return Math.floor(Number(map[id]));
  const lower = id.toLowerCase();
  const exact = Object.keys(map).find((k) => k.toLowerCase() === lower);
  if (exact && Number(map[exact]) > 0) return Math.floor(Number(map[exact]));
  const bare = bareModelName(id);
  if (!bare) return null;
  const byBare = Object.keys(map).find((k) => bareModelName(k) === bare);
  return byBare && Number(map[byBare]) > 0 ? Math.floor(Number(map[byBare])) : null;
}

// What engines reported for a model while running (ACP usage_update size, Codex modelContextWindow,
// Claude/Qoder SDK modelUsage.contextWindow), per engine account: { [account]: { [model]: tokens } }.
// ponytail: in memory, a restart falls back to the listed/family window until the next run reports.
const reported = {};
export function rememberWindow(account, model, tokens) {
  const size = Math.floor(Number(tokens));
  const id = String(accountModel(model)?.model ?? model ?? "").trim();
  if (!account || !id || id === "auto" || !(size > 0)) return;
  (reported[account] ||= {})[id] = size;
}
export const reportedWindow = (account, model) => configuredWindow(reported[account], model);

export function modelContextWindow({ model = "", configWindow = null, envWindow = null } = {}) {
  const explicit = Number(configWindow);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);

  // An account prefix («openai-antigravity2:gemini-4-neon») is not part of the model.
  const id = String(accountModel(model)?.model ?? model ?? "").trim().toLowerCase();
  if (id && id !== "auto") {
    // Z.ai's "[1m]" suffix is the window itself (glm-5.4[1m], docs.z.ai 2026-12): Claude Code reads 1M
    // from it, and the Claude-endpoint preset pins its GLM models with it. A bare GLM-5 pin keeps the
    // family value below — another vendor's route may serve less than the coding plan does.
    if (/\[1m\]$/.test(id)) return 1_000_000;
    // Last resort only: what the engine reports wins (windowOf in index.mjs). Numbers from OpenRouter's
    // public model list (openrouter.ai/api/v1/models, 2026-12-21).
    // Gemini & Antigravity Gemini models (e.g. gemini-2.5-*, gemini-3-*, gemini-4-hydrogen) -> 1M
    if (/(?:^|[/-])gemini(?:-|$)|hydrogen/.test(id)) return 1_048_576;
    // Anthropic Claude: 1M from Opus 4.6 / Sonnet 4.5 / Haiku 5.5 on; Claude 3, Haiku 4.x and Opus 4–4.5 200k.
    // Claude Code's aliases name the current models (1M); Haiku stays at 200k.
    if (/^(?:opus|sonnet|fable)(?:\[1m\])?$/.test(id)) return 1_000_000;
    if (id.includes("claude")) {
      if (/claude-(?:3|haiku-4|opus-4(?:[.-][015])?(?:$|-\d{8}|[^.\d-]))/.test(id)) return 200_000;
      return 1_000_000;
    }
    // OpenAI GPT-4.1 / GPT-5.x / Codex families
    if (/gpt-4\.1(?:-|$)/.test(id)) return 1_047_576;
    if (/codex/.test(id)) return 272_000;
    if (/gpt-5\.(?:[4-9]|\d\d)/.test(id) && !/mini|nano/.test(id)) return 1_050_000;
    if (/gpt-5/.test(id)) return 400_000;
    if (/(?:^|[/-])gpt-4o/.test(id)) return 128_000;
    // Z.ai GLM -> 200k (its 1M is the [1m] id above; OpenRouter lists its own 1M, which wins)
    if (/(?:^|[/-])glm(?:-|$)/.test(id)) return 200_000;
    // Qwen: 3.5+ / 4 max·plus·flash 1M, Qwen3-coder 256k, the rest 128k
    if (/qwen(?:3\.[5-9]|4)-(?:max|plus|flash)|qwen-plus/.test(id)) return 1_000_000;
    if (/qwen3-coder/.test(id)) return 262_144;
    if (/qwen/.test(id)) return 128_000;
    // DeepSeek V4 and later 1M; V3 / chat / R1 128k (DeepSeek's own API)
    if (/deepseek-v(?:[4-9]|\d\d)/.test(id)) return 1_048_576;
    if (/deepseek/.test(id)) return 128_000;
    // Moonshot Kimi: K3 and later 1M, K2.x 256k
    if (/kimi-k(?:[3-9]|\d\d)/.test(id)) return 1_048_576;
    if (/kimi/.test(id)) return 262_144;
  }

  const env = Number(envWindow);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  return DEFAULT_WINDOW;
}

// The /context breakdown, Claude Code's rows for every engine (GET /api/chats/:id/context).
export const CONTEXT_KEYS = ["messages", "system_prompt", "system_tools", "mcp_tools", "skills", "memory", "agents", "autocompact_buffer", "free"];
const SDK_ROWS = { messages: "messages", system_prompt: "system_prompt", system_tools: "system_tools", mcp_tools: "mcp_tools", mcp_instructions: "mcp_tools", skills: "skills", memory_files: "memory", custom_agents: "agents" };

// sdk: Claude Code's own getContextUsage rows (exact). Else `parts`, Griffin's estimate of what it sends each
// turn ({ system_prompt, system_tools, skills, memory, … }), scaled down to the engine-reported `used` when
// it is smaller, the rest of `used` being the messages. Above `compactAt` sits the compaction reserve.
export function contextCategories({ window, used = 0, parts = null, sdk = null, compactAt = null }) {
  const out = Object.fromEntries(CONTEXT_KEYS.map((k) => [k, 0]));
  if (sdk) {
    for (const row of sdk) if (SDK_ROWS[row?.id] && row.kind !== "deferred") out[SDK_ROWS[row.id]] += Math.max(0, Math.round(Number(row.tokens) || 0));
  } else {
    const fixed = Object.entries(parts || {}).filter(([k, v]) => k !== "messages" && k in out && Number(v) > 0);
    const sum = fixed.reduce((n, [, v]) => n + Number(v), 0);
    const scale = used > 0 && sum > used ? used / sum : 1;
    for (const [k, v] of fixed) out[k] = Math.round(Number(v) * scale);
    out.messages = Math.max(0, Math.round(used) - fixed.reduce((n, [k]) => n + out[k], 0));
  }
  const taken = CONTEXT_KEYS.slice(0, 7).reduce((n, k) => n + out[k], 0);
  out.autocompact_buffer = compactAt > 0 ? Math.max(0, Math.min(window - compactAt, window - taken)) : 0;
  out.free = Math.max(0, window - taken - out.autocompact_buffer);
  return CONTEXT_KEYS.map((key) => ({ key, tokens: out[key] }));
}
