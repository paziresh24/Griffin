import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { Moon, Sun, X } from "lucide-react";
import { toast } from "sonner";
import { isRtl, t } from "../i18n.js";
import { setUiPrefs, useLook } from "../ui-prefs.js";
import { useBackClose } from "../lib/back-stack.js";

const STORAGE_KEY = "griffin.nova.onboarding.v1";

function readSeen() {
  try { return localStorage.getItem(STORAGE_KEY) === "seen"; } catch { return true; }
}
function markSeen() {
  try { localStorage.setItem(STORAGE_KEY, "seen"); } catch {}
}

function MiniNovaPreview({ dark, onToggleDark, onDismiss }) {
  const c = dark
    ? {
        stage: "radial-gradient(120% 90% at 50% 0%, rgba(217,119,87,0.16) 0%, rgba(25,25,25,0) 68%), #141414",
        frame: "#191919",
        rail: "#1f1f1f",
        pane: "#1c1c1c",
        line: "#2d2d2d",
        bubble: "#282828",
        composer: "#242424",
        ink: "#ececec",
        muted: "#8c8c8c",
        accent: "#d97757",
        activeRow: "#343434",
      }
    : {
        stage: "radial-gradient(120% 90% at 50% 0%, rgba(198,97,63,0.12) 0%, rgba(246,246,246,0) 68%), #f1f1f0",
        frame: "#ffffff",
        rail: "#f7f7f7",
        pane: "#fafafa",
        line: "#e6e6e6",
        bubble: "#f2f2f2",
        composer: "#ffffff",
        ink: "#1a1a1a",
        muted: "#737373",
        accent: "#c6613f",
        activeRow: "#ebebeb",
      };

  return (
    <div
      className="relative overflow-hidden border-b px-5 pb-5 pt-4"
      style={{ background: c.stage, borderColor: c.line }}
    >
      <div className="mb-3.5 flex items-center justify-between">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
          style={{ background: dark ? "rgba(217,119,87,0.16)" : "rgba(198,97,63,0.12)", color: c.accent }}
        >
          <span className="size-1.5 rounded-full" style={{ background: c.accent }} />
          {t("جدید")}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleDark}
            title={dark ? t("پیش‌نمایش روشن") : t("پیش‌نمایش تیره")}
            aria-label={dark ? t("پیش‌نمایش روشن") : t("پیش‌نمایش تیره")}
            className="flex size-7 items-center justify-center rounded-lg border outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-foreground/30"
            style={{ background: c.rail, borderColor: c.line, color: c.muted }}
          >
            {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            title={t("بستن")}
            aria-label={t("بستن")}
            className="flex size-7 items-center justify-center rounded-lg border outline-none transition hover:opacity-90 focus-visible:ring-2 focus-visible:ring-foreground/30"
            style={{ background: c.rail, borderColor: c.line, color: c.muted }}
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Crisp miniature of Nova (sidebar + focused chat + workspace split) */}
      <div
        className="mx-auto flex h-[152px] w-full overflow-hidden rounded-xl border shadow-sm"
        style={{ background: c.frame, borderColor: c.line }}
        aria-hidden="true"
      >
        <div className="flex w-[25%] shrink-0 flex-col gap-1.5 border-e p-2" style={{ background: c.rail, borderColor: c.line }}>
          <div className="flex items-center gap-1.5 pb-1">
            <span className="size-2.5 rounded-full" style={{ background: c.accent }} />
            <span className="h-1.5 w-10 rounded-full" style={{ background: c.ink, opacity: 0.75 }} />
          </div>
          <div className="flex h-4 items-center rounded-md px-1.5" style={{ background: c.activeRow }}>
            <span className="h-1.5 w-12 rounded-full" style={{ background: c.ink, opacity: 0.85 }} />
          </div>
          <div className="mx-1.5 mt-1 h-1.5 w-10 rounded-full" style={{ background: c.muted, opacity: 0.45 }} />
          <div className="mx-1.5 mt-0.5 h-1.5 w-14 rounded-full" style={{ background: c.muted, opacity: 0.3 }} />
          <div className="mx-1.5 mt-0.5 h-1.5 w-8 rounded-full" style={{ background: c.muted, opacity: 0.3 }} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-between p-2.5">
          <div className="space-y-2">
            <div className="w-[74%] rounded-xl px-2.5 py-1.5" style={{ background: c.bubble }}>
              <div className="h-1.5 w-[82%] rounded-full" style={{ background: c.ink, opacity: 0.7 }} />
            </div>
            <div className="space-y-1.5 px-1">
              <div className="h-1.5 w-[90%] rounded-full" style={{ background: c.ink, opacity: 0.55 }} />
              <div className="h-1.5 w-[64%] rounded-full" style={{ background: c.muted, opacity: 0.45 }} />
            </div>
          </div>
          <div className="flex items-center justify-between rounded-xl border px-2 py-1.5" style={{ background: c.composer, borderColor: c.line }}>
            <span className="h-1.5 w-16 rounded-full" style={{ background: c.muted, opacity: 0.45 }} />
            <span className="flex size-4 items-center justify-center rounded-full" style={{ background: c.accent }}>
              <span className="block size-1.5 rounded-full bg-white/95" />
            </span>
          </div>
        </div>

        <div className="hidden w-[29%] shrink-0 flex-col gap-[1px] border-s sm:flex" style={{ background: c.line, borderColor: c.line }}>
          <div className="flex flex-1 flex-col gap-1.5 p-2" style={{ background: c.pane }}>
            <div className="h-1.5 w-9 rounded-full" style={{ background: c.muted, opacity: 0.65 }} />
            <div className="h-1.5 w-full rounded-full" style={{ background: "rgba(46,160,67,0.45)" }} />
            <div className="h-1.5 w-4/5 rounded-full" style={{ background: "rgba(248,81,73,0.4)" }} />
          </div>
          <div className="flex flex-1 flex-col gap-1.5 p-2" style={{ background: dark ? "#141414" : "#1f1f1f" }}>
            <div className="h-1.5 w-11 rounded-full bg-white/40" />
            <div className="h-1.5 w-16 rounded-full bg-emerald-400/50" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function NovaOnboarding({ disabled = false }) {
  const look = useLook();
  const [open, setOpen] = useState(false);
  const [previewDark, setPreviewDark] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : true
  );

  useEffect(() => {
    if (look === "nova") {
      markSeen();
      setOpen(false);
    }
  }, [look]);

  useEffect(() => {
    if (disabled || look === "nova" || readSeen()) return undefined;
    const timer = setTimeout(() => {
      if (!readSeen()) {
        setPreviewDark(document.documentElement.classList.contains("dark"));
        setOpen(true);
      }
    }, 650);
    return () => clearTimeout(timer);
  }, [disabled, look]);

  const dismiss = () => {
    markSeen();
    setOpen(false);
  };

  useBackClose(open, dismiss);

  const activateNova = () => {
    const prevLook = look;
    markSeen();
    setOpen(false);
    setUiPrefs({ look: "nova" });
    toast.success(t("پوستهٔ نُوا فعال شد"), {
      description: t("هر زمان می‌توانید از تنظیمات ظاهر را عوض کنید."),
      action: {
        label: t("بازگشت", { ctx: "undo" }),
        onClick: () => setUiPrefs({ look: prevLook }),
      },
    });
  };

  if (!open) return null;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) dismiss(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/55 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          onOpenAutoFocus={(e) => e.preventDefault()}
          dir={isRtl ? "rtl" : "ltr"}
          aria-describedby="nova-onboarding-desc"
          className="fixed left-1/2 top-1/2 z-[76] flex max-h-[90dvh] w-[calc(100%-24px)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border bg-card text-foreground shadow-2xl outline-none"
        >
          <MiniNovaPreview dark={previewDark} onToggleDark={() => setPreviewDark((v) => !v)} onDismiss={dismiss} />

          <div className="px-5 pb-5 pt-4">
            <Dialog.Title className="text-[18px] font-semibold tracking-tight text-foreground">
              {t("با پوستهٔ نُوا آشنا شوید")}
            </Dialog.Title>
            <p id="nova-onboarding-desc" className="mt-2 text-[14px] leading-6 text-muted-foreground">
              {t("ظاهری ساده‌تر و آرام‌تر برای کار روزانه در دسکتاپ و گوشی. هر زمان خواستید می‌توانید از تنظیمات به ظاهر قبلی برگردید.")}
            </p>

            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={activateNova}
                className="press inline-flex h-11 shrink-0 items-center justify-center rounded-xl bg-foreground px-4 text-[13.5px] font-medium text-background transition hover:opacity-90 sm:h-10 sm:flex-1"
              >
                {t("امتحان پوستهٔ نُوا")}
              </button>
              <button
                type="button"
                onClick={dismiss}
                className="press inline-flex h-11 shrink-0 items-center justify-center rounded-xl border px-4 text-[13.5px] text-muted-foreground transition hover:bg-muted hover:text-foreground sm:h-10"
              >
                {t("فعلاً نه")}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
