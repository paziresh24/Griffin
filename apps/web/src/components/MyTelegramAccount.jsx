import { useCallback, useEffect, useState } from "react";
import { Switch } from "radix-ui";
import { Loader2, LogOut, MessageSquare, Send } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { t } from "../i18n.js";

// A team member's own Telegram account (server integrations/member-account.mjs): log in with phone,
// code and two-step password; then choose who their assistant answers from their account. Their
// people and conversations are theirs alone — the owner and teammates never see them.
const BASE = "/api/me/telegram-account";
const input = "w-full rounded-lg border bg-background px-3 py-2 text-sm";
const button = "press inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50";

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
      <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
        {data === null ? <div className="flex justify-center py-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div> : data.account ? <Connected data={data} onChange={load} /> : <Login preset={data.preset} onDone={load} />}
      </div>
    </section>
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
    <div className="space-y-3 text-sm">
      <p className="text-xs leading-5 text-muted-foreground">{t("اکانت تلگرام خودتان را وصل کنید تا در «پیام‌های ذخیره‌شده» با دستیارتان حرف بزنید (پیام را با «/ask» یا «.» شروع کنید) و برای کسانی که خودتان انتخاب می‌کنید از طرف شما جواب بدهد. این اکانت فقط مال شماست؛ مالک نصب و همکاران نه آن را می‌بینند نه پیام‌هایش را.")}</p>
      {!step ? (
        <>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+98912…" dir="ltr" inputMode="tel" className={input} aria-label={t("شماره تلگرام")} />
          {preset ? null : (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t("مدیر تیم هنوز اپ تلگرام این نصب را تنظیم نکرده؛ از او بخواهید، یا api_id و api_hash خودتان را از my.telegram.org بنویسید.")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input value={own.apiId} onChange={(e) => setOwn({ ...own, apiId: e.target.value })} placeholder="api_id" dir="ltr" className={input} />
                <input value={own.apiHash} onChange={(e) => setOwn({ ...own, apiHash: e.target.value })} placeholder="api_hash" dir="ltr" autoComplete="off" className={`${input} font-mono`} />
              </div>
            </div>
          )}
          <button type="button" disabled={busy || !phone} onClick={start} className={button}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}{t("فرستادن کد")}</button>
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
  const state = !account.enabled ? t("خاموش") : account.status?.state === "polling" ? t("وصل") : account.status?.state === "error" ? t("خطا") : t("در حال اتصال");
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2">
        <Send className="size-4 text-muted-foreground" />
        <span className="font-medium" dir="auto">{account.name}</span>
        {account.username ? <bdi dir="ltr" className="text-xs text-muted-foreground">@{account.username}</bdi> : null}
        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{state}</span>
        <Switch.Root checked={account.enabled} disabled={busy} onCheckedChange={(enabled) => call(() => api(BASE, { method: "PATCH", body: { enabled } }))} dir="ltr" aria-label={t("فعال")} className="relative ms-auto h-5 w-9 shrink-0 rounded-full bg-muted-foreground/25 transition-colors data-[state=checked]:bg-primary">
          <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform duration-200 data-[state=checked]:translate-x-[1.125rem]" />
        </Switch.Root>
        <button type="button" onClick={disconnect} disabled={busy} aria-label={t("جدا کردن")} className="press flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-bad"><LogOut className="size-4" /></button>
      </div>
      {account.status?.state === "error" && account.status.lastError ? <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs" dir="auto">{account.status.lastError}</p> : null}
      <p className="text-xs leading-5 text-muted-foreground">{t("«جواب از طرف من» را برای هر کس روشن کنید تا دستیارتان پیامش را در گفتگوی خودتان بخواند و از اکانت شما جوابش را بدهد. هر وقت خودتان در آن گفتگو بنویسید، دستیار کنار می‌رود.")}</p>
      {people.length ? (
        <ul className="divide-y rounded-xl border">
          {people.map((p) => (
            <li key={p.id} className="flex items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate" dir="auto">{p.name}{p.username ? <bdi dir="ltr" className="ms-1 text-xs text-muted-foreground">@{p.username}</bdi> : null}</span>
              {p.chatId ? <a href={`#/c/${p.chatId}`} aria-label={t("گفتگو")} className="press flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"><MessageSquare className="size-4" /></a> : null}
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {t("جواب از طرف من")}
                <Switch.Root checked={p.watch} disabled={busy} onCheckedChange={(watch) => call(() => api(`${BASE}/people/${p.id}`, { method: "PATCH", body: { watch } }))} dir="ltr" className="relative h-5 w-9 shrink-0 rounded-full bg-muted-foreground/25 transition-colors data-[state=checked]:bg-primary">
                  <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-background shadow transition-transform duration-200 data-[state=checked]:translate-x-[1.125rem]" />
                </Switch.Root>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("هنوز کسی پیام نداده؛ هر کس به اکانتتان پیام بدهد این‌جا می‌آید.")}</p>
      )}
    </div>
  );
}
