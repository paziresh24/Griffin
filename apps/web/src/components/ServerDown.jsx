import { useEffect, useState } from "react";
import { Loader2, RotateCw, WifiOff, X } from "lucide-react";
import { BRAND } from "../brand.js";
import { isRtl, locale, t } from "../i18n.js";
import { createDownWatch } from "../server-down.js";
import { DOWN_AFTER_MS, statusHref } from "../status-banner.js";
import { useAction } from "../action.js";

// Covers the page while the server is away (server-down.js); distinguishes browser offline from
// server restart, shows elapsed seconds, lets the user retry now or dismiss temporarily to copy text.
export function ServerDown() {
  const [down, setDown] = useState(false);
  const [since, setSince] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  const probe = () => fetch("/healthz", { cache: "no-store" }).then((r) => r.status);
  const [retryNow, checking] = useAction(async () => {
    const status = await probe();
    if (!status || status >= 400) throw new Error(t("سرور هنوز پاسخ نمی‌دهد"));
    setDown(false);
  }, { failText: t("اتصال هنوز برقرار نشد") });

  useEffect(() => {
    let live = true;
    let timer;
    const tick = createDownWatch({
      ping: probe,
      onDown: () => {
        if (!live) return;
        setDown(true);
        setDismissed(false);
        setSince(Date.now());
      },
      onBack: () => {
        if (!live) return;
        setDown(false);
        setSince(0);
        setDismissed(false);
      },
    });
    const loop = async () => {
      const wait = document.hidden ? 5_000 : await tick();
      if (live) timer = setTimeout(loop, wait);
    };
    loop();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!down || !since) return undefined;
    const id = setInterval(() => setElapsed(Math.max(1, Math.floor((Date.now() - since) / 1000))), 1000);
    return () => clearInterval(id);
  }, [down, since]);

  if (!down || dismissed) return null;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  // An update takes about a minute: after two the cause is more likely the way to the server (VPN,
  // the office network, the server itself) — said plainly instead of «updating» forever (audit 12-17).
  const long = !offline && elapsed > 120;
  return (
    <div role="alertdialog" aria-live="assertive" dir={isRtl ? "rtl" : "ltr"} className="fixed inset-0 z-[100] flex items-center justify-center bg-background/85 p-6 backdrop-blur-sm">
      <div className="relative w-full max-w-sm rounded-2xl border bg-card p-6 text-center shadow-2xl">
        <button
          type="button"
          onClick={() => setDismissed(true)}
          title={t("بستن موقت")}
          aria-label={t("بستن موقت")}
          className="press absolute end-3 top-3 inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" />
        </button>
        {offline ? (
          <WifiOff className="mx-auto mb-3 size-8 text-warn" />
        ) : (
          <Loader2 className="mx-auto mb-3 size-8 animate-spin text-primary" />
        )}
        <p className="mb-2 font-semibold">
          {offline ? t("اتصال اینترنت شما قطع است") : long ? t("{name} جواب نمی‌دهد", { name: BRAND.name }) : t("{name} در حال آپدیت یا ری‌استارت است", { name: BRAND.name })}
        </p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {offline
            ? t("به محض وصل شدن اینترنت، صفحه خودکار برمی‌گردد؛ پیام‌هایت محفوظ است.")
            : long
              ? t("بیش از دو دقیقه است که سرور در دسترس نیست. اتصال شبکه یا VPN را بررسی کنید؛ اگر درست است، خود سرور مشکل دارد. گفتگوها محفوظ است و صفحه خودش برمی‌گردد.")
              : t("معمولاً کمتر از یک دقیقه طول می‌کشد. گفتگوها و پیام‌هایتان سر جایشان می‌مانند؛ این صفحه خودش برمی‌گردد.")}
        </p>
        {/* After 20 s: the status page (apps/status) says why, and comes back here by itself. */}
        {!offline && BRAND.statusUrl && elapsed * 1000 >= DOWN_AFTER_MS ? (
          <a href={statusHref(BRAND.statusUrl)} className="press mt-4 inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
            {t("وضعیت سرور و دلیلش را ببینید")}
          </a>
        ) : null}
        <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          {elapsed > 0 ? <span className="tabular-nums">{t("{n} ثانیه", { n: elapsed.toLocaleString(locale) })}</span> : null}
          <button
            type="button"
            onClick={retryNow}
            disabled={checking}
            title={t("بررسی مجدد اتصال")}
            aria-label={t("بررسی مجدد اتصال")}
            className="press inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs text-foreground hover:bg-muted disabled:opacity-50"
          >
            <RotateCw className={`size-3.5 ${checking ? "animate-spin" : ""}`} />
            {t("بررسی الان")}
          </button>
        </div>
      </div>
    </div>
  );
}
