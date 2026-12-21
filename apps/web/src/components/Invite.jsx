import { useState } from "react";
import { Check, Copy, Loader2, UserPlus } from "lucide-react";
import { BRAND, iconUrl } from "../brand.js";
import { copyText } from "../copy.js";
import { isRtl, t } from "../i18n.js";

export { inviteCode } from "../guest.js";

export function InviteAccept({ code }) {
  const [state, setState] = useState({ step: "ask" });
  const [copied, setCopied] = useState(false);
  const accept = async () => {
    setState({ step: "busy" });
    try {
      const res = await fetch("/api/auth/invite", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return setState({ step: "ask", error: body.error || t("این لینک کار نکرد.") });
      setState({ step: "done", token: body.token, needCode: Boolean(body.needCode) });
    } catch {
      setState({ step: "ask", error: t("سرور در دسترس نیست؛ دوباره امتحان کنید.") });
    }
  };
  const copy = async () => {
    if (await copyText(state.token)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };
  const go = () => window.location.replace("/#/");
  return (
    <div dir={isRtl ? "rtl" : "ltr"} className="flex min-h-dvh items-center justify-center bg-background p-4 text-foreground">
      <div className="g-page-in w-full max-w-sm text-center">
        <img src={iconUrl()} alt="" className="mx-auto size-16 rounded-2xl shadow-sm" />
        {state.step !== "done" ? (
          <>
            <h1 className="mt-5 text-xl font-semibold tracking-tight">{t("دعوت به {name}", { name: BRAND.title })}</h1>
            <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-muted-foreground">{t("با این لینک یک بار وارد می‌شوید و توکن شخصی‌تان را می‌گیرید.")}</p>
            {state.error ? <p role="alert" className="mt-5 rounded-xl bg-bad/10 px-3 py-2.5 text-sm text-bad">{state.error}</p> : null}
            <button type="button" onClick={accept} disabled={state.step === "busy"} className="press mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-medium text-primary-foreground shadow-sm disabled:opacity-60">
              {state.step === "busy" ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />}
              {t("ورود به تیم")}
            </button>
            <p className="mt-4 text-xs text-muted-foreground">{t("لینک یک‌بارمصرف است؛ بعد از ورود دیگر کار نمی‌کند.")}</p>
          </>
        ) : (
          <div className="text-start">
            <div className="mt-5 flex items-center justify-center gap-2 text-center">
              <span className="flex size-6 items-center justify-center rounded-full bg-ok/15 text-ok"><Check className="size-3.5" /></span>
              <h1 className="text-xl font-semibold tracking-tight">{t("به تیم پیوستید")}</h1>
            </div>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">{t("این توکن شخصی شماست و فقط همین یک بار دیده می‌شود. آن را در جای امنی نگه دارید؛ برای ورود از دستگاه دیگر لازم است.")}</p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border bg-card p-1.5 ps-3">
              <code className="min-w-0 flex-1 select-all truncate font-mono text-xs" dir="ltr">{state.token}</code>
              <button type="button" onClick={copy} className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-muted">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                {copied ? t("کپی شد") : t("کپی")}
              </button>
            </div>
            {state.needCode ? <p className="mt-3 text-xs leading-5 text-muted-foreground">{t("ورود دومرحله‌ای شما روشن است: با همین توکن و کد اپ Authenticator وارد شوید.")}</p> : null}
            <button type="button" onClick={go} className="press mt-6 h-12 w-full rounded-xl bg-primary text-sm font-medium text-primary-foreground shadow-sm">
              {state.needCode ? t("رفتن به صفحهٔ ورود") : t("ورود به برنامه")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
