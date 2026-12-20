import { t } from "./i18n.js";

// Raw socket errors («connect ENOENT /run/griffin/broker.sock», ECONNREFUSED …) in plain words for the
// screen. missing: the optional tools add-on (the broker) is not installed here — a setup step, not an
// outage. Anything unrecognised comes back as it was.
export function netError(message) {
  const text = String(message || "");
  if (/broker\.sock|ENOENT\S*\s+\S*\.sock/i.test(text)) return { missing: true, text: t("افزونهٔ ابزارها (کارگزار) روی این سرور اجرا نمی‌شود") };
  if (/ECONNREFUSED/.test(text)) return { text: t("سرویس بالا نیست (اتصال رد شد)") };
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return { text: t("آدرس پیدا نشد") };
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return { text: t("جواب نداد (زمانش تمام شد)") };
  if (/ECONNRESET|EPIPE|socket hang up/i.test(text)) return { text: t("اتصال وسط کار قطع شد") };
  if (/fetch failed|Failed to fetch|NetworkError/i.test(text)) return { text: t("شبکه در دسترس نیست") };
  return { text };
}
