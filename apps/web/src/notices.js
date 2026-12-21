// The words of a notice. Which notices there are, in what order, and which a person closed is the
// server's (apps/server/src/notices.mjs, GET /api/notices): every tab and device draws the same list,
// and a close in one goes to all (owner 2026-12-21: «این نوتیفیکیشن ها رو سرور سایدشون کن… تو یه تب
// میبندیم تو یه تب دیگه بازه»). This file only says each one in this page's language.
//
// A notice from the server: { id, v, kind, severity, tone, icon, href | run, later, transient, data }.
import { num, t } from "./i18n.js";
import { engineAlerts, hostText } from "./host-health.js";

// /api/stream said this person's list changed (api.js raises it); Settings → حساب after every 2FA load.
export const NOTICES_EVENT = "griffin:notices";
export const TWO_STEP_EVENT = "griffin:2fa-state";

const KIND = { telegram_bot: t("ربات تلگرام"), bale_bot: t("ربات بله"), telegram_account: t("اکانت تلگرام") };

/** { title (≤ 6 words), body (one line), label (the action's) } for a notice, or null for an unknown kind. */
export function noticeText(n) {
  const d = n?.data || {};
  switch (n?.kind) {
    case "setup":
      return { title: t("یک مدل وصل کنید"), body: t("بدون مدل، دستیار نمی‌تواند جواب بدهد."), label: t("وصل کردن مدل") };
    case "engine": {
      const [a] = engineAlerts(d.none ? { usable: false, engines: [] } : { usable: true, meanwhile: d.meanwhile, engines: [d] });
      return a ? { title: a.text, body: a.short || a.detail, label: t("موتورها") } : null;
    }
    case "host": {
      const a = hostText(d);
      return { title: a.text, body: a.detail, label: t("جزئیات") };
    }
    case "integration":
      return { title: t("{kind} وصل نیست", { kind: KIND[d.kind] || d.kind }), body: d.name || "", label: t("وصل کردن") };
    case "announcement": {
      const [first, ...rest] = String(d.text || "").trim().split("\n");
      return { title: first, body: rest.join(" ").trim(), label: "" };
    }
    case "update":
      return { title: d.failed ? t("آپدیت نصب نشد") : t("نسخهٔ تازه آماده است"), body: d.changes ? t("{n} تغییر", { n: num(d.changes) }) : "", label: t("ببینید") };
    case "tip":
      return { title: t("پیشنهاد تنظیم"), body: [d.title, d.value].filter(Boolean).join(t(": ")), label: t("ببینید") };
    case "2fa":
      return { title: t("ورود دومرحله‌ای را روشن کنید"), body: t("تا توکن لورفته به‌تنهایی کسی را وارد نکند"), label: t("روشن کردن") };
    case "push":
      return { title: t("وقتی کار تمام شد خبرتان کنیم؟"), body: "", label: t("روشن کن") };
    default:
      return null;
  }
}

// The old announcement bar kept its ✕ in this browser only; Notices.jsx carries it to the server once,
// so an announcement closed before stays closed.
export const LEGACY_ANNOUNCEMENT_KEY = "griffin.announcement.closed";
