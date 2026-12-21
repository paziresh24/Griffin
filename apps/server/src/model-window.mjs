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
    // Gemini & Antigravity Gemini models (e.g. gemini-2.5-*, gemini-3-*, gemini-4-hydrogen) -> 1M
    if (/(?:^|[/-])gemini(?:-|$)|hydrogen/.test(id)) return 1_000_000;
    // Anthropic Claude models (1M on Claude 4/4.5/4.6/4.7; older 3.x -> 200k)
    // Claude Code's aliases name the current models (1M); Haiku stays at 200k.
    if (/^(?:opus|sonnet|fable)(?:\[1m\])?$/.test(id)) return 1_000_000;
    if (id.includes("claude")) {
      if (/claude-3(?:\.|-|$)/.test(id)) return 200_000;
      return 1_000_000;
    }
    // OpenAI GPT-4.1 / GPT-5.4 / o3 / o4 / Codex families
    if (/gpt-4\.1(?:-|$)/.test(id)) return 1_000_000;
    if (/codex/.test(id)) return 272_000;
    if (/gpt-5\.4/.test(id)) return 1_000_000;
    if (/gpt-5/.test(id)) return 400_000;
    if (/(?:^|[/-])gpt-4o/.test(id)) return 128_000;
    // Z.ai GLM (GLM-4.5/4.6/4.7/5/5.3) -> 200k
    if (/(?:^|[/-])glm(?:-|$)/.test(id)) return 200_000;
    // Qwen3-coder / Qwen3 -> 256k / 128k
    if (/qwen3-coder/.test(id)) return 256_000;
    if (/qwen/.test(id)) return 128_000;
    // DeepSeek -> 128k
    if (/deepseek/.test(id)) return 128_000;
  }

  const env = Number(envWindow);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  return DEFAULT_WINDOW;
}
