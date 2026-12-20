// Engine naming rules and automatic label reset when a subscription slot switches accounts.

// Matched against stored labels (lowercased), in both languages the web writes them in.
// i18n-ignore-start: matched against stored labels
export const DEFAULT_ENGINE_LABELS = new Set([
  "google antigravity",
  "antigravity",
  "gemini cli",
  "google ai ultra",
  "google ai ultra (opencode)",
  "chatgpt (codex)",
  "chatgpt",
  "codex",
  "claude",
  "حساب رسمی claude",
  "official claude account",
  "openai",
  "openai-compatible",
  "cursor",
  "qoder",
  "qoder cn",
  "z.ai",
  "zai",
  "zcode",
  "bigmodel",
  "stepcode",
  "stepcode global",
  "github copilot",
  "copilot",
  "kimi",
  "kimi coding",
  "meta muse",
  "meta",
  "xai",
  "xai grok",
  "grok",
  "workbuddy",
  "codebuddy",
  "trae",
  "trae cn",
  "doubao",
  "doubao work",
  "xiaomi mimo",
  "mimo",
  "openrouter",
  "ollama",
  "اشتراک google antigravity",
  "اشتراک chatgpt (codex)",
  "اشتراک claude (pro/max)",
  "google antigravity subscription",
  "chatgpt subscription (codex)",
  "claude subscription (pro/max)",
]);
// i18n-ignore-end

export function isDefaultEngineLabel(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s*·\s*\d+$/, "");
  return Boolean(s && DEFAULT_ENGINE_LABELS.has(s));
}

export function sanitizeEngineLabel(raw) {
  const s = String(raw || "").trim().slice(0, 40);
  return !s || isDefaultEngineLabel(s) ? "" : s;
}

export const beforeAt = (s) => String(s || "").trim().replace(/@.*$/, "");

// A bare ASCII handle (or email) typed before Griffin read id_token_email; Persian/custom names stay intact.
const EMAIL_HANDLE_RE = /^[a-z0-9][a-z0-9._-]{2,39}(?:@[^\s@]+)?$/i;

/** Reconcile stored `account.label` and `account-email` when a subscription sign-in completes or refreshes. */
export function reconcileConnectedLabel({ label = "", email = "", prevEmail = "", plan = null } = {}) {
  const cleanEmail = String(email || "").trim();
  const prev = String(prevEmail || "").trim();
  const nextEmail = cleanEmail || prev;
  const current = sanitizeEngineLabel(label);
  if (!cleanEmail || !current) return { resetLabel: false, nextEmail };
  const curHandle = beforeAt(cleanEmail).toLowerCase();
  const prevHandle = beforeAt(prev).toLowerCase();
  const labelHandle = beforeAt(current).toLowerCase();
  const matchesPrevEmail = Boolean(prevHandle) && labelHandle === prevHandle && labelHandle !== curHandle;
  const legacyHandle = !prev && ["antigravity", "codex"].includes(plan) && EMAIL_HANDLE_RE.test(current) && labelHandle !== curHandle;
  return { resetLabel: matchesPrevEmail || legacyHandle, nextEmail };
}
