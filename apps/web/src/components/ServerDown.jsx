import { useEffect, useState } from "react";
import { CircleAlert, HardDrive, Loader2, RotateCw, WifiOff, X } from "lucide-react";
import { BRAND } from "../brand.js";
import { isRtl, locale, t } from "../i18n.js";
import { createDownWatch } from "../server-down.js";
import { DOWN_AFTER_MS, outageState, statusHref } from "../status-banner.js";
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

  const [summary, setSummary] = useState(null);
  useEffect(() => {
    if (!down) {
      setSummary(null);
      return;
    }
    const controller = new AbortController();
    const read = async () => {
      try {
        const response = await fetch("/_status/api/summary", {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4_000)]),
        });
        if (response.ok && !controller.signal.aborted) setSummary(await response.json());
      } catch {
        // The separate service can also be unreachable. Keep the last reading until it gets stale.
      }
    };
    read();
    const timer = setInterval(read, 5_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [down]);

  if (!down || dismissed) return null;
  const state = outageState(summary, navigator.onLine === false);
  const message = {
    offline: t("اتصال اینترنت شما قطع است"),
    updating: t("{name} در حال به‌روزرسانی است", { name: BRAND.name }),
    restarting: t("{name} در حال راه‌اندازی دوباره است", { name: BRAND.name }),
    rebooted: t("میزبان {name} به‌تازگی راه‌اندازی شده است", { name: BRAND.name }),
    "disk-full": t("فضای ذخیره‌سازی سرور پر است"),
    slow: t("پاسخ سرور کند است"),
    down: t("سرویس {name} به بررسی سلامت پاسخ نمی‌دهد", { name: BRAND.name }),
    unknown: t("اتصال به {name} برقرار نیست", { name: BRAND.name }),
  }[state];
  const waiting = state === "updating" || state === "restarting" || state === "rebooted";
  const Icon = state === "offline" ? WifiOff : state === "disk-full" ? HardDrive : waiting ? Loader2 : CircleAlert;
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
        <Icon className={`mx-auto mb-3 size-8 ${waiting ? "animate-spin text-primary" : "text-warn"}`} aria-hidden />
        <p className="mb-2 font-semibold">{message}</p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {state === "unknown"
            ? t("علت هنوز مشخص نیست. صفحه اتصال را دوباره بررسی می‌کند.")
            : t("پس از برقراری اتصال، صفحه خودکار برمی‌گردد.")}
        </p>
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
        {/* No reading from /_status (an install without the status proxy): the status page still says why. */}
        {state === "unknown" && BRAND.statusUrl && elapsed * 1000 >= DOWN_AFTER_MS ? (
          <a href={statusHref(BRAND.statusUrl)} className="press mt-4 inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
            {t("وضعیت سرور و دلیلش را ببینید")}
          </a>
        ) : null}
      </div>
    </div>
  );
}
