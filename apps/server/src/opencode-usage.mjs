// OpenCode Go's own usage windows (https://opencode.ai/docs/go/#usage, read 2026-12-02):
// GET <baseUrl>/usage with the SAME key as the chat returns {usage:{rolling:{percent,resetsAt},weekly:{…},monthly:{…}}}.
// Percent is how much of the window is USED (38 = 38% spent), like Claude's utilization×100; resetsAt is ISO.
// The vendor insists on its client headers (user-agent, x-opencode-session) — a request without them is
// refused with MissingSessionID, so the caller passes the provider's own extra headers.
// Pure parser + one fetch; no state here. The engines card, /api/usage and the account-load reader share it.
import { parsePlanUsage } from "./plan-usage.mjs";
import { tr } from "./i18n.mjs";

// i18n-dynamic-start
const WINDOWS = [
  ["rolling", "five_hour", "پنجرهٔ ۵ ساعته"],
  ["weekly", "seven_day", "سهمیهٔ هفتگی"],
  ["monthly", "monthly", "سهمیهٔ ماهانه"],
];
// i18n-dynamic-end

const percent = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null;
};
const iso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/** Go's /usage answer -> the rate_limits shape parsePlanUsage/planLoad already read (null = nothing usable). */
export function parseGoUsage(raw) {
  const usage = raw && typeof raw === "object" ? raw.usage : null;
  if (!usage || typeof usage !== "object") return null;
  const limits = {};
  for (const [key, id, label] of WINDOWS) {
    const w = usage[key];
    const p = w && typeof w === "object" ? percent(w.percent ?? w.used) : null;
    if (p == null) continue;
    limits[id] = { utilization: p, resets_at: iso(w.resetsAt ?? w.resets_at), label: tr(label) };
  }
  if (!Object.keys(limits).length) return null;
  // plan-usage.mjs only keeps five_hour/seven_day in `rows`; the monthly one rides along as `extra` rows.
  const parsed = parsePlanUsage({ subscription_type: "opencode-go", rate_limits: limits });
  if (!parsed.available) return null;
  const monthly = limits.monthly;
  if (monthly) {
    parsed.rows.push({ id: "monthly", label: monthly.label, percent: monthly.utilization, resetsAt: monthly.resets_at });
  }
  return parsed;
}

/** The fullest window Go shares across models (rolling + weekly + monthly), 0-100 used; null when unknown. */
export function goLoad(raw, now = Date.now()) {
  const parsed = parseGoUsage(raw);
  if (!parsed) return null;
  let load = null;
  for (const row of parsed.rows) {
    const reset = row.resetsAt ? Date.parse(row.resetsAt) : 0;
    load = Math.max(load ?? 0, reset && reset <= now ? 0 : row.percent);
  }
  return load;
}

export async function goUsageFetch({ baseUrl, key, headers = null, fetchImpl = globalThis.fetch, timeoutMs = 15_000 }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  if (!root || !key) return null;
  const response = await fetchImpl(`${root}/usage`, {
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const error = new Error(`opencode usage http ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
