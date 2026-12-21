import { useCallback, useEffect, useState } from "react";
import { Loader2, LogOut, MessageSquare, Send } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { t } from "../i18n.js";
import { Switch } from "./Switch.jsx";
import { Avatar } from "./TeamShare.jsx";

// A team member's own Telegram account (server integrations/member-account.mjs): log in with phone,
// code and two-step password; then choose who their assistant answers from their account. Their
// people and conversations are theirs alone — the owner and teammates never see them.
const BASE = "/api/me/telegram-account";
const input = "h-11 w-full rounded-xl border bg-background px-3 text-sm outline-none transition-colors focus:border-primary";
const button = "press inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-45";

export function MyTelegramAccount() {
  const [data, setData] = useState(null);
  const load = useCallback(() => api(BASE).then(setData, () => setData(false)), []);
  useEffect(() => {
    load();
  }, [load]);
  if (data === false) return null; // section turned off for this person
  return (
    <section>
      <h3 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{t("اکانت تلگرام من")}</h3>
      <div className="g-group rounded-2xl border bg-card p-4">
        {data === null ? <div className="flex items-center gap-3" role="status" aria-label={t("در حال بارگذاری…")}><span className="size-10 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" /><span className="h-3 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" /></div> : data.account ? <Connected data={data} onChange={load} /> : <Login preset={data.preset} onDone={load} />}
      </div>
    </section>
  );
}

function TgHead({ title }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400"><Send className="size-4" /></span>
      <p className="font-medium">{title}</p>
    </div>
  );
}

function Login({ preset, onDone }) {
  const [phone, setPhone] = useState("");
  const [own, setOwn] = useState({ apiId: "", apiHash: "" });
  const [step, setStep] = useState(null); // { loginId, needPassword, hint }
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const start = () => run(async () => {
    const r = await api(`${BASE}/login`, { method: "POST", body: { phone, ...(preset ? {} : own) } });
    setStep({ loginId: r.loginId });
  });
  const finish = () => run(async () => {
    const r = await api(`${BASE}/login/${step.loginId}`, { method: "POST", body: step.needPassword ? { password: code } : { code } });
    if (r.needPassword) {
      setStep({ ...step, needPassword: true, hint: r.hint });
      setCode("");
      return;
    }
    toast.success(t("اکانت تلگرام وصل شد"));
    onDone();
  });
  return (
    <div className="space-y-4 text-sm">
      <TgHead title={t("وصل کردن اکانت تلگرام")} />
      <p className="text-xs leading-5 text-muted-foreground">{t("اکانت تلگرام خودتان را وصل کنید تا در «پیام‌های ذخیره‌شده» با دستیارتان حرف بزنید (پیام را با «/ask» یا «.» شروع کنید) و برای کسانی که خودتان انتخاب می‌کنید از طرف شما جواب بدهد. این اکانت فقط مال شماست؛ مالک نصب و همکاران نه آن را می‌بینند نه پیام‌هایش را.")}</p>
      {!step ? (
        <>
          <div className="flex gap-2">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+98912…" dir="ltr" inputMode="tel" className={`${input} min-w-0 flex-1`} aria-label={t("شماره تلگرام")} />
            {preset ? <button type="button" disabled={busy || !phone} onClick={start} className={button}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}{t("فرستادن کد")}</button> : null}
          </div>
          {preset ? null : (
            <div className="space-y-2">
              <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs leading-5 text-muted-foreground">{t("مدیر تیم هنوز اپ تلگرام این نصب را تنظیم نکرده؛ از او بخواهید، یا api_id و api_hash خودتان را از my.telegram.org بنویسید.")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input value={own.apiId} onChange={(e) => setOwn({ ...own, apiId: e.target.value })} placeholder="api_id" dir="ltr" className={`${input} font-mono`} />
                <input value={own.apiHash} onChange={(e) => setOwn({ ...own, apiHash: e.target.value })} placeholder="api_hash" dir="ltr" autoComplete="off" className={`${input} font-mono`} />
              </div>
            </div>
          )}
          {preset ? null : <button type="button" disabled={busy || !phone} onClick={start} className={button}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}{t("فرستادن کد")}</button>}
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{step.needPassword ? t("ورود دومرحله‌ای تلگرام روشن است؛ رمزش را بنویسید.{hint}", { hint: step.hint ? ` (${step.hint})` : "" }) : t("کدی را که تلگرام فرستاد بنویسید.")}</p>
          <input value={code} onChange={(e) => setCode(e.target.value)} type={step.needPassword ? "password" : "text"} dir="ltr" inputMode={step.needPassword ? undefined : "numeric"} autoComplete={step.needPassword ? "current-password" : "one-time-code"} className={input} aria-label={step.needPassword ? t("رمز") : t("کد")} />
          <button type="button" disabled={busy || !code} onClick={finish} className={button}>{busy ? <Loader2 className="size-4 animate-spin" /> : null}{t("ورود")}</button>
        </>
      )}
    </div>
  );
}

function Connected({ data, onChange }) {
  const { account, people } = data;
  const [busy, setBusy] = useState(false);
  const call = async (fn) => {
    setBusy(true);
    try {
      await fn();
      await onChange();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (!(await askConfirm(t("اکانت تلگرام جدا شود؟ افراد تلگرامش از این‌جا پاک می‌شوند؛ گفتگوهایتان می‌مانند."), { danger: true, yes: t("جدا کردن") }))) return;
    call(() => api(BASE, { method: "DELETE" }));
  };
  const tone = !account.enabled ? "bg-muted-foreground/50" : account.status?.state === "polling" ? "bg-ok" : account.status?.state === "error" ? "bg-bad" : "bg-warn";
  const state = !account.enabled ? t("خاموش") : account.status?.state === "polling" ? t("وصل") : account.status?.state === "error" ? t("خطا") : t("در حال اتصال");
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400"><Send className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" dir="auto">{account.name}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 rounded-full ${tone}`} />
            {state}
            {account.username ? <bdi dir="ltr">· @{account.username}</bdi> : null}
          </p>
        </div>
        <Switch checked={account.enabled} disabled={busy} onCheckedChange={(enabled) => call(() => api(BASE, { method: "PATCH", body: { enabled } }))} label={t("فعال")} />
        <button type="button" onClick={disconnect} disabled={busy} aria-label={t("جدا کردن")} title={t("جدا کردن")} className="press flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-bad/10 hover:text-bad"><LogOut className="size-4" /></button>
      </div>
      {account.status?.state === "error" && account.status.lastError ? <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs" dir="auto">{account.status.lastError}</p> : null}
      <p className="text-xs leading-5 text-muted-foreground">{t("«جواب از طرف من» را برای هر کس روشن کنید تا دستیارتان پیامش را در گفتگوی خودتان بخواند و از اکانت شما جوابش را بدهد. هر وقت خودتان در آن گفتگو بنویسید، دستیار کنار می‌رود.")}</p>
      {people.length ? (
        <div>
        <div className="mb-1.5 flex px-3 text-[11px] text-muted-foreground"><span className="flex-1">{t("افراد")}</span><span>{t("جواب از طرف من")}</span></div>
        <ul className="divide-y rounded-xl border">
          {people.map((p) => (
            <li key={p.id} className="flex min-h-14 items-center gap-3 px-3 py-2">
              <Avatar name={p.name} size="size-8" text="text-[11px]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate"><bdi>{p.name}</bdi></span>
                {p.username ? <bdi dir="ltr" className="block truncate text-xs text-muted-foreground">@{p.username}</bdi> : null}
              </span>
              {p.chatId ? <a href={`#/c/${p.chatId}`} aria-label={t("گفتگو")} title={t("گفتگو")} className="press flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"><MessageSquare className="size-4" /></a> : null}
              <Switch checked={p.watch} disabled={busy} onCheckedChange={(watch) => call(() => api(`${BASE}/people/${p.id}`, { method: "PATCH", body: { watch } }))} label={t("جواب از طرف من")} size="sm" />
            </li>
          ))}
        </ul>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">{t("هنوز کسی پیام نداده؛ هر کس به اکانتتان پیام بدهد این‌جا می‌آید.")}</p>
      )}
    </div>
  );
}
