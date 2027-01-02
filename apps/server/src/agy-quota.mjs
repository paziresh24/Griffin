// Antigravity keeps two separate quota pools per account: «Gemini Models» and «Claude and GPT models»,
// each with a five-hour and a weekly window (measured 2026-12-20 with agy 1.5.21 on a Google AI Ultra
// account). The ACP protocol carries none of it, but `agy -p "/usage"` prints it without calling a model:
//   Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-27T05:30:48Z
//   Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z   (1970 = window not started)
// That one-shot stops on Google's eligibility check («not available in your location») for some accounts whose
// chat still works; those are read from the ACP server's process instead (readAgyUsageViaAcp, agy-acp.mjs).
// A spent Gemini pool must not close the Claude models of the same account (owner 2026-12-20), so a plan
// limit is remembered per pool («family»), not per account.

import { execFile } from "node:child_process";
import { tr } from "./i18n.mjs";

export const AGY_FAMILIES = ["gemini", "claude"];
// i18n-dynamic-start
const FAMILY_NAME = { gemini: "Gemini", claude: "Claude و GPT" };
// i18n-dynamic-end
export const agyFamilyName = (family) => (FAMILY_NAME[family] ? tr(FAMILY_NAME[family]) : family);

/** Which pool a model id draws from: Claude and GPT models share one, everything else (Gemini, Orchestrator) the other. */
export function agyFamilyOf(model) {
  const m = String(model || "").trim().toLowerCase().replace(/^[^:]+:/, "");
  if (!m || m === "auto") return "gemini";
  return /^(claude|gpt|openai|o\d)/.test(m) ? "claude" : "gemini";
}

const familyOfLabel = (label) => (/claude|gpt/i.test(label) ? "claude" : /gemini/i.test(label) ? "gemini" : null);
const windowOfLabel = (label) => (/five\s*hour|5\s*h/i.test(label) ? "fiveHour" : /week/i.test(label) ? "weekly" : null);

/** `agy -p "/usage"` text -> { gemini: { fiveHour: {remaining, resetsAt}, weekly }, claude: {...} }; null when nothing parses. */
export function parseAgyUsage(text) {
  const out = {};
  for (const line of String(text || "").split("\n")) {
    const cells = line.split("\t").map((c) => c.trim());
    if (cells.length < 3) continue;
    const family = familyOfLabel(cells[0]);
    const window = windowOfLabel(cells[1]);
    const remaining = Number.parseFloat(cells[2]);
    if (!family || !window || !Number.isFinite(remaining)) continue;
    const at = cells[3] ? Date.parse(cells[3]) : NaN;
    // 1970 means the window has not started: nothing to wait for.
    (out[family] ||= {})[window] = { remaining: Math.max(0, Math.min(100, remaining)), resetsAt: Number.isFinite(at) && at > 86_400_000 ? at : null };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * RetrieveUserQuotaSummary of agy's local language server -> the same shape as parseAgyUsage; null when nothing
 * parses. A disabled bucket (the five-hour one under a hit weekly limit) does not apply and is left out.
 */
export function parseAgyQuotaSummary(body) {
  let data = body;
  try {
    if (typeof body === "string") data = JSON.parse(body);
  } catch {
    return null;
  }
  const out = {};
  for (const group of data?.response?.groups || []) {
    const family = familyOfLabel(String(group?.displayName || ""));
    for (const bucket of group?.buckets || []) {
      const window = bucket?.window === "5h" ? "fiveHour" : bucket?.window === "weekly" ? "weekly" : null;
      const fraction = bucket?.remainingFraction;
      if (!family || !window || bucket.disabled || !Number.isFinite(fraction)) continue;
      const at = bucket.resetTime ? Date.parse(bucket.resetTime) : NaN;
      (out[family] ||= {})[window] = { remaining: Math.max(0, Math.min(100, fraction * 100)), resetsAt: Number.isFinite(at) && at > 86_400_000 ? at : null };
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Rows for the usage panel: used percent per pool and window. */
export function agyUsageWindows(parsed) {
  const rows = [];
  for (const family of AGY_FAMILIES) {
    for (const [key, label] of [["fiveHour", tr("۵ ساعته")], ["weekly", tr("هفتگی")]]) {
      const w = parsed?.[family]?.[key];
      if (!w) continue;
      const used = Math.round((100 - w.remaining) * 10) / 10;
      rows.push({ label: `${agyFamilyName(family)} · ${label}`, used, limit: 100, remaining: w.remaining, percentage: used, resetAt: w.resetsAt || null, family });
    }
  }
  return rows;
}

/** The same windows as the Claude card's bars (Providers.jsx UsageBar): { id, label, percent, resetsAt }. */
export const agyUsageRows = (parsed) =>
  agyUsageWindows(parsed).map((w) => ({ id: `${w.family}.${w.label}`, label: w.label, percent: w.used, resetsAt: w.resetAt ? new Date(w.resetAt).toISOString() : null, family: w.family }));

/** Pools with a spent window and when the pool opens again (a spent weekly window outlasts a spent five-hour one). */
export function agyExhausted(parsed, now = Date.now()) {
  const out = {};
  for (const family of AGY_FAMILIES) {
    const spent = Object.values(parsed?.[family] || {}).filter((w) => w.remaining <= 0);
    if (!spent.length) continue;
    const resets = spent.map((w) => w.resetsAt).filter((t) => t && t > now);
    out[family] = resets.length ? Math.max(...resets) : now + 60 * 60_000;
  }
  return out;
}

/** The pools a fresh reading shows open in every window: a limit remembered for them is stale (a pool only reopens
 * on a successful turn otherwise, and an account with both pools marked never gets one). */
export function agyOpen(parsed) {
  return AGY_FAMILIES.filter((family) => {
    const windows = Object.values(parsed?.[family] || {});
    return windows.length > 0 && windows.every((w) => w.remaining > 0);
  });
}

const REFUSED = /eligibility check failed|not eligible for antigravity/i;

const cache = new Map(); // key -> { at, value }
const failures = new Map(); // key -> why the last reading failed (agy's own line, e.g. the eligibility check)
export const agyUsageError = (key) => failures.get(key) || null;
export const agyUsageSeenAt = (key) => cache.get(key)?.at || 0;
/**
 * Reads one account's pools. `run` is the same signature as child_process.execFile; cached briefly because the engines page polls.
 * `peek` answers from the last reading only (any age), never running agy: the Engines page payload uses it.
 * The key names the account AND the Google login it holds (agy-acp.mjs), so a removed account or an earlier
 * login on the same card never lends its reading to the one there now (owner 2026-12-21).
 * `fallback` (async, same shape or null) is asked only when Google refused the one-shot read as not eligible.
 */
export function readAgyUsage({ bin, env, cwd, run = execFile, timeoutMs = 25_000, cacheMs = 16 * 60_000, key = null, now = Date.now(), peek = false, fallback = null } = {}) {
  const hit = key && cache.get(key);
  if (peek) return Promise.resolve(hit?.value || null);
  if (hit && now - hit.at < cacheMs) return Promise.resolve(hit.value);
  return new Promise((resolve) => {
    let child;
    try {
      child = run(bin, ["-p", "/usage"], { env, cwd, timeout: timeoutMs, encoding: "utf8", maxBuffer: 1 << 20 }, async (error, stdout, stderr) => {
        let parsed = error ? null : parseAgyUsage(stdout);
        if (!parsed && fallback && REFUSED.test(`${stderr || ""}\n${stdout || ""}\n${error?.message || ""}`)) parsed = await Promise.resolve().then(fallback).catch(() => null);
        if (key) {
          if (parsed) { cache.set(key, { at: Date.now(), value: parsed }); failures.delete(key); }
          else failures.set(key, String(stderr || stdout || error?.message || "").trim().split("\n")[0].slice(0, 200) || "no usage output");
        }
        resolve(parsed);
      });
      child?.stdin?.end?.();
    } catch {
      resolve(null);
    }
  });
}
/** Drops every reading of an account (any login): on removal and on a new sign-in. */
export function forgetAgyUsage(prefix) {
  for (const map of [cache, failures]) for (const key of [...map.keys()]) if (key === prefix || key.startsWith(`${prefix}:`)) map.delete(key);
}
