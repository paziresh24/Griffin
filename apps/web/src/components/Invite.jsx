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
      <div className="w-full max-w-md space-y-4 rounded-2xl border bg-card p-6 shadow-lg">
        <div className="flex items-center gap-3">
          <img src={iconUrl()} alt="" className="size-11 rounded-xl" />
          <div>
            <h1 className="font-semibold">{t("دعوت به {name}", { name: BRAND.title })}</h1>
            <p className="text-xs leading-5 text-muted-foreground">{t("با این لینک یک بار وارد می‌شوید و توکن شخصی‌تان را می‌گیرید.")}</p>
          </div>
        </div>
        {state.step !== "done" ? (
          <>
            {state.error ? <p className="rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">{state.error}</p> : null}
            <button type="button" onClick={accept} disabled={state.step === "busy"} className="press flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-medium text-primary-foreground disabled:opacity-60">
              {state.step === "busy" ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />}
              {t("ورود به تیم")}
            </button>
          </>
        ) : (
          <>
            <p className="text-sm leading-6">{t("این توکن شخصی شماست و فقط همین یک بار دیده می‌شود. آن را در جای امنی نگه دارید؛ برای ورود از دستگاه دیگر لازم است.")}</p>
            <div className="flex items-center gap-2 rounded-xl border bg-background px-3 py-2">
              <code className="min-w-0 flex-1 select-all truncate font-mono text-xs" dir="ltr">{state.token}</code>
              <button type="button" onClick={copy} className="press inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? t("کپی شد") : t("کپی")}
              </button>
            </div>
            {state.needCode ? <p className="text-xs leading-5 text-muted-foreground">{t("ورود دومرحله‌ای شما روشن است: با همین توکن و کد اپ Authenticator وارد شوید.")}</p> : null}
            <button type="button" onClick={go} className="press h-10 w-full rounded-xl bg-primary text-sm font-medium text-primary-foreground">
              {state.needCode ? t("رفتن به صفحهٔ ورود") : t("ورود به برنامه")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
