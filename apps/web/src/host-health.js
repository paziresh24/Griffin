import { locale, t } from "./i18n.js";
// The server's resources read at a glance (GET /api/host) and the engines' state: what is worth a
// notice (notices.js; owner 2026-10-18: «اگر منابع سرور خیلی درگیر بودن اعلام کنه»; later the same
// day: limits, spent credit, a filling disk there instead of the composer's gauge).
// Status colours only — never the install's palette: 74٪ CPU is orange whatever the brand is.

/** "ok" | "warn" | "danger" for a percentage (gauges, the context ring, the plan windows). */
export function loadLevel(percent) {
  const p = Number(percent);
  if (!Number.isFinite(p)) return "ok";
  return p >= 85 ? "danger" : p >= 60 ? "warn" : "ok";
}

// CPU jumps for a moment (a build, a test run): it is said only after this many readings in a row.
export const CPU_SUSTAIN = 3;
const fa = (n) => Math.round(Number(n) || 0).toLocaleString(locale);

// Each alert: a plain headline that names nothing (owner 2026-10-18: a red line naming the account
// read as «my main account is finished») and its detail, shown only when the alert is opened.
// Orange (warn) for what waits or slows down; red (danger) only for what is broken now.
const LOAD = t("منابع سرور زیر فشار است");

/** What is worth a notice now: [{ key, sig, level: "warn"|"danger", text, detail }]. cpuStreak =
 *  readings in a row the CPU was at 90٪ or more, including this one. Memory and disk are said at once. */
export function hostAlerts(host, { cpuStreak = 0 } = {}) {
  if (!host) return [];
  if (host.available === false) return [{ key: "down", level: "warn", text: t("منابع سرور خوانده نمی‌شود"), detail: t("برنامه نتوانست مصرف پردازنده، حافظه و دیسک سرور را بخواند.") }];
  const out = [];
  const cpu = host.cpu?.percent;
  if (Number(cpu) >= 90 && cpuStreak >= CPU_SUSTAIN) out.push({ key: "cpu", sig: "cpu", level: "warn", text: LOAD, detail: t("پردازندهٔ سرور چند دقیقه است {fa}٪ درگیر است؛ پاسخ‌ها ممکن است کند شوند.", { fa: fa(cpu) }) });
  const mem = host.memory?.percent;
  if (Number(mem) >= 90) out.push({ key: "memory", sig: `memory:${mem >= 97 ? "danger" : "warn"}`, level: mem >= 97 ? "danger" : "warn", text: LOAD, detail: t("حافظهٔ سرور {fa}٪ پر است؛ اگر پر شود برنامه‌ها بسته می‌شوند.", { fa: fa(mem) }) });
  const disk = host.disk?.percent;
  // From 85٪: a disk fills up quietly, and a full one stops the database.
  if (Number(disk) >= 85) out.push({ key: "disk", sig: `disk:${disk >= 97 ? "danger" : "warn"}`, level: disk >= 97 ? "danger" : "warn", text: t("دیسک سرور دارد پر می‌شود"), detail: t("دیسک سرور {fa}٪ پر است؛ وقتی پر شود گفتگوها و بکاپ‌ها ذخیره نمی‌شوند.", { fa: fa(disk) }) });
  return out;
}

const clock = (at, now) =>
  new Date(at).toLocaleString(locale, { hour: "2-digit", minute: "2-digit", ...(at - now > 20 * 60 * 60_000 ? { weekday: "long" } : {}) });

/** The engines' lines (GET /api/engines/alerts; owner 2026-10-18), each with a `short` one-line body: a plan limit with when it opens,
 *  a spent credit, and nothing usable at all. meanwhile = the engine that works in the meantime. */
export function engineAlerts(data, now = Date.now()) {
  if (!data) return [];
  const out = [];
  const meanwhile = data.meanwhile ? t("تا آن موقع کارها با {meanwhile} انجام می‌شود.", { meanwhile: data.meanwhile }) : t("فعلاً موتور آماده‌ای نیست و گفتگوها منتظر می‌مانند.");
  if (data.usable === false) out.push({ key: "engines:none", level: "danger", text: t("هیچ موتوری آماده نیست"), short: t("گفتگوها تا آماده شدن یکی منتظر می‌مانند"), detail: t("همهٔ حساب‌ها به سقف خورده‌اند، اعتبارشان تمام شده یا وصل نیستند؛ گفتگوها تا آماده شدن یکی منتظر می‌مانند.") });
  for (const e of data.engines || []) {
    if (e.state === "limited") {
      // The plan says only when it opens: within five hours it is the 5-hour window, else the weekly one.
      const window = e.until && e.until - now <= 5 * 60 * 60_000 ? t("۵ ساعته") : t("هفتگی");
      out.push({ key: `engine:${e.id}`, sig: `engine:${e.id}:limited`, level: "warn", text: t("یک حساب به سقف مصرف رسید"), short: e.until ? t("{name} · ساعت {clock} دوباره کار می‌کند", { name: e.name, clock: clock(e.until, now) }) : e.name, detail: t("حساب {name} به سقف مصرف {window} رسیده و {v} دوباره کار می‌کند. {meanwhile}", { name: e.name, window, v: e.until ? t("ساعت {clock}", { clock: clock(e.until, now) }) : t("بعد از باز شدن سقف"), meanwhile }) });
    } else if (e.state === "credit") {
      out.push({ key: `engine:${e.id}`, sig: `engine:${e.id}:credit`, level: "warn", text: t("اعتبار یک حساب تمام شد"), short: e.name, detail: t("اعتبار (Credit) حساب {name} تمام شده؛ تا شارژ نشود آخر صف می‌ماند. {replace}", { name: e.name, replace: meanwhile.replace(t("تا آن موقع"), t("فعلاً")) }) });
    } else if (e.state === "auth" && e.licenseRequired) {
      out.push({ key: `engine:${e.id}`, sig: `engine:${e.id}:license`, level: "warn", text: t("مجوز آنتی‌گرویتی تأیید نشد"), short: e.name, detail: t("گوگل مجوز استفادهٔ حساب {name} را تأیید نکرده است (#3501).", { name: e.name }) });
    } else if (e.state === "auth" && e.blocked) {
      out.push({ key: `engine:${e.id}`, sig: `engine:${e.id}:blocked`, level: "warn", text: t("یک حساب مسدود شد"), short: e.name, detail: t("دسترسی حساب {name} از سوی سرویس‌دهنده مسدود شده و کاری به آن نمی‌رود. {replace}", { name: e.name, replace: meanwhile.replace(t("تا آن موقع"), t("فعلاً")) }) });
    } else if (e.state === "auth") {
      out.push({ key: `engine:${e.id}`, sig: `engine:${e.id}:auth`, level: "warn", text: t("ورود یک حساب منقضی شد"), short: e.name, detail: t("ورود یا کلید حساب {name} پذیرفته نشد و کاری به آن نمی‌رود؛ در تنظیمات ← موتورها دوباره وارد شوید. {replace}", { name: e.name, replace: meanwhile.replace(t("تا آن موقع"), t("فعلاً")) }) });
    }
  }
  return out;
}
