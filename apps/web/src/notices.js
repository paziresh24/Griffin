// Every notice the app can raise, as one list (owner 2026-12-21: «۵-۶ تا آلرت با طراحی‌های مختلف رو هم
// بودن… نمیشه بستشون»). Pure: the sources go in (what the existing endpoints answered), a sorted list
// comes out; components/Notices.jsx fetches the sources once for the whole page and draws the list in
// two places only — the bell in the sidebar (all of it) and one line on the home page (the first).
//
// A notice: { id, v, severity: "blocking" | "action" | "info", icon, title (≤ 6 words), body (one line),
//   action: { label, href } | { label, run }, later (ms a «بعداً» puts it off, or 0), transient }.
// ✕ closes it for this version `v` (a new release, a new announcement comes back); a transient one
// (a limit, a full disk) is closed while its condition lasts and comes back the next time it happens.
// «بعداً» puts it off for `later` ms. Blocking (no engine at all) is never closed: the home page *is* it.
import { num, t } from "./i18n.js";
import { engineAlerts, hostAlerts } from "./host-health.js";

// Settings → حساب (TwoStep.jsx) raises it after every load, so the 2FA notice goes the moment it is on.
export const TWO_STEP_EVENT = "griffin:2fa-state";

const RANK = { blocking: 0, action: 1, info: 2 };
const DAY = 86_400_000;
// A transient notice closed with ✕ is forgotten once its condition has been gone this long (a limit
// that lapses for a moment and comes back is still the same one).
export const TRANSIENT_GRACE_MS = 30 * 60_000;
const DOWN = new Set(["error", "unavailable", "stopped"]);
const KIND = { telegram_bot: t("ربات تلگرام"), bale_bot: t("ربات بله"), telegram_account: t("اکانت تلگرام") };

/** The notices from what the sources answered (null = not read / not offered). */
export function buildNotices(s = {}) {
  const out = [];
  const owner = !s.member;
  if (owner && s.setup?.needsEngine) {
    out.push({ id: "engine", v: "1", severity: "blocking", icon: "engine", title: t("یک مدل وصل کنید"), body: t("بدون مدل، دستیار نمی‌تواند جواب بدهد."), action: { label: t("وصل کردن مدل"), href: "#/setup/engine" } });
  }
  if (owner) {
    // «هیچ موتوری آماده نیست» is the blocking step above when nothing is connected at all.
    for (const a of engineAlerts(s.engines).filter((x) => !(s.setup?.needsEngine && x.key === "engines:none"))) {
      out.push({ id: `engine:${a.key}`, v: a.sig || a.key, severity: "action", tone: a.level, icon: "engine", title: a.text, body: a.short || a.detail, action: { label: t("موتورها"), href: "#/settings/providers" }, transient: true });
    }
    for (const a of hostAlerts(s.host, { cpuStreak: s.cpuStreak || 0 })) {
      out.push({ id: `host:${a.key}`, v: a.sig || a.key, severity: "action", tone: a.level, icon: "host", title: a.text, body: a.detail, action: { label: t("جزئیات"), href: "#/settings/health" }, transient: true });
    }
    for (const i of s.integrations || []) {
      if (!i.enabled || !DOWN.has(i.status?.state)) continue;
      out.push({ id: `integration:${i.id}`, v: "down", severity: "action", tone: "warn", icon: "link", title: t("{kind} وصل نیست", { kind: KIND[i.kind] || i.kind }), body: i.name || "", action: { label: t("وصل کردن"), href: "#/settings/connections" }, later: DAY, transient: true });
    }
    const a = s.announcement;
    if (a?.id && a.text) {
      const [first, ...rest] = String(a.text).trim().split("\n");
      out.push({ id: "announcement", v: String(a.id), severity: a.level === "critical" ? "action" : "info", tone: a.level === "critical" ? "danger" : a.level === "warn" ? "warn" : "info", icon: "megaphone", title: first, body: rest.join(" ").trim(), action: null });
    }
    const u = s.update;
    if (u?.available?.commit && !u.requested && u.status?.state !== "installing") {
      const n = (u.available.changes || []).length;
      out.push({ id: "update", v: u.available.commit, severity: "info", icon: "update", title: u.status?.state === "failed" ? t("آپدیت نصب نشد") : t("نسخهٔ تازه آماده است"), body: n ? t("{n} تغییر", { n: num(n) }) : "", action: { label: t("ببینید"), href: "#/settings/health" }, later: 3 * DAY });
    }
    const tip = s.nudge;
    if (tip?.rule) {
      out.push({ id: `tip:${tip.rule}`, v: "1", severity: "info", icon: "tip", title: t("پیشنهاد تنظیم"), body: [tip.title, tip.valueLabel].filter(Boolean).join(t(": ")), action: { label: t("ببینید"), href: `#/settings/${tip.section}${tip.focus ? `/${tip.focus}` : ""}` }, tipRule: tip.rule });
    }
  }
  // Offered, never forced (when the install requires it, sign-in itself asks for it): once, closable.
  if (s.twoStep && !s.twoStep.failed && !s.twoStep.enabled) {
    out.push({ id: "2fa", v: "1", severity: "info", icon: "shield", title: t("ورود دومرحله‌ای را روشن کنید"), body: t("تا توکن لورفته به‌تنهایی کسی را وارد نکند"), action: { label: t("روشن کردن"), href: "#/settings/account" } });
  }
  if (s.push) {
    out.push({ id: "push", v: "1", severity: "info", icon: "bell", title: t("وقتی کار تمام شد خبرتان کنیم؟"), body: "", action: { label: t("روشن کن"), run: "push" } });
  }
  // On a first run (nothing connected) only the blocking step and real trouble: no nudges stacked on it.
  const blocked = out.some((n) => n.severity === "blocking");
  return out.filter((n) => !blocked || n.severity !== "info").sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.tone === "danger") - (a.tone === "danger"));
}

/** Whether a stored entry hides this notice now: closed for its version, or put off until later. */
export const hidden = (n, entry, now = Date.now()) => Boolean(entry && ((entry.v != null && entry.v === n.v) || (entry.until && entry.until > now)));

/** The notices to show: not closed, not put off. The blocking one always shows. */
export const visibleNotices = (list, dismissed = {}, now = Date.now()) => list.filter((n) => n.severity === "blocking" || !hidden(n, dismissed[n.id], now));

/**
 * The stored entries to drop or refresh for transient notices: a closed one whose condition has been
 * gone TRANSIENT_GRACE_MS is forgotten (so it shows the next time); one still active gets its `t`
 * moved forward (at most every 10 minutes). Only call once every source has answered.
 */
export function transientChanges(list, dismissed = {}, now = Date.now()) {
  const active = new Map(list.filter((n) => n.transient).map((n) => [n.id, n]));
  const out = [];
  for (const [id, entry] of Object.entries(dismissed)) {
    if (entry?.t == null) continue;
    const n = active.get(id);
    if (!n || n.v !== entry.v) {
      // A login that expired, an account blocked: stays so until a person acts; a blip is not «over».
      const grace = /:(auth|blocked|license)$/.test(entry.v || "") ? DAY : TRANSIENT_GRACE_MS;
      if (now - entry.t > grace) out.push({ id, forget: true });
    } else if (now - entry.t > 10 * 60_000) out.push({ id, v: entry.v, t: now });
  }
  return out;
}

/** What ✕ stores for a notice. */
export const closeEntry = (n, now = Date.now()) => (n.transient ? { v: n.v, t: now } : { v: n.v });
