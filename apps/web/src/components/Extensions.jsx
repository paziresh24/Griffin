import { useCallback, useEffect, useState } from "react";
import { Collapsible, Dialog, Tabs } from "radix-ui";
import { AlertTriangle, Bot, Check, CheckCircle2, ChevronDown, Copy, Download, FileCode2, Loader2, Plug, Puzzle, Search, Settings2, ShieldCheck, Sparkles, Store, Trash2, Upload, Webhook, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { readSetting, writeSetting } from "../brand.js";
import { isRtl, locale, t } from "../i18n.js";
import { Button, Field, IconButton, Select, TextInput } from "./form.jsx";
import { ModulesSection } from "./Modules.jsx";
import { KeySourceFields, ServiceCard, keyWhere, useKeySource } from "./Services.jsx";
import { Switch } from "./Switch.jsx";

// Settings → «افزونه‌ها» (docs/plugins.md): the modules as before, and the extension store beside them —
// browse it, install from it, the extensions this install holds, publishing your own, and (for the
// store's admin) the review queue. Everything goes through this install's server (/api/extensions,
// /api/store/*): the browser never holds the store key.

const TAB_KEY = "griffin.extensions.tab";
const PART_ICON = { skills: Sparkles, commands: FileCode2, agents: Bot, mcpServers: Plug, hooks: Webhook };
const PART_LABEL = { skills: t("skill"), commands: t("فرمان"), agents: t("ایجنت"), mcpServers: t("اتصال MCP"), hooks: t("hook") };
const VISIBILITY = [
  { value: "private", label: t("خصوصی — فقط همین نصب") },
  { value: "link", label: t("با لینک — هر کس لینک را دارد") },
  { value: "org", label: t("سازمان — نصب‌های عضو این استور") },
  { value: "public", label: t("عمومی — در فهرست برای همه") },
];
const STATUS = {
  pending: { label: t("در صف بازبینی"), tone: "bg-warn/10 text-warn" },
  approved: { label: t("تأیید شد"), tone: "bg-ok/10 text-ok" },
  rejected: { label: t("رد شد"), tone: "bg-bad/10 text-bad" },
};
const n = (x) => Number(x || 0).toLocaleString(locale);
const plural = (count, one) => `${n(count)} ${one}`;

export function ExtensionsSection() {
  const [tab, setTabState] = useState(() => readSetting(TAB_KEY, "mine"));
  const [store, setStore] = useState(null);
  const setTab = (v) => {
    setTabState(v);
    writeSetting(TAB_KEY, v);
  };
  const loadStore = useCallback(() => api("/api/store").then(setStore).catch(() => setStore({ url: null })), []);
  useEffect(() => {
    loadStore();
  }, [loadStore]);
  const tabs = [
    { value: "mine", label: t("افزونه‌های من") },
    { value: "store", label: t("استور") },
    { value: "publish", label: t("انتشار") },
    ...(store?.admin ? [{ value: "review", label: t("بازبینی") }] : []),
  ];
  const current = tabs.some((x) => x.value === tab) ? tab : "mine";
  return (
    <Tabs.Root value={current} onValueChange={setTab} dir={isRtl ? "rtl" : "ltr"} className="space-y-5">
      <Tabs.List aria-label={t("افزونه‌ها")} className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg border bg-muted/40 p-0.5">
        {tabs.map((x) => (
          <Tabs.Trigger key={x.value} value={x.value} className="press h-11 shrink-0 whitespace-nowrap rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs sm:h-8">
            {x.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value="mine"><MineTab /></Tabs.Content>
      <Tabs.Content value="store"><StoreTab store={store} onInstalled={() => setTab("mine")} /></Tabs.Content>
      <Tabs.Content value="publish"><PublishTab store={store} onAdmin={loadStore} /></Tabs.Content>
      {store?.admin ? <Tabs.Content value="review"><ReviewTab /></Tabs.Content> : null}
    </Tabs.Root>
  );
}

// ——— shared bits ———
const missingSettings = (e) => (e.userConfig || []).some((k) => k.required && (k.sensitive ? !k.set : !(e.config?.[k.key] ?? k.default)));

function Loading() {
  return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t("در حال خواندن…")}</p>;
}

function Failed({ error, onRetry }) {
  return (
    <div className="rounded-xl border border-bad/40 bg-bad/5 p-4 text-sm">
      <p className="text-bad">{error}</p>
      {onRetry ? <Button size="sm" className="mt-3" onClick={onRetry}>{t("دوباره")}</Button> : null}
    </div>
  );
}

function Empty({ icon: Icon, title, children }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
      <Icon className="size-6 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium">{title}</p>
      {children ? <p className="max-w-sm text-xs leading-5 text-muted-foreground">{children}</p> : null}
    </div>
  );
}

function NoStore() {
  return <Empty icon={Store} title={t("هنوز به استوری وصل نیست")}>{t("آدرس استور را در تنظیمات ← پیکربندی، کلید STORE_URL بگذارید؛ این نصب خودش در آن ثبت‌نام می‌کند.")}</Empty>;
}

function ExtIcon({ on = true }) {
  return (
    <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${on ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground"}`}>
      <Puzzle className="size-4.5" aria-hidden />
    </span>
  );
}

function Pill({ tone = "bg-muted text-muted-foreground", children }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] ${tone}`}>{children}</span>;
}

/** What an extension brings, as chips: «۲ skill · ۳ فرمان», then what waits for the sandbox and what Griffin does not take. */
function Parts({ manifest }) {
  if (!manifest) return null;
  const have = [["skills", manifest.skills?.length], ["commands", manifest.commands?.length], ["mcpServers", manifest.mcpServers?.length]].filter(([, c]) => c);
  return (
    <div className="flex flex-wrap gap-1.5">
      {have.map(([k, c]) => {
        const Icon = PART_ICON[k];
        return <span key={k} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"><Icon className="size-3" aria-hidden />{plural(c, PART_LABEL[k])}</span>;
      })}
      {(manifest.later || []).map((k) => {
        const Icon = PART_ICON[k] || Puzzle;
        return <span key={k} title={t("هنوز روی این نصب اجرا نمی‌شود")} className="inline-flex items-center gap-1 rounded-md border border-dashed px-2 py-0.5 text-[11px] text-muted-foreground"><Icon className="size-3" aria-hidden />{PART_LABEL[k] || k} · {t("به‌زودی")}</span>;
      })}
    </div>
  );
}

// ——— store ———

function StoreTab({ store, onInstalled }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState(new Set());
  const [open, setOpen] = useState(null); // { id } from the list, or { link } from a shared link code
  const [link, setLink] = useState("");
  const [didInstall, setDidInstall] = useState(false);
  const load = useCallback(async () => {
    try {
      const [catalog, mine] = await Promise.all([api(`/api/store/catalog${query ? `?q=${encodeURIComponent(query)}` : ""}`), api("/api/extensions")]);
      setList(catalog.extensions);
      setInstalled(new Set(mine.extensions.filter((e) => !e.builtin).map((e) => e.id)));
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [query]);
  useEffect(() => {
    if (!store?.url) return undefined;
    const timer = setTimeout(load, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [store?.url, load, query]);

  if (store && !store.url) return <NoStore />;
  if (error) return <Failed error={error} onRetry={load} />;
  if (!list) return <Loading />;
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative block min-w-0 sm:w-72">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("جستجوی افزونه")} aria-label={t("جستجوی افزونه")} className="h-11 w-full rounded-lg border bg-background pe-3 ps-9 text-sm sm:h-9" />
        </label>
        <form className="flex min-w-0 gap-2 sm:ms-auto" onSubmit={(e) => { e.preventDefault(); if (link.trim()) setOpen({ link: link.trim() }); }}>
          <TextInput ltr mono value={link} onChange={(e) => setLink(e.target.value)} placeholder={t("کد لینک افزونه")} aria-label={t("کد لینک یک افزونه")} className="min-w-0 flex-1 sm:w-44" />
          <Button type="submit" disabled={!link.trim()}>{t("باز کن")}</Button>
        </form>
      </div>
      {!list.length ? (
        <Empty icon={Store} title={query ? t("افزونه‌ای با این نام نیست") : t("استور هنوز خالی است")}>{query ? null : t("اولین افزونه را از زبانهٔ «انتشار» بفرستید.")}</Empty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {list.map((e) => <StoreCard key={e.id} ext={e} installed={installed.has(e.id)} onOpen={() => setOpen({ id: e.id })} />)}
        </div>
      )}
      <ExtensionDialog
        target={open}
        installed={installed}
        onClose={() => {
          setOpen(null);
          if (didInstall) onInstalled();
          setDidInstall(false);
        }}
        onInstalled={() => {
          setLink("");
          setDidInstall(true);
          load();
        }}
      />
    </div>
  );
}

function StoreCard({ ext, installed, onOpen }) {
  const m = ext.latest?.manifest || {};
  return (
    <button type="button" onClick={onOpen} className="press flex min-w-0 items-start gap-3 rounded-xl border bg-card p-3.5 text-start transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
      <ExtIcon />
      <span className="min-w-0 flex-1 space-y-1.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{m.name || ext.id}</span>
          {installed ? <Pill tone="bg-ok/10 text-ok">{t("نصب شده")}</Pill> : null}
        </span>
        {m.description ? <span dir="auto" className="line-clamp-2 block text-start text-xs leading-5 text-muted-foreground">{m.description}</span> : null}
        <Parts manifest={m} />
        <span className="block text-[11px] text-muted-foreground">
          {[m.author, ext.latest?.version ? t("نسخهٔ {v}", { v: ext.latest.version }) : "", t("{n} نصب", { n: n(ext.installs) })].filter(Boolean).join(" · ")}
        </span>
      </span>
    </button>
  );
}

/** One extension from the store: what it brings, then «نصب» (or «به‌روزرسانی»). Nothing in it runs on install. */
// What an extension says it will use, in plain words (griffin/extension.json permissions + its keys).
function permissionLines(m) {
  const p = m.permissions || {};
  const join = (list) => list.join(t("، "));
  const keys = (m.userConfig || []).filter((k) => k.sensitive).length;
  return [
    p.tools?.length ? t("این ابزارهای گریفین را صدا می‌زند: {list}", { list: join(p.tools) }) : null,
    p.hosts?.length ? t("به این مقصدها وصل می‌شود: {list}", { list: join(p.hosts) }) : null,
    p.pages?.length ? t("این صفحه‌ها را به گریفین اضافه می‌کند: {list}", { list: join(p.pages) }) : null,
    p.jobs ? t("جاب زمان‌بندی‌شده می‌سازد") : null,
    p.ai ? t("از مدل کوچک گریفین استفاده می‌کند") : null,
    keys ? t("{n} کلید لازم دارد که در گام بعد وصل می‌کنید", { n: n(keys) }) : null,
  ].filter(Boolean);
}

// A server it brings that does what one of this install's services already does (docs/plugins.md «تداخل»).
function overlaps(m, services) {
  return (m.connects || []).flatMap((c) => {
    const hay = `${c.name} ${c.url || ""}`.toLowerCase();
    const s = services.find((x) => hay.includes(String(x.service || "").toLowerCase()) || hay.includes(String(x.name || "").toLowerCase()));
    return s ? [{ server: c.name, service: s.name }] : [];
  });
}

const STEPS = [t("دسترسی‌ها"), t("اتصال"), t("تمام")];

// The install dialog: 1) what it adds, what it asks for, what it overlaps; 2) its keys and settings
// (only when it has any); 3) done, and where to find it.
function ExtensionDialog({ target, installed: installedIds, onClose, onInstalled }) {
  const [ext, setExt] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [mine, setMine] = useState(null); // the installed copy, with its keys' state
  const [services, setServices] = useState([]);
  const key = target?.link || target?.id || "";
  useEffect(() => {
    setExt(null);
    setError(null);
    setStep(0);
    setMine(null);
    if (!target) return;
    const url = target.link ? `/api/store/link/${encodeURIComponent(target.link)}` : `/api/store/extensions/${encodeURIComponent(target.id)}`;
    api(url).then(setExt, (e) => setError(e.message));
    api("/api/extensions").then((r) => setServices(r.extensions.filter((e) => e.kind === "service")), () => setServices([]));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = ext?.id || target?.id || "";
  const installed = installedIds.has(id);
  const m = ext?.latest?.manifest || {};
  const perms = permissionLines(m);
  const clash = overlaps(m, services);
  async function install() {
    setBusy(true);
    try {
      await api(`/api/store/extensions/${encodeURIComponent(id)}/install${target?.link ? `?link=${encodeURIComponent(target.link)}` : ""}`, { method: "POST" });
      const now = (await api("/api/extensions")).extensions.find((e) => e.id === id) || null;
      setMine(now);
      onInstalled();
      setStep(now?.userConfig?.length ? 1 : 2);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  const title = m.name || id || t("افزونه");
  return (
    <Modal open={Boolean(target)} onClose={busy ? () => {} : onClose} title={title}>
      {error ? <Failed error={error} /> : !ext ? <Loading /> : (
        <div className="space-y-4">
          <ol className="flex items-center gap-2 text-xs text-muted-foreground" aria-label={t("گام‌های نصب")}>
            {STEPS.map((label, i) => (
              <li key={label} aria-current={i === step ? "step" : undefined} className={`flex items-center gap-1.5 ${i === step ? "font-medium text-foreground" : ""}`}>
                <span className={`grid size-5 place-items-center rounded-full border text-[11px] ${i < step ? "border-ok bg-ok/10 text-ok" : i === step ? "border-primary text-primary" : ""}`}>{i < step ? <Check className="size-3" aria-hidden /> : n(i + 1)}</span>
                {label}
                {i < STEPS.length - 1 ? <span className="mx-1 h-px w-4 bg-border" aria-hidden /> : null}
              </li>
            ))}
          </ol>
          {step === 0 ? (
            <>
              <div className="flex items-start gap-3">
                <ExtIcon />
                <div className="min-w-0 space-y-1">
                  {m.description ? <p dir="auto" className="text-start text-sm leading-6">{m.description}</p> : null}
                  <p className="text-xs text-muted-foreground">{[m.author, ext.latest?.version ? t("نسخهٔ {v}", { v: ext.latest.version }) : "", t("{n} نصب", { n: n(ext.installs) })].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <div className="space-y-2 rounded-lg border bg-background/60 p-3">
                <p className="text-xs font-medium text-foreground/80">{t("چه چیزی اضافه می‌کند")}</p>
                <ul className="space-y-1 text-sm">
                  {(m.skills || []).map((s) => <li key={`s-${s}`} className="flex items-center gap-2"><Sparkles className="size-3.5 text-muted-foreground" aria-hidden /><span dir="ltr">{ext.id}:{s}</span><span className="text-xs text-muted-foreground">{t("skill — روی همهٔ موتورها")}</span></li>)}
                  {(m.commands || []).map((c) => <li key={`c-${c}`} className="flex items-center gap-2"><FileCode2 className="size-3.5 text-muted-foreground" aria-hidden /><span dir="ltr">/{ext.id}:{c}</span><span className="text-xs text-muted-foreground">{t("فرمان در گفتگو")}</span></li>)}
                </ul>
                {(m.later || []).length ? <p className="text-xs leading-5 text-muted-foreground">{t("این بخش‌ها هنوز روی این نصب اجرا نمی‌شوند: {parts}", { parts: m.later.map((k) => PART_LABEL[k] || k).join(t("، ")) })}</p> : null}
                {(m.unsupported || []).length ? <p className="text-xs leading-5 text-muted-foreground">{t("گریفین این بخش‌ها را برنمی‌دارد: {parts}", { parts: m.unsupported.join(t("، ")) })}</p> : null}
              </div>
              <div className="space-y-2 rounded-lg border bg-background/60 p-3">
                <p className="text-xs font-medium text-foreground/80">{t("دسترسی‌ها")}</p>
                {perms.length ? (
                  <ul className="space-y-1 text-sm leading-6">{perms.map((line) => <li key={line} dir="auto" className="text-start">{line}</li>)}</ul>
                ) : <p className="text-sm leading-6 text-muted-foreground">{t("دسترسی خاصی نمی‌خواهد؛ فقط متن skill و فرمان به گفتگوها اضافه می‌کند.")}</p>}
                {clash.map((c) => (
                  <p key={c.server} className="flex items-start gap-1.5 text-xs leading-5 text-warn"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("اتصال «{server}» همان کار سرویس «{service}» را می‌کند که همین حالا دارید.", c)}</p>
                ))}
              </div>
              <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-ok" aria-hidden />{t("این نسخه را مدیر استور بازبینی و تأیید کرده؛ هنگام نصب هیچ کدی از آن اجرا نمی‌شود.")}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" icon={Download} busy={busy} onClick={install}>{installed ? t("به‌روزرسانی") : t("نصب")}</Button>
                <Button onClick={onClose} disabled={busy}>{t("بستن")}</Button>
              </div>
              {busy ? <p className="text-xs text-muted-foreground">{t("در حال دریافت از ریپوی افزونه؛ چند ثانیه طول می‌کشد…")}</p> : null}
            </>
          ) : null}
          {step === 1 && mine ? <ExtensionSettings ext={mine} onDone={() => setStep(2)} skipLabel={t("بعداً")} /> : null}
          {step === 2 ? (
            <>
              <p className="flex items-start gap-2 text-sm leading-6"><CheckCircle2 className="mt-1 size-4 shrink-0 text-ok" aria-hidden />{t("«{name}» نصب شد و در همهٔ گفتگوهای تازه در دسترس است.", { name: title })}</p>
              {(m.skills || []).length ? (
                <p className="text-xs leading-5 text-muted-foreground">{t("از دستیار بخواهید از skill «{skill}» استفاده کند.", { skill: `${id}:${m.skills[0]}` })}</p>
              ) : null}
              {(m.commands || []).length ? (
                <p className="text-xs leading-5 text-muted-foreground">{t("در گفتگو «/» بزنید تا فرمان‌هایش را ببینید.")}</p>
              ) : null}
              {mine && missingSettings(mine) ? (
                <p className="flex items-start gap-1.5 text-xs leading-5 text-warn"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("چند تنظیم لازم هنوز خالی است؛ از «افزونه‌های من» ← «تنظیمات» کاملش کنید.")}</p>
              ) : null}
              <Button variant="primary" onClick={onClose}>{t("بستن")}</Button>
            </>
          ) : null}
        </div>
      )}
    </Modal>
  );
}

// An extension's settings: plain ones as fields, secret ones with a source (the same picker as a service's key).
function ExtensionSettings({ ext, onDone, skipLabel = t("بیخیال") }) {
  const [values, setValues] = useState(() => Object.fromEntries((ext.userConfig || []).filter((k) => !k.sensitive).map((k) => [k.key, ext.config?.[k.key] ?? k.default ?? ""])));
  const [secretValues, setSecretValues] = useState({});
  const [saving, setSaving] = useState(false);
  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await api(`/api/extensions/${encodeURIComponent(ext.id)}/config`, { method: "PUT", body: { values: { ...values, ...secretValues } } });
      toast.success(t("تنظیمات «{name}» ذخیره شد", { name: ext.name || ext.id }));
      onDone(true);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form onSubmit={save} className="space-y-4">
      {(ext.userConfig || []).map((k) => (
        <div key={k.key} className="space-y-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-medium">{k.title}</span>
            {k.required ? <span className="text-[11px] text-muted-foreground">{t("لازم")}</span> : null}
            {k.sensitive ? <span dir="auto" className="text-[11px] text-muted-foreground">{k.set ? keyWhere(k.set) : t("تنظیم نشده")}</span> : null}
          </div>
          {k.description ? <p dir="auto" className="text-start text-xs leading-5 text-muted-foreground">{k.description}</p> : null}
          {k.sensitive ? (
            <SecretSetting label={k.title} onValue={(v) => setSecretValues((x) => ({ ...x, [k.key]: v }))} />
          ) : k.type === "boolean" ? (
            <Select value={String(values[k.key] || "false")} onChange={(v) => setValues({ ...values, [k.key]: v })} options={[{ value: "true", label: t("بله") }, { value: "false", label: t("نه") }]} aria-label={k.title} className="w-32" />
          ) : (
            <TextInput ltr={k.type !== "string"} inputMode={k.type === "number" ? "numeric" : undefined} value={values[k.key]} onChange={(e) => setValues({ ...values, [k.key]: e.target.value })} aria-label={k.title} />
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" type="submit" busy={saving}>{t("ذخیره")}</Button>
        <Button type="button" onClick={() => onDone(false)} disabled={saving}>{skipLabel}</Button>
      </div>
    </form>
  );
}

function SecretSetting({ label, onValue }) {
  const src = useKeySource();
  useEffect(() => {
    onValue(src.value);
  }, [src.value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <KeySourceFields src={src} label={label} autoFocus={false} />;
}

function Modal({ open, onClose, title, children }) {
  return (
    <Dialog.Root open={open} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] overlay" />
        <Dialog.Content dir={isRtl ? "rtl" : "ltr"} aria-describedby={undefined} className="pop fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border bg-card p-5 shadow-2xl">
          <div className="mb-4 flex items-start gap-2">
            <Dialog.Title className="min-w-0 flex-1 truncate font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="press -m-1 rounded-full p-1.5 hover:bg-muted" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ——— installed ———

function sourceLine(source) {
  if (!source) return "";
  if (source.origin?.store) return t("از استور");
  if (source.dev) return t("در حال توسعه — از یک پوشه روی سرور");
  return source.url ? `${source.url.replace(/^https:\/\//, "").replace(/\.git$/, "")}${source.subdir ? `/${source.subdir}` : ""} @ ${source.sha?.slice(0, 8)}` : "";
}

// «افزونه‌های من»: everything this install runs, in one place — the services (built in, each with its
// connection), the modules, the bundled skills, then what was installed from the store.
function MineTab() {
  const [all, setAll] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [settingsOf, setSettingsOf] = useState(null);
  const load = useCallback((fresh = false) => api(`/api/extensions${fresh ? "?fresh=1" : ""}`).then((r) => { setAll(r.extensions); setError(null); }, (e) => setError(e.message)), []);
  const list = all ? all.filter((e) => !e.builtin) : null;
  const services = all ? all.filter((e) => e.kind === "service") : [];
  const bundled = all?.find((e) => e.id === "griffin-skills");
  // The broker's log of tool calls (names and the keys each read, never a value), per service on its card.
  const [calls, setCalls] = useState([]);
  useEffect(() => {
    load();
    api("/api/connections/audit?limit=1000").then((r) => setCalls(r.calls || []), () => setCalls([]));
  }, [load]);
  async function toggle(ext, on) {
    setBusy(ext.id);
    try {
      await api(`/api/extensions/${encodeURIComponent(ext.id)}`, { method: "PATCH", body: { enabled: on } });
      await load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    const ext = removing;
    setBusy(ext.id);
    try {
      await api(`/api/extensions/${encodeURIComponent(ext.id)}`, { method: "DELETE" });
      toast.success(t("«{name}» حذف شد", { name: ext.name || ext.id }));
      setRemoving(null);
      await load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  if (error) return <Failed error={error} onRetry={() => load()} />;
  if (!list) return <Loading />;
  return (
    <div className="space-y-6">
      {services.length ? (
        <section className="space-y-2.5" aria-labelledby="ext-services">
          <div>
            <h3 id="ext-services" className="text-sm font-medium">{t("سرویس‌های این نصب")}</h3>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t("هر سرویسی که دستیار به آن وصل می‌شود، با کلیدی که لازم دارد. خاموش کنید تا ابزارهایش از همهٔ گفتگوها برداشته شود.")}</p>
          </div>
          {services.map((e) => <ServiceCard key={e.id} ext={e} calls={calls.filter((c) => e.tools?.includes(c.tool))} busy={busy === e.id} onSwitch={(on) => toggle(e, on)} onChanged={() => load(true)} />)}
        </section>
      ) : null}
      <section className="space-y-2.5" aria-labelledby="ext-modules">
        <div>
          <h3 id="ext-modules" className="text-sm font-medium">{t("ماژول‌ها")}</h3>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t("صفحه‌ها، جاب‌ها و منبع‌های داده‌ای که به گریفین اضافه می‌شوند.")}</p>
        </div>
        <ModulesSection />
      </section>
      {bundled?.skills?.length ? <BundledSkills ext={bundled} onChanged={() => load()} /> : null}
      <section className="space-y-2.5" aria-labelledby="ext-installed">
        <h3 id="ext-installed" className="text-sm font-medium">{t("نصب‌شده از استور")}</h3>
        {!list.length ? <Empty icon={Puzzle} title={t("هنوز افزونه‌ای نصب نشده")}>{t("از زبانهٔ «استور» یکی نصب کنید.")}</Empty> : null}
      {list.map((e) => (
        <div key={e.id} className={`rounded-xl border bg-card p-3.5 ${e.error ? "border-bad/40" : ""}`}>
          <div className="flex items-start gap-3">
            <ExtIcon on={e.enabled} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{e.name || e.id}</span>
                {e.version ? <span className="text-[11px] text-muted-foreground">{t("نسخهٔ {v}", { v: e.version })}</span> : null}
                {e.source?.dev ? <Pill tone="bg-warn/10 text-warn">{t("در حال توسعه")}</Pill> : null}
              </div>
              {e.description ? <p dir="auto" className="text-start text-xs leading-5 text-muted-foreground">{e.description}</p> : null}
              <Parts manifest={e} />
              {missingSettings(e) ? <p className="flex items-start gap-1.5 text-xs text-warn"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("چند تنظیم لازم هنوز خالی است.")}</p> : null}
              {e.error ? <p className="flex items-start gap-1.5 text-xs text-bad"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{e.error}</p> : null}
              <p dir="auto" className="truncate text-[11px] text-muted-foreground">{sourceLine(e.source)}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {e.userConfig?.length ? <IconButton label={t("تنظیمات «{name}»", { name: e.name || e.id })} onClick={() => setSettingsOf(e)}><Settings2 className="size-4" /></IconButton> : null}
              <Switch checked={e.enabled} disabled={!e.compatible} busy={busy === e.id} label={e.name || e.id} onCheckedChange={(on) => toggle(e, on)} />
              <IconButton label={t("حذف")} tone="danger" onClick={() => setRemoving(e)}><Trash2 className="size-4" /></IconButton>
            </div>
          </div>
          {e.enabled && e.mcpServers?.length ? <div className="mt-2.5 sm:ps-12"><McpServers ext={e} /></div> : null}
        </div>
      ))}
      </section>
      <Modal open={Boolean(settingsOf)} onClose={() => setSettingsOf(null)} title={t("تنظیمات «{name}»", { name: settingsOf?.name || settingsOf?.id || "" })}>
        {settingsOf ? <ExtensionSettings ext={settingsOf} onDone={(saved) => { setSettingsOf(null); if (saved) load(); }} /> : null}
      </Modal>
      <Modal open={Boolean(removing)} onClose={() => busy || setRemoving(null)} title={t("حذف «{name}»", { name: removing?.name || removing?.id || "" })}>
        <p className="text-sm leading-6">{t("skillها، فرمان‌ها و سرورهای MCP این افزونه از همهٔ گفتگوها برداشته می‌شوند. هر وقت بخواهید می‌توانید دوباره نصبش کنید.")}</p>
        <div className="mt-4 flex gap-2">
          <Button variant="primary" busy={busy === removing?.id} onClick={remove}>{t("حذف کن")}</Button>
          <Button onClick={() => setRemoving(null)} disabled={busy === removing?.id}>{t("بیخیال")}</Button>
        </div>
      </Modal>
    </div>
  );
}

// An extension's MCP servers, checked on demand: each one is started (through the broker) and asked
// for its tools, so «works» is seen, not assumed. Its tools reach every engine as mcp__<id>_<server>__*.
function McpServers({ ext }) {
  const [state, setState] = useState(null); // null | { busy } | { servers } | { error }
  async function check() {
    setState({ busy: true });
    try {
      const r = await api(`/api/extensions/${encodeURIComponent(ext.id)}/check`, { method: "POST" });
      setState({ servers: r.servers || [] });
    } catch (e) {
      setState({ error: e.message });
    }
  }
  const where = (s) => (s.type === "stdio" ? t("محلی، در sandbox") : t("اینترنتی، از بروکر"));
  return (
    <div className="space-y-1.5 pt-0.5">
      <Button size="sm" busy={Boolean(state?.busy)} onClick={check}>{state?.servers ? t("دوباره بررسی کن") : t("بررسی سرورهای MCP")}</Button>
      {state?.error ? <p className="text-xs text-bad" dir="auto">{state.error}</p> : null}
      {state?.servers ? (
        <ul className="divide-y rounded-lg border text-xs">
          {state.servers.map((s) => (
            <li key={s.name} className="space-y-1 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {s.error ? <XCircle className="size-3.5 shrink-0 text-bad" aria-label={t("ناموفق")} /> : <CheckCircle2 className="size-3.5 shrink-0 text-ok" aria-label={t("موفق")} />}
                <code dir="ltr" className="break-all text-[11px]">{s.name}</code>
                <span className="text-muted-foreground">{where(s)}</span>
                {!s.error ? <span className="ms-auto shrink-0 text-muted-foreground">{t("{n} ابزار", { n: n(s.tools.length) })}</span> : null}
              </div>
              {s.error ? <p className="break-words text-[11px] leading-5 text-bad" dir="auto">{s.error}</p> : (
                <div className="flex flex-wrap gap-1" dir="ltr">
                  {s.tools.map((x) => <code key={x.name} title={x.risk === "read" ? t("فقط خواندن") : t("تغییر می‌دهد")} className={`rounded px-1.5 py-0.5 text-[11px] ${x.risk === "read" ? "bg-muted text-muted-foreground" : "bg-warn/10 text-warn"}`}>{x.name}</code>)}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// The skills that ship with Griffin, each with its own switch: off takes it out of every engine's list
// (and out of Claude Code's skills folder).
function BundledSkills({ ext, onChanged }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const skills = ext.skills || [];
  const on = skills.filter((s) => s.enabled).length;
  async function toggle(skill, enabled) {
    setBusy(skill.name);
    try {
      await api("/api/extensions/griffin-skills", { method: "PATCH", body: { skill: skill.name, enabled } });
      await onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="space-y-2.5" aria-labelledby="ext-bundled">
      <h3 id="ext-bundled" className="text-sm font-medium">{t("Skillهای همراه گریفین")}</h3>
      <Collapsible.Root open={open} onOpenChange={setOpen} className="rounded-xl border bg-card">
        <Collapsible.Trigger className="press flex min-h-11 w-full items-center gap-3 rounded-xl p-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
          <ExtIcon on={on > 0} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{t("{on} از {all} روشن", { on: n(on), all: n(skills.length) })}</span>
            <span className="block text-xs leading-5 text-muted-foreground">{t("دستورالعمل‌هایی که گریفین با خودش دارد؛ روی همهٔ موتورها.")}</span>
          </span>
          <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </Collapsible.Trigger>
        <Collapsible.Content>
          <ul className="divide-y border-t">
            {skills.map((s) => (
              <li key={s.name} className="flex items-start gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p dir="ltr" className="text-start text-sm">{s.name}</p>
                  {s.description ? <p dir="auto" className="line-clamp-2 text-start text-xs leading-5 text-muted-foreground">{s.description}</p> : null}
                </div>
                <Switch checked={s.enabled} busy={busy === s.name} label={s.name} onCheckedChange={(v) => toggle(s, v)} />
              </li>
            ))}
          </ul>
        </Collapsible.Content>
      </Collapsible.Root>
    </section>
  );
}

// ——— publish ———

function PublishTab({ store, onAdmin }) {
  const [form, setForm] = useState({ url: "", sha: "", subdir: "", visibility: "private" });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [mine, setMine] = useState(null);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const loadMine = useCallback(() => api("/api/store/mine").then((r) => setMine(r.extensions), () => setMine([])), []);
  useEffect(() => {
    if (store?.url) loadMine();
  }, [store?.url, loadMine]);
  const shaOk = /^[0-9a-f]{40}$/.test(form.sha.trim());
  const urlOk = /^https:\/\/\S+$/.test(form.url.trim());
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const v = await api("/api/store/submissions", { method: "POST", body: { ...form, url: form.url.trim(), sha: form.sha.trim(), subdir: form.subdir.trim() } });
      setResult(v);
      await loadMine();
    } catch (err) {
      setResult({ error: err.message });
    } finally {
      setBusy(false);
    }
  }
  if (store && !store.url) return <NoStore />;
  return (
    <div className="space-y-6">
      <form onSubmit={submit} className="space-y-4 rounded-xl border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">{t("فرستادن یک افزونه به استور")}</h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("پوشهٔ یک پلاگین Claude Code (یا افزونهٔ گریفین) روی GitHub یا GitLab. استور آن را روی همان commit می‌خواند و دنبال رمز می‌گردد؛ بعد مدیر استور بازبینی‌اش می‌کند.")}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("آدرس ریپو")} className="sm:col-span-2" error={form.url && !urlOk ? t("آدرس باید با https:// شروع شود") : null}>
            <TextInput ltr value={form.url} onChange={(e) => set("url")(e.target.value)} placeholder="https://github.com/you/your-plugins.git" />
          </Field>
          <Field label={t("commit")} hint={t("شناسهٔ کامل ۴۰ حرفی؛ نه نام شاخه")} error={form.sha && !shaOk ? t("۴۰ حرف ۰ تا ۹ و a تا f") : null}>
            <TextInput ltr mono value={form.sha} onChange={(e) => set("sha")(e.target.value)} placeholder="c9308d8f…" />
          </Field>
          <Field label={t("پوشه (اختیاری)")} hint={t("اگر پلاگین در یک پوشه از ریپوست")}>
            <TextInput ltr mono value={form.subdir} onChange={(e) => set("subdir")(e.target.value)} placeholder="plugins/my-plugin" />
          </Field>
          <Field label={t("چه کسی ببیند")} className="sm:col-span-2">
            <Select value={form.visibility} onChange={set("visibility")} options={VISIBILITY} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" icon={Upload} busy={busy} disabled={!urlOk || !shaOk}>{t("بفرست برای بازبینی")}</Button>
          {busy ? <span className="text-xs text-muted-foreground">{t("استور دارد آن را می‌خواند…")}</span> : null}
        </div>
        {result?.error ? <p role="alert" className="text-sm text-bad">{result.error}</p> : null}
        {result && !result.error ? <VersionLine v={result} name={result.manifest?.name} /> : null}
      </form>

      <section className="space-y-2.5">
        <h3 className="text-sm font-medium">{t("افزونه‌های شما در استور")}</h3>
        {!mine ? <Loading /> : !mine.length ? <p className="text-xs text-muted-foreground">{t("هنوز چیزی نفرستاده‌اید.")}</p> : mine.map((e) => <MineCard key={e.id} ext={e} />)}
      </section>

      <AdminToken store={store} onSaved={onAdmin} />
    </div>
  );
}

function VersionLine({ v, name }) {
  const s = STATUS[v.status] || STATUS.pending;
  return (
    <div className="space-y-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {name ? <span className="font-medium">{name}</span> : null}
        {v.version ? <span className="text-xs text-muted-foreground">{t("نسخهٔ {v}", { v: v.version })}</span> : null}
        <Pill tone={s.tone}>{s.label}</Pill>
      </div>
      {v.reason ? <p className="text-xs leading-5 text-muted-foreground">{t("دلیل: {reason}", { reason: v.reason })}</p> : null}
      {(v.problems || []).length ? <ul className="list-inside list-disc text-xs leading-5 text-bad">{v.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
    </div>
  );
}

function MineCard({ ext }) {
  const vis = VISIBILITY.find((x) => x.value === ext.visibility);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ext.link);
      toast.success(t("کد لینک کپی شد"));
    } catch {
      toast.error(t("کپی نشد"));
    }
  };
  return (
    <div className="space-y-2 rounded-xl border bg-card p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{ext.latest?.manifest?.name || ext.id}</span>
        <span className="text-[11px] text-muted-foreground">{vis?.label.split(" — ")[0]}</span>
        {ext.visibility === "link" && ext.link ? <Button size="sm" variant="ghost" icon={Copy} className="ms-auto" onClick={copy}>{t("کپی کد لینک")}</Button> : null}
      </div>
      <div className="space-y-2 border-t pt-2">
        {(ext.versions || []).slice(0, 3).map((v) => <VersionLine key={v.id} v={v} />)}
      </div>
    </div>
  );
}

function AdminToken({ store, onSaved }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(value) {
    setBusy(true);
    try {
      await api("/api/store/admin-token", { method: "PUT", body: { token: value } });
      setToken("");
      await onSaved();
      toast.success(value ? t("زبانهٔ «بازبینی» باز شد") : t("توکن مدیر برداشته شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="group rounded-xl border border-border/70 bg-card">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />{t("مدیر این استور هستید؟")}
        {store?.admin ? <Pill tone="bg-ok/10 text-ok">{t("وصل")}</Pill> : null}
      </summary>
      <div className="space-y-3 border-t border-border/60 p-4">
        <p className="text-xs leading-5 text-muted-foreground">{t("توکن مدیر را از فایل admin.token در پوشهٔ دادهٔ استور بخوانید و این‌جا بگذارید تا صف بازبینی در همین صفحه باز شود. توکن در خزانهٔ رمزهای همین نصب می‌ماند.")}</p>
        {store?.admin ? (
          <Button size="sm" variant="danger" busy={busy} onClick={() => save("")}>{t("برداشتن توکن مدیر")}</Button>
        ) : (
          <div className="flex flex-wrap gap-2">
            <TextInput ltr mono type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} aria-label={t("توکن مدیر استور")} placeholder="stadm_…" className="min-w-0 flex-1" />
            <Button busy={busy} disabled={token.trim().length < 16} onClick={() => save(token.trim())}>{t("ذخیره")}</Button>
          </div>
        )}
      </div>
    </details>
  );
}

// ——— review (the store admin) ———

function ReviewTab() {
  const [queue, setQueue] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState("");
  const load = useCallback(() => api("/api/store/admin/queue").then((r) => { setQueue(r.versions); setError(null); }, (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);
  async function decide(v, decision, why = "") {
    setBusy(v.id);
    try {
      await api(`/api/store/admin/versions/${v.id}`, { method: "POST", body: { decision, reason: why } });
      toast.success(decision === "approve" ? t("تأیید شد") : t("رد شد"));
      setRejecting(null);
      setReason("");
      await load();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }
  if (error) return <Failed error={error} onRetry={load} />;
  if (!queue) return <Loading />;
  if (!queue.length) return <Empty icon={Check} title={t("صف بازبینی خالی است")}>{t("نسخه‌ای که چک‌های خودکار را بگذراند این‌جا منتظر تأیید شما می‌ماند.")}</Empty>;
  return (
    <div className="space-y-2.5">
      {queue.map((v) => {
        const m = v.manifest || {};
        return (
          <div key={v.id} className="space-y-3 rounded-xl border bg-card p-3.5">
            <div className="flex items-start gap-3">
              <ExtIcon />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{m.name || v.extension}</span>
                  {v.version ? <span className="text-[11px] text-muted-foreground">{t("نسخهٔ {v}", { v: v.version })}</span> : null}
                  <Pill>{VISIBILITY.find((x) => x.value === v.visibility)?.label.split(" — ")[0]}</Pill>
                </div>
                {m.description ? <p dir="auto" className="text-start text-xs leading-5 text-muted-foreground">{m.description}</p> : null}
                <Parts manifest={m} />
                <a dir="ltr" href={`${v.url.replace(/\.git$/, "")}/tree/${v.sha}${v.subdir ? `/${v.subdir}` : ""}`} target="_blank" rel="noreferrer" className="block truncate text-start text-[11px] text-primary underline-offset-2 hover:underline">
                  {v.url.replace(/^https:\/\//, "").replace(/\.git$/, "")}{v.subdir ? `/${v.subdir}` : ""} @ {v.sha.slice(0, 8)}
                </a>
              </div>
            </div>
            <p className="flex items-center gap-1.5 ps-12 text-xs text-ok"><ShieldCheck className="size-3.5" aria-hidden />{t("چک‌های خودکار: بدون رمز، خوانا برای گریفین")}</p>
            <div className="flex flex-wrap gap-2 ps-12">
              <Button variant="primary" icon={Check} busy={busy === v.id} onClick={() => decide(v, "approve")}>{t("تأیید")}</Button>
              <Button disabled={busy === v.id} onClick={() => setRejecting(v)}>{t("رد با دلیل")}</Button>
            </div>
          </div>
        );
      })}
      <Modal open={Boolean(rejecting)} onClose={() => busy || setRejecting(null)} title={t("رد «{name}»", { name: rejecting?.manifest?.name || rejecting?.extension || "" })}>
        <Field label={t("دلیل (به فرستنده نشان داده می‌شود)")}>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} className="w-full rounded-lg border bg-background p-3 text-sm" />
        </Field>
        <div className="mt-4 flex gap-2">
          <Button variant="primary" busy={busy === rejecting?.id} disabled={!reason.trim()} onClick={() => decide(rejecting, "reject", reason.trim())}>{t("رد کن")}</Button>
          <Button onClick={() => setRejecting(null)} disabled={busy === rejecting?.id}>{t("بیخیال")}</Button>
        </div>
      </Modal>
    </div>
  );
}
