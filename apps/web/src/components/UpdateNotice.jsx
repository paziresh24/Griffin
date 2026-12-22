import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { ChevronLeft, Download, Loader2, RotateCw, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { BRAND } from "../brand.js";
import { byDay, describeUpdate, formatSize, formatWhen, offerState } from "../update.js";
import { onNewVersion, reloadNow, reloadWhenFree } from "../new-version.js";
import { isRtl, locale, t } from "../i18n.js";
import { isMember } from "../auth-me.js";
import { useFlag } from "../ui-prefs.js";
import { closeNotice, useNotices } from "./Notices.jsx";
import { setInstalling } from "../status-banner.js";

// The command that updates an install this app can only tell about (update.manual).
async function copyCommand(command) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success(t("دستور آپدیت کپی شد؛ روی سرور اجرایش کنید."));
  } catch {
    toast(t("دستور آپدیت"), { description: command });
  }
}

const GLOWED = "griffin.updateGlowed"; // the release whose arrival the sidebar item already lit up

// A newer release, its changes and «ری‌استارت و اعمال» (owner 2026-10-18: «خودکار آپدیت رو اعمال کنه
// منتظر نمونه، فقط یوزرا دکمه ری‌استارت رو بزنن… توی صفحه آپدیتا جزئیات بیشتری ارائه بده»).
// A small card at the foot of the sidebar — bottom right in Persian — with «آپدیت» (installs now),
// «چه تغییر کرده؟» and ✕ (owner 2026-12-21: «آپدیتا هم همون پایین سمت راست بیان دوباره»).
// ✕ is the server's (notices.mjs, two hours), so every tab and device puts it off together.
// Nothing opens by itself in the middle of work; a new release only lights the line up softly.
// «آپدیت فقط در تنظیمات» (updateInSettings): the line sits in Settings → سلامت only. «دکمهٔ آپدیت بالای
// صفحه» (updateTopButton): one icon at the top of the page that lights up with a release; a click applies it.
export function UpdateNotice({ place = "sidebar" }) {
  const top = useFlag("updateTopButton");
  const inSettings = useFlag("updateInSettings");
  if (isMember() || (place === "top" && !top) || (place === "sidebar" && (top || inSettings))) return null;
  return <UpdateLine place={place} />;
}

function UpdateLine({ place }) {
  const [update, setUpdate] = useState(null);
  const [open, setOpen] = useState(false);
  const [pressedAt, setPressedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const startedOn = useRef(null);
  // This tab still runs the old page after the server moved on (new-version.js): said here, quietly,
  // instead of a notice over the page.
  const [stalePage, setStalePage] = useState(false);
  useEffect(() => onNewVersion(() => setStalePage(true)), []);

  useEffect(() => {
    let live = true;
    const ask = () => {
      if (typeof document !== "undefined" && document.hidden && !pressedAt) return;
      api("/api/update").then((u) => {
        if (!live) return;
        // The server we talk to now runs another commit than when we pressed: the update is in.
        // The owner pressed «اعمال» here, but anything unsaved (a recording, an unsent message, typed
        // text) still holds the reload: the line then says a fresh page is ready (audit 12-17).
        if (startedOn.current && u?.current && u.current !== startedOn.current) {
          startedOn.current = null;
          setPressedAt(0);
          return reloadWhenFree();
        }
        setUpdate(u);
      }, () => {});
    };
    const onVisible = () => { if (!document.hidden) ask(); };
    ask();
    document.addEventListener("visibilitychange", onVisible);
    // Fix 15s infinite poll bug: when there is no active download/install/request, poll every 10 minutes!
    const busyHost = ["downloading", "installing"].includes(update?.status?.state) || Boolean(update?.requested);
    const interval = pressedAt ? 5_000 : update?.translating ? 15_000 : busyHost ? 30_000 : 10 * 60_000;
    const every = setInterval(ask, interval);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(every);
    };
  }, [pressedAt, Boolean(update?.translating), update?.status?.state, Boolean(update?.requested)]);

  const notices = useNotices();
  const state = offerState(update, pressedAt);
  // An install that drags on: the top of the page links to the status page (StatusBanner.jsx).
  const installingAt = state === "installing" ? update.status?.at || "now" : null;
  useEffect(() => setInstalling(installingAt), [installingAt]);
  // A release not seen here yet: the item glows a few times (styles.css .g-update-glow), once.
  const offered = ["offered", "downloading", "ready"].includes(state) ? update.available.commit : null;
  const [glow, setGlow] = useState(false);
  useEffect(() => {
    if (!offered) return;
    try {
      if (localStorage.getItem(GLOWED) === offered) return;
      localStorage.setItem(GLOWED, offered);
    } catch {
      return; // private mode: no glow rather than one on every page load
    }
    setGlow(true);
  }, [offered]);
  const lineClass = place === "settings" ? "g-update mb-4 flex h-9 items-center gap-2 rounded-lg border bg-muted/40 px-3 text-[13px]" : "g-update mx-2 mt-1.5 flex h-8 items-center gap-2 rounded-lg bg-muted/60 px-2.5 text-[13px]";
  if (!state && stalePage) {
    return (
      <button type="button" onClick={reloadNow} className={`press w-[calc(100%-1rem)] text-start text-muted-foreground hover:text-foreground ${lineClass}`} title={t("بارگذاری دوباره؛ پیش‌نویس پیام‌ها می‌ماند")}>
        <RotateCw className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("صفحهٔ تازه آماده است")}</span>
        <ChevronLeft className="rtl-mirror size-3.5 shrink-0 opacity-70" />
      </button>
    );
  }
  if (!state) return null;
  // Put off with «بعداً» (here, in another tab or on another device): the sidebar keeps quiet till then.
  const putOff = place === "sidebar" && notices.ready && !notices.update && ["offered", "downloading", "ready", "failed", "download-failed"].includes(state);
  if (putOff) return null;
  const changes = update.available.changes || [];
  const working = state === "waiting" || state === "installing";

  const press = async () => {
    // Found on GitHub by the app itself: no host installs it here, so «اعمال» hands over the command.
    if (update.manual) {
      await copyCommand(update.command);
      if (place !== "top") setOpen(true);
      return;
    }
    setBusy(true);
    try {
      const out = await api("/api/update", { method: "POST", body: { commit: update.available.commit } });
      startedOn.current = update.current;
      setPressedAt(Date.now());
      toast(t("آپدیت ثبت شد"), { description: describeUpdate(update, "waiting").sub });
    } catch (error) {
      toast.error(t("آپدیت شروع نشد"), { description: String(error?.message || error) });
    } finally {
      setBusy(false);
    }
  };

  const { label, sub } = describeUpdate(update, state);
  const size = formatSize(update.status?.size);
  const triggerNode = place === "top" ? (
    <Dialog.Trigger asChild>
      <button
        type="button"
        disabled={busy}
        onAnimationEnd={() => setGlow(false)}
        className={`press relative flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-muted disabled:opacity-70 ${state === "failed" ? "text-warn" : "text-primary"} ${glow ? "g-update-glow" : ""}`}
        title={`${label}${sub ? `\n${sub}` : ""}${working ? "" : t("\nبرای دیدن تغییرها و اعمال کلیک کنید")}`}
        aria-label={working ? label : t("جزئیات و اعمال نسخهٔ تازه")}
      >
        {busy || working || state === "downloading" ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
        {working ? null : <span className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" aria-hidden />}
      </button>
    </Dialog.Trigger>
  ) : place === "sidebar" ? (
    // One step (owner 2026-12-22: «این آپدیت رو هم وان استپ کن، چرا دکمه ش شده ببینید؟»): «آپدیت» asks the
    // host to install now; what changed is the quiet link next to it; ✕ puts the line off for two hours.
    <div
      className={`g-update mx-2 mt-1.5 rounded-lg bg-muted/60 px-2.5 py-2 text-[13px] ${state === "failed" ? "text-warn" : "text-muted-foreground"} ${glow ? "g-update-glow" : ""}`}
      onAnimationEnd={() => setGlow(false)}
      data-update-line
    >
      <div className="flex min-h-6 items-center gap-2">
        {working || state === "downloading" ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : state === "ready" ? <RotateCw className="size-3.5 shrink-0" /> : <Download className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate" title={sub || undefined}>{label}{!working && changes.length ? <span className="opacity-70"> {t("· {toLocaleString} تغییر", { toLocaleString: changes.length.toLocaleString(locale) })}</span> : null}</span>
        {notices.update && !working ? (
          <button type="button" onClick={() => closeNotice(notices.update)} className="press -me-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-background/70 hover:text-foreground pointer-coarse:size-11" aria-label={t("بستن")} title={t("تا دو ساعت دیگر نشان داده نمی‌شود")}>
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      <div className="mt-1.5 flex items-center gap-3">
        <button type="button" onClick={press} disabled={busy || working} className={`press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-70 pointer-coarse:h-11 ${working ? "bg-background/70 text-muted-foreground" : "bg-primary text-primary-foreground"}`} data-update-install>
          {busy || working ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {working ? t("در حال نصب…") : state === "failed" ? t("دوباره امتحان کن") : update.manual ? t("کپی دستور آپدیت") : t("آپدیت")}
        </button>
        <Dialog.Trigger asChild>
          <button type="button" className="press min-w-0 truncate text-xs underline-offset-4 hover:text-foreground hover:underline pointer-coarse:min-h-11">{t("چه تغییر کرده؟")}</button>
        </Dialog.Trigger>
      </div>
    </div>
  ) : (
    <div
      className={`${lineClass} ${state === "failed" ? "text-warn" : "text-muted-foreground"} ${glow ? "g-update-glow" : ""}`}
      onAnimationEnd={() => setGlow(false)}
    >
      <Dialog.Trigger asChild>
        <button type="button" className="press flex h-full min-w-0 flex-1 items-center gap-2 text-start hover:text-foreground" title={sub ? t("{sub}\nجزئیات و تغییرها", { sub }) : t("جزئیات و تغییرهای نسخهٔ تازه")}>
          {working || state === "downloading" ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : state === "ready" ? <RotateCw className="size-3.5 shrink-0" /> : <Download className="size-3.5 shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{label}{!working && changes.length ? <span className="opacity-70"> {t("· {toLocaleString} تغییر", { toLocaleString: changes.length.toLocaleString(locale) })}</span> : null}</span>
        </button>
      </Dialog.Trigger>
      {working ? null : (
        <button type="button" onClick={press} disabled={busy} className="press flex shrink-0 items-center gap-0.5 font-medium text-foreground/80 hover:text-foreground disabled:opacity-60" title={t("ری‌استارت و اعمال نسخهٔ تازه")}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <>{t("اعمال")}<ChevronLeft className="rtl-mirror size-3.5" /></>}
        </button>
      )}
    </div>
  );
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {triggerNode}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] overlay" />
        <Dialog.Content dir={isRtl ? "rtl" : "ltr"} className="pop fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border bg-card p-5 shadow-2xl">
          <div className="mb-3 flex items-center">
            <Dialog.Title className="font-semibold">{t("نسخهٔ تازهٔ {name}", { name: BRAND.name })}{changes.length ? <span className="font-normal text-muted-foreground"> {t("· {toLocaleString} تغییر", { toLocaleString: changes.length.toLocaleString(locale) })}</span> : null}</Dialog.Title>
            <Dialog.Close className="press ms-auto rounded-full p-1.5 hover:bg-muted" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
          </div>
          {/* What changes comes first, in plain lines by day; versions and sizes are folded away at the
              bottom (owner 2026-10-24: «ui ش خیلی بده» — a table of hashes led, the lines hid under «فنی»). */}
          <Dialog.Description className="mb-4 rounded-xl bg-muted/50 px-3 py-2 text-sm">
            <span className="font-medium">{label}</span>
            {sub ? <span className="block text-xs text-muted-foreground">{sub}</span> : null}
          </Dialog.Description>
          {update.manual ? (
            <div className="mb-4 rounded-xl border bg-muted/30 p-3 text-sm">
              <p className="mb-2 text-xs text-muted-foreground">{t("روی سروری که Griffin آن‌جاست این دستور را اجرا کنید. تا تمام شدن گفتگوهای در حال کار صبر می‌کند و اگر نسخهٔ تازه سالم بالا نیاید برمی‌گردد.")}</p>
              <div className="flex items-center gap-2">
                <code dir="ltr" className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-background px-2 py-1.5 font-mono text-xs">{update.command}</code>
                <button type="button" onClick={() => copyCommand(update.command)} className="press shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium hover:bg-muted">{t("کپی")}</button>
              </div>
            </div>
          ) : null}
          {changes.length ? (
            <div className="mb-4 space-y-4">
              {byDay(changes).map(({ day, items }) => (
                <section key={day}>
                  <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">{day}</h3>
                  <ul className="space-y-1.5 text-sm leading-relaxed" dir="auto">
                    {items.map((c) => (
                      <li key={c.commit} className="flex gap-2">
                        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden />
                        <span className="min-w-0">{c.text}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {update.translating ? <p className="text-xs text-muted-foreground">{t("چند خط هنوز به فارسی برگردانده می‌شود…")}</p> : null}
            </div>
          ) : (
            <p className="mb-4 text-sm text-muted-foreground">{t("فهرست تغییرهای این نسخه در دسترس نیست.")}</p>
          )}
          <details className="mb-4 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">{t("جزئیات فنی")}</summary>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-muted/50 p-3">
              <dt>{t("نسخهٔ فعلی")}</dt>
              <dd dir="ltr" className="text-end font-mono">{update.current || t("؟")}</dd>
              <dt>{t("نسخهٔ تازه")}</dt>
              <dd dir="ltr" className="text-end font-mono">{update.available.commit}</dd>
              {update.available.at ? (<><dt>{t("منتشر شده")}</dt><dd className="text-end">{formatWhen(update.available.at)}</dd></>) : null}
              {size ? (<><dt>{t("حجم دانلود")}</dt><dd className="text-end">{size}</dd></>) : null}
              {update.live ? (<><dt>{t("همین الان")}</dt><dd className="text-end">{update.live.working ? t("{toLocaleString} گفتگو در حال کار", { toLocaleString: update.live.working.toLocaleString(locale) }) : update.live.active ? t("{toLocaleString} گفتگو باز (منتظر پاسخ)", { toLocaleString: update.live.active.toLocaleString(locale) }) : t("هیچ گفتگویی کار نمی‌کند")}</dd></>) : null}
              {update.checkedAt ? (<><dt>{t("آخرین بررسی")}</dt><dd className="text-end">{formatWhen(update.checkedAt)}</dd></>) : null}
            </dl>
          </details>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={press}
              disabled={busy || working}
              className="press inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
            >
              {working ? <Loader2 className="size-4 animate-spin" /> : <RotateCw className="size-4" />}
              {working ? t("در حال نصب…") : state === "failed" ? t("دوباره امتحان کن") : update.manual ? t("کپی دستور آپدیت") : t("آپدیت")}
            </button>
            <Dialog.Close onClick={() => notices.update && closeNotice(notices.update)} className="press rounded-xl px-4 py-2 text-sm hover:bg-muted" title={t("تا دو ساعت دیگر نشان داده نمی‌شود")}>{t("بعداً")}</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
