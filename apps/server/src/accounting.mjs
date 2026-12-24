// Central usage accounting: on the maintainer's install only (the hub), the usage of every install is
// read from its own database, shown per install, and alerted on; shared accounts are found.
//
// PULL: the hub asks every install for its report itself, every 15
// minutes and on «تازه کردن» (POST /api/public/network/usage-pull, with the token the install gave the hub), so
// a member whose own token to the hub broke (seven installs, six days) no longer goes silent. The same call carries
// the hub's answer back (company accounts, announcement). An install that hears the hub keeps quiet; one the hub
// cannot reach, or one of an older version without the route, still pushes as before.
//
// Every install builds a report from its own database (the `usage` events of the last 14 days, by
// engine account and model) plus what it knows of each Claude login: a fingerprint of the key (never
// the key), the plan windows its last run saw, and the last limit it hit. It posts the report every
// 15 minutes to the maintainer's install (SUPPORT_AGENT, as feedback.mjs) over the agents' network,
// with the token that install gave it. Only there — the hub — the reports are kept, put together
// (per install, per Claude account) and watched: GET /api/accounting answers 404 everywhere else.
//
// Shared accounts: installs signed in with the same token share its fingerprint; a fresh
// setup-token per install does not, so logins whose weekly window resets at the same moment are taken
// as one account too (the window is the account's own). The owner names each account on the hub.
import { DEFAULT_TZ } from "./jobs/cron.mjs";
import crypto from "node:crypto";
import { agentId } from "./network.mjs";
import { usageParts } from "./token-usage.mjs";
import { costOf, priceOf } from "./pricing.mjs";
import { genv } from "./env.mjs";
import { PERSONA } from "./persona.mjs";
import { currentLang, tr } from "./i18n.mjs";

export const REPORT_DAYS = 14;
const ACCOUNT_MODELS = 12;
const REPORT_HOUR_DAYS = 8;
const MAX_SLOTS = 40;
const DAY = 86_400_000;
const PUSH_MS = 15 * 60_000;
const ALERT_COOLDOWN_MS = 6 * 3600_000;
const STALE_MS = 3 * 3600_000;
const SAME_RESET_MS = 5 * 60_000;
const KV_REPORT = (host) => `accounting:report:${host}`;
const KV_INSTALLS = "accounting:installs";
const KV_LABELS = "accounting:labels";
const KV_NAMES = "accounting:names"; // { install: «نام و نام خانوادگی» } the owner gave on the hub: what every message and page calls that install's person
const KV_ALERTED = "accounting:alerted";
const KV_HISTORY = "accounting:alerts";
const KV_ROSTER = "accounting:roster";
const KV_HOURLY = "accounting:hourly";
// hub: { install: { at, ok, error } } of the last pull of each install; member: when the hub last pulled it.
const KV_PULL = "accounting:pull";
const KV_PULLED_AT = "accounting:pulledAt";
// A member that was pulled this recently does not push (two pull rounds and a little more).
const PULL_FRESH_MS = 2 * PUSH_MS + 5 * 60_000;
const PULL_PARALLEL = 5;
// The install's own clock (GRIFFIN_TZ): its offset from UTC at that moment, in ms.
const tzOffsetMs = (now) => {
  const at = new Date(now);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: DEFAULT_TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at.getTime() / 1000) * 1000;
};
const localMidnightMs = (now = new Date()) => {
  const offset = tzOffsetMs(now);
  const local = now.getTime() + offset;
  return local - ((local % DAY + DAY) % DAY) - offset;
};
const localClock = (now = new Date()) => {
  const d = new Date(now.getTime() + tzOffsetMs(now));
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return { date: `${yyyy}-${mm}-${dd}`, hour: d.getUTCHours(), hhmm: `${hh}:${min}`, hourKey: `${yyyy}-${mm}-${dd}T${hh}` };
};
// On every install: what the hub said of this install's Claude slots (doctor.mjs reads it).
export const KV_COMPANY = "company-accounts";
// An announcement from the maintainer to every install (owner 2026-11-24: «یک سیستم اعلام پیام در گریفین
// بزار که بتونم یک انانسمنتی رو… به صورت یک کادر بالای صفحه داشته باشیم»): set on the hub, pushed to every
// connected member at once and carried again on each usage answer (an install that was off gets it within
// 15 minutes); each install keeps the last one it heard and its web app shows it as a bar on top.
export const KV_ANNOUNCEMENT = "announcement";
const LEVELS = new Set(["info", "warn", "critical"]);
/** An announcement re-cut field by field (it crosses installs), or null. */
export function cleanAnnouncement(a, now = new Date()) {
  if (!a || typeof a !== "object") return null;
  const text = str(a.text, 600).trim();
  const id = str(a.id, 40);
  if (!text || !/^[A-Za-z0-9_-]{4,40}$/.test(id)) return null;
  const until = validIso(a.until);
  if (until && Date.parse(until) <= now.getTime()) return null;
  return { id, text, level: LEVELS.has(a.level) ? a.level : "info", at: validIso(a.at) || now.toISOString(), until };
}

const str = (v, max) => String(v ?? "").slice(0, max);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const empty = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, turns: 0 });
const addParts = (into, p) => {
  for (const k of ["input", "output", "cacheWrite", "cacheRead", "total"]) into[k] += num(p[k]);
  into.turns += num(p.turns ?? 1);
};
// Tokens that load an account: a cache read is cheap for a plan, the rest is not.
export const fresh = (p) => num(p?.total) - num(p?.cacheRead);

// USD at list price of one { last24h, last7d, today } tuple of a model: what the install reported, else priced here from the parts.
const costPair = (model, v) => ({
  last24h: num(v?.cost?.last24h ?? costOf(v?.last24h, model)),
  last7d: num(v?.cost?.last7d ?? costOf(v?.last7d, model)),
  today: num(v?.cost?.today ?? (v?.today ? costOf(v.today, model) : 0)),
});
const sumCost = (list) => list.reduce((a, c) => ({ last24h: a.last24h + c.last24h, last7d: a.last7d + c.last7d, today: a.today + c.today }), { last24h: 0, last7d: 0, today: 0 });
// An install's cost: its reported total, else the sum over its models.
const installCost = (r) =>
  r.usage?.cost
    ? { last24h: num(r.usage.cost.last24h), last7d: num(r.usage.cost.last7d), today: num(r.usage.cost.today) }
    : sumCost(Object.entries(r.usage?.byModel || {}).map(([m, v]) => costPair(m, v)));

// The account behind a key: Anthropic names its organization on every API answer
// (anthropic-organization-id). A subscription token gets no profile (email): 403 on the profile
// endpoint, checked 2026-10-19. This id is the same for every token of one account.
export const ORG = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export async function accountOrg(key, fetchImpl = globalThis.fetch) {
  const k = String(key || "");
  // A folder login ("claude-login-dir:…") is no key to send: its account is named by its own status.
  if (!k || k === "claude-code-login" || k.startsWith("claude-login-dir:")) return null;
  const oauth = k.startsWith("sk-ant-oat");
  const res = await fetchImpl("https://api.anthropic.com/v1/models?limit=1", {
    headers: { ...(oauth ? { authorization: `Bearer ${k}`, "anthropic-beta": "oauth-2025-04-20" } : { "x-api-key": k }), "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(10_000),
  });
  const org = res.headers.get("anthropic-organization-id");
  return ORG.test(String(org || "")) ? org : null;
}

/** A key's fingerprint: enough to tell logins apart, never enough to rebuild the key. */
export function keyFingerprint(key) {
  const k = String(key || "");
  if (!k) return null;
  if (k === "claude-code-login") return "login";
  return crypto.createHash("sha256").update(k).digest("hex").slice(0, 12);
}

const hostOf = (url) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
};

// The provider type of a reported slot: its plan or endpoint name, else its kind (claude, openai…).
export const slotTypeOf = (a) => a.plan || a.endpoint || (a.id === "qoder" ? "qoder" : a.kind) || "claude";

/**
 * Hour and day buckets of usage rows, per account slot: the raw material of the hub's permanent history
 * (usage-history.mjs). hours: one bucket per UTC hour from `hoursFrom`; modelDays: per model, one per UTC day from
 * `daysFrom` (a slot's biggest `ACCOUNT_MODELS` models by price). Rows from `to` on are left out.
 * → { account: { hours: [{h, input…total, turns, usd}], modelDays: { model: [{date, …, usd}] } } }
 */
export function historyBuckets(rows, { hoursFrom = 0, daysFrom = 0, to = Infinity } = {}) {
  const by = new Map();
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (Number.isNaN(at) || at >= to) continue;
    const p = usageParts(row.usage);
    if (!p.total) continue;
    const account = str(row.provider || "unknown", 40);
    const model = str(row.model || "unknown", 60);
    const usd = costOf(p, row.model);
    const iso = new Date(at).toISOString();
    const acc = by.get(account) || { hours: new Map(), models: new Map() };
    by.set(account, acc);
    if (at >= hoursFrom) {
      const h = iso.slice(0, 13);
      const b = acc.hours.get(h) || { h, ...empty(), usd: 0 };
      addParts(b, p);
      b.usd += usd;
      acc.hours.set(h, b);
    }
    if (at >= daysFrom) {
      const m = acc.models.get(model) || { usd: 0, days: new Map() };
      acc.models.set(model, m);
      const date = iso.slice(0, 10);
      const d = m.days.get(date) || { date, ...empty(), usd: 0 };
      addParts(d, p);
      d.usd += usd;
      m.days.set(date, d);
      m.usd += usd;
    }
  }
  return Object.fromEntries(
    [...by.entries()].map(([account, acc]) => [
      account,
      {
        hours: [...acc.hours.values()].sort((x, y) => x.h.localeCompare(y.h)),
        modelDays: Object.fromEntries(
          [...acc.models.entries()]
            .sort((x, y) => y[1].usd - x[1].usd)
            .slice(0, ACCOUNT_MODELS)
            .map(([model, m]) => [model, [...m.days.values()].sort((x, y) => x.date.localeCompare(y.date))]),
        ),
      },
    ]),
  );
}

/**
 * The report of this install. rows: [{ at, provider, model, usage }] (store.usageRows);
 * accounts: [{ id, kind, label, enabled, fingerprint, email, windows, windowsAt, limit }].
 */
// An account that stopped working for a reason that is not a plan window: credit/payment («Credit
// balance is too low», «payment is past due») or a login that expired (engine-state.mjs). Early
// warning for the hub: a usage percentage never shows these (2026-11-07: a past-due account stopped
// several installs and nobody knew).
const cleanBroken = (b) => (b && (b.state === "credit" || b.state === "auth") && validIso(b.since) ? { state: b.state, since: validIso(b.since) } : null);

export function buildReport({ rows = [], accounts = [], install = "", owner = "", assistant = "", product = "", commit = null, now = new Date() }) {
  const t = now.getTime();
  const localStart = localMidnightMs(now);
  const days = new Map();
  for (let i = REPORT_DAYS - 1; i >= 0; i -= 1) {
    const date = new Date(t - i * DAY).toISOString().slice(0, 10);
    days.set(date, { date, ...empty() });
  }
  const last24h = empty();
  const last7d = empty();
  const today = empty();
  const byAccount = {};
  const byModel = {};
  const cost = { last24h: 0, last7d: 0, today: 0 };
  const addCost = (into, usd, age, atMs) => {
    if (age <= 7 * DAY) into.last7d += usd;
    if (age <= DAY) into.last24h += usd;
    if (atMs >= localStart) into.today += usd;
  };
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (Number.isNaN(at) || at > t + 60_000) continue;
    const p = usageParts(row.usage);
    if (!p.total) continue;
    const day = days.get(new Date(at).toISOString().slice(0, 10));
    if (day) addParts(day, p);
    const age = t - at;
    const account = str(row.provider || "unknown", 40);
    const model = str(row.model || "unknown", 60);
    const slot = () => ({ last24h: empty(), last7d: empty(), today: empty(), cost: { last24h: 0, last7d: 0, today: 0 } });
    byAccount[account] ||= { ...slot(), models: {}, days: new Map() };
    byModel[model] ||= slot();
    // What each account spent on each model, and day by day: the page names who used what, from which login.
    byAccount[account].models[model] ||= slot();
    const usd = costOf(p, row.model);
    const dayKey = new Date(at).toISOString().slice(0, 10);
    const accDay = byAccount[account].days.get(dayKey) || { date: dayKey, ...empty(), usd: 0 };
    addParts(accDay, p);
    accDay.usd += usd;
    byAccount[account].days.set(dayKey, accDay);
    const targets = [byAccount[account], byAccount[account].models[model], byModel[model]];
    addCost(cost, usd, age, at);
    for (const x of targets) addCost(x.cost, usd, age, at);
    if (age <= 7 * DAY) {
      addParts(last7d, p);
      for (const x of targets) addParts(x.last7d, p);
    }
    if (age <= DAY) {
      addParts(last24h, p);
      for (const x of targets) addParts(x.last24h, p);
    }
    if (at >= localStart) {
      addParts(today, p);
      for (const x of targets) addParts(x.today, p);
    }
  }
  // Per account: its biggest models only (the report stays small), its days as a list.
  for (const acc of Object.values(byAccount)) {
    acc.models = Object.fromEntries(Object.entries(acc.models).sort((x, y) => y[1].cost.last7d - x[1].cost.last7d || fresh(y[1].last7d) - fresh(x[1].last7d)).slice(0, ACCOUNT_MODELS));
    acc.days = [...acc.days.values()].sort((x, y) => x.date.localeCompare(y.date));
  }
  // The hub keeps these for good (usage-history.mjs): hours of the last 8 days («since the weekly reset»), models by day.
  const buckets = historyBuckets(rows.filter((r) => Date.parse(r.at) <= t + 60_000), { hoursFrom: t - REPORT_HOUR_DAYS * DAY, daysFrom: t - REPORT_DAYS * DAY });
  for (const [account, v] of Object.entries(buckets)) if (byAccount[account]) Object.assign(byAccount[account], v);
  return {
    v: 1,
    at: now.toISOString(),
    install: str(install, 120).toLowerCase(),
    owner: str(owner, 80),
    assistant: str(assistant, 40),
    product: str(product, 20),
    commit: commit ? str(commit, 40) : null,
    accounts: accounts.slice(0, MAX_SLOTS).map((a) => ({
      id: str(a.id, 40),
      kind: str(a.kind, 20),
      plan: a.plan ? str(a.plan, 30) : null,
      endpoint: a.endpoint ? str(a.endpoint, 30) : null,
      label: str(a.label, 60),
      enabled: a.enabled !== false,
      fingerprint: a.fingerprint ? str(a.fingerprint, 16) : null,
      org: ORG.test(String(a.org || "")) ? a.org : null,
      email: a.email ? str(a.email, 120) : null,
      windows: cleanWindows(a.windows),
      windowsAt: validIso(a.windowsAt),
      limit: a.limit && validIso(a.limit.until) ? { at: validIso(a.limit.at), until: validIso(a.limit.until) } : null,
      broken: cleanBroken(a.broken),
      removed: a.removed === true,
      since: validIso(a.since),
      reassignedAt: validIso(a.reassignedAt),
    })),
    usage: { last24h, last7d, today, cost, days: [...days.values()], byAccount, byModel },
  };
}

function validIso(v) {
  if (v == null || v === "") return null;
  const t = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// planWindows rows ([{label, percentage, resetAt}]) or the SDK's {five_hour: {utilization 0-1, resetsAt s}}
// → { five_hour: {percent, resetsAt}, seven_day: {...}, ... }.
// i18n-ignore-start: parses stored window labels
const WINDOW_KEYS = { "۵ ساعته": "five_hour", "هفتگی": "seven_day", "هفتگی Opus": "seven_day_opus", "هفتگی Sonnet": "seven_day_sonnet" };
// i18n-ignore-end
export function cleanWindows(w) {
  const out = {};
  if (Array.isArray(w)) {
    for (const r of w) {
      const key = WINDOW_KEYS[r?.label] || (typeof r?.id === "string" ? r.id : null);
      if (!key || (r.percentage ?? r.percent) == null || !Number.isFinite(Number(r.percentage ?? r.percent))) continue;
      out[key] = { percent: Math.max(0, Math.min(100, Math.round(Number(r.percentage ?? r.percent)))), resetsAt: validIso(r.resetAt ?? r.resetsAt) };
    }
  } else if (w && typeof w === "object") {
    for (const [key, v] of Object.entries(w)) {
      if (!/^[a-z_]{3,30}$/.test(key) || !v || typeof v !== "object") continue;
      const percent = v.percent ?? (v.utilization != null ? Number(v.utilization) * (Number(v.utilization) <= 1 ? 100 : 1) : null);
      if (percent == null || !Number.isFinite(Number(percent))) continue;
      const reset = typeof v.resetsAt === "number" && v.resetsAt < 1e12 ? v.resetsAt * 1000 : v.resetsAt;
      out[key] = { percent: Math.max(0, Math.min(100, Math.round(Number(percent)))), resetsAt: validIso(reset) };
    }
  }
  return Object.keys(out).length ? out : null;
}

/** A report from another install, re-cut field by field — it is someone else's data. */
export function cleanReport(raw, now = new Date()) {
  if (!raw || typeof raw !== "object" || !raw.install) return null;
  const cleanParts = (p) => {
    const o = empty();
    for (const k of Object.keys(o)) o[k] = Math.max(0, num(p?.[k]));
    return o;
  };
  const usd = (v) => Math.max(0, Math.min(1e7, num(v)));
  // `cost` (USD at list price) comes from installs of this version on; older ones report none and the hub prices their parts itself.
  const cleanCost = (c) => (c && typeof c === "object" ? { last24h: usd(c.last24h), last7d: usd(c.last7d), ...(c.today != null ? { today: usd(c.today) } : {}) } : null);
  const pair = (x) => ({ last24h: cleanParts(x?.last24h), last7d: cleanParts(x?.last7d), ...(x?.today ? { today: cleanParts(x.today) } : {}), cost: cleanCost(x?.cost) });
  const map = (m, max) => Object.fromEntries(Object.entries(m && typeof m === "object" ? m : {}).slice(0, max).map(([k, v]) => [str(k, 60), pair(v)]));
  const u = raw.usage || {};
  // Per account: the pair plus its models and its days (newer installs; an older one sends neither).
  const accountMap = (m) =>
    Object.fromEntries(
      Object.entries(m && typeof m === "object" ? m : {}).slice(0, MAX_SLOTS).map(([k, v]) => [
        str(k, 60),
        {
          ...pair(v),
          models: map(v?.models, ACCOUNT_MODELS),
          days: (Array.isArray(v?.days) ? v.days : []).slice(-REPORT_DAYS).map((d) => ({ date: str(d?.date, 10), ...cleanParts(d), usd: usd(d?.usd) })),
          hours: (Array.isArray(v?.hours) ? v.hours : []).slice(-REPORT_HOUR_DAYS * 24).map((b) => ({ h: str(b?.h, 13), ...cleanParts(b), usd: usd(b?.usd) })),
          modelDays: Object.fromEntries(
            Object.entries(v?.modelDays && typeof v.modelDays === "object" ? v.modelDays : {})
              .slice(0, ACCOUNT_MODELS)
              .map(([model, list]) => [str(model, 60), (Array.isArray(list) ? list : []).slice(-REPORT_DAYS).map((d) => ({ date: str(d?.date, 10), ...cleanParts(d), usd: usd(d?.usd) }))]),
          ),
        },
      ]),
    );
  return {
    v: 1,
    at: validIso(raw.at) || now.toISOString(),
    install: str(raw.install, 120).toLowerCase(),
    owner: str(raw.owner, 80),
    assistant: str(raw.assistant, 40),
    product: str(raw.product, 20),
    commit: raw.commit ? str(raw.commit, 40) : null,
    accounts: (Array.isArray(raw.accounts) ? raw.accounts : []).slice(0, MAX_SLOTS).map((a) => ({
      id: str(a?.id, 40),
      kind: str(a?.kind, 20),
      plan: a?.plan ? str(a.plan, 30) : null,
      endpoint: a?.endpoint ? str(a.endpoint, 30) : null,
      label: str(a?.label, 60),
      enabled: a?.enabled !== false,
      fingerprint: /^[0-9a-f]{12}$|^login$/.test(String(a?.fingerprint || "")) ? a.fingerprint : null,
      org: ORG.test(String(a?.org || "")) ? a.org : null,
      email: a?.email ? str(a.email, 120) : null,
      windows: cleanWindows(a?.windows),
      windowsAt: validIso(a?.windowsAt),
      limit: a?.limit && validIso(a.limit.until) ? { at: validIso(a.limit.at), until: validIso(a.limit.until) } : null,
      broken: cleanBroken(a?.broken),
      removed: a?.removed === true,
      since: validIso(a?.since),
      reassignedAt: validIso(a?.reassignedAt),
    })),
    usage: {
      last24h: cleanParts(u.last24h),
      last7d: cleanParts(u.last7d),
      ...(u.today ? { today: cleanParts(u.today) } : {}),
      cost: cleanCost(u.cost),
      days: (Array.isArray(u.days) ? u.days : []).slice(-REPORT_DAYS).map((d) => ({ date: str(d?.date, 10), ...cleanParts(d) })),
      byAccount: accountMap(u.byAccount),
      byModel: map(u.byModel, 40),
    },
  };
}

// An account's models (report: { model: pair }) as rows for the page, biggest first; a model with no price says so.
const modelRows = (m) =>
  Object.entries(m || {})
    .map(([model, v]) => ({ model, label: priceOf(model)?.label || null, priced: Boolean(priceOf(model)), last24h: v.last24h || empty(), last7d: v.last7d || empty(), today: v.today || empty(), cost: costPair(model, v) }))
    .filter((x) => x.last7d.total || x.last24h.total)
    .sort((x, y) => y.cost.last7d - x.cost.last7d || fresh(y.last7d) - fresh(x.last7d));

// The provider type of a slot the report no longer lists, from its id («openai-antigravity3» → antigravity).
const guessType = (id) =>
  /antigravity/.test(id) ? "antigravity" : /zai/.test(id) ? "zai" : /codex/.test(id) ? "codex" : /qoder/.test(id) ? "qoder" : /synthetic/.test(id) ? "synthetic" : /openrouter/.test(id) ? "openrouter" : String(id).startsWith("claude") ? "claude" : "openai";
// «alice Antigravity» and «alice» are one Google login named twice: compare names without the engine word.
const nameKey = (v) => String(v || "").toLowerCase().replace(/antigravity|gemini|google|openai|account|api/g, "").replace(/[^a-z0-9]/g, "");

/** Plan windows with the ones already over (resetsAt in the past) at 0% and `expired: true`. */
export function expireWindows(windows, now = new Date()) {
  if (!windows) return windows;
  const t = now instanceof Date ? now.getTime() : Number(now);
  const out = {};
  for (const [key, w] of Object.entries(windows)) {
    const over = w?.resetsAt && Date.parse(w.resetsAt) <= t;
    out[key] = over ? { percent: 0, resetsAt: null, expired: true, was: w.percent } : w;
  }
  return out;
}

/**
 * The fleet put together: one row per install, one per Claude account (logins grouped by key
 * fingerprint, the owner's name for it, or the same weekly reset), and totals.
 * labels: { fingerprint: name } the owner gave on the hub.
 */
export function aggregateFleet(reports, { labels = {}, pulls = {}, now = new Date() } = {}) {
  const t = now.getTime();
  const localStart = localMidnightMs(now);
  const utcToday = now.toISOString().slice(0, 10);
  const reportTodayUsage = (r) => {
    if (Date.parse(r.at) < localStart) return empty();
    if (r.usage?.today) return r.usage.today;
    const dayRow = (r.usage?.days || []).find((d) => d.date === utcToday);
    return dayRow ? { input: num(dayRow.input), output: num(dayRow.output), cacheWrite: num(dayRow.cacheWrite), cacheRead: num(dayRow.cacheRead), total: num(dayRow.total), turns: num(dayRow.turns) } : empty();
  };
  const reportTodayCost = (r) => {
    if (Date.parse(r.at) < localStart) return 0;
    if (r.usage?.cost?.today != null) return num(r.usage.cost.today);
    const modelSum = Object.entries(r.usage?.byModel || {}).reduce((s, [m, v]) => s + num(v?.cost?.today ?? (v?.today ? costOf(v.today, m) : 0)), 0);
    if (modelSum > 0) return modelSum;
    const tUse = reportTodayUsage(r);
    const day24 = num(r.usage?.last24h?.total);
    return day24 > 0 && tUse.total > 0 ? installCost(r).last24h * Math.min(1, tUse.total / day24) : 0;
  };
  // A report older than a day says nothing about now (an install off, or one that moved to a new
  // name and reports there): listed, but not counted into totals — its history would be counted twice
  // once the same install reports under its new name. Its accounts are still put on their seats, so
  // «who is on this account» is complete; only their numbers are kept apart (`stale` on the account).
  const current = reports.filter((r) => t - Date.parse(r.at) <= DAY);
  const isCurrent = new Set(current);
  // Logins seen anywhere (Claude and other active providers), each a node to group within its own provider type.
  const accountType = slotTypeOf;
  const logins = [];
  const hasUse = (v) => num(v?.last7d?.total) > 0 || num(v?.last24h?.total) > 0;
  for (const r of reports) {
    const live = isCurrent.has(r);
    const rTodayMs = live && Date.parse(r.at) >= localStart;
    const listed = new Set();
    const slots = [...(r.accounts || [])];
    // Usage under a slot the report no longer lists (deleted, or never reported): its own row, never lost.
    for (const id of Object.keys(r.usage?.byAccount || {})) {
      if (!slots.some((a) => a.id === id) && hasUse(r.usage.byAccount[id])) slots.push({ id, kind: id.split("-")[0], orphan: true });
    }
    for (const a of slots) {
      const rawUse = r.usage?.byAccount?.[a.id] || { last24h: empty(), last7d: empty(), today: empty() };
      const used = hasUse(rawUse);
      const orphan = a.orphan === true || !a.fingerprint;
      // A slot with no key, or switched off, only shows when it has spent something.
      if ((orphan || a.enabled === false) && !used) continue;
      if (listed.has(a.id)) continue;
      listed.add(a.id);
      const type = orphan && !a.plan && !a.endpoint ? guessType(a.id) : accountType(a);
      const use = { ...rawUse, today: rTodayMs ? rawUse.today || empty() : empty() };
      // An install of an older version reports no cost per account: split its cost by the account's share of its tokens.
      if (!use.cost) {
        const total = installCost(r);
        const share = (k) => (num(r.usage?.[k]?.total) ? num(use[k]?.total) / num(r.usage[k].total) : 0);
        use.cost = {
          last24h: total.last24h * share("last24h"),
          last7d: total.last7d * share("last7d"),
          today: rTodayMs ? reportTodayCost(r) * share("last24h") : 0,
        };
      } else {
        use.cost = { ...use.cost, today: rTodayMs ? num(use.cost.today) : 0 };
      }
      logins.push({
        install: r.install,
        owner: r.owner,
        accountId: a.id,
        kind: a.kind,
        plan: a.plan || null,
        endpoint: a.endpoint || null,
        type,
        label: a.label || "",
        fingerprint: a.fingerprint || null,
        org: a.org || null,
        email: a.email ? a.email.toLowerCase() : null,
        windows: live ? a.windows : null,
        windowsAt: live ? a.windowsAt : null,
        limit: live ? a.limit : null,
        broken: live ? a.broken || null : null,
        off: a.enabled === false,
        removed: a.removed === true || a.orphan === true,
        orphan,
        stale: !live,
        reassignedAt: a.reassignedAt || null,
        models: rawUse.models || null,
        days: rawUse.days || null,
        use,
        reportAt: r.at,
      });
    }
  }
  // Union-find. Keep distinct provider types and distinct seat emails in a Team org separated.
  const label = (l) => (l.org && labels[l.org]) || labels[l.fingerprint] || (l.type !== "claude" ? l.label : null) || null;
  const parent = logins.map((_, i) => i);
  const ident = logins.map((l) => ({ types: new Set([l.type]), orgs: new Set(l.org ? [l.org] : []), emails: new Set(l.email ? [l.email] : []), guessed: false }));
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const meets = (a, b) => [...a].some((x) => b.has(x));
  const canJoin = (a, b) => {
    if (!meets(a.types, b.types)) return false;
    if (a.emails.size && b.emails.size && !meets(a.emails, b.emails)) return false;
    if (a.orgs.size && b.orgs.size) return meets(a.orgs, b.orgs);
    if (a.emails.size && b.emails.size) return meets(a.emails, b.emails);
    return true;
  };
  const join = (i, j, guessed = false) => {
    const a = find(i);
    const b = find(j);
    if (a === b || !canJoin(ident[a], ident[b])) return;
    parent[a] = b;
    for (const tp of ident[a].types) ident[b].types.add(tp);
    for (const o of ident[a].orgs) ident[b].orgs.add(o);
    for (const e of ident[a].emails) ident[b].emails.add(e);
    ident[b].guessed ||= ident[a].guessed || guessed;
  };
  const pairs = (same, guessed = false) => {
    for (let i = 0; i < logins.length; i += 1) {
      if (logins[i].orphan) continue; // a slot with no key says nothing of whose it is: never merged on a guess
      for (let j = i + 1; j < logins.length; j += 1) if (!logins[j].orphan && same(logins[i], logins[j])) join(i, j, guessed);
    }
  };
  pairs((a, b) => a.type === b.type && ((a.email && a.email === b.email) || (a.org && a.org === b.org && (!a.email || !b.email || a.email === b.email)) || (label(a) && label(a) === label(b))));
  const fpAccounts = new Map();
  logins.forEach((l, i) => {
    const r = find(i);
    if (l.orphan || (!ident[r].orgs.size && !ident[r].emails.size)) return;
    if (!fpAccounts.has(l.fingerprint)) fpAccounts.set(l.fingerprint, new Set());
    fpAccounts.get(l.fingerprint).add(r);
  });
  pairs((a, b) => a.type === b.type && a.fingerprint === b.fingerprint && a.fingerprint !== "login" && (fpAccounts.get(a.fingerprint)?.size || 0) <= 1);
  // The same engine login named two ways («alice» on one install, «alice Antigravity» with its email on
  // another): same type, and one's name is the other's name or the part of its email before the @. A guess, shown as such.
  const localOf = (l) => nameKey(l.email?.split("@")[0]);
  pairs((a, b) => {
    if (a.type === b.type && a.type === "claude") return false;
    const na = nameKey(label(a) || a.label);
    const nb = nameKey(label(b) || b.label);
    const la = localOf(a);
    const lb = localOf(b);
    return Boolean((na.length >= 4 && (na === nb || na === lb)) || (nb.length >= 4 && nb === la));
  }, true);
  const weeklyReset = (l) => {
    const r = l.windows?.seven_day?.resetsAt ? Date.parse(l.windows.seven_day.resetsAt) : NaN;
    return Number.isFinite(r) && r > t ? r : null;
  };
  pairs((a, b) => {
    if (a.type !== b.type) return false;
    const ra = weeklyReset(a);
    const rb = weeklyReset(b);
    return Boolean(ra && rb && Math.abs(ra - rb) <= SAME_RESET_MS);
  }, true);
  const groups = new Map();
  logins.forEach((l, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(l);
  });
  const accounts = [...groups.entries()].map(([root, members]) => {
    const fingerprints = [...new Set(members.map((m) => m.fingerprint))].sort();
    const org = members.map((m) => m.org).find(Boolean) || null;
    const email = members.map((m) => m.email).find(Boolean) || null;
    const name = members.map(label).find(Boolean) || email;
    // The newest windows any member saw stand for the account.
    const seen = members.filter((m) => m.windows && m.windowsAt).sort((x, y) => Date.parse(y.windowsAt) - Date.parse(x.windowsAt))[0] || null;
    const last24h = empty();
    const last7d = empty();
    const today = empty();
    const cost = { last24h: 0, last7d: 0, today: 0 };
    // An install whose report is a day old or more: its numbers are old, so they sit beside the account's (`stale`), not in them.
    const staleSum = { install: new Map(), last7d: empty(), cost7d: 0 };
    for (const m of members) {
      if (m.stale) {
        addParts(staleSum.last7d, m.use.last7d);
        staleSum.cost7d += num(m.use.cost?.last7d);
        const o = staleSum.install.get(m.install) || { install: m.install, owner: m.owner, reportAt: m.reportAt, tokens: 0, usd: 0 };
        o.tokens += fresh(m.use.last7d);
        o.usd += num(m.use.cost?.last7d);
        staleSum.install.set(m.install, o);
        continue;
      }
      addParts(last24h, m.use.last24h);
      addParts(last7d, m.use.last7d);
      addParts(today, m.use.today || empty());
      cost.last24h += num(m.use.cost?.last24h);
      cost.last7d += num(m.use.cost?.last7d);
      cost.today += num(m.use.cost?.today);
    }
    const orphan = members.every((m) => m.orphan);
    const staleOnly = members.every((m) => m.stale);
    const limited = members.filter((m) => m.limit && Date.parse(m.limit.until) > t).map((m) => ({ install: m.install, until: m.limit.until }));
    const broken = members.filter((m) => m.broken).map((m) => ({ install: m.install, state: m.broken.state, since: m.broken.since }));
    const type = members[0]?.type || "claude";
    const kind = members[0]?.kind || "claude";
    const plan = members.map((m) => m.plan).find(Boolean) || null;
    const endpoint = members.map((m) => m.endpoint).find(Boolean) || null;
    const key = orphan ? `orphan:${members[0].install}:${members[0].accountId}` : type === "claude" && org && email ? `${org}:${email}` : org || email || `${type}:${fingerprints.find(Boolean) || members[0].install + ":" + members[0].accountId}`;
    const brokenAll = broken.length > 0 && broken.length === members.length;
    const hasIdentity = Boolean(org || email || members.map(label).find(Boolean));
    const isLegacy = Boolean(!orphan && (brokenAll || (!hasIdentity && !fresh(last24h) && !staleOnly)));
    return {
      key,
      type,
      kind,
      plan,
      endpoint,
      name,
      org,
      email,
      fingerprints,
      // Joined by a guess (same weekly reset), not by the account id, the email or a name.
      inferred: ident[root].guessed,
      brokenAll,
      hasIdentity,
      isLegacy,
      // Usage under a slot that is gone or has no key: shown on its own, never merged into someone's account.
      orphan,
      // Every install on it sent its last report more than a day ago: the numbers below are the last ones known.
      staleOnly,
      stale: [...staleSum.install.values()].sort((x, y) => y.tokens - x.tokens),
      staleUsage: { last7d: staleSum.last7d, cost7d: staleSum.cost7d },
      // A window whose reset time has passed is over: its old percent is not the account's now (a 5-hour window that read 100%
      // went on reading 100% after it reset — owner 2026-12-06). Marked `expired`, percent 0, until a newer reading comes.
      windows: expireWindows(seen?.windows || null, now),
      windowsAt: seen?.windowsAt || null,
      limited,
      broken,
      last24h,
      last7d,
      today,
      cost,
      installs: members
        .map((m) => ({
          install: m.install,
          owner: m.owner,
          accountId: m.accountId,
          fingerprint: m.fingerprint,
          last24h: m.use.last24h,
          last7d: m.use.last7d,
          today: m.use.today || empty(),
          cost: m.use.cost,
          stale: m.stale,
          off: m.off,
          removed: m.removed,
          reportAt: m.reportAt,
          reassignedAt: m.reassignedAt,
          models: modelRows(m.models),
          days: m.days || [],
        }))
        .sort((x, y) => Number(x.stale) - Number(y.stale) || fresh(y.last7d) - fresh(x.last7d)),
    };
  });
  accounts.sort((x, y) => fresh(y.last7d) - fresh(x.last7d));
  accounts.forEach((a, i) => {
    a.title = a.name || (a.orphan ? `${a.installs[0].owner || a.installs[0].install} · ${a.installs[0].accountId}` : tr("اکانت {n} ({id})", { n: i + 1, id: a.key.slice(0, 8) }));
  });

  const totals = { last24h: empty(), last7d: empty(), today: empty(), cost: { last24h: 0, last7d: 0, today: 0 } };
  // Per model across the fleet (the same model reported under one name by every install).
  const fleetModels = new Map();
  for (const r of current) {
    addParts(totals.last24h, r.usage.last24h);
    addParts(totals.last7d, r.usage.last7d);
    addParts(totals.today, reportTodayUsage(r));
    const c = installCost(r);
    totals.cost.last24h += c.last24h;
    totals.cost.last7d += c.last7d;
    totals.cost.today += reportTodayCost(r);
    for (const [model, v] of Object.entries(r.usage.byModel || {})) {
      if (!fleetModels.has(model)) fleetModels.set(model, { model, last24h: empty(), last7d: empty(), cost: { last24h: 0, last7d: 0 } });
      const f = fleetModels.get(model);
      addParts(f.last24h, v.last24h);
      addParts(f.last7d, v.last7d);
      const mc = costPair(model, v);
      f.cost.last24h += mc.last24h;
      f.cost.last7d += mc.last7d;
    }
  }
  const models = [...fleetModels.values()]
    .map((f) => {
      const price = priceOf(f.model);
      return { ...f, label: price?.label || null, weight: price ? price.weight : null, priced: Boolean(price) };
    })
    .filter((f) => f.last7d.total || f.last24h.total)
    .sort((x, y) => y.cost.last7d - x.cost.last7d || fresh(y.last7d) - fresh(x.last7d));
  const accountByKey = new Map();
  for (const a of accounts) for (const m of a.installs) accountByKey.set(`${m.install}|${m.accountId}`, a);
  const installs = reports
    .map((r) => {
      const age = t - Date.parse(r.at);
      const counted = age <= DAY;
      const baseCost = installCost(r);
      return {
        install: r.install,
        owner: r.owner,
        assistant: r.assistant,
        product: r.product,
        commit: r.commit,
        reportAt: r.at,
        receivedAt: r.receivedAt || null,
        // How the hub last tried to read this install: { at, ok, error, old } (null: never pulled).
        pull: pulls[r.install] || null,
        stale: age > STALE_MS,
        last24h: r.usage.last24h,
        last7d: r.usage.last7d,
        today: reportTodayUsage(r),
        cost: { ...baseCost, today: reportTodayCost(r) },
        days: r.usage.days,
        share24h: counted && fresh(totals.last24h) ? fresh(r.usage.last24h) / fresh(totals.last24h) : 0,
        share7d: counted && fresh(totals.last7d) ? fresh(r.usage.last7d) / fresh(totals.last7d) : 0,
        // Who used what, from which login: one row per account this install spent on, with its models and days.
        accounts: Object.entries(r.usage.byAccount || {})
          .map(([id, v]) => {
            const slot = (r.accounts || []).find((a) => a.id === id);
            const home = accountByKey.get(`${r.install}|${id}`);
            return {
              id,
              account: home?.title || null,
              accountKey: home?.key || null,
              type: home?.type || guessType(id),
              email: home?.email || (slot?.email ? lower(slot.email) : null),
              orphan: Boolean(home?.orphan),
              off: slot ? slot.enabled === false : true,
              removed: slot ? slot.removed === true : true,
              reassignedAt: slot?.reassignedAt || null,
              kind: slot?.kind || id.split("-")[0],
              last24h: v.last24h,
              last7d: v.last7d,
              today: v.today || empty(),
              cost: v.cost ? { ...v.cost, today: num(v.cost.today) } : { last24h: 0, last7d: 0, today: 0 },
              models: modelRows(v.models),
              days: v.days || [],
            };
          })
          .filter((a) => a.last7d.total || a.last24h.total)
          .sort((x, y) => fresh(y.last7d) - fresh(x.last7d)),
        models: Object.entries(r.usage.byModel || {})
          .map(([model, v]) => ({ model, label: priceOf(model)?.label || null, last24h: v.last24h, last7d: v.last7d, cost: costPair(model, v) }))
          .filter((m) => m.last7d.total)
          .sort((x, y) => y.cost.last7d - x.cost.last7d || fresh(y.last7d) - fresh(x.last7d))
          .slice(0, 12),
      };
    })
    .sort((x, y) => fresh(y.last7d) - fresh(x.last7d));
  // The plans are flat-rate: what one account costs a week (Max 200$/month ≈ 50$/week), so the list-price
  // total can be read against what is actually paid.
  const perAccountUsd = Number(genv("ACCOUNTING_PLAN_WEEK_USD", "")) || 50;
  // Only accounts the owner named or that report an email are the paid plans; the unnamed ones are stray logins
  // (one install each), not extra subscriptions. ACCOUNTING_PLAN_ACCOUNTS sets the count outright.
  const paid = Number(genv("ACCOUNTING_PLAN_ACCOUNTS", "")) || accounts.filter((a) => !a.orphan && (!a.type || a.type === "claude") && !a.endpoint && (a.name || a.email)).length;
  const plan = { accounts: paid, perAccountUsd, weeklyUsd: paid * perAccountUsd };
  return { at: now.toISOString(), totals, models, plan, accounts, installs };
}

// ---- The company's Claude accounts and who has them (owner 2026-11-23: «همه گریفین ها همه اکانت های
// کلاد که شرکت ارائه میده رو داشته باشن… یه سری از بچه ها دارن فقط از یک اکانت استفاده میکنن»).
//
// The roster: an account (Anthropic organization) that reports an email and is signed in on at least
// ROSTER_MIN_INSTALLS installs is one the company handed out; a personal or stray login sits on one or two.
// The owner can pin an account in or drop one out on the hub (kv accounting:roster {add, drop}).
// Coverage: per install, each roster account is ok / broken (login expired, payment) / off / missing,
// and every other Claude slot is named for what it is — another account, a login with no account id,
// an empty slot — instead of «اکانت 16 (56b685c9)».
export const ROSTER_MIN_INSTALLS = 3;
const lower = (v) => (v ? String(v).toLowerCase() : null);

export function companyRoster(reports, { overrides = {}, labels = {}, now = new Date() } = {}) {
  const t = now.getTime();
  const seen = new Map(); // org -> { emails, installs }
  for (const r of reports) {
    if (t - Date.parse(r.at) > DAY) continue;
    for (const a of r.accounts || []) {
      if (a.kind !== "claude" || !a.org) continue;
      if (!seen.has(a.org)) seen.set(a.org, { emails: new Map(), installs: new Set() });
      const s = seen.get(a.org);
      s.installs.add(r.install);
      if (a.email) s.emails.set(lower(a.email), (s.emails.get(lower(a.email)) || 0) + 1);
    }
  }
  const add = new Set((Array.isArray(overrides.add) ? overrides.add : []).filter((o) => ORG.test(String(o))));
  const drop = new Set((Array.isArray(overrides.drop) ? overrides.drop : []).filter((o) => ORG.test(String(o))));
  const out = [];
  for (const org of new Set([...seen.keys(), ...add])) {
    const s = seen.get(org) || { emails: new Map(), installs: new Set() };
    const email = [...s.emails.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] || null;
    const pinned = add.has(org);
    if (drop.has(org) || (!pinned && !(email && s.installs.size >= ROSTER_MIN_INSTALLS))) continue;
    out.push({ org, email, name: labels[org] || email || org.slice(0, 8), installs: s.installs.size, pinned });
  }
  return out.sort((x, y) => String(x.name).localeCompare(String(y.name)));
}

// Accounts the roster rule left out but that more than one install uses: candidates for the owner to pin.
export function rosterCandidates(reports, roster, { now = new Date() } = {}) {
  const t = now.getTime();
  const inRoster = new Set(roster.map((r) => r.org));
  const seen = new Map();
  for (const r of reports) {
    if (t - Date.parse(r.at) > DAY) continue;
    for (const a of r.accounts || []) {
      if (a.kind !== "claude" || !a.org || inRoster.has(a.org)) continue;
      const s = seen.get(a.org) || { org: a.org, email: null, installs: new Set() };
      s.installs.add(r.owner || r.install);
      s.email ||= lower(a.email);
      seen.set(a.org, s);
    }
  }
  return [...seen.values()].map((s) => ({ org: s.org, email: s.email, installs: [...s.installs] })).sort((x, y) => y.installs.length - x.installs.length);
}

/**
 * One install's Claude slots against the roster.
 * → { install, owner, at, have, total, accounts: [{org, email, name, state, ids, slots, last7d}], extras: [{id, why, email, org, enabled, broken, last7d}] }
 *   state: ok | broken (auth|credit in `broken`) | missing.  why: other | noid | empty | off.
 */
export function installCoverage(report, roster) {
  const claude = (report.accounts || []).filter((a) => a.kind === "claude");
  const use = (id) => fresh(report.usage?.byAccount?.[id]?.last7d);
  const used = new Set();
  const accounts = roster.map((r) => {
    const slots = claude.filter((a) => (a.org && a.org === r.org) || (r.email && lower(a.email) === r.email));
    for (const s of slots) used.add(s.id);
    const live = slots.filter((s) => s.enabled !== false);
    const working = live.filter((s) => !s.broken);
    const state = working.length ? "ok" : live.length ? "broken" : "missing";
    return {
      org: r.org,
      email: r.email,
      name: r.name,
      state,
      broken: state === "broken" ? live[0].broken.state : null,
      ids: slots.map((s) => s.id),
      slots: live.length,
      last7d: slots.reduce((sum, s) => sum + use(s.id), 0),
    };
  });
  const extras = claude
    .filter((a) => !used.has(a.id))
    .map((a) => ({
      id: a.id,
      // A slot with no key at all, one switched off, another account, or a login that never said whose it is.
      why: !a.fingerprint ? "empty" : a.org || a.email ? "other" : a.enabled === false ? "off" : "noid",
      email: a.email ? lower(a.email) : null,
      org: a.org || null,
      enabled: a.enabled !== false,
      broken: a.broken?.state || null,
      last7d: use(a.id),
    }));
  return {
    install: report.install,
    owner: report.owner,
    at: report.at,
    have: accounts.filter((a) => a.state === "ok").length,
    total: roster.length,
    accounts,
    extras,
  };
}

export function fleetCoverage(reports, roster, { now = new Date() } = {}) {
  const t = now.getTime();
  return reports
    .filter((r) => t - Date.parse(r.at) <= DAY)
    .map((r) => installCoverage(r, roster))
    .sort((x, y) => x.have - y.have || String(x.owner || x.install).localeCompare(String(y.owner || y.install)));
}

/**
 * The owner hears it once a day, as one message: which installs lack which company accounts, and the
 * accounts whose login is broken everywhere (that is the account, not the installs).
 */
export function coverageAlerts(coverage, roster, { now = new Date() } = {}) {
  if (!roster.length || !coverage.length) return [];
  const out = [];
  const day = dayOf.format(now);
  const short = (a) => a.email?.split("@")[0] || a.name;
  // Broken on every install that has it: the account itself (password changed, plan ended).
  const deadEverywhere = roster.filter((r) => {
    const rows = coverage.map((c) => c.accounts.find((a) => a.org === r.org)).filter((a) => a && a.state !== "missing");
    return rows.length >= 2 && rows.every((a) => a.state === "broken");
  });
  if (deadEverywhere.length) {
    out.push({
      key: `roster-dead:${deadEverywhere.map((r) => r.org).sort().join(",")}:${day}`,
      level: "critical",
      cooldownMs: DAY,
      text: tr("ورود {accounts} روی همهٔ نصب‌ها از کار افتاده؛ مشکل از خود اکانت است (رمز عوض شده، خارج شده یا پلنش تمام شده)، نه از نصب‌ها.", { accounts: deadEverywhere.map((r) => tr("اکانت {name}", { name: r.name })).join(tr(" و ", { ctx: "list" })) }),
    });
  }
  const dead = new Set(deadEverywhere.map((r) => r.org));
  const gaps = coverage
    .map((c) => ({ c, lack: c.accounts.filter((a) => a.state !== "ok" && !dead.has(a.org)) }))
    .filter((g) => g.lack.length);
  if (gaps.length) {
    const lines = gaps.map(({ c, lack }) => tr("{install}: {have} از {total} ({missing})", { install: c.owner || c.install, have: c.have, total: c.total, missing: lack.map((a) => (a.state === "broken" ? tr("{name} خراب", { name: short(a) }) : short(a))).join(tr("، ", { ctx: "list" })) }));
    out.push({
      key: `coverage:${day}`,
      level: "warning",
      cooldownMs: DAY,
      text: tr("{count} نصب همهٔ {total} اکانت شرکت را ندارند، پس بارشان روی چند اکانت می‌ماند:\n{lines}\nخود هر نصب در «چک و تعمیر» همین را به صاحبش نشان می‌دهد.", { count: gaps.length, total: roster.length, lines: lines.join("\n") }),
    });
  }
  return out;
}

const fmt = (n) => {
  const v = num(n);
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
};
export const tokens = fmt;
const pctOf = (x) => tr("{n}٪", { ctx: "pct", n: Math.round(x * 100) });
const whoOf = (i) => (i.owner ? `${i.owner} (${i.install})` : i.install);

// A moment as the owner reads it: the install time zone, «امروز/فردا ساعت ۰۴:۳۰» or the weekday — never UTC.
const TEHRAN = DEFAULT_TZ;
const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: TEHRAN });
// Per language: Persian digits and names in Persian, English in English.
const FORMATS = {};
const formatsOf = (lang = currentLang()) =>
  (FORMATS[lang] ||= ((loc) => ({
    clockOf: new Intl.DateTimeFormat(loc, { timeZone: TEHRAN, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    weekdayOf: new Intl.DateTimeFormat(loc, { timeZone: TEHRAN, weekday: "long" }),
    dateOf: new Intl.DateTimeFormat(loc, { timeZone: TEHRAN, weekday: "long", day: "numeric", month: "long" }),
  }))(lang === "en" ? "en-US" : "fa-IR"));
export function whenFa(iso, now = new Date()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const days = Math.round((Date.parse(dayOf.format(t)) - Date.parse(dayOf.format(now))) / DAY);
  const { clockOf, weekdayOf, dateOf } = formatsOf();
  const day = days === 0 ? tr("امروز", { ctx: "when" }) : days === 1 ? tr("فردا", { ctx: "when" }) : days === -1 ? tr("دیروز", { ctx: "when" }) : Math.abs(days) < 7 ? weekdayOf.format(t) : dateOf.format(t);
  return tr("{day} ساعت {time}", { day, time: clockOf.format(t) });
}

// The installs on one account, their logins of it summed: who used it, not which slot.
function byInstall(members, pick = (m) => fresh(m.last7d)) {
  const out = new Map();
  for (const m of members) {
    const o = out.get(m.install) || { install: m.install, owner: m.owner, tokens: 0 };
    o.tokens += pick(m);
    out.set(m.install, o);
  }
  return [...out.values()].sort((x, y) => y.tokens - x.tokens);
}
// «اکانت x@y» for a named account; an unnamed one's title already says «اکانت N (…)».
const accountOf = (a) => (a.name ? tr("اکانت {name}", { name: a.name }) : a.title);
const names = (list, max = 5) => {
  const shown = list.slice(0, max).map((i) => i.owner || i.install);
  return list.length > max ? tr("{names} و {more} نصب دیگر", { names: shown.join(tr("، ", { ctx: "list" })), more: list.length - max }) : shown.join(tr("، ", { ctx: "list" }));
};

/**
 * What the owner should hear about now: plan windows running out, an account that is full, an
 * install spending far more than its usual, one install eating a shared account, an install gone quiet.
 * Every alert has a stable key (one message per key per cooldown); one account is one message, not one
 * per install on it (2026-10-27: one full account came as eight messages, in UTC).
 */
export function fleetAlerts(fleet, { weeklyWarn = 80, weeklyCrit = 95, sessionWarn = 90, spikeFactor = 3, spikeFloor = 3e6, shareWarn = 0.5, shareFloor = 1e7, now = new Date() } = {}) {
  const t = now.getTime();
  const out = [];
  const near = (a, b) => Boolean(a && b) && Math.abs(Date.parse(a) - Date.parse(b)) <= 10 * 60_000;
  for (const a of fleet.accounts) {
    if ((a.type && a.type !== "claude") || a.endpoint || a.orphan || a.staleOnly) continue;
    const live = a.windowsAt && t - Date.parse(a.windowsAt) < 6 * 3600_000;
    const ahead = (w) => (w?.resetsAt && Date.parse(w.resetsAt) > t ? w : null);
    const week = live ? ahead(a.windows?.seven_day) : null;
    const session = live ? ahead(a.windows?.five_hour) : null;
    // Full: one message per account and reopening time, naming who sits on it.
    const untils = [...new Set(a.limited.map((l) => l.until))];
    const all = byInstall(a.installs.filter((m) => !m.stale));
    for (const until of untils) {
      const hit = new Set(a.limited.filter((l) => l.until === until).map((l) => l.install));
      const which = near(until, ahead(a.windows?.seven_day)?.resetsAt) ? "weekly" : near(until, ahead(a.windows?.five_hour)?.resetsAt) ? "session" : "any";
      const vars = { account: accountOf(a), until: whenFa(until, now), users: all.length, names: names(all), hit: hit.size >= all.length ? tr("همه", { ctx: "installs" }) : tr("{n} تا", { n: hit.size }) };
      out.push({
        key: `limit:${a.key}:${until}`,
        level: "critical",
        account: a.title,
        text:
          which === "weekly"
            ? tr("سقف هفتگی {account} پر شده و تا {until} جواب نمی‌دهد. {users} نصب از این اکانت استفاده می‌کنند ({names})؛ {hit} به آن خورده‌اند و تا آن موقع با اکانت دیگرِ خودشان کار می‌کنند، یا اگر ندارند منتظر می‌مانند.", vars)
            : which === "session"
              ? tr("سقف ۵ ساعتهٔ {account} پر شده و تا {until} جواب نمی‌دهد. {users} نصب از این اکانت استفاده می‌کنند ({names})؛ {hit} به آن خورده‌اند و تا آن موقع با اکانت دیگرِ خودشان کار می‌کنند، یا اگر ندارند منتظر می‌مانند.", vars)
              : tr("سقف {account} پر شده و تا {until} جواب نمی‌دهد. {users} نصب از این اکانت استفاده می‌کنند ({names})؛ {hit} به آن خورده‌اند و تا آن موقع با اکانت دیگرِ خودشان کار می‌کنند، یا اگر ندارند منتظر می‌مانند.", vars),
      });
    }
    // Stopped for credit/payment or an expired login: one message per account and kind, naming the installs.
    for (const state of ["credit", "auth"]) {
      const hit = (a.broken || []).filter((b) => b.state === state && t - Date.parse(b.since) < 2 * DAY);
      if (!hit.length) continue;
      const since = hit.map((b) => b.since).sort()[0];
      out.push({
        key: `broken:${a.key}:${state}:${since.slice(0, 13)}`,
        level: "critical",
        account: a.title,
        text: tr(
          state === "credit"
            ? "{account} اعتبار یا پرداختش تمام شده («payment is past due» یا «credit balance»)؛ روی {count} نصب خراب است ({names}). باید پرداخت یا دوباره ورود شود؛ تا آن موقع چت‌ها با اکانت دیگر می‌روند."
            : "{account} نشست ورودش منقضی شده و تمدید نمی‌شود؛ روی {count} نصب خراب است ({names}). باید پرداخت یا دوباره ورود شود؛ تا آن موقع چت‌ها با اکانت دیگر می‌روند.",
          { account: accountOf(a), count: hit.length, names: names(byInstall(a.installs.filter((m) => !m.stale)).filter((i) => hit.some((b) => b.install === i.install))) },
        ),
      });
    }
    if (week && week.percent >= weeklyWarn && !untils.some((u) => near(u, week.resetsAt))) {
      const level = week.percent >= weeklyCrit ? "critical" : "warning";
      const top = all.slice(0, 3).map((i) => `${i.owner || i.install} ${fmt(i.tokens)}`).join(tr("، ", { ctx: "list" }));
      out.push({ key: `weekly:${a.key}:${level}:${week.resetsAt}`, level, account: a.title, text: tr("{percent}٪ سقف هفتگی {account} مصرف شده؛ {reset} صفر می‌شود. بیشترین مصرف این ۷ روز: {top}", { percent: week.percent, account: accountOf(a), reset: whenFa(week.resetsAt, now), top }) });
    }
    // Early: at this pace the week fills before it resets (a 7-day window; needs a day of data and 30%
    // used, or an early burst reads as a forecast). Said once per window, below the 80% line.
    if (week && week.percent >= 30 && week.percent < weeklyWarn && !untils.some((u) => near(u, week.resetsAt))) {
      const start = Date.parse(week.resetsAt) - 7 * DAY;
      const done = (t - start) / (7 * DAY);
      if (done >= 1 / 7 && done < 1) {
        const rate = week.percent / done; // projected % at reset
        if (rate >= 100) {
          const fullAt = new Date(start + (100 / week.percent) * (t - start)).toISOString();
          out.push({ key: `forecast:${a.key}:${week.resetsAt}`, level: "warning", account: a.title, text: tr("با روند فعلی، سقف هفتگی {account} حدود {full} پر می‌شود، پیش از ریست ({reset}). الان {percent}٪ مصرف شده.", { account: accountOf(a), full: whenFa(fullAt, now), reset: whenFa(week.resetsAt, now), percent: week.percent }) });
        }
      }
    }
    if (session && session.percent >= sessionWarn && !untils.some((u) => near(u, session.resetsAt))) {
      out.push({ key: `session:${a.key}:${session.resetsAt}`, level: "warning", account: a.title, text: tr("{percent}٪ سقف ۵ ساعتهٔ {account} مصرف شده؛ {reset} باز می‌شود.", { percent: session.percent, account: accountOf(a), reset: whenFa(session.resetsAt, now) }) });
    }
    const shared24 = fresh(a.last24h);
    const users = byInstall(a.installs.filter((m) => !m.stale), (m) => fresh(m.last24h));
    if (users.length >= 2 && shared24 >= shareFloor) {
      for (const m of users) {
        const share = m.tokens / shared24;
        if (share >= shareWarn) out.push({ key: `share:${a.key}:${m.install}:${now.toISOString().slice(0, 10)}`, level: "warning", account: a.title, install: m.install, text: tr("{install} در ۲۴ ساعت گذشته {share} از مصرف {account} را داشته ({tokens} از {total}؛ {users} نصب روی این اکانت هستند).", { install: m.owner || m.install, share: pctOf(share), account: accountOf(a), tokens: fmt(m.tokens), total: fmt(shared24), users: users.length }) });
      }
    }
  }
  for (const i of fleet.installs) {
    if (i.stale) {
      if (t - Date.parse(i.reportAt) < 7 * DAY) out.push({ key: `stale:${i.install}:${i.reportAt}`, level: "info", install: i.install, text: tr("از {install} از {since} گزارش مصرفی نرسیده (نصب خاموش است، اسمش عوض شده یا به شبکه وصل نیست).", { install: whoOf(i), since: whenFa(i.reportAt, now) }) });
      // Its numbers are old: no spike from them.
      continue;
    }
    const today = fresh(i.last24h);
    // The usual day: the six days before the last 24 hours.
    const before = (i.days || []).slice(-8, -1);
    const usual = before.length ? before.reduce((s, d) => s + fresh(d), 0) / before.length : 0;
    if (today >= spikeFloor && today >= spikeFactor * Math.max(usual, 1)) {
      out.push({ key: `spike:${i.install}:${now.toISOString().slice(0, 10)}`, level: "warning", install: i.install, text: usual ? tr("مصرف {install} در ۲۴ ساعت گذشته {tokens} توکن بود؛ {times} برابر میانگین روزانهٔ هفتهٔ قبلش ({usual}).", { install: whoOf(i), tokens: fmt(today), times: (today / usual).toFixed(1), usual: fmt(usual) }) : tr("مصرف {install} در ۲۴ ساعت گذشته {tokens} توکن بود؛ روزهای قبل تقریباً صفر بود.", { install: whoOf(i), tokens: fmt(today) }) });
    }
  }
  return out;
}

const shortResetFa = (iso, now) => {
  const ms = Date.parse(iso) - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return tr("{m}د", { m: mins });
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? tr("{h}س {m}د", { h, m }) : tr("{h}س", { h });
  return whenFa(iso, now);
};
const usdText = (n) => {
  const v = Number(n) || 0;
  return `$${v >= 10 ? Math.round(v).toLocaleString("en-US") : v.toFixed(1).replace(/\.0$/, "")}`;
};

const TYPE_BADGE = {
  claude: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
  zai: "ZCode",
  qoder: "Qoder",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  cursor: "Cursor",
};

// Ready-to-send Telegram hourly digest: active engine accounts (Claude, Antigravity, ZCode, Qoder, Codex)
// + top morning-to-now users ranked by effective token consumption with emojis.
export function formatHourlyDigest(fleet, { now = new Date(), topN = 5 } = {}) {
  const clock = localClock(now);
  const typeRank = (t) => (t === "claude" ? 0 : t === "antigravity" ? 1 : t === "zai" ? 2 : 3);
  const accounts = (fleet?.accounts || [])
    .filter((a) => !a.isLegacy && !a.brokenAll && !a.orphan && !a.staleOnly)
    .sort((x, y) => typeRank(x.type || "claude") - typeRank(y.type || "claude") || fresh(y.today) - fresh(x.today) || fresh(y.last7d) - fresh(x.last7d));
  const installs = fleet?.installs || [];

  const activeEnginesOf = new Map();
  for (const a of accounts) {
    const brokenSet = new Set((a.broken || []).map((b) => b.install));
    const tag = TYPE_BADGE[a.type || "claude"] || a.type || "Claude";
    for (const m of a.installs || []) {
      if (brokenSet.has(m.install)) continue;
      if (!activeEnginesOf.has(m.install)) activeEnginesOf.set(m.install, []);
      activeEnginesOf.get(m.install).push({ title: a.title, tag, type: a.type || "claude", todayFresh: fresh(m.today) });
    }
  }

  const lines = [tr("📊 گزارش ساعتی مصرف موتورها — ساعت {time}", { time: clock.hhmm }), ""];

  lines.push(tr("🔌 اکانت‌های فعلی:"));
  if (!accounts.length) {
    lines.push(tr("▫️ اکانت فعالی ثبت نشده است."));
  } else {
    for (const a of accounts) {
      const five = a.windows?.five_hour?.percent;
      const week = a.windows?.seven_day?.percent;
      const isHit = (a.limited?.length || 0) > 0 || (five ?? 0) >= 95 || (week ?? 0) >= 95;
      const isWarn = !isHit && ((five ?? 0) >= 75 || (week ?? 0) >= 75 || (a.broken?.length || 0) > 0);
      const badge = isHit ? "🔴" : isWarn ? "🟡" : "🟢";
      const tag = TYPE_BADGE[a.type || "claude"] || a.type || "Claude";
      const parts = [];
      if (five != null) {
        const rst = a.windows?.five_hour?.resetsAt ? shortResetFa(a.windows.five_hour.resetsAt, now) : "";
        parts.push(rst ? tr("۵س: {percent}٪ ({reset})", { percent: Math.round(five), reset: rst }) : tr("۵س: {percent}٪", { percent: Math.round(five) }));
      } else if ((a.limited?.length || 0) > 0) {
        parts.push(tr("محدود", { ctx: "limited" }));
      }
      if (week != null) parts.push(tr("۷ر: {percent}٪", { percent: Math.round(week) }));
      const tFresh = fresh(a.today);
      if (num(a.cost?.today) > 0) parts.push(tr("امروز: {amount}", { amount: usdText(a.cost.today) }));
      else if (tFresh > 0) parts.push(tr("امروز: {tokens} تازه", { tokens: fmt(tFresh) }));
      lines.push(`${badge} [${tag}] ${a.title}${parts.length ? ` · ${parts.join(" · ")}` : ""}`);
    }
  }

  lines.push("");
  lines.push(tr("🏆 بیشترین مصرف از اول صبح تا الان:"));
  const topUsers = installs
    .filter((i) => fresh(i.today) > 0 || num(i.cost?.today) > 0)
    .sort((x, y) => fresh(y.today) - fresh(x.today) || num(y.cost?.today) - num(x.cost?.today))
    .slice(0, topN);

  if (!topUsers.length) {
    lines.push(tr("▫️ از اول صبح تا الان هنوز مصرفی ثبت نشده است."));
  } else {
    const medals = ["🥇", "🥈", "🥉"];
    topUsers.forEach((u, idx) => {
      const icon = medals[idx] || "🔹";
      const who = u.owner || u.install;
      const engines = (activeEnginesOf.get(u.install) || []).sort((a, b) => b.todayFresh - a.todayFresh);
      const topEng = engines[0];
      const engText = topEng ? `${topEng.tag}: ${topEng.title}` : "";
      const costPart = num(u.cost?.today) > 0 ? tr("{tokens} تازه ({amount})", { tokens: fmt(fresh(u.today)), amount: usdText(u.cost.today) }) : tr("{tokens} تازه", { tokens: fmt(fresh(u.today)) });
      lines.push(`${icon} ${who} — ${costPart}${engText ? ` · ${engText}` : ""}`);
    });
  }

  const totalTodayFresh = fresh(fleet?.totals?.today);
  const totalTodayCost = num(fleet?.totals?.cost?.today);
  if (totalTodayCost > 0 || totalTodayFresh > 0) {
    lines.push("");
    lines.push(totalTodayCost > 0 ? tr("💰 جمع کل از صبح: {tokens} توکن تازه ({amount})", { tokens: fmt(totalTodayFresh), amount: usdText(totalTodayCost) }) : tr("💰 جمع کل از صبح: {tokens} توکن تازه", { tokens: fmt(totalTodayFresh) }));
  }
  return lines.join("\n");
}

const DIGEST_PEOPLE = 6;
/** «claude-opus-4-5-20251101» → «Opus 4.5»: the model as people say it; anything unknown stays as it is. */
export function modelShort(name) {
  const m = String(name || "");
  const f = m.match(/(opus|sonnet|haiku|fable)[-_ ]?(\d+)(?:[-_.](\d))?/i) || null;
  if (f) return `${f[1][0].toUpperCase()}${f[1].slice(1).toLowerCase()} ${f[2]}${f[3] ? `.${f[3]}` : ""}`;
  const g = m.match(/(\d+)(?:[-_.](\d))?[-_ ](opus|sonnet|haiku|fable)/i);
  if (g) return `${g[3][0].toUpperCase()}${g[3].slice(1).toLowerCase()} ${g[1]}${g[2] ? `.${g[2]}` : ""}`;
  return /^(opus|sonnet|haiku|fable)$/i.test(m) ? m[0].toUpperCase() + m.slice(1).toLowerCase() : m.replace(/^claude[-_ ]?/i, "").slice(0, 24) || tr("؟", { ctx: "unknown" });
}
/** One person's models by share of their fresh tokens: «Opus 4.5 ۷۰٪ · Sonnet 4.5 ۳۰٪»; one model alone has no percent. */
function modelShares(rows, top = 3, digits = (v) => v) {
  const by = new Map();
  for (const r of rows || []) by.set(modelShort(r.model), (by.get(modelShort(r.model)) || 0) + num(r.total) - num(r.cacheRead));
  const list = [...by].filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1]);
  if (!list.length) return "";
  if (list.length === 1) return list[0][0];
  const sum = list.reduce((t, [, v]) => t + v, 0);
  const head = list.slice(0, top).map(([k, v]) => tr("{model} {percent}٪", { model: k, percent: digits(Math.round((v / sum) * 100)) }));
  return `${head.join(" · ")}${list.length > top ? " · …" : ""}`;
}

/** The company's paid Claude accounts: named or with an email, no endpoint, not a stray slot, heard from lately. */
export const companyAccountsOf = (fleet) =>
  (fleet?.accounts || []).filter((a) => !a.orphan && !a.staleOnly && (!a.type || a.type === "claude") && !a.endpoint && (a.name || a.email));

/**
 * The short hourly message (owner 2026-12-06: «این همه متن پشت سرهم رو هیچ کس نمیخونه»): per account one header line, one line
 * per person with his share and EVERY model he used (a small Opus or Fable share is the very thing the owner looks for:
 * «دلیل تموم شدن اکانت Fable بود ولی اینجا نیست»). Shares are by cost, not by tokens: a Fable token weighs more on
 * the plan than a Sonnet one, and token counts hid exactly those. An account that is nearly full gets a 🔥 line naming
 * who spent its last five hours and on what. Tokens, dollars and reset times stay out; formatCompanyDigest has them.
 */
export function formatCompanyCompact(fleet, history, { now = new Date(), people = 6, layout = "table", forInstall = null } = {}) {
  const faD = (v) => (currentLang() === "en" ? String(v) : String(v).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d])); // i18n-ignore: digits
  const pc = (x) => tr("{n}٪", { ctx: "pct", n: faD(Math.round(x)) });
  const freshOf = (r) => num(r.total) - num(r.cacheRead);
  // The weight of a row: dollars when the rows carry any (they do for every priced model), tokens otherwise.
  const weigher = (rows) => (rows.some((r) => num(r.usd) > 0) ? (r) => num(r.usd) : freshOf);
  const sumBy = (rows, w) => rows.reduce((t, r) => t + w(r), 0);
  const owners = new Map((fleet?.installs || []).map((i) => [i.install, i.owner || i.install]));
  const rank = (a) => {
    const f = a.windows?.five_hour?.percent ?? 0;
    const w = a.windows?.seven_day?.percent ?? 0;
    return (a.limited?.length || 0) > 0 || f >= 95 || w >= 95 ? 0 : f >= 75 || w >= 75 || (a.broken?.length || 0) > 0 ? 1 : 2;
  };
  // The full ones first: they are what the owner opens the message for.
  const accounts = companyAccountsOf(fleet).sort((x, y) => rank(x) - rank(y) || fresh(y.last7d) - fresh(x.last7d));
  // Telegram rich text (Markdown; owner 2026-12-06: no plain emoji, reading ease from the layout itself, «اسم گروه مهمه، نه اسم اکانت»):
  // a heading, one summary TABLE (status icon, group, 5 hours, week), then a sub-heading and a small table per group.
  // A group is the people who share an account; its name is theirs. ✅❗️‼️ become Premium icons when the Premium sender sends it.
  const title = tr("## مصرف اکانت‌ها · {time}", { time: faD(localClock(now).hhmm) });
  if (!accounts.length) return `${title}\n\n${tr("_اکانت شرکتی ثبت نشده است._")}`;
  const mix = (rows) => {
    const list = rows || [];
    const w = weigher(list);
    const by = new Map();
    for (const m of list) by.set(modelShort(m.model), (by.get(modelShort(m.model)) || 0) + w(m));
    const sum = [...by.values()].reduce((t, v) => t + v, 0);
    const parts = [...by].filter(([, v]) => v > 0 && (v / (sum || 1)) * 100 >= 1).sort((x, y) => y[1] - x[1]); // under 1% is noise
    if (!parts.length) return "";
    if (parts.length === 1) return parts[0][0];
    return parts.map(([k, v]) => `${k} ${pc((v / sum) * 100)}`).join(" · ");
  };
  // «گروه‌ها اسم نمی‌خواد، شماره بزن»: a group is the people sharing an account; its number follows the account's own
  // (sorted) name, so it stays the same hour after hour while the order on the page follows who is nearly full.
  const numberOf = [...accounts].map((a) => a.email || a.name || "").sort();
  const groups = [];
  for (const a of accounts) {
    // One person's copy (owner 2026-12-14: «برای هر گروه، مصرف همون گروه»): only the groups he is in. The numbers above were
    // taken over all accounts, so a group keeps its number whoever reads it.
    if (forInstall && !(a.installs || []).some((i) => i.install === forInstall)) continue;
    const five = a.windows?.five_hour;
    const week = a.windows?.seven_day;
    const weekLive = week?.resetsAt && Date.parse(week.resetsAt) > now.getTime();
    const level = rank(a);
    const sinceMs = weekLive ? Date.parse(week.resetsAt) - 7 * DAY : now.getTime() - 7 * DAY;
    const match = { emails: a.email ? [a.email] : [], fingerprints: a.fingerprints || [] };
    const used = (history?.sinceByInstall(match, new Date(sinceMs).toISOString()) || []).filter((r) => freshOf(r) > 0 || num(r.usd) > 0);
    const group = { level, five: five?.percent, week: week?.percent, fiveReset: five?.resetsAt, weekReset: week?.resetsAt, people: [], more: "", fire: "", name: "" };
    const nameOf = (install) => owners.get(install) || install;
    if (used.length) {
      const w = weigher(used);
      const sum = sumBy(used, w) || 1;
      // The reset day is kept whole per model; only the hours after the reset count (usage-history.boundaryShare).
      const edge = history?.boundaryShare?.(match, new Date(sinceMs).toISOString());
      const modelRows = (history?.modelsSince?.(match, new Date(sinceMs).toISOString().slice(0, 10)) || []).map((r) => {
        const f = edge && r.day === edge.day ? edge.share.get(r.install) : null;
        if (f == null || f >= 1) return r;
        const o = { ...r };
        for (const k of ["input", "output", "cacheWrite", "cacheRead", "total", "turns", "usd"]) o[k] = (Number(r[k]) || 0) * f;
        return o;
      });
      const byInstall = new Map();
      for (const m of modelRows) {
        if (!byInstall.has(m.install)) byInstall.set(m.install, []);
        byInstall.get(m.install).push(m);
      }
      used.sort((x, y) => w(y) - w(x)); // by share (cost), the biggest first
      const shown = used.slice(0, people);
      group.people = shown.map((r) => ({ name: nameOf(r.install), share: pc((w(r) / sum) * 100), models: mix(byInstall.get(r.install)) }));
      if (used.length > shown.length) group.more = tr("{count} نفر دیگر {share}", { count: faD(used.length - shown.length), share: pc((sumBy(used.slice(shown.length), w) / sum) * 100) });
      // Nearly full: who spent the current five hours (hourly rows), and on which models today (models are kept per day).
      if (level < 2 && (five?.percent ?? 0) >= 75 && five?.resetsAt) {
        const fromMs = Date.parse(five.resetsAt) - 5 * 3600_000;
        const recent = (history?.sinceByInstall(match, new Date(fromMs).toISOString()) || []).filter((r) => freshOf(r) > 0 || num(r.usd) > 0);
        if (recent.length) {
          const rw = weigher(recent);
          const rsum = sumBy(recent, rw) || 1;
          const top = recent[0];
          const today = modelRows.filter((m) => m.install === top.install && m.day === now.toISOString().slice(0, 10));
          const todayMix = mix(today.length ? today : byInstall.get(top.install));
          group.fire = tr("🔥 ۵ ساعت اخیر: {name} **{share}**", { name: nameOf(top.install), share: pc((rw(top) / rsum) * 100) }) + (todayMix ? ` — ${todayMix}` : "");
        }
      }
    }
    group.num = numberOf.indexOf(a.email || a.name || "") + 1;
    group.name = tr("گروه {n}", { n: faD(group.num) });
    groups.push(group);
  }
  groups.sort((x, y) => x.num - y.num); // in number order: the status icon, not the position, says which is full
  const icon = (g) => (g.level === 0 ? "‼️" : g.level === 1 ? "❗️" : "✅");
  const cell = (v) => (v == null ? "—" : pc(v));
  // No summary table (owner: «جدول اول نیاز نیست، دیتاش جلوی هر گروه نوشته شده باشه»): each group is a heading with its status
  // icon, number and the two windows written right beside it, then its own small table of people.
  const lines = [title];
  for (const g of groups) {
    // Each limit with the moment it opens again : the 5-hour one by the clock,
    // the weekly one by weekday and clock, both Tehran time; a reset already past is left out.
    const resetIn = (iso, withDay) => {
      const t = iso ? Date.parse(iso) : NaN;
      if (!(t > now.getTime())) return "";
      const text = new Intl.DateTimeFormat(currentLang() === "en" ? "en-US" : "fa-IR", { timeZone: "Asia/Tehran", ...(withDay ? { weekday: "long" } : {}), hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t));
      return text;
    };
    const windows = [g.five != null && tr("۵ ساعته {value}", { value: cell(g.five) }), g.week != null && tr("هفتگی {value}", { value: cell(g.week) })].filter(Boolean);
    if (!windows.length) windows.push(tr("درصد نامعلوم")); // no window reading yet: say so, never a made-up number
    lines.push("", `### ${[`${icon(g)} ${g.name}`, ...windows].join(" · ")}`);
    // The heading stays short (it wrapped on a phone); when each limit opens again is one small line under it.
    const opens = [resetIn(g.fiveReset, false) && tr("۵ ساعته {value}", { value: resetIn(g.fiveReset, false) }), resetIn(g.weekReset, true) && tr("هفتگی {value}", { value: resetIn(g.weekReset, true) })].filter(Boolean);
    if (opens.length) lines.push("", tr("_باز شدن: {opens}_", { opens: opens.join(" · ") }));
    if (!g.people.length) {
      lines.push("", tr("_مصرفی ثبت نشده_"));
      continue;
    }
    if (layout === "bot") {
      // The bot's HTML has no tables: a bold heading and one bullet per person say the same.
      lines.push("");
      for (const p of g.people) lines.push(`- ${p.name} **${p.share}**${p.models ? ` — ${p.models}` : ""}`);
      if (g.more) lines.push(`- ${g.more}`);
    } else {
      lines.push("", tr("| نفر | سهم | مدل‌ها |"), "|---|---:|---|");
      for (const p of g.people) lines.push(`| ${p.name} | **${p.share}** | ${p.models || "—"} |`);
      if (g.more) lines.push(`| ${g.more} | | |`);
    }
    if (g.fire) lines.push("", g.fire);
  }
  return lines.join("\n");
}
/**
 * The hourly message (owner 2026-12-06: «هر یک ساعت مصرف اکانت‌های شرکت… در هر اکانت پرمصرف‌ترین از اول ریست هفتگی»):
 * each company account with its plan windows, what it spent since its weekly window began and who spent the most of it.
 * Hours come from the hub's history (usage-history.mjs); an account whose window is unknown is read over 7 days.
 */
export function formatCompanyDigest(fleet, history, { now = new Date(), topN = 5, detail = false } = {}) {
  // Telegram reads a line by its first strong letter: Persian, Latin names and digits in one line shuffle.
  // So every line begins with an RLM, numbers are Persian, units are words, and a line carries one thing.
  const en = currentLang() === "en";
  const RLM = en ? "" : "\u200F";
  const faD = (v) => (en ? String(v) : String(v).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]).replace(/(?<=[۰-۹])\.(?=[۰-۹])/g, "٫")); // i18n-ignore: digits
  const tok = (n) => {
    const v = num(n);
    return v >= 1e9 ? tr("{n} میلیارد", { n: faD((v / 1e9).toFixed(1)) }) : v >= 1e6 ? tr("{n} میلیون", { n: faD((v / 1e6).toFixed(1)) }) : v >= 1e3 ? tr("{n} هزار", { n: faD(Math.round(v / 1e3)) }) : faD(Math.round(v));
  };
  const dollars = (v) => tr("{n} دلار", { n: faD(Math.round(num(v))) });
  const pc = (x) => tr("{n}٪", { ctx: "pct", n: faD(Math.round(x)) });
  const clock = localClock(now);
  const lines = [tr("📊 مصرف اکانت‌های شرکت · ساعت {time}", { time: faD(clock.hhmm) })];
  const owners = new Map((fleet?.installs || []).map((i) => [i.install, i.owner || i.install]));
  const accounts = companyAccountsOf(fleet).sort((x, y) => fresh(y.last7d) - fresh(x.last7d));
  if (!accounts.length) lines.push("", tr("▫️ اکانت شرکتی ثبت نشده است."));
  for (const a of accounts) {
    const five = a.windows?.five_hour;
    const week = a.windows?.seven_day;
    const weekLive = week?.resetsAt && Date.parse(week.resetsAt) > now.getTime();
    const hit = (a.limited?.length || 0) > 0 || (five?.percent ?? 0) >= 95 || (week?.percent ?? 0) >= 95;
    const warn = !hit && ((five?.percent ?? 0) >= 75 || (week?.percent ?? 0) >= 75 || (a.broken?.length || 0) > 0);
    lines.push("", `${hit ? "🔴" : warn ? "🟡" : "🟢"} ${a.email?.split("@")[0] || a.name}`);
    const parts = [];
    if (five?.percent != null) parts.push(five.resetsAt && Date.parse(five.resetsAt) > now.getTime() ? tr("پنج‌ساعته {percent} (ریست تا {reset} دیگر)", { percent: pc(five.percent), reset: faD(shortResetFa(five.resetsAt, now)) }) : tr("پنج‌ساعته {percent}", { percent: pc(five.percent) }));
    if (week?.percent != null) parts.push(weekLive ? tr("هفتگی {percent} (ریست {reset})", { percent: pc(week.percent), reset: whenFa(week.resetsAt, now) }) : tr("هفتگی {value}", { value: pc(week.percent) }));
    else if ((a.limited?.length || 0) > 0) parts.push(tr("محدود", { ctx: "limited" }));
    lines.push(...parts);
    const sinceMs = weekLive ? Date.parse(week.resetsAt) - 7 * DAY : now.getTime() - 7 * DAY;
    const match = { emails: a.email ? [a.email] : [], fingerprints: a.fingerprints || [] };
    const since = history?.sinceByInstall(match, new Date(sinceMs).toISOString()) || [];
    const used = since.filter((r) => num(r.total) - num(r.cacheRead) > 0 || num(r.usd) > 0);
    const label = weekLive ? tr("از ریست هفتگی") : tr("هفت روز اخیر");
    if (!used.length) {
      lines.push(tr("{label}: مصرفی ثبت نشده", { label }));
      continue;
    }
    const freshOf = (r) => num(r.total) - num(r.cacheRead);
    const sumFresh = used.reduce((s, r) => s + freshOf(r), 0);
    const sumUsd = used.reduce((s, r) => s + num(r.usd), 0);
    lines.push(tr("{label}: {tokens} توکن", { label, tokens: tok(sumFresh) }) + (sumUsd > 0 ? ` · ${dollars(sumUsd)}` : ""));
    // Each person's share of the account, and the models they spent it on (models are kept per day: from the reset's UTC day).
    const byInstall = new Map();
    for (const m of history?.modelsSince?.(match, new Date(sinceMs).toISOString().slice(0, 10)) || []) {
      if (freshOf(m) <= 0) continue;
      if (!byInstall.has(m.install)) byInstall.set(m.install, []);
      byInstall.get(m.install).push(m);
    }
    const shown = used.slice(0, DIGEST_PEOPLE);
    for (const r of shown) {
      const share = sumFresh > 0 ? freshOf(r) / sumFresh : 0;
      const points = weekLive && week?.percent != null ? tr(" ({share} از هفتگی)", { share: pc(share * week.percent) }) : "";
      const own = detail ? tr(" · {tokens} توکن", { tokens: tok(freshOf(r)) }) + (num(r.usd) > 0 ? ` · ${dollars(r.usd)}` : "") : "";
      const ms = modelShares(byInstall.get(r.install), 3, faD);
      lines.push(`👤 ${owners.get(r.install) || r.install} · ${pc(share * 100)}${points}${own}`);
      if (ms) lines.push(`      ${ms}`);
    }
    if (used.length > shown.length) {
      const rest = used.slice(shown.length).reduce((s, r) => s + freshOf(r), 0);
      lines.push(tr("👥 {count} نفر دیگر · {share}", { count: faD(used.length - shown.length), share: pc(sumFresh > 0 ? (rest / sumFresh) * 100 : 0) }));
    }
  }

  lines.push("", tr("🏆 بیشترین مصرف از اول صبح تا الان"));
  const topUsers = (fleet?.installs || []).filter((i) => fresh(i.today) > 0 || num(i.cost?.today) > 0).sort((x, y) => fresh(y.today) - fresh(x.today)).slice(0, topN);
  if (!topUsers.length) lines.push(tr("▫️ هنوز مصرفی ثبت نشده است."));
  const medals = ["🥇", "🥈", "🥉"];
  topUsers.forEach((u, idx) => lines.push(`${medals[idx] || "▫️"} ${u.owner || u.install}` + tr(" · {tokens} توکن", { tokens: tok(fresh(u.today)) }) + (num(u.cost?.today) > 0 ? ` · ${dollars(u.cost.today)}` : "")));
  const totalFresh = fresh(fleet?.totals?.today);
  if (totalFresh > 0) lines.push("", tr("💰 جمع کل از صبح: {tokens} توکن", { tokens: tok(totalFresh) }) + (num(fleet?.totals?.cost?.today) > 0 ? ` · ${dollars(fleet.totals.cost.today)}` : ""));
  return lines.map((l) => (l ? RLM + l : l)).join("\n");
}

/**
 * An install holds its plan windows in memory, so after a restart its report has none until that account runs again.
 * The last reading of the same login stands meanwhile, for the windows that have not reset yet (never a made-up 0%).
 */
export function carryWindows(report, previous) {
  const at = Date.parse(report.at);
  const same = (a, b) => a.id === b.id && a.fingerprint === b.fingerprint && (!a.email || !b.email || a.email === b.email);
  return (report.accounts || []).map((a) => {
    if (a.windows) return a;
    const old = (previous?.accounts || []).find((p) => same(a, p));
    const open = Object.entries(old?.windows || {}).filter(([, w]) => Date.parse(w.resetsAt) > at);
    return open.length ? { ...a, windows: Object.fromEntries(open), windowsAt: old.windowsAt } : a;
  });
}

/**
 * The accounting service. collect(): this install's report (built by index.mjs from its store);
 * network: createNetwork's { list, post }; isHub(): this is the maintainer's install;
 * notify(text): the owner's Telegram (hub only).
 */
export function createAccounting({ store, usageHistory = null, usageRows = null, firstUsageAt = () => null, network = null, supportHost = () => "", selfHost = () => "", collect, notify = null, notifyChat = null, createTopic = null, notifyPremium = null, thresholds = () => ({}), botLink = () => genv("ACCOUNTING_BOT_LINK", ""), log = console, now = () => new Date() }) {
  const isHub = () => {
    const hub = String(supportHost() || "").toLowerCase();
    return Boolean(hub) && hub === String(selfHost() || "").toLowerCase();
  };

  // kv values are JSON already (db.mjs); a value of the wrong shape counts as none.
  const kv = (key, fallback) => {
    const v = store.getKv(key);
    return v && typeof v === typeof fallback && Array.isArray(v) === Array.isArray(fallback) ? v : fallback;
  };
  function keep(report, from = null) {
    const accounts = carryWindows(report, store.getKv(KV_REPORT(report.install)));
    const r = { ...report, accounts, receivedAt: now().toISOString(), ...(from ? { from: str(from, 120) } : {}) };
    store.setKv(KV_REPORT(r.install), r);
    if (usageHistory) {
      // The permanent record: this report's hour and day buckets, with the identity each slot has now.
      try {
        const slot = (id) => (r.accounts || []).find((a) => a.id === id);
        usageHistory.ingest(r.install, r.usage?.byAccount, (id) => {
          const a = slot(id);
          return a ? { type: slotTypeOf(a), email: a.email, org: a.org, fp: a.fingerprint, label: a.label } : { type: guessType(id) };
        }, now());
      } catch (error) {
        log.error?.(`[accounting] history: ${error.message}`);
      }
    }
    const list = kv(KV_INSTALLS, []);
    if (!list.includes(r.install)) store.setKv(KV_INSTALLS, [...list, r.install].slice(-200));
  }
  // A report older than a week is an install gone (or renamed): off the page.
  const reports = () => {
    const names = kv(KV_NAMES, {});
    return kv(KV_INSTALLS, [])
      .map((host) => kv(KV_REPORT(host), null))
      .filter((r) => r?.install && r.usage && now().getTime() - Date.parse(r.at) <= 7 * DAY)
      .map((r) => (names[r.install] ? { ...r, owner: names[r.install] } : r));
  };
  const labels = () => kv(KV_LABELS, {});
  const pulls = () => kv(KV_PULL, {});
  const fleet = () => aggregateFleet(reports(), { labels: labels(), pulls: pulls(), now: now() });
  const rosterOverrides = () => kv(KV_ROSTER, {});
  const roster = (list = reports()) => companyRoster(list, { overrides: rosterOverrides(), labels: labels(), now: now() });
  // What one install is told about itself: the roster and its own slots against it.
  function companyFor(install) {
    const list = reports();
    const mine = list.find((r) => r.install === install);
    if (!mine) return null;
    const r = roster(list);
    return { at: now().toISOString(), roster: r.map(({ org, email, name }) => ({ org, email, name })), ...installCoverage(mine, r) };
  }

  // A member the hub pulled lately stays quiet: the hub already has its report (and answered it in the same call).
  const pulledRecently = () => {
    const at = Date.parse(String(store.getKv(KV_PULLED_AT) || ""));
    return Number.isFinite(at) && now().getTime() - at < PULL_FRESH_MS;
  };
  async function pushOnce() {
    if (!isHub() && pulledRecently()) return { ok: true, via: "pull" };
    const report = await collectOnce();
    if (!report?.install) return { ok: false, reason: "this install has no public address" };
    if (isHub()) {
      keep(report);
      const company = companyFor(report.install);
      if (company) store.setKv(KV_COMPANY, company);
      await check();
      return { ok: true, hub: true };
    }
    const host = String(supportHost() || "").toLowerCase();
    const agent = host ? network?.list?.().find((a) => a.connected && hostOf(a.url) === host) : null;
    if (!agent) return { ok: false, reason: `not connected to ${host || "a hub"}` };
    const r = await network.post(agent.id, "/api/public/network/usage", { report });
    // The hub answers with this install's company accounts: kept for its own status page.
    if (r?.company && Array.isArray(r.company.accounts)) store.setKv(KV_COMPANY, r.company);
    // The hub's announcement (null = none): an older hub answers without the field, which changes nothing.
    if (r && "announcement" in r) store.setKv(KV_ANNOUNCEMENT, cleanAnnouncement(r.announcement, now()));
    return { ok: Boolean(r?.ok) };
  }

  // ---- the hub reads every install (pull) ----
  const hostName = (a) => hostOf(a.url);
  async function pullOne(agent) {
    const install = hostName(agent);
    const mine = reports().find((r) => r.install === install);
    const company = mine ? companyFor(install) : null;
    const r = await network.post(agent.id, "/api/public/network/usage-pull", { company, announcement: announcement() });
    const report = cleanReport(r?.report, now());
    if (!report) throw new Error("no report in the answer");
    if (report.install !== install) throw new Error(`the report names ${report.install}`);
    keep(report, `pull ${agent.id}`);
  }
  // An answer that is a page or a 404: that install is of a version without the route (it still pushes).
  const oldVersion = (e) => /http (404|405)\b|Unexpected token|not valid JSON|no report in the answer|no history in the answer/i.test(String(e?.message || ""));
  let pulling = null;
  /** Read every connected install now → { ok, total, pulled, failed: [{ install, owner, error, old }] }. Calls made together share one round. */
  function pullAll() {
    if (!isHub()) return Promise.resolve({ ok: false, reason: "not hub" });
    if (pulling) return pulling;
    pulling = (async () => {
      const self = String(selfHost() || "").toLowerCase();
      const members = (network?.list?.() || []).filter((a) => a.connected && a.product && hostName(a) && hostName(a) !== self);
      const results = [];
      let next = 0;
      const worker = async () => {
        while (next < members.length) {
          const a = members[next++];
          try {
            await pullOne(a);
            results.push({ install: hostName(a), owner: a.owner || "", ok: true });
          } catch (e) {
            results.push({ install: hostName(a), owner: a.owner || "", ok: false, error: str(e?.message, 120), old: oldVersion(e) });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(PULL_PARALLEL, members.length) }, worker));
      const state = { ...pulls() };
      const at = now().toISOString();
      for (const x of results) state[x.install] = { at, ok: x.ok, ...(x.ok ? {} : { error: x.error, old: x.old }) };
      store.setKv(KV_PULL, state);
      if (results.some((x) => x.ok)) await check().catch((e) => log.error?.(`[accounting] check: ${e.message}`));
      const failed = results.filter((x) => !x.ok).map(({ install, owner, error, old }) => ({ install, owner, error, old }));
      return { ok: true, total: members.length, pulled: results.length - failed.length, failed };
    })().finally(() => {
      pulling = null;
    });
    return pulling;
  }
  // ---- the past (backfill): each install gives the hub older usage a window at a time ----
  const KV_BACKFILL = "accounting:backfill";
  const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
  let backfilling = null;
  const identityFor = (install) => {
    const r = reports().find((x) => x.install === install);
    return (id) => {
      const a = (r?.accounts || []).find((x) => x.id === id);
      return a ? { type: slotTypeOf(a), email: a.email, org: a.org, fp: a.fingerprint, label: a.label } : { type: guessType(id) };
    };
  };
  /** Read each connected install's usage between two UTC days into the permanent record (an install gives a week at a time). */
  function backfill({ from = "2026-09-01", to = null, install = null } = {}) {
    if (!isHub() || !usageHistory) return Promise.resolve({ ok: false, reason: usageHistory ? "not hub" : "no history here" });
    if (backfilling) return backfilling;
    const end = to || dayStr(now().getTime() + DAY); // up to and including today
    const status = { state: "running", from, to: end, startedAt: now().toISOString(), installs: {} };
    store.setKv(KV_BACKFILL, status);
    backfilling = (async () => {
      const self = String(selfHost() || "").toLowerCase();
      const members = (network?.list?.() || []).filter((a) => a.connected && a.product && hostName(a) && hostName(a) !== self && (!install || hostName(a) === install));
      for (const a of members) {
        const host = hostName(a);
        const st = (status.installs[host] = { rows: 0, first: null, from: null, state: "running" });
        store.setKv(KV_BACKFILL, status);
        try {
          let cursor = Date.parse(`${from}T00:00:00Z`);
          const stop = Date.parse(`${end}T00:00:00Z`);
          // A busy install can take longer than the call allows to read a week: the window halves (down to a day) and the
          // same window is asked again (the install keeps what it worked out, so the next try is quicker).
          let span = 7 * DAY;
          let slow = 0;
          while (cursor < stop) {
            const next = Math.min(cursor + span, stop);
            let r;
            try {
              r = await network.post(a.id, "/api/public/network/usage-pull", { backfill: { from: dayStr(cursor), to: dayStr(next) } });
            } catch (e) {
              if (/timeout|aborted/i.test(String(e?.message || "")) && (slow += 1) <= 8) {
                span = Math.max(DAY, Math.floor(span / 2 / DAY) * DAY || DAY);
                continue;
              }
              throw e;
            }
            if (!r?.ok || !r.history) throw new Error("no history in the answer");
            if (r.first && !st.first) st.first = String(r.first).slice(0, 10);
            st.rows += usageHistory.ingest(host, r.history, identityFor(host), now());
            // nothing before the install's first record: jump to it instead of walking empty weeks
            const firstMs = r.first ? Date.parse(String(r.first).slice(0, 10) + "T00:00:00Z") : NaN;
            cursor = Number.isFinite(firstMs) && firstMs > next ? firstMs : next;
            if (!st.from && r.rows) st.from = dayStr(Math.max(Date.parse(`${from}T00:00:00Z`), Number.isFinite(firstMs) ? firstMs : 0));
            if (span < 7 * DAY) span = Math.min(7 * DAY, span * 2);
          }
          st.state = "done";
        } catch (e) {
          st.state = "failed";
          st.error = str(e?.message, 120);
          st.old = oldVersion(e);
        }
        store.setKv(KV_BACKFILL, status);
      }
      status.state = "done";
      status.endedAt = now().toISOString();
      store.setKv(KV_BACKFILL, status);
      return status;
    })().finally(() => {
      backfilling = null;
    });
    return backfilling;
  }

  // A member's cached report: the hub's pull and its own push do not each read 14 days of events.
  let cached = null;
  async function collectOnce() {
    if (cached && now().getTime() - cached.at < 60_000) return cached.report;
    const report = await collect();
    cached = { at: now().getTime(), report };
    return report;
  }

  const history = () => kv(KV_HISTORY, []);
  const hourlyState = () => kv(KV_HOURLY, { enabled: true, lastHourKey: null, lastAt: null, lastText: null });
  // Each colleague gets the usage of his own group(s) from the bot. state.members maps an install to its owner's
  // Telegram: {id, user}. A bot cannot open a chat with someone who never pressed Start: then the owner's own account asks him,
  // once a day and at most three times, to open the bot (its t.me link: ACCOUNTING_BOT_LINK; unset = no invite);
  // after he does, the next digest arrives by itself.
  let memberRun = null;
  // One run at a time: two overlapping runs (the hourly tick and a manual send) both saw «not invited yet» and asked everyone twice
  // 15 seconds apart (2026-12-14). A second caller gets the run already going.
  function sendMemberDigests(opts = {}) {
    if (memberRun) return memberRun;
    memberRun = sendMemberDigestsOnce(opts).finally(() => {
      memberRun = null;
    });
    return memberRun;
  }
  async function sendMemberDigestsOnce({ only = null } = {}) {
    const state = hourlyState();
    const members = state.members && typeof state.members === "object" ? state.members : {};
    const f = fleet();
    const tNow = now();
    const invited = { ...(state.invited || {}) };
    const out = { sent: [], invited: [], failed: [] };
    // Written at once, person by person: a crash or a second reader never loses who was already asked.
    const saveInvited = () => store.setKv(KV_HOURLY, { ...hourlyState(), invited });
    for (const [install, who] of Object.entries(members)) {
      if (only && !only.includes(install)) continue;
      const id = String(who?.id || "");
      if (!/^\d{5,20}$/.test(id) || !notifyChat) continue;
      const text = formatCompanyCompact(f, usageHistory, { now: tNow, layout: "bot", forInstall: install });
      if (!/###/.test(text)) continue; // he is in no company group
      try {
        await notifyChat(id, text);
        out.sent.push(install);
        if (invited[id]) {
          delete invited[id];
          saveInvited();
        }
        continue;
      } catch (error) {
        const msg = String(error?.message || error);
        if (!/forbidden|can't initiate|blocked|chat not found|user is deactivated/i.test(msg)) {
          out.failed.push({ install, error: str(msg, 100) });
          continue;
        }
      }
      const prev = invited[id];
      const link = String(botLink() || "").trim();
      if (!notifyPremium || !link || (prev && (prev.n >= 3 || tNow.getTime() - Date.parse(prev.at) < DAY))) continue;
      try {
        const invite = tr("سلام وقت بخیر. از این به بعد گزارش مصرف اکانت Claude گروه شما، با سهم هر نفر و باز شدن لیمیت‌ها، هر چند ساعت از بات گریفین برایتان می‌آید. فقط یک بار این لینک را باز کنید و Start را بزنید:\n{link}\n\n— {name}", { link, name: PERSONA.name });
        if (await notifyPremium(invite, who.user || id)) {
          invited[id] = { at: tNow.toISOString(), n: (prev?.n || 0) + 1 };
          saveInvited();
          out.invited.push(install);
        } else out.failed.push({ install, error: "invite not sent" });
      } catch (error) {
        out.failed.push({ install, error: str(error?.message, 100) });
      }
    }
    saveInvited();
    return out;
  }
  // Hourly digest on Tehran clock: sends automatically once per hour (08:00..23:59 always, 00:00..07:59 only when morning usage > 0).
  async function sendHourly({ force = false } = {}) {
    if (!isHub()) return { ok: false, reason: "not hub" };
    const tNow = now();
    const clock = localClock(tNow);
    const state = hourlyState();
    if (!force) {
      if (state.enabled === false) return { ok: false, skipped: "disabled" };
      if (state.lastHourKey === clock.hourKey) return { ok: false, skipped: "already_sent" };
      // «داخل گروه هر ۳ ساعت یک بار»: with everyHours = 3 it goes at Tehran hours 00, 03, 06, 09 … only.
      if ((Number(state.everyHours) || 1) > 1 && clock.hour % Number(state.everyHours) !== 0) return { ok: false, skipped: "not_this_hour" };
      if (!reports().length) return { ok: false, skipped: "no_reports" };
    }
    const f = fleet();
    const hasActivity = fresh(f.totals?.today) > 0 || num(f.totals?.cost?.today) > 0;
    const hasActiveAcc = f.accounts.some((a) => !a.isLegacy && !a.brokenAll && !a.orphan && !a.staleOnly);
    if (!force) {
      if (clock.hour < 8 && !hasActivity) return { ok: false, skipped: "quiet_hours" };
      if (!hasActivity && !hasActiveAcc) return { ok: false, skipped: "empty" };
    }
    // Where it goes (owner 2026-12-07): the group he made for it (state.chatId, set with PUT /api/accounting/hourly {chat}) through
    // the bot; with no group, his bot chat. The bot's HTML cannot show tables or Premium emoji, so the people are bullets and the
    // status icons plain. Without a bot (not on the hub) the owner's own account sends the rich table.
    // Private recipients (owner 2026-12-09: «توی گروه نمی‌خوایم چیزی بره»): with state.recipients (chat ids, "me" = his Saved
    // Messages) the full message goes to each of them from the owner's own account and nothing goes to any group.
    const memberRes = Object.keys(state.members || {}).length ? await sendMemberDigests().catch((e) => ({ error: str(e?.message, 100) })) : null;
    const recipients = (Array.isArray(state.recipients) ? state.recipients : []).map((r) => String(r)).filter(Boolean);
    if (recipients.length && notifyPremium) {
      const text = formatCompanyCompact(f, usageHistory, { now: tNow, layout: "table" });
      const sentTo = [];
      for (const to of recipients) {
        try {
          if (await notifyPremium(text, to)) sentTo.push(to);
        } catch (error) {
          log.error?.(`[accounting] hourly digest to ${to} not sent: ${error.message}`);
        }
      }
      if (!sentTo.length) return { ok: false, reason: "no recipient reached", text };
      store.setKv(KV_HOURLY, { ...hourlyState(), lastHourKey: clock.hourKey, lastAt: tNow.toISOString(), lastText: text });
      return { ok: true, text, hourKey: clock.hourKey, via: "private", sentTo, members: memberRes };
    }
    const viaBot = Boolean(notify || (state.chatId && notifyChat));
    const text = formatCompanyCompact(f, usageHistory, { now: tNow, layout: viaBot ? "bot" : "table" });
    if (!viaBot && !notifyPremium) return { ok: false, reason: "notify not configured", text };
    try {
      let via = null;
      if (state.chatId && notifyChat) {
        await notifyChat(state.chatId, text, state.topicId ? { threadId: state.topicId } : undefined);
        via = "group";
      } else if (notify) {
        await notify(text);
        via = "bot";
      } else {
        try {
          via = (await notifyPremium(text)) ? "premium" : null;
        } catch (error) {
          log.error?.(`[accounting] premium send failed: ${error.message}`);
        }
        if (!via) return { ok: false, reason: "no way to send", text };
      }
      store.setKv(KV_HOURLY, { ...hourlyState(), lastHourKey: clock.hourKey, lastAt: tNow.toISOString(), lastText: text });
      return { ok: true, text, hourKey: clock.hourKey, via };
    } catch (error) {
      log.error?.(`[accounting] hourly digest not sent: ${error.message}`);
      return { ok: false, reason: error.message, text };
    }
  }
  // Each alert once per key, again after the cooldown if it still holds.
  async function check() {
    if (!isHub()) return [];
    const list = reports();
    const r = roster(list);
    const current = [...fleetAlerts(fleet(), { ...thresholds(), now: now() }), ...coverageAlerts(fleetCoverage(list, r, { now: now() }), r, { now: now() })];
    const sent = kv(KV_ALERTED, {});
    const t = now().getTime();
    const due = current.filter((a) => a.level !== "info" && !(sent[a.key] && t - sent[a.key] < (a.cooldownMs || ALERT_COOLDOWN_MS)));
    for (const a of due) sent[a.key] = t;
    for (const [k, at] of Object.entries(sent)) if (t - at > 7 * DAY) delete sent[k];
    store.setKv(KV_ALERTED, sent);
    if (due.length) {
      store.setKv(KV_HISTORY, [...due.map((a) => ({ ...a, at: now().toISOString() })), ...history()].slice(0, 200));
      if (notify) {
        const icon = (a) => (a.level === "critical" ? "🔴" : "🟠");
        try {
          await notify(`${tr("💳 مصرف اکانت‌های Claude")}\n${due.map((a) => `${icon(a)} ${a.text}`).join("\n")}`);
        } catch (error) {
          log.error?.(`[accounting] alert not sent: ${error.message}`);
        }
      }
    }
    return current;
  }

  function routes(app, peerAuth) {
    app.post("/api/public/network/usage", async (c) => {
      if (!isHub()) return c.json({ error: "not the accounting hub" }, 404);
      const who = peerAuth.authenticate(c.req.header("authorization"));
      if (who.error) return c.json({ error: who.error }, who.status);
      if (!String(who.userId).startsWith("net-")) return c.json({ error: "network members only" }, 403);
      if (Number(c.req.header("content-length") || 0) > 2 * 1024 * 1024) return c.json({ error: "too large" }, 413);
      const body = await c.req.json().catch(() => ({}));
      const report = cleanReport(body?.report, now());
      if (!report) return c.json({ error: "bad report" }, 400);
      // A member reports for itself only: the token it holds was made for its own address.
      // (or the one it moved from: the token stays named after its old address, network.memberIs)
      const same = network?.memberIs ? await network.memberIs(who.userId, report.install) : `net-${agentId(report.install)}`.slice(0, 41) === who.userId;
      if (!same) return c.json({ error: "report for another install" }, 403);
      keep(report, who.label);
      check().catch((e) => log.error?.(`[accounting] check: ${e.message}`));
      return c.json({ ok: true, company: companyFor(report.install), announcement: announcement() });
    });
  }
  // The hub reads this install's report (and says what it knows of it: company accounts, announcement).
  function pullRoutes(app, peerAuth) {
    app.post("/api/public/network/usage-pull", async (c) => {
      if (isHub()) return c.json({ error: "the hub pulls, it is not pulled" }, 404);
      const who = peerAuth.authenticate(c.req.header("authorization"));
      if (who.error) return c.json({ error: who.error }, who.status);
      const hub = String(supportHost() || "").toLowerCase();
      const fromHub = hub && (network?.memberIs ? await network.memberIs(who.userId, hub) : `net-${agentId(hub)}`.slice(0, 41) === who.userId);
      if (!fromHub) return c.json({ error: "only the hub pulls" }, 403);
      const body = await c.req.json().catch(() => ({}));
      // The past, a window at a time (hub's backfill): the buckets of [from, to) from this install's own database.
      if (body?.backfill) {
        const day = (v) => (/^\d{4}-\d\d-\d\d$/.test(String(v || "")) ? Date.parse(`${v}T00:00:00Z`) : NaN);
        const from = day(body.backfill.from);
        const to = day(body.backfill.to);
        if (!usageRows || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 15 * DAY) return c.json({ error: "bad backfill window (days, at most 15)" }, 400);
        const rows = await usageRows(new Date(from).toISOString(), new Date(to).toISOString());
        return c.json({ ok: true, install: hostOf(`https://${String(selfHost() || "")}`), first: firstUsageAt(), rows: rows.length, history: historyBuckets(rows, { hoursFrom: from, daysFrom: from, to }) });
      }
      const report = await collectOnce();
      if (!report?.install) return c.json({ error: "this install has no public address" }, 503);
      if (body?.company && Array.isArray(body.company.accounts)) store.setKv(KV_COMPANY, body.company);
      if (body && "announcement" in body) store.setKv(KV_ANNOUNCEMENT, cleanAnnouncement(body.announcement, now()));
      store.setKv(KV_PULLED_AT, now().toISOString());
      return c.json({ ok: true, report });
    });
  }
  // The hub's push of a new announcement (or its removal) to a member.
  function announceRoutes(app, peerAuth) {
    app.post("/api/public/network/announcement", async (c) => {
      if (isHub()) return c.json({ error: "the hub announces, it is not told" }, 400);
      const who = peerAuth.authenticate(c.req.header("authorization"));
      if (who.error) return c.json({ error: who.error }, who.status);
      const hub = String(supportHost() || "").toLowerCase();
      const fromHub = hub && (network?.memberIs ? await network.memberIs(who.userId, hub) : `net-${agentId(hub)}`.slice(0, 41) === who.userId);
      if (!fromHub) return c.json({ error: "only the hub announces" }, 403);
      const body = await c.req.json().catch(() => ({}));
      store.setKv(KV_ANNOUNCEMENT, cleanAnnouncement(body?.announcement, now()));
      return c.json({ ok: true });
    });
  }
  const announcement = () => cleanAnnouncement(store.getKv(KV_ANNOUNCEMENT), now());
  // Tell every connected member now; the usage answers carry it again for the ones that were off.
  async function pushAnnouncement(a) {
    const members = (network?.list?.() || []).filter((m) => m.connected);
    const results = await Promise.all(members.map((m) => network.post(m.id, "/api/public/network/announcement", { announcement: a }).then((r) => Boolean(r?.ok)).catch(() => false)));
    return { sent: results.filter(Boolean).length, members: members.length };
  }

  // The owner's own API, on the hub only (404 elsewhere: the page is not there).
  function ownerRoutes(api) {
    const hubOnly = (handler) => (c) => (isHub() ? handler(c) : c.json({ error: "accounting is on the maintainer's install only" }, 404));
    api.get(
      "/api/accounting",
      hubOnly(async (c) => {
        const f = fleet();
        const list = reports();
        const r = roster(list);
        const coverage = fleetCoverage(list, r, { now: now() });
        const alerts = [...fleetAlerts(f, { ...thresholds(), now: now() }), ...coverageAlerts(coverage, r, { now: now() })];
        const hs = hourlyState();
        return c.json({
          ...f,
          roster: r,
          coverage,
          candidates: rosterCandidates(list, r, { now: now() }),
          alerts,
          history: history().slice(0, 50),
          labels: labels(),
          hourly: {
            enabled: hs.enabled !== false,
            lastAt: hs.lastAt || null,
            lastHourKey: hs.lastHourKey || null,
            chat: hs.chatId || null,
            topicId: hs.topicId || null,
            everyHours: Number(hs.everyHours) || 1,
            preview: formatCompanyCompact(f, usageHistory, { now: now() }),
          },
        });
      }),
    );
    // The permanent record (usage-history.mjs): per day, install and account, and per model; ?from=&to= (UTC days), ?install=.
    api.get(
      "/api/accounting/history",
      hubOnly(async (c) => {
        if (!usageHistory) return c.json({ error: "history is not kept on this install" }, 404);
        const day = (v) => (/^\d{4}-\d\d-\d\d$/.test(String(v || "")) ? String(v) : undefined);
        const q = { from: day(c.req.query("from")), to: day(c.req.query("to")), install: c.req.query("install") || undefined };
        return c.json({ coverage: usageHistory.coverage(), daily: usageHistory.daily(q), models: c.req.query("models") === "0" ? [] : usageHistory.models(q) });
      }),
    );
    // The past: POST starts reading every install's older usage into the record (in the background, one install at a time);
    // GET says where it is. body: { from: "YYYY-MM-DD", to?: "YYYY-MM-DD", install?: host }.
    api.post(
      "/api/accounting/backfill",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        const day = (v) => (/^\d{4}-\d\d-\d\d$/.test(String(v || "")) ? String(v) : undefined);
        if (!usageHistory) return c.json({ error: "history is not kept on this install" }, 404);
        if (backfilling) return c.json({ started: false, running: true, status: kv(KV_BACKFILL, {}) });
        backfill({ from: day(body.from), to: day(body.to), install: typeof body.install === "string" ? body.install.toLowerCase() : null }).catch((e) => log.error?.(`[accounting] backfill: ${e.message}`));
        return c.json({ started: true, status: kv(KV_BACKFILL, {}) });
      }),
    );
    api.get(
      "/api/accounting/backfill",
      hubOnly(async (c) => c.json({ running: Boolean(backfilling), status: kv(KV_BACKFILL, {}), coverage: usageHistory ? usageHistory.coverage() : null })),
    );
    api.post(
      "/api/accounting/hourly",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        if (body?.action === "send") {
          const res = await sendHourly({ force: true });
          return c.json(res, res.ok ? 200 : 500);
        }
        if (body?.action === "send_members") {
          const res = await sendMemberDigests({ only: Array.isArray(body.only) ? body.only.map(String) : null });
          return c.json({ ok: true, ...res });
        }
        if (body.members && typeof body.members === "object" && !Array.isArray(body.members)) {
          // install host -> {id, user}: who gets his group's usage from the bot.
          const next = {};
          for (const [host, who] of Object.entries(body.members)) {
            if (!/^[a-z0-9.-]{3,80}$/i.test(host) || !/^\d{5,20}$/.test(String(who?.id || ""))) return c.json({ ok: false, error: "members: {install: {id, user}}" }, 400);
            next[host.toLowerCase()] = { id: String(who.id), user: /^@[A-Za-z0-9_]{4,32}$/.test(String(who.user || "")) ? String(who.user) : null };
          }
          store.setKv(KV_HOURLY, { ...hourlyState(), members: next });
          return c.json({ ok: true, members: Object.keys(next).length });
        }
        if (Array.isArray(body.recipients)) {
          // Private chats the message goes to instead of any group ("me" = the owner's Saved Messages); [] = back to the old way.
          const list = body.recipients.map((r) => String(r).trim()).filter((r) => r === "me" || /^-?\d{5,20}$/.test(r) || /^@[A-Za-z0-9_]{4,32}$/.test(r));
          if (list.length !== body.recipients.length) return c.json({ ok: false, error: "each recipient must be me, a Telegram id or an @username" }, 400);
          store.setKv(KV_HOURLY, { ...hourlyState(), recipients: list });
          return c.json({ ok: true, recipients: list });
        }
        if ("chat" in body) {
          // The group the message goes to ("" = back to the owner's bot chat).
          const chat = String(body.chat || "").trim();
          if (chat && !/^-?\d{5,20}$/.test(chat)) return c.json({ ok: false, error: "chat must be a Telegram chat id" }, 400);
          const every = body.everyHours == null ? undefined : Math.min(24, Math.max(1, Math.round(Number(body.everyHours)) || 1));
          const next = { ...hourlyState(), chatId: chat || null, ...(every ? { everyHours: every } : {}) };
          if (!chat) next.topicId = null;
          // topic: a name makes a new forum topic in that group (the bot must be an admin who may manage topics); topicId reuses one.
          if (chat && body.topic && createTopic) {
            try {
              next.topicId = await createTopic(chat, String(body.topic));
            } catch (e) {
              return c.json({ ok: false, error: `topic not created: ${str(e?.message, 160)}` }, 502);
            }
          } else if (chat && body.topicId != null) next.topicId = Number(body.topicId) || null;
          store.setKv(KV_HOURLY, next);
          return c.json({ ok: true, chat: chat || null, topicId: next.topicId ?? null, everyHours: every ?? next.everyHours ?? 1 });
        }
        if ("enabled" in body) {
          const hs = hourlyState();
          const enabled = Boolean(body.enabled);
          store.setKv(KV_HOURLY, { ...hs, enabled });
          return c.json({ ok: true, enabled });
        }
        return c.json({ ok: true, preview: formatCompanyCompact(fleet(), usageHistory, { now: now() }) });
      }),
    );
    api.post(
      "/api/accounting/refresh",
      hubOnly(async (c) => {
        await pushOnce().catch((e) => log.error?.(`[accounting] own report: ${e.message}`));
        // The button now reads every install, not only this one (it used to refresh the hub's own report).
        const pulled = await pullAll().catch((e) => ({ ok: false, reason: str(e?.message, 120), failed: [] }));
        return c.json({ ok: true, ...pulled });
      }),
    );
    api.get("/api/accounting/names", hubOnly((c) => c.json({ names: kv(KV_NAMES, {}) })));
    api.put(
      "/api/accounting/names",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        // { install, name } sets one (empty name clears it); { names: { install: name } } sets many.
        const given = body.names && typeof body.names === "object" ? body.names : body.install ? { [body.install]: body.name } : {};
        const all = kv(KV_NAMES, {});
        for (const [install, raw] of Object.entries(given)) {
          const host = str(install, 120).toLowerCase();
          if (!/^[a-z0-9.-]+$/.test(host)) continue;
          const name = str(raw, 80).trim();
          if (name) all[host] = name;
          else delete all[host];
        }
        store.setKv(KV_NAMES, all);
        return c.json({ names: all });
      }),
    );
    api.put(
      "/api/accounting/labels",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        // The account id when there is one (it holds for every token of that account), else the fingerprints.
        const asked = ORG.test(String(body.org || "")) ? [body.org] : Array.isArray(body.fingerprints) ? body.fingerprints : [body.fingerprint];
        const fps = asked.filter((f) => ORG.test(String(f || "")) || /^[0-9a-f]{12}$|^login$/.test(String(f || "")));
        if (!fps.length) return c.json({ error: "account id or fingerprint required" }, 400);
        const all = labels();
        const name = str(body.name, 40).trim();
        for (const f of fps) {
          if (name) all[f] = name;
          else delete all[f];
        }
        store.setKv(KV_LABELS, all);
        return c.json({ labels: all });
      }),
    );
    // The bar on top of every page, on every install; set and cleared on the hub only.
    api.get("/api/announcement", (c) => c.json({ announcement: announcement(), canEdit: isHub() }));
    api.put(
      "/api/announcement",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        const hours = Number(body.hours);
        const a = cleanAnnouncement({
          id: crypto.randomBytes(6).toString("hex"),
          text: body.text,
          level: body.level,
          at: now().toISOString(),
          until: Number.isFinite(hours) && hours > 0 ? new Date(now().getTime() + Math.min(hours, 24 * 90) * 3600_000).toISOString() : null,
        }, now());
        if (!a) return c.json({ error: "text required" }, 400);
        store.setKv(KV_ANNOUNCEMENT, a);
        return c.json({ announcement: a, ...(await pushAnnouncement(a)) });
      }),
    );
    api.delete(
      "/api/announcement",
      hubOnly(async (c) => {
        store.setKv(KV_ANNOUNCEMENT, null);
        return c.json({ announcement: null, ...(await pushAnnouncement(null)) });
      }),
    );
    // Pin an account into the company roster (include: true), keep it out (false), or back to the rule (null).
    api.put(
      "/api/accounting/roster",
      hubOnly(async (c) => {
        const body = await c.req.json().catch(() => ({}));
        if (!ORG.test(String(body.org || ""))) return c.json({ error: "account id (org) required" }, 400);
        const o = rosterOverrides();
        const add = new Set(Array.isArray(o.add) ? o.add : []);
        const drop = new Set(Array.isArray(o.drop) ? o.drop : []);
        add.delete(body.org);
        drop.delete(body.org);
        if (body.include === true) add.add(body.org);
        else if (body.include === false) drop.add(body.org);
        store.setKv(KV_ROSTER, { add: [...add], drop: [...drop] });
        return c.json({ roster: roster() });
      }),
    );
  }

  function start() {
    const tick = () => pushOnce().catch((e) => log.error?.(`[accounting] report: ${e.message}`));
    setTimeout(tick, 90_000).unref?.();
    setInterval(tick, PUSH_MS).unref?.();
    // The hub reads every install itself (a member's own push is only the fallback).
    const pull = () => pullAll().catch((e) => log.error?.(`[accounting] pull: ${e.message}`));
    setTimeout(pull, 120_000).unref?.();
    setInterval(pull, PUSH_MS).unref?.();
    // The hub also looks again between reports (a window crossing a line, an install going quiet).
    setInterval(() => check().catch(() => {}), PUSH_MS).unref?.();
    // Check every minute on the hub so the hourly digest lands cleanly at the top of each local hour.
    setTimeout(() => sendHourly().catch(() => {}), 120_000).unref?.();
    setInterval(() => sendHourly().catch(() => {}), 60_000).unref?.();
    // Someone asked to press Start gets his report within minutes of doing it, not at the next digest hour.
    setInterval(() => {
      const st = hourlyState();
      const waiting = Object.entries(st.members || {}).filter(([, who]) => st.invited?.[String(who?.id)]).map(([host]) => host);
      if (waiting.length) sendMemberDigests({ only: waiting }).catch(() => {});
    }, 5 * 60_000).unref?.();
  }

  return { isHub, pushOnce, pullAll, backfill, check, sendHourly, sendMemberDigests, fleet, reports, keep, routes: (app, peerAuth) => { routes(app, peerAuth); announceRoutes(app, peerAuth); pullRoutes(app, peerAuth); }, ownerRoutes, start, announcement };
}
