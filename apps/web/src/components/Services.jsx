import { useState } from "react";
import { BarChart3, Boxes, CheckCircle2, ChevronDown, CircleHelp, Cloud, Database, GitBranch, Globe, History, KeyRound, Network, Puzzle, Router, Server, Terminal, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { locale, t } from "../i18n.js";
import { Button, Select, TextInput } from "./form.jsx";
import { Switch } from "./Switch.jsx";
import { agoPhrase } from "../shell-parts.js";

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
// Where a key's value comes from when it is set here (broker refs.mjs). Anything but «مقدار» stores only a
// pointer; the broker reads the value from that secret manager when a tool needs it.
const KINDS = [
  { value: "value", label: t("خود مقدار") },
  { value: "infisical", label: "Infisical" },
  { value: "1password", label: "1Password" },
  { value: "bitwarden", label: "Bitwarden" },
  { value: "command", label: t("فرمان کمکی") },
];
const KIND_NAME = { infisical: "Infisical", "1password": "1Password", bitwarden: "Bitwarden", command: t("فرمان کمکی") };
const REF_PREFIX = "griffin-ref:";
const BLANK = { value: "", name: "", path: "/", environment: "prod", ref: "", id: "", field: "password", command: "" };
function refValue(kind, f) {
  if (kind === "value") return f.value.trim();
  const pick = {
    infisical: { name: f.name.trim(), path: f.path.trim() || "/", environment: f.environment.trim() || "prod" },
    "1password": { ref: f.ref.trim() },
    bitwarden: { id: f.id.trim(), field: f.field.trim() || "password" },
    command: { command: f.command.trim() },
  }[kind];
  return Object.values(pick)[0] ? REF_PREFIX + JSON.stringify({ kind, ...pick }) : "";
}
const STATE = {
  ready: { label: t("وصل"), tone: "bg-ok/10 text-ok" },
  missing: { label: t("نیاز به اتصال"), tone: "bg-warn/10 text-warn" },
  error: { label: t("خطا"), tone: "bg-bad/10 text-bad" },
  off: { label: t("خاموش"), tone: "bg-muted text-muted-foreground" },
};
const n = (x) => Number(x || 0).toLocaleString(locale);

export function ServiceCard({ ext, calls = [], busy, onSwitch, onChanged }) {
  const meta = ABOUT[ext.service] || { icon: Puzzle, about: "" };
  const Icon = meta.icon;
  const [check, setCheck] = useState(null);
  // A check that just failed outranks the configured state: the key is there but the service does not answer.
  const state = !ext.enabled ? STATE.off : check && !check.busy && !check.ok ? STATE.error : STATE[ext.status] || STATE.ready;
  const [editing, setEditing] = useState(null);
  const [showTools, setShowTools] = useState(false);
  const [showCalls, setShowCalls] = useState(false);
  const week = calls.filter((c) => Date.now() - Date.parse(c.at) < 7 * 86_400_000).length;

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
          {calls.length ? (
            <p className="text-xs leading-5 text-muted-foreground">
              {t("آخرین استفاده {ago} با {tool}؛ {n} بار در هفتهٔ گذشته", { ago: agoPhrase(calls[0].at), tool: calls[0].tool, n: n(week) })}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {ext.checkable && ext.status !== "missing" ? <Button size="sm" busy={Boolean(check?.busy)} onClick={runCheck}>{t("بررسی اتصال")}</Button> : null}
            {ext.tools?.length ? (
              <button type="button" onClick={() => setShowTools((v) => !v)} aria-expanded={showTools} className="press inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                {t("{n} ابزار", { n: n(ext.tools.length) })}
                <ChevronDown className={`size-3.5 transition-transform ${showTools ? "rotate-180" : ""}`} aria-hidden />
              </button>
            ) : null}
            {calls.length ? (
              <button type="button" onClick={() => setShowCalls((v) => !v)} aria-expanded={showCalls} className="press inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                <History className="size-3.5" aria-hidden />
                {t("گزارش استفاده")}
                <ChevronDown className={`size-3.5 transition-transform ${showCalls ? "rotate-180" : ""}`} aria-hidden />
              </button>
            ) : null}
          </div>
          {showCalls ? (
            <ul className="divide-y rounded-lg border text-xs">
              {calls.slice(0, 15).map((c, i) => (
                <li key={`${c.at}-${i}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 px-2.5 py-1.5 sm:grid-cols-[auto_10rem_minmax(0,1fr)_auto]">
                  {c.ok ? <CheckCircle2 className="size-3.5 text-ok" aria-label={t("موفق")} /> : <XCircle className="size-3.5 text-bad" aria-label={t("ناموفق")} />}
                  <code dir="ltr" className="truncate text-start text-[11px]">{c.tool}</code>
                  <span dir="ltr" className="hidden truncate text-start text-[11px] text-muted-foreground sm:block">{(c.items || []).join(", ")}</span>
                  <span className="text-muted-foreground">{agoPhrase(c.at)}</span>
                  {c.error ? <span className="col-start-2 col-end-[-1] truncate text-[11px] text-bad" dir="auto" title={c.error}>{c.error}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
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

// One key's source and value, shared by the service cards and an extension's install dialog.
export function useKeySource() {
  const [kind, setKind] = useState("value");
  const [f, setF] = useState(BLANK);
  return {
    kind,
    setKind,
    value: refValue(kind, f),
    field: (key) => ({ value: f[key], onChange: (e) => setF({ ...f, [key]: e.target.value }) }),
    reset: () => setF(BLANK),
  };
}

export function KeySourceFields({ src, label, autoFocus = true }) {
  const { kind, setKind, field } = src;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={kind} onChange={setKind} options={KINDS} aria-label={t("مقدار از کجا بیاید")} className="w-full sm:w-40" />
        {kind === "value" ? <TextInput type="password" autoComplete="off" autoFocus={autoFocus} ltr {...field("value")} placeholder={t("مقدار را اینجا بگذارید")} aria-label={label} className="min-w-0 flex-1" /> : null}
        {kind === "infisical" ? (
          <div className="grid w-full gap-2 sm:grid-cols-[1fr_7rem_6rem]">
            <Labeled text={t("نام کلید")}><TextInput ltr autoFocus={autoFocus} {...field("name")} placeholder="GITLAB_TOKEN" aria-label={t("نام کلید در Infisical")} /></Labeled>
            <Labeled text={t("مسیر")}><TextInput ltr {...field("path")} aria-label={t("مسیر در Infisical")} /></Labeled>
            <Labeled text={t("محیط")}><TextInput ltr {...field("environment")} aria-label={t("محیط در Infisical")} /></Labeled>
          </div>
        ) : null}
        {kind === "1password" ? <TextInput ltr autoFocus={autoFocus} {...field("ref")} placeholder="op://vault/item/field" aria-label={t("ارجاع 1Password")} className="min-w-0 flex-1" /> : null}
        {kind === "bitwarden" ? (
          <div className="grid w-full gap-2 sm:grid-cols-[1fr_8rem]">
            <Labeled text={t("شناسهٔ آیتم")}><TextInput ltr autoFocus={autoFocus} {...field("id")} aria-label={t("شناسهٔ آیتم در Bitwarden")} /></Labeled>
            <Labeled text={t("فیلد")}><TextInput ltr {...field("field")} aria-label={t("فیلد در Bitwarden")} /></Labeled>
          </div>
        ) : null}
        {kind === "command" ? <TextInput ltr autoFocus={autoFocus} {...field("command")} placeholder="pass show gitlab/token" aria-label={t("فرمان کمکی")} className="min-w-0 flex-1" /> : null}
      </div>
      {kind !== "value" ? (
        <p className="text-[11px] leading-5 text-muted-foreground">
          {kind === "command"
            ? t("فرمانی که روی همین سرور اجرا می‌شود و مقدار را چاپ می‌کند. فقط ارجاع ذخیره می‌شود و هر بار که ابزاری لازمش دارد خوانده می‌شود.")
            : t("فقط ارجاع ذخیره می‌شود؛ مقدار هر بار که ابزاری لازمش دارد از {kind} خوانده می‌شود و هیچ‌وقت به مدل یا مرورگر نمی‌رسد.", { kind: KIND_NAME[kind] })}
        </p>
      ) : null}
    </div>
  );
}

const Labeled = ({ text, children }) => (
  <label className="block min-w-0 space-y-1">
    <span className="block text-[11px] text-muted-foreground">{text}</span>
    {children}
  </label>
);

/** Where a set key's value comes from, in words. */
export function keyWhere(item) {
  return item?.ref ? t("از {kind}: {where}", { kind: KIND_NAME[item.ref.kind] || item.ref.kind, where: item.ref.label }) : SOURCE[item?.source] || item?.source || "";
}

function SecretLine({ secret, editing, onEdit, onCancel, onSaved }) {
  const src = useKeySource();
  const [saving, setSaving] = useState(false);
  const label = SECRET_LABEL[secret.item] || secret.item;
  async function save(e) {
    e.preventDefault();
    if (!src.value) return;
    setSaving(true);
    try {
      await api("/api/secrets", { method: "PUT", body: { scope: "tools", name: secret.item, value: src.value } });
      toast.success(t("«{name}» ذخیره شد", { name: label }));
      src.reset();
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
          <p dir="auto" className="truncate text-start text-[11px] leading-5 text-muted-foreground">
            {set ? keyWhere(secret) : secret.optional ? t("تنظیم نشده") : t("تنظیم نشده؛ تا وصلش نکنید ابزارهایش به گفتگوها داده نمی‌شوند")}
          </p>
        </div>
        {!editing ? (
          <Button size="sm" variant={set || secret.optional ? "secondary" : "primary"} onClick={onEdit}>{set ? t("تغییر") : t("وصل کن")}</Button>
        ) : null}
      </div>
      {editing ? (
        <form onSubmit={save} className="space-y-2 sm:ms-5.5">
          <KeySourceFields src={src} label={label} />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" type="submit" busy={saving} disabled={!src.value}>{t("ذخیره")}</Button>
            <Button size="sm" type="button" onClick={onCancel} disabled={saving}>{t("بیخیال")}</Button>
          </div>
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
