import { locale, num, t } from "./i18n.js";

// Elapsed time written in full, as shown when the pointer rests on a message: «۲ ساعت و ۳ دقیقه
// پیش» — two units at most, never abbreviated (the sidebar's short «۲ ساعت» is a different job).
const fa = (n) => n.toLocaleString(locale);
const exactFormatter = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium" });
const clockFormatter = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
const persianYearFormatter = new Intl.DateTimeFormat("fa-IR-u-nu-latn", { year: "numeric" });
const dayFormatter = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
const dateFormatter = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });

/**
 * A server time as a Date. SQLite's «2026-12-18 07:30:00» (and an ISO time with no zone) is UTC: read
 * as the browser's local time it landed 3.5 hours off in Tehran (audit 12-17: SidebarOneList, Work).
 * Numbers are epoch ms (or seconds when small).
 */
export function parseStamp(stamp) {
  if (stamp == null || stamp === "") return null;
  if (stamp instanceof Date) return Number.isNaN(stamp.getTime()) ? null : stamp;
  if (typeof stamp === "number") {
    const at = new Date(stamp < 1e12 ? stamp * 1000 : stamp);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  let text = String(stamp).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) text = `${text.replace(" ", "T")}Z`;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function fullAgo(stamp, now = new Date()) {
  const at = parseStamp(stamp)?.getTime() ?? NaN;
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor(Math.max(0, now.getTime() - at) / 60_000);
  if (minutes < 1) return t("چند لحظه پیش");
  if (minutes < 60) return t("{n} دقیقه پیش", { n: num(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60
    ? t("{h} ساعت و {m} دقیقه پیش", { h: num(hours), m: num(minutes % 60) })
    : t("{n} ساعت پیش", { n: num(hours) });
  const days = Math.floor(hours / 24);
  if (days < 30 && hours % 24) return t("{d} روز و {h} ساعت پیش", { d: num(days), h: num(hours % 24) });
  return t("{n} روز پیش", { n: num(days) });
}

// The exact local date and time (weekday, date, seconds), for the tooltip on every time label.
export function exactTime(stamp) {
  const at = parseStamp(stamp);
  if (!at || Number.isNaN(at.getTime())) return "";
  return exactFormatter.format(at);
}

// When, as a clock — the time itself, the exact one on hover — rather than «۳ دقیقه پیش»:
// today «۱۴:۰۳», yesterday «دیروز ۱۴:۰۳», this year «۲۱ مهر ۱۴:۰۳», else «۲۱ مهر ۱۴۰۴».
export function clockLabel(stamp, now = new Date()) {
  const at = parseStamp(stamp);
  if (!at || Number.isNaN(at.getTime())) return "";
  const clock = clockFormatter.format(at);
  if (at.toDateString() === now.toDateString()) return clock;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return t("دیروز {clock}", { clock });
  return persianYearFormatter.format(at) === persianYearFormatter.format(now)
    ? `${dayFormatter.format(at)} ${clock}`
    : dateFormatter.format(at);
}

// A span of seconds in words («۴ دقیقه و ۳ ثانیه», compact «۴د ۳ث»; Work.jsx re-exports it).
export function formatDuration(seconds, { compact = false } = {}) {
  if (seconds < 60) return compact ? t("{fa}ث", { fa: fa(seconds) }) : t("{fa} ثانیه", { fa: fa(seconds) });
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (compact) return mins ? t("{h}س {m}د", { h: fa(hours), m: fa(mins) }) : t("{h}س", { h: fa(hours) });
    return mins ? t("{h} ساعت و {m} دقیقه", { h: fa(hours), m: fa(mins) }) : t("{h} ساعت", { h: fa(hours) });
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (compact) return rest ? t("{fa}د {fa2}ث", { fa: fa(minutes), fa2: fa(rest) }) : t("{fa}د", { fa: fa(minutes) });
  return rest ? t("{fa} دقیقه و {fa2} ثانیه", { fa: fa(minutes), fa2: fa(rest) }) : t("{fa} دقیقه", { fa: fa(minutes) });
}
