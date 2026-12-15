import { lang, t } from "./i18n.js";
// Shaping for Settings → «مصرف توکن» (GET /api/usage/tokens), from Karsara.

export function formatTokens(n) {
  n = Number(n) || 0;
  const short = (v, unit) => `${v.toFixed(v >= 100 ? 0 : 1).replace(/\.0$/, "")}${unit}`;
  if (n >= 1e9) return short(n / 1e9, "B");
  if (n >= 1e6) return short(n / 1e6, "M");
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

// Models by total over the window, biggest first: the stacking order of every day's bar and the
// colour each model keeps.
export function modelOrder(days) {
  const totals = new Map();
  for (const day of days) for (const [model, tokens] of Object.entries(day.byModel || {})) totals.set(model, (totals.get(model) || 0) + tokens);
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([model]) => model);
}

// One bar per day: its height relative to the busiest day, and its segments as shares of the day.
export function dayBars(days, order) {
  const max = Math.max(0, ...days.map((d) => d.total || 0));
  return days.map((day) => ({
    date: day.date,
    total: day.total || 0,
    height: max ? (day.total || 0) / max : 0,
    segments: order
      .map((model, index) => ({ model, index, tokens: day.byModel?.[model] || 0 }))
      .filter((s) => s.tokens > 0)
      .map((s) => ({ ...s, share: s.tokens / day.total })),
  }));
}

// Which of `count` day columns carry a date label: about eight, evenly spaced, counted back from
// today so the last column is always labelled and never crowded by its neighbour.
export function labelledDays(count) {
  const every = Math.max(1, Math.ceil(count / 8));
  return (index) => (count - 1 - index) % every === 0;
}

// Clean Y-axis top value (e.g. 420k -> 500k, 1.3M -> 1.5M) so gridlines carry readable round ticks.
export function niceAxisMax(max) {
  const v = Number(max) || 0;
  if (v <= 0) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  const scaled = v / pow;
  let nice = 10;
  if (scaled <= 1) nice = 1;
  else if (scaled <= 1.2) nice = 1.2;
  else if (scaled <= 1.5) nice = 1.5;
  else if (scaled <= 2) nice = 2;
  else if (scaled <= 3) nice = 3;
  else if (scaled <= 4) nice = 4;
  else if (scaled <= 5) nice = 5;
  else if (scaled <= 6) nice = 6;
  else if (scaled <= 8) nice = 8;
  const out = nice * pow;
  return out < 4 ? 4 : Math.ceil(out);
}

export function axisTicks(max, steps = 3) {
  const top = niceAxisMax(max);
  const out = [];
  for (let i = steps; i >= 0; i--) out.push(Math.round((top * i) / steps));
  return out;
}

export function dayFresh(d) {
  if (!d) return 0;
  if (typeof d.fresh === "number") return d.fresh;
  return (Number(d.input) || 0) + (Number(d.output) || 0) + (Number(d.cacheWrite) || 0);
}

export function chartBars(days = [], order = [], metric = "fresh") {
  const valueOfDay = (d) => {
    if (metric === "turns") return Number(d.turns) || 0;
    if (metric === "total") return Number(d.total) || 0;
    return dayFresh(d);
  };
  const mapOfDay = (d) => {
    if (metric === "turns") return d.turnsByModel || null;
    if (metric === "total") return d.byModel || null;
    if (d.freshByModel) return d.freshByModel;
    const total = Number(d.total) || 0;
    const fresh = dayFresh(d);
    if (!total || !fresh || !d.byModel) return null;
    const ratio = fresh / total;
    const scaled = {};
    for (const [k, v] of Object.entries(d.byModel)) scaled[k] = Math.round((Number(v) || 0) * ratio);
    return scaled;
  };
  const rawMax = Math.max(0, ...days.map(valueOfDay));
  const axisMax = rawMax > 0 ? niceAxisMax(rawMax) : 0;
  const ticks = rawMax > 0 ? axisTicks(rawMax, 3) : [0];
  const bars = days.map((day) => {
    const value = valueOfDay(day);
    const total = Number(day.total) || 0;
    const fresh = dayFresh(day);
    const heightPct = axisMax > 0 && value > 0 ? Math.max(2, (value / axisMax) * 100) : 0;
    const map = mapOfDay(day);
    const segments = [];
    if (map && value > 0) {
      let accounted = 0;
      for (let index = 0; index < order.length; index++) {
        const model = order[index];
        const v = Number(map[model]) || 0;
        if (!v) continue;
        accounted += v;
        segments.push({ model, index, tokens: v, share: v / value });
      }
      const rest = Math.max(0, value - accounted);
      if (rest > 0) segments.push({ model: "other", index: order.length, tokens: rest, share: rest / value });
    } else if (value > 0) {
      segments.push({ model: "other", index: order.length, tokens: value, share: 1 });
    }
    return {
      date: day.date,
      value,
      total,
      fresh,
      input: Number(day.input) || 0,
      output: Number(day.output) || 0,
      cacheWrite: Number(day.cacheWrite) || 0,
      cacheRead: Number(day.cacheRead) || 0,
      turns: Number(day.turns) || 0,
      cost: Number(day.cost) || 0,
      heightPct,
      segments,
    };
  });
  return { rawMax, axisMax, ticks, bars };
}

export function formatDayCalendar(isoDate, style = "short", currentLang = lang) {
  if (!isoDate) return "";
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  if (currentLang === "en") {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: style === "full" ? "short" : undefined,
      month: "short",
      day: "numeric",
    }).format(d);
  }
  try {
    return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
      timeZone: "UTC",
      weekday: style === "full" ? "long" : undefined,
      month: "short",
      day: "numeric",
    }).format(d);
  } catch {
    return isoDate.slice(5).replace("-", "/");
  }
}

// The token count under an answer in the Karsara skin, as Karsara writes it (its usage-format.js):
// everything billed (the timeline's total: input, cache writes and reads, output), «۳.۶M توکن» (the
// skin's font draws the digits Persian); the split on hover, input counting the cache writes.
// Nothing when the run billed nothing. A usage folded before `total` existed: the sum.
export function answerTokens(usage) {
  const n = (v) => Number(v) || 0;
  const total = usage?.total != null ? n(usage.total) : n(usage?.input) + n(usage?.cached) + n(usage?.output);
  if (!total) return null;
  usage = { ...usage, input: Math.max(0, total - n(usage.cached) - n(usage.output)) };
  const trim = (v) => String(Number(v.toFixed(1)));
  const short = total >= 1e9 ? `${trim(total / 1e9)}B` : total >= 1e6 ? `${trim(total / 1e6)}M` : total >= 1e3 ? `${trim(total / 1e3)}k` : String(Math.round(total));
  const en = (v) => n(v).toLocaleString("en-US");
  return { label: t("{n} توکن", { n: short }), title: t("ورودی {input} · از کش {cached} · خروجی {output}", { input: en(usage.input), cached: en(usage.cached), output: en(usage.output) }) };
}

// Plan limits and the Z.ai quota (GET /api/usage/limits, /api/usage/zai). Under a day the reset is a countdown, further away a weekday and clock time.
const DAYS = [t("یکشنبه"), t("دوشنبه"), t("سه‌شنبه"), t("چهارشنبه"), t("پنجشنبه"), t("جمعه"), t("شنبه")];
export function formatReset(iso, now = new Date()) {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return "";
  const ms = at.getTime() - now.getTime();
  if (ms <= 0) return t("بازنشانی به‌زودی");
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const parts = [];
    if (h) parts.push(t("{n} ساعت", { n: h }));
    if (m || !h) parts.push(t("{n} دقیقه", { n: m }));
    return t("بازنشانی تا {time}", { time: parts.join(t(" و ")) });
  }
  const hh = at.getHours();
  return t("بازنشانی {day} {clock} {half}", { day: DAYS[at.getDay()], clock: `${hh % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")}`, half: hh < 12 ? t("صبح") : t("عصر") });
}

const PLANS = { ultra: "Ultra", max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise" };
export const planName = (plan) => (plan ? PLANS[plan] || plan : "");

export function limitLabel(row) {
  if (row.label === "session") return t("محدودیت ۵ ساعته");
  if (row.label === "weekly") return t("هفتگی · همهٔ مدل‌ها");
  return t("هفتگی · {model}", { model: row.model || "" });
}

// Why the plan limits are missing, in the owner's words (the server's reason is English).
export function limitsProblem(reason) {
  const r = String(reason || "");
  if (/do not apply/.test(r)) return t("این ورود سقف اشتراک ندارد (کلید API یا سرویس دیگر)؛ با اشتراک Claude وارد شو تا سقف‌ها دیده شوند.");
  if (/could not answer/.test(r)) return t("Claude Code جواب نداد؛ چند دقیقه بعد دوباره باز کن.");
  if (/no limit windows/.test(r)) return t("Claude Code عددی برنگرداند؛ بعد از اولین گفتگو با Claude دوباره ببین.");
  if (/not configured/.test(r)) return t("حساب Claude وصل نیست؛ در «موتورها» واردش شو.");
  return t("در دسترس نیست؛ کمی بعد دوباره باز کن.");
}

// ---- Daily per-chat breakdown (GET /api/usage/tokens?date=YYYY-MM-DD) ----

export const formatUsd = (n) => `$${Number(n || 0).toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2)}`;

// A calendar day as YYYY-MM-DD in the owner's zone (the server's `timeZone`), never the browser's UTC
// slice: at 00:30 in Tehran toISOString() still says yesterday.
export function dayKeyIn(date, timeZone) {
  const opts = { year: "numeric", month: "2-digit", day: "2-digit" };
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, ...opts }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...opts }).format(date);
  }
}

// YYYY-MM-DD ± n calendar days (done on the key itself, so no zone or clock change can skip a day).
export function addDaysToKey(key, n) {
  const d = new Date(`${key}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function quickDays(now, timeZone) {
  const today = dayKeyIn(now, timeZone);
  return { today, yesterday: addDaysToKey(today, -1), dayBefore: addDaysToKey(today, -2) };
}

const pctLabel = (p) => (p > 0 && p < 1 ? "<1%" : `${Math.round(p || 0)}%`);

// The day's report as plain lines for a messenger (a numbered list, not a Markdown table: tables fall
// apart on a phone). `day` is the server's { date, totals, chats }, chats biggest first.
export function dayReportText(day, { max = 30 } = {}) {
  if (!day) return "";
  const totals = day.totals || {};
  const chats = day.chats || [];
  const lines = [t("گزارش مصرف روز {date}", { date: day.date })];
  if (!chats.length) {
    lines.push(t("در این روز مصرفی ثبت نشده است."));
    return lines.join("\n");
  }
  lines.push(
    t("جمع روز — کل (با کش): {total} | خالص: {fresh} | کش: {cache} | هزینه: {cost} ({n} چت فعال)", {
      total: formatTokens(totals.total),
      fresh: formatTokens(totals.fresh),
      cache: formatTokens(totals.cacheRead),
      cost: formatUsd(totals.cost),
      n: chats.length,
    }),
  );
  chats.slice(0, max).forEach((c, i) => {
    lines.push(
      t("{i}. {title} — {pct} | خالص: {fresh} (کل: {total}) | {cost} | {models} ({turns} نوبت)", {
        i: i + 1,
        title: c.title || String(c.chatId || "").slice(0, 8) || t("چت بدون نام"),
        pct: pctLabel(c.sharePct),
        fresh: formatTokens(c.fresh),
        total: formatTokens(c.total),
        cost: formatUsd(c.cost),
        models: (c.models || []).join(", ") || "—",
        turns: c.turns,
      }),
    );
  });
  if (chats.length > max) lines.push(t("… و {n} چت دیگر", { n: chats.length - max }));
  return lines.join("\n");
}
