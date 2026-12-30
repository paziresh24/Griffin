import { useState } from "react";
import { BarChart3, Boxes, CheckCircle2, ChevronDown, CircleHelp, Cloud, Database, GitBranch, Globe, KeyRound, Network, Puzzle, Router, Server, Terminal, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { locale, t } from "../i18n.js";
import { Button, TextInput } from "./form.jsx";
import { Switch } from "./Switch.jsx";

// «افزونه‌های من» → the services this install's broker serves (GitLab, Kubernetes, Arvan, NSIN, …) as
// built-in extensions (docs/plugins.md). Each card is the whole story of one service: what it is, whether
// it is connected, the key it needs and where that key comes from, «بررسی» to prove it works now, and a
// switch that takes its tools out of every chat. A key goes in and never comes back.

const ABOUT = {
  kubernetes: { icon: Boxes, about: t("کلاسترها: وضعیت، لاگ، متریک، هشدار و پایگاه‌دادهٔ Postgres") },
  grafana: { icon: BarChart3, about: t("داشبوردها و کوئری‌های Grafana") },
  s3: { icon: Database, about: t("خواندن فایل‌های باکت‌های S3") },
  gitlab: { icon: GitBranch, about: t("پروژه‌ها، مرج‌ریکوئست‌ها، پایپ‌لاین و کلون مخزن") },
  infisical: { icon: KeyRound, about: t("خواندن و نوشتن سکرت‌ها در پروژه‌های Infisical") },
  arvan: { icon: Cloud, about: t("دامنه، DNS، کش، گواهی و گزارش‌های ابر آروان") },
  nsin: { icon: Globe, about: t("دامنه، DNS، کش، قوانین لبه و گزارش‌های انسین") },
  mikrotik: { icon: Router, about: t("روترهای MikroTik: خواندن تنظیمات و تغییرهای محدود") },
  vcenter: { icon: Server, about: t("ماشین‌های مجازی vCenter") },
  shell: { icon: Terminal, about: t("اجرای فرمان در سندباکس و سرورهای اشکال‌زدایی") },
  ssh: { icon: Terminal, about: t("SSH به سرورها با کلید پلتفرم") },
  network: { icon: Network, name: t("بررسی شبکه"), about: t("بررسی DNS، HTTP و گواهی TLS؛ بدون رمز") },
};
const SECRET_LABEL = {
  "kube__token": t("توکن کلاستر"),
  "gitlab__token": t("توکن خواندن GitLab"),
  "gitlab__write-token": t("توکن نوشتن GitLab (اختیاری)"),
  "infisical__universal-auth": t("ورود Infisical (Universal Auth)"),
  "arvan__api-key": t("کلید API آروان"),
  "nsin__api-key": t("کلید API انسین"),
  "ssh-bastion__owner-key": t("کلید SSH"),
};
const SOURCE = { broker: t("در گاوصندوق همین سرور"), openbao: t("از OpenBao"), infisical: t("از Infisical") };
const STATE = {
  ready: { label: t("وصل"), tone: "bg-ok/10 text-ok" },
  missing: { label: t("نیاز به اتصال"), tone: "bg-warn/10 text-warn" },
  error: { label: t("خطا"), tone: "bg-bad/10 text-bad" },
  off: { label: t("خاموش"), tone: "bg-muted text-muted-foreground" },
};
const n = (x) => Number(x || 0).toLocaleString(locale);

export function ServiceCard({ ext, busy, onSwitch, onChanged }) {
  const meta = ABOUT[ext.service] || { icon: Puzzle, about: "" };
  const Icon = meta.icon;
  const [check, setCheck] = useState(null);
  // A check that just failed outranks the configured state: the key is there but the service does not answer.
  const state = !ext.enabled ? STATE.off : check && !check.busy && !check.ok ? STATE.error : STATE[ext.status] || STATE.ready;
  const [editing, setEditing] = useState(null);
  const [showTools, setShowTools] = useState(false);

  async function runCheck() {
    setCheck({ busy: true });
    try {
      const { result } = await api(`/api/extensions/${encodeURIComponent(ext.id)}/check`, { method: "POST" });
      setCheck(result);
    } catch (e) {
      setCheck({ ok: false, detail: e.message });
    }
  }

  return (
    <div className={`rounded-xl border bg-card p-3.5 ${ext.enabled && ext.status === "error" ? "border-bad/40" : ext.enabled && ext.status === "missing" ? "border-warn/40" : ""}`}>
      <div className="flex items-start gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${ext.enabled ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground"}`}>
          <Icon className="size-4.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{meta.name || ext.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] ${state.tone}`}>{state.label}</span>
          </div>
          {meta.about ? <p className="text-xs leading-5 text-muted-foreground">{meta.about}</p> : null}
        </div>
        <Switch checked={ext.enabled} busy={busy} label={meta.name || ext.name} onCheckedChange={onSwitch} />
      </div>

      {ext.enabled ? (
        <div className="mt-3 space-y-2 border-t pt-3 sm:ms-12">
          {ext.secrets?.length ? (
            ext.secrets.map((s) => (
              <SecretLine key={s.item} secret={s} editing={editing === s.item} onEdit={() => setEditing(s.item)} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); setCheck(null); onChanged(); }} />
            ))
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">{t("بدون رمز؛ از پیکربندی سرور ابزارها کار می‌کند.")}</p>
          )}
          {ext.targets?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {ext.targets.map((x) => <span key={x} dir="ltr" className="max-w-full truncate rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{x}</span>)}
            </div>
          ) : null}
          {ext.error ? <p className="text-xs leading-5 text-bad" dir="auto">{ext.error}</p> : null}
          {check && !check.busy ? <CheckLine check={check} /> : null}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {ext.checkable && ext.status !== "missing" ? <Button size="sm" busy={Boolean(check?.busy)} onClick={runCheck}>{t("بررسی اتصال")}</Button> : null}
            {ext.tools?.length ? (
              <button type="button" onClick={() => setShowTools((v) => !v)} aria-expanded={showTools} className="press inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                {t("{n} ابزار", { n: n(ext.tools.length) })}
                <ChevronDown className={`size-3.5 transition-transform ${showTools ? "rotate-180" : ""}`} aria-hidden />
              </button>
            ) : null}
          </div>
          {showTools ? (
            <div className="flex flex-wrap gap-1" dir="ltr">
              {ext.tools.map((x) => <code key={x} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{x}</code>)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SecretLine({ secret, editing, onEdit, onCancel, onSaved }) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const label = SECRET_LABEL[secret.item] || secret.item;
  async function save(e) {
    e.preventDefault();
    if (!value.trim()) return;
    setSaving(true);
    try {
      await api("/api/secrets", { method: "PUT", body: { scope: "tools", name: secret.item, value } });
      toast.success(t("«{name}» ذخیره شد", { name: label }));
      setValue("");
      onSaved();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }
  const set = Boolean(secret.source);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <KeyRound className={`size-3.5 shrink-0 ${set ? "text-muted-foreground" : secret.optional ? "text-muted-foreground" : "text-warn"}`} aria-hidden />
        <div className="min-w-0 flex-1" title={secret.item}>
          <p className="text-xs">{label}</p>
          <p className="text-[11px] leading-5 text-muted-foreground">
            {set ? SOURCE[secret.source] || secret.source : secret.optional ? t("تنظیم نشده") : t("تنظیم نشده؛ تا وصلش نکنید ابزارهایش به گفتگوها داده نمی‌شوند")}
          </p>
        </div>
        {!editing ? (
          <Button size="sm" variant={set || secret.optional ? "secondary" : "primary"} onClick={onEdit}>{set ? t("تغییر") : t("وصل کردن")}</Button>
        ) : null}
      </div>
      {editing ? (
        <form onSubmit={save} className="flex flex-wrap items-center gap-2 sm:ms-5.5">
          <TextInput
            type="password"
            autoComplete="off"
            autoFocus
            ltr
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={t("مقدار را اینجا بگذارید")}
            aria-label={label}
            className="min-w-0 flex-1"
          />
          <Button size="sm" variant="primary" type="submit" busy={saving} disabled={!value.trim()}>{t("ذخیره")}</Button>
          <Button size="sm" type="button" onClick={onCancel} disabled={saving}>{t("بیخیال")}</Button>
        </form>
      ) : null}
    </div>
  );
}

// What «بررسی اتصال» found. A service with no read-only call is not shown as verified.
function CheckLine({ check }) {
  if (check.ok && check.checked === false) {
    return <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("راه‌اندازی شده؛ برای این سرویس بررسی خودکار نداریم.")}</p>;
  }
  return (
    <p className={`flex items-start gap-1.5 text-xs leading-5 ${check.ok ? "text-ok" : "text-bad"}`}>
      {check.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <XCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      <span className="min-w-0">
        {check.ok ? t("کار می‌کند") : t("کار نکرد")}: <span dir="ltr" className="break-words">{check.detail}</span>
        {check.ms != null ? <span className="text-muted-foreground"> · {t("{n} میلی‌ثانیه", { n: n(check.ms) })}</span> : null}
      </span>
    </p>
  );
}
