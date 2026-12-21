import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, Bot, Building2, Check, CircleAlert, Copy, Globe, History, Loader2, Palette, Plug, RefreshCw, Send, Shuffle, SkipForward, Trash2, User, Users, Wand2, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { clockLabel, exactTime } from "../elapsed.js";
import { useFlag } from "../ui-prefs.js";
import { AGENT_META, BRAND } from "../brand.js";
import { BrandPicker } from "./BrandPicker.jsx";
import { AccountLogin } from "./Settings.jsx";
import { locale, t } from "../i18n.js";
import { fill } from "../fill.js";
import { askConfirm } from "../dialog.jsx";
import { Switch as UiSwitch } from "./Switch.jsx";
import { copyText as copyToClipboard } from "../copy.js";
import { encodeQrMatrix } from "../lib/qr-svg.js";
import { SetupWizard } from "./SetupWizard.jsx";

// #/setup/<flow>: the first run is SetupWizard.jsx; «engine» is that wizard's first step until setup is
// done, then the Add-engine drawer. The other flows are one piece each, opened from Settings → Health.

export const FLOWS = {
  first: { title: t("راه‌اندازی") },
  mode: { title: t("حالت نصب"), steps: ["mode", "done"] },
  engine: { title: t("افزودن موتور") },
  proxy: { title: t("پراکسی خروجی"), steps: ["proxy", "done"] },
  name: { title: t("نام دستیار"), steps: ["name", "done"] },
  appearance: { title: t("لوگو و رنگ"), steps: ["appearance", "done"] },
  telegram: { title: t("ربات تلگرام یا بله"), steps: ["telegram", "done"] },
  import: { title: t("انتقال از ابزار قبلی"), steps: ["import", "done"] },
  mcp: { title: t("اتصال یک ایجنت دیگر (MCP)"), steps: ["mcp", "done"] },
};

// One line per step: what it is for, shown on the welcome page and above the step itself.
const STEPS = {
  mode: { label: t("حالت نصب"), why: t("این گریفین فقط مال خودت است، یا قرار است چند نفر هر کدام دستیار خودشان را روی همین یکی داشته باشند؟ بعداً هم از تنظیمات عوض می‌شود.") },
  proxy: { label: t("پراکسی"), optional: true, why: t("اول خودش امتحان می‌کند این سرور به سرویس‌های هوش مصنوعی می‌رسد یا نه. اگر رسید، پراکسی لازم نیست و رد می‌شوی؛ اگر نه (معمولاً سرور در ایران)، این‌جا یک پراکسی HTTP می‌دهی.") },
  name: { label: t("نام دستیار"), why: t("اسمی که همکاران با آن صدایش می‌زنند و زیر پیام‌هایش می‌آید. بعداً هم عوض می‌شود.") },
  import: { label: t("انتقال از ابزار قبلی"), optional: true, why: t("اگر قبلاً با Claude Code یا Claude دسکتاپ کار کرده‌ای، گفتگوهایت را بیاور تا همین‌جا با همان حافظه ادامه بدهی.") },
  appearance: { label: t("لوگو و رنگ"), optional: true, why: t("ظاهر همین نصب: یک لوگو و یک پالت رنگ (روشن و تیره) انتخاب کن یا لوگوی خودت را بگذار. پیش‌فرض، ظاهر گریفین است.") },
  telegram: { label: t("پیام‌رسان"), optional: true, why: t("یک ربات تلگرام یا بله، یا اکانت تلگرام خودت، تا از گوشی هم با دستیار حرف بزنی و سؤال‌های تأیید را آن‌جا جواب بدهی.") },
  mcp: { label: t("ایجنت دیگر (MCP)"), optional: true, why: t("یک توکن برای Claude Code یا هر کلاینت MCP تا از بیرون کار به دستیار بسپارد.") },
  done: { label: t("خلاصه") },
};

export function setupFlowFromHash(hash = window.location.hash) {
  const m = /^#\/setup(?:\/(\w+))?$/.exec(hash);
  return m ? (FLOWS[m[1]] ? m[1] : "first") : null;
}

// What to do next for each reason the doctor gives (doctor.mjs classifyEngineError).
const CAUSE = {
  no_key: t("کلیدی ذخیره نشد. کلید را در کادر بالا بگذار."),
  bad_key: t("کلید رد شد. دوباره از صفحهٔ کلیدها کپی کن (بدون فاصلهٔ اول و آخر). اگر کلید را تازه ساخته‌ای، یک دقیقه صبر کن."),
  blocked: t("دسترسی این حساب به‌دلیل نقض شرایط استفاده مسدود شده است."),
  license: t("سرویس مجوز استفادهٔ این حساب را تأیید نکرد (#3501)."),
  region: t("این سرویس IP این سرور را رد کرد (محدودیت کشور). یک پراکسی خروجی لازم است."),
  network: t("سرور اصلاً به این سرویس نرسید (فیلتر، DNS یا فایروال). یک پراکسی خروجی لازم است، یا اگر داری، خاموش است."),
  quota: t("کلید درست است ولی اعتبار یا سهمیه‌اش تمام شده. حساب را شارژ کن یا صبر کن سهمیه برگردد."),
  limited: t("کلید درست است ولی به سقف مصرف پلن (۵ ساعته یا هفتگی) خورده؛ تا باز شدن سقف کار به موتور بعدی می‌رود."),
  credit: t("کلید درست است ولی اعتبار (Credit) حساب تمام شده. حساب را شارژ کن یا کلید دیگری بگذار."),
  model: t("این مدل یا آدرس پیدا نشد. نام مدل را دقیقاً همان‌طور که در فهرست سرویس آمده بنویس (آدرس هم باید به ‎/v1‎ ختم شود)."),
  forbidden: t("دسترسی رد شد (۴۰۳). معمولاً یعنی این کلید اجازهٔ این مدل/حساب را ندارد، یا سرویس این کشور را نمی‌پذیرد (پراکسی را امتحان کن)."),
  other: t("خطای ناشناخته — متن خطا پایین است."),
};

const field = "g-input w-full rounded-lg border bg-background px-3 py-2 text-sm";
const primary = "g-btn g-btn-primary press inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60";

export function SetupPage({ flow = "first", onClose }) {
  if (flow === "first") return <SetupWizard onClose={onClose} />;
  if (flow === "engine") return <EngineRoute onClose={onClose} />;
  const steps = FLOWS[flow].steps;
  const [index, setIndex] = useState(0);
  const [dir, setDir] = useState(1);
  const reduced = useReducedMotion();
  const step = steps[index];
  const meta = STEPS[step];
  const moveTo = (target) => {
    const clamped = Math.max(0, Math.min(target, steps.length - 1));
    setDir(clamped >= index ? 1 : -1);
    setIndex(clamped);
  };
  const next = () => moveTo(index + 1);
  const finish = () => {
    window.location.hash = "/settings";
  };
  const real = steps.filter((s) => s !== "done");
  const flat = useFlag("setupFlat");
  const pct = ((index + 1) / steps.length) * 100;

  return (
    <div data-flat={flat || undefined} className="g-setup flex h-dvh min-w-0 flex-1 flex-col overflow-y-auto bg-background">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/85 px-4 py-3 backdrop-blur-md">
        <span className="g-deco flex size-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
          <Wand2 className="size-4" />
        </span>
        <div className="min-w-0">
          <h1 className="text-sm font-semibold sm:text-base">{FLOWS[flow].title}</h1>
        </div>
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
          {index + 1} / {steps.length}
        </span>
        <button type="button" onClick={finish} className="press ms-auto inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60" aria-label={t("بستن")} title={t("بستن")}>
          <X className="size-4" />
        </button>
      </header>
      <div className="h-1 w-full overflow-hidden bg-muted">
        <motion.div
          className="h-full bg-primary"
          initial={false}
          animate={{ width: `${pct}%` }}
          transition={reduced ? { duration: 0.1 } : { type: "spring", stiffness: 260, damping: 30 }}
        />
      </div>
      {real.length > 1 ? (
        <ol className="mx-auto flex w-full max-w-xl flex-wrap gap-1.5 px-4 pt-4" aria-label={t("قدم‌ها")}>
          {real.map((s, i) => {
            const at = steps.indexOf(s);
            const state = at === index ? "now" : at < index ? "past" : "next";
            return (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => moveTo(at)}
                  aria-current={state === "now" ? "step" : undefined}
                  className={`g-choice press inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${state === "now" ? "border-primary bg-primary/12 font-medium text-foreground shadow-xs g-choice-on" : state === "past" ? "border-border/80 bg-muted/40 text-foreground" : "text-muted-foreground hover:bg-muted/40"}`}
                >
                  <span className={`flex size-4 items-center justify-center rounded-full text-[10px] tabular-nums ${state === "now" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{i + 1}</span>
                  {STEPS[s].label}
                  {STEPS[s].optional ? <span className="text-[10px] text-muted-foreground">{t("(اختیاری)")}</span> : null}
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      <main className="mx-auto w-full max-w-xl flex-1 px-4 py-6">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={reduced ? { opacity: 0 } : { opacity: 0, x: dir * -16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: dir * 16 }}
            transition={{ duration: reduced ? 0.1 : 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            {meta?.why && step !== "done" ? <p className="mb-4 rounded-xl border border-border/60 bg-muted/40 px-3.5 py-2.5 text-xs leading-6 text-muted-foreground">{meta.why}</p> : null}
            {AGENT_SECTIONS.includes(step) ? <AskMyAgent section={step} key={step} /> : null}
            {step === "mode" ? <ModeStep onNext={next} /> : null}
            {step === "proxy" ? <ProxyStep onSaved={next} /> : null}
            {step === "name" ? <NameStep onNext={next} /> : null}
            {step === "import" ? <ImportStep onNext={next} /> : null}
            {step === "appearance" ? <AppearanceStep onNext={next} /> : null}
            {step === "telegram" ? <TelegramStep onNext={next} /> : null}
            {step === "mcp" ? <McpStep onNext={next} /> : null}
            {step === "done" ? <Done onClose={finish} /> : null}
          </motion.div>
        </AnimatePresence>
        {step !== "done" ? (
          <div className="mt-8 flex items-center gap-3 border-t pt-4 text-sm">
            {index > 0 ? (
              <button type="button" onClick={() => moveTo(index - 1)} className="press inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                <ArrowRight className="size-4 rtl:rotate-0 ltr:rotate-180" /> {t("قبلی")}
              </button>
            ) : null}
            <button type="button" onClick={next} className="press ms-auto inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              {meta?.optional ? t("رد شدن") : t("بعداً، رد شدن")} <SkipForward className="size-4 ltr:rotate-180" />
            </button>
          </div>
        ) : null}
      </main>
    </div>
  );
}

const AGENT_CHOICES = [
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "codex", label: "Codex" },
  { id: "zcode", label: "ZCode" },
  { id: "other", label: t("ایجنت دیگر") },
];
function Choice({ on, onClick, label, blurb, multi }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`press flex w-full items-start gap-2 g-card rounded-xl border p-3 text-start ${on ? "border-primary bg-primary/5 g-choice-on" : "hover:bg-muted/50"}`}>
      <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center border ${multi ? "rounded" : "rounded-full"} ${on ? "border-primary bg-primary text-primary-foreground" : ""}`}>{on ? <Check className="size-3" /> : null}</span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {blurb ? <span className="block text-xs leading-5 text-muted-foreground">{blurb}</span> : null}
      </span>
    </button>
  );
}

// Every step can be handed to the owner's own agent on its own (owner 2026-10-17: Claude ran out and
// they wanted ZCode to bring their chats over). Same server prompt, limited to this one section.
const AGENT_SECTIONS = ["proxy", "name", "import", "telegram"];

function AskMyAgent({ section }) {
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState("claude");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setPrompt(""), [agent]);
  const build = async () => {
    setBusy(true);
    try {
      const r = await api("/api/setup/agent-prompt", { method: "POST", body: { agent, section } });
      setPrompt(r.prompt || "");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (await copyToClipboard(prompt)) toast.success(t("کپی شد؛ در ایجنت خودت بچسبان"));
    else toast.error(t("کپی نشد؛ متن را انتخاب و کپی کن"));
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="press mb-4 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
        <Bot className="size-3.5" /> {t("این قدم را به ایجنت خودت بسپار")}
      </button>
    );
  }
  return (
    <div className="mb-6 space-y-3 rounded-2xl border bg-card p-4">
      <p className="text-sm leading-6">{t("ایجنتی که با آن کار می‌کنی (و به ترمینال این سرور یا سیستم قبلی‌ات دسترسی دارد) فقط همین قدم را انجام می‌دهد و چیزی را که فقط تو داری از تو می‌پرسد. هیچ رمزی داخل متن نیست.")}</p>
      <div className="flex flex-wrap gap-2">
        {AGENT_CHOICES.map((a) => (
          <button key={a.id} type="button" onClick={() => setAgent(a.id)} aria-pressed={agent === a.id} className={`g-choice press rounded-full border px-3 py-1 text-xs ${agent === a.id ? "border-primary bg-primary/10 g-choice-on" : ""}`}>{a.label}</button>
        ))}
      </div>
      {prompt ? (
        <div className="relative">
          <pre dir="ltr" className="max-h-64 overflow-auto whitespace-pre-wrap g-card rounded-xl border bg-muted/50 p-3 pt-10 text-start font-mono text-xs leading-5">{prompt}</pre>
          <button type="button" onClick={copy} className="press absolute end-2 top-2 inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs"><Copy className="size-3.5" /> {t("کپی")}</button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {prompt ? (
          <button type="button" onClick={copy} className={primary}><Copy className="size-4" /> {t("کپی متن")}</button>
        ) : (
          <button type="button" onClick={build} disabled={busy} className={primary}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />} {t("ساختن متن این قدم")}</button>
        )}
        <button type="button" onClick={() => setOpen(false)} className="press rounded-lg border px-3 py-2 text-sm">{t("بستن")}</button>
      </div>
    </div>
  );
}

function AppearanceStep({ onNext }) {
  return (
    <div className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Palette className="size-5" /> {t("لوگو و رنگ")}</h2>
      <BrandPicker onSaved={onNext} saveLabel={t("ذخیره و بعدی")} />
    </div>
  );
}

export function ProbeResult({ result, engine = null, onProxy = null }) {
  if (result.state === "limited") return <p className="rounded-lg bg-warn/10 p-3 text-sm text-warn">{CAUSE.limited}{result.until ? t(" باز شدن سقف: {toLocaleString}", { toLocaleString: new Date(result.until).toLocaleString(locale, { weekday: "long", hour: "2-digit", minute: "2-digit" }) }) : ""}</p>;
  if (result.ok) return <p className="flex items-center gap-2 text-sm text-ok"><Check className="size-4" /> {result.busy ? t("کلید درست است (سرویس الان شلوغ است)") : t("جواب داد")}{result.ms ? ` (${result.ms}ms)` : ""}.</p>;
  const needsProxy = result.cause === "region" || result.cause === "network";
  return (
    <div className="space-y-2 rounded-lg bg-bad/10 p-3 text-sm">
      <p className="text-bad">{CAUSE[result.cause] || CAUSE.other}</p>
      {engine?.link && (result.cause === "bad_key" || result.cause === "quota" || result.cause === "credit") ? (
        <a href={engine.link} target="_blank" rel="noreferrer" className="inline-block text-xs text-primary underline">{result.cause === "quota" || result.cause === "credit" ? t("حساب و اعتبار") : t("صفحهٔ کلیدها")}: {engine.linkLabel}</a>
      ) : null}
      {needsProxy && onProxy ? <button type="button" onClick={onProxy} className="press inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-xs"><Globe className="size-3.5" /> {t("برو قدم پراکسی")}</button> : null}
      {result.detail ? <p className="break-all font-mono text-xs text-muted-foreground" dir="ltr">{String(result.detail).slice(0, 300)}</p> : null}
    </div>
  );
}

// What each probe result means and what to do, directly and through the proxy (egress-probe.mjs).
const REACH = {
  direct: {
    ok: t("در دسترس"),
    region: t("این کشور را رد کرد — پراکسی لازم است"),
    unreachable: t("جوابی نیامد (فیلتر، DNS یا فایروال) — پراکسی لازم است"),
  },
  proxy: {
    ok: t("از پراکسی در دسترس"),
    region: t("از پراکسی هم رد شد: خروجی پراکسی در کشوری است که این سرویس قبول نمی‌کند. سرور یا کانفیگ پراکسی را عوض کن."),
    unreachable: t("پراکسی وصل شد ولی به این سرویس نرسید: اینترنت خود پراکسی (یا کانفیگ VPN پشتش) را چک کن."),
    proxy: t("خود پراکسی جواب نداد: آدرس و پورت را چک کن و ببین برنامهٔ پراکسی روشن است. اگر گریفین در Docker است، 127.0.0.1 یعنی خود کانتینر: IP سرور یا host.docker.internal را بنویس. «407» یعنی نام کاربری و رمز لازم است."),
  },
};

function Reach({ rows, via }) {
  // One reason for every host (a dead proxy, a fully filtered server) is said once.
  const one = rows.length > 1 && rows[0].result !== "ok" && rows.every((r) => r.result === rows[0].result);
  if (one) {
    return (
      <div className="flex items-start gap-2 g-card rounded-xl border bg-card px-3 py-2 text-sm">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" />
        <span className="min-w-0">
          <span className="block font-medium">{t("هیچ‌کدام ({join})", { join: rows.map((r) => r.label).join(t("، ")) })}</span>
          <span className="block text-xs leading-6 text-muted-foreground">{REACH[via][rows[0].result] || rows[0].result}{rows[0].status || rows[0].error ? <span dir="ltr"> ({rows[0].status || rows[0].error})</span> : null}</span>
        </span>
      </div>
    );
  }
  return (
    <ul className="divide-y g-card rounded-xl border bg-card text-sm">
      {rows.map((r) => (
        <li key={r.host} className="flex items-start gap-2 px-3 py-2">
          {r.result === "ok" ? <Check className="mt-0.5 size-4 shrink-0 text-ok" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" />}
          <span className="min-w-0">
            <span className="block font-medium">{r.label} <span className="text-xs font-normal text-muted-foreground" dir="ltr">{r.host}</span></span>
            <span className="block text-xs leading-6 text-muted-foreground">{REACH[via][r.result] || r.result}{r.result !== "ok" && (r.status || r.error) ? <span dir="ltr"> ({r.status || r.error})</span> : null}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

// Proxy: first finds out whether one is needed at all, then takes one and checks it the same way.
export function ProxyStep({ onSaved, inline = false, heading = true }) {
  const [url, setUrl] = useState("");
  const [state, setState] = useState(null);
  const [probe, setProbe] = useState(null);
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true);
    return api("/api/setup/egress").then(setProbe).catch((e) => toast.error(e.message)).finally(() => setBusy(false));
  };
  useEffect(() => {
    api("/api/setup/proxy").then((r) => { setUrl(r.url || ""); setState(r.fromEnv ? "env" : null); }).catch(() => {});
    if (!inline) check();
  }, [inline]);
  const typed = url.trim();
  const formError = !typed ? null
    : /^socks/i.test(typed) ? t("SOCKS پشتیبانی نمی‌شود؛ پورت HTTP همان برنامه را بده (v2rayN و Xray معمولاً هر دو را دارند، مثلاً 10809 برای HTTP و 10808 برای SOCKS).")
    : /^(vless|vmess|trojan|ss|hysteria2?|tuic):\/\//i.test(typed) ? t("این لینک خود VPN است، نه آدرس پراکسی؛ آن را در کادر «لینک VPN» بالا بچسبان.")
    : !/^https?:\/\/([^\s/@]+@)?[^\s/@:]+:\d+\/?$/i.test(typed) ? t("شکلش باید این باشد: http://host:port (مثلاً http://127.0.0.1:10809)")
    : null;
  const save = async () => {
    try {
      await api("/api/setup/proxy", { method: "POST", body: { url: typed } });
      toast.success(typed ? t("پراکسی ذخیره شد؛ دوباره تست می‌شود") : t("پراکسی برداشته شد"));
      await check();
      if (inline) onSaved?.();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const direct = probe?.direct || [];
  const allDirect = direct.length > 0 && direct.every((r) => r.result === "ok");
  const viaOk = probe?.viaProxy?.some((r) => r.result === "ok");
  return (
    <div className={inline ? "space-y-3 border-t pt-3" : "space-y-4"}>
      {heading ? <h3 className="flex items-center gap-2 text-sm font-semibold"><Globe className="size-4" /> {t("پراکسی خروجی")}</h3> : null}
      {inline ? null : busy && !probe ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t("دارم امتحان می‌کنم این سرور مستقیم به کدام سرویس‌ها می‌رسد…")}</p>
      ) : probe ? (
        <div className="space-y-2">
          {allDirect ? (
            <p className="flex items-center gap-2 rounded-lg bg-ok/10 px-3 py-2 text-sm text-ok"><Check className="size-4" /> {t("پراکسی لازم نیست: این سرور مستقیم به همهٔ سرویس‌ها می‌رسد.")}</p>
          ) : (
            <p className="text-sm leading-7">{t("بدون پراکسی، این سرور به بعضی سرویس‌ها نمی‌رسد. اگر فقط از سرویس‌های سبز (یا Ollama روی همین سرور) استفاده می‌کنی، پراکسی لازم نیست؛ وگرنه پایین یکی بده.")}</p>
          )}
          <p className="text-xs text-muted-foreground">{t("مستقیم، بدون پراکسی:")}</p>
          <Reach rows={direct} via="direct" />
          {allDirect && onSaved ? <button type="button" onClick={onSaved} className={primary}>{t("رد شو، بعدی")} <ArrowLeft className="size-4 ltr:rotate-180" /></button> : null}
        </div>
      ) : null}
      {state === "env" ? null : <VpnBox onConnected={check} />}
      <details className="g-card rounded-xl border bg-muted/30 px-3 py-2 text-xs leading-6 text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">{t("لینک VPN ندارم، پراکسی HTTP دارم")}</summary>
        <div className="space-y-2 pt-2">
          <p>{t("برنامه‌ای روی همین سرور (یا ماشینی که سرور به آن می‌رسد) که ترافیک را از یک VPN بیرون می‌برد و یک «پورت HTTP» باز می‌کند. همهٔ درخواست‌های خروجی گریفین (جز آدرس‌های لوکال) از آن می‌رود. اگر می‌خواهی فقط تلگرام و پروایدرها از VPN بروند و IPهای ایران و شبکهٔ داخلی مستقیم بمانند، به‌جای این از کادر «لینک VPN» بالا استفاده کن.")}</p>
          <p>{t("شکل‌های قابل قبول:")}</p>
          <ul className="list-inside list-disc space-y-0.5">
            <li><span dir="ltr">http://127.0.0.1:10809</span> {t("— Xray، v2ray یا v2rayN روی همین سرور (پورت HTTP)")}</li>
            <li><span dir="ltr">http://192.168.1.10:8118</span> {t("— پراکسی روی ماشین دیگری در شبکه")}</li>
            <li><span dir="ltr">http://user:pass@host:3128</span> {t("— پراکسی با نام کاربری و رمز")}</li>
          </ul>
          <p>{t("SOCKS (مثل")} <span dir="ltr">socks5://…</span>{t(") پشتیبانی نمی‌شود؛ پورت HTTP همان برنامه را بده.")}</p>
        </div>
        {state === "env" ? (
          <p className="text-xs text-muted-foreground">{t("پراکسی از متغیر محیطی (HTTPS_PROXY / CURSOR_PROXY) آمده؛ همان‌جا عوضش کن.")}</p>
        ) : (
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <input className={field} dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:10809" />
              <button type="button" onClick={save} disabled={Boolean(formError) || busy} className={`${primary} shrink-0`}>{busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("ذخیره و تست")}</button>
            </div>
            {formError ? <p className="text-xs text-amber-600">{formError}</p> : null}
          </div>
        )}
      </details>
      {probe?.viaProxy ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t("از راه پراکسی")} <bdi dir="ltr">{probe.proxy}</bdi></p>
          <Reach rows={probe.viaProxy} via="proxy" />
          {viaOk && onSaved && !inline ? <button type="button" onClick={onSaved} className={primary}>{t("بعدی")} <ArrowLeft className="size-4 ltr:rotate-180" /></button> : null}
        </div>
      ) : null}
    </div>
  );
}

const faN = (n) => Number(n).toLocaleString(locale);
const STALE_MS = 10 * 60_000;

// The owner's own routes for the built-in VPN (owner 2026-10-19: «بشه اونی که میخوایم دایرکت بشه رو مشخص کنیم»):
// what must always go direct, and what must always go through the VPN. A domain, an IP or a CIDR, one per
// line; the server cleans them and names the line it refuses. What is built in (the LAN, .ir) needs no line.
function RoutingBox({ list, onSaved }) {
  const saved = list.routing || {};
  const joined = (items) => (items || []).join("\n");
  const [direct, setDirect] = useState(joined(saved.direct));
  const [proxied, setProxied] = useState(joined(saved.proxied));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDirect(joined(saved.direct));
    setProxied(joined(saved.proxied));
  }, [joined(saved.direct), joined(saved.proxied)]);
  const dirty = direct.trim() !== joined(saved.direct) || proxied.trim() !== joined(saved.proxied);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api("/api/setup/vpn/rules", { method: "PUT", body: { direct, proxied } });
      onSaved(r.vpn);
      toast.success(t("مسیرها ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const count = (saved.direct?.length || 0) + (saved.proxied?.length || 0);
  return (
    <details className="rounded-lg border bg-background px-3 py-2 text-xs leading-6" open={count > 0}>
      <summary className="cursor-pointer text-sm font-medium">
        {t("مسیر ترافیک: چه چیزی مستقیم برود؟")} {count ? <span className="text-xs font-normal text-muted-foreground">{t("({toLocaleString} مورد)", { toLocaleString: count.toLocaleString(locale) })}</span> : null}
      </summary>
      <div className="space-y-3 pt-2">
        <p className="text-muted-foreground">
          {t("بدون نوشتن چیزی، این‌ها همیشه مستقیم می‌روند: IPهای لوکال و شبکهٔ داخلی، دامنه‌های")} <span dir="ltr">.ir</span> {t("و")} <span dir="ltr">example.com</span>{t("، و هر چیزی که پروایدر یا تلگرام نیست. اگر چیز دیگری را هم می‌خواهی مستقیم باشد (یا برعکس، حتماً از VPN برود)، این‌جا بنویس: دامنه (")}<span dir="ltr">example.com</span>{t(")، IP یا رنج (")}<span dir="ltr">10.20.0.0/16</span>{t(")؛ هر خط یکی. آدرس کامل (")}<span dir="ltr">https://…</span>{t(") هم می‌شود.")}
        </p>
        <label className="block space-y-1">
          <span className="font-medium">{t("همیشه مستقیم (بدون VPN)")}</span>
          <textarea className={`${field} min-h-20 font-mono text-xs`} dir="ltr" value={direct} onChange={(e) => setDirect(e.target.value)} placeholder={"api.z.ai\n185.10.20.0/24"} />
          <span className="block text-muted-foreground">{t("روی فهرست پروایدرها مقدم است؛ مثلاً اگر موتوری بدون VPN کار می‌کند، آدرسش را این‌جا بنویس.")}</span>
        </label>
        <label className="block space-y-1">
          <span className="font-medium">{t("همیشه از VPN")}</span>
          <textarea className={`${field} min-h-16 font-mono text-xs`} dir="ltr" value={proxied} onChange={(e) => setProxied(e.target.value)} placeholder={"my-tool.example.com"} />
          <span className="block text-muted-foreground">{t("برای سرویس خارجی که پروایدر نیست و بدون VPN باز نمی‌شود. لوکال و")} <span dir="ltr">.ir</span> {t("هیچ‌وقت از VPN نمی‌روند.")}</span>
        </label>
        <button type="button" onClick={save} disabled={busy || !dirty} className={primary}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("ذخیره")}
        </button>
      </div>
    </details>
  );
}

// The built-in VPN (server vpn.mjs / setup-checks): v2ray links, a subscription URL or a v2ray JSON
// config are ADDED to a list. Every server stays on it with how its last test went (owner 2026-10-19:
// «ببینیم تا الان چیا اد کردیم و کدوما دارن کار میکنن»). Telegram and the AI providers go through the
// working ones; local, Iranian and all other traffic stays direct (decided inside Xray, not by the app).
// A country code → its flag and Persian name (the list shows where each server comes out).
const flagOf = (cc) => (cc ? String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "");
const countryName = (cc) => {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(cc) || cc;
  } catch {
    return cc;
  }
};
// Fastest first: working servers by their time, then the untested, then the dead ones.
const RANK = { live: 0, unknown: 1, dead: 2 };
const byDelay = (a, b) => RANK[a.state] - RANK[b.state] || (a.ms ?? 1e9) - (b.ms ?? 1e9);

function VpnBox({ onConnected }) {
  const [text, setText] = useState("");
  const [vpn, setVpn] = useState(null);
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState("");
  // Owner 2026-10-19: «به ترتیب تاخیر مرتب کرد و بتوان سرور و یا سرورهایی رو فعال و غیرفعال کرد».
  const [sort, setSort] = useState("delay");
  const [picked, setPicked] = useState(() => new Set());
  const load = () => api("/api/setup/vpn").then((r) => { setList(r.vpn); return r.vpn; }).catch(() => null);
  const recheck = async ({ quiet = false } = {}) => {
    setBusy("recheck");
    try {
      const r = await api("/api/setup/vpn/recheck", { method: "POST", body: { rewrite: !quiet } });
      setList(r.vpn);
      if (!quiet) toast.success(t("{faN} سرور از {faN2} الان کار می‌کند", { faN: faN(r.vpn.servers.filter((s) => s.state === "live").length), faN2: faN(r.vpn.servers.length) }));
    } catch (e) {
      if (!quiet) toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    api("/api/setup/status").then((r) => setVpn(r.vpn || null)).catch(() => {});
    // A list not tested for a while is tested again when the page opens (status only, the running config stays).
    load().then((l) => { if (l?.servers?.length && (!l.checkedAt || Date.now() - l.checkedAt > STALE_MS)) recheck({ quiet: true }); });
  }, []);
  if (vpn && !vpn.kit) return null;
  const add = async () => {
    setBusy("add");
    try {
      const r = await api("/api/setup/vpn", { method: "POST", body: { link: text.trim() } });
      setVpn(r.vpn);
      setText("");
      const v = r.vpn || {};
      toast.success(v.added ? t("{faN} سرور از {faN2} سرور تازه کار می‌کند؛ {faN3} سرور در حال استفاده است", { faN: faN(v.addedLive), faN2: faN(v.added), faN3: faN(v.servers) }) : t("این سرورها از قبل در فهرست بودند؛ دوباره امتحان شدند"));
      await load();
      await onConnected?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const drop = async (s) => {
    setBusy(s.id);
    try {
      const r = await api(`/api/setup/vpn/servers/${s.id}`, { method: "DELETE" });
      setList(r.vpn);
      await onConnected?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const turn = async (ids, enabled) => {
    setBusy(ids.length === 1 ? `turn:${ids[0]}` : "turn");
    try {
      const r = await api("/api/setup/vpn/servers/enabled", { method: "PUT", body: { ids, enabled } });
      setList(r.vpn);
      setPicked(new Set());
      if (ids.length > 1) toast.success(t("{faN} سرور {v} شد", { faN: faN(ids.length), v: enabled ? t("فعال") : t("غیرفعال") }));
      await onConnected?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const pick = (id) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const clear = async () => {
    if (!(await askConfirm(t("همهٔ سرورهای VPN پاک شوند؟ تلگرام و موتورها دوباره مستقیم وصل می‌شوند.")))) return;
    setBusy("clear");
    try {
      const r = await api("/api/setup/vpn", { method: "DELETE" });
      setList(r.vpn);
      await onConnected?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const all = list?.builtin ? list.servers : [];
  const servers = sort === "delay" ? [...all].sort(byDelay) : all;
  const liveCount = servers.filter((s) => s.state === "live").length;
  const offCount = servers.filter((s) => s.enabled === false).length;
  const chosen = servers.filter((s) => picked.has(s.id)).map((s) => s.id);
  const allPicked = servers.length > 0 && chosen.length === servers.length;
  const hosts = list?.routing?.hosts || [];
  return (
    <div className="space-y-3 g-card rounded-xl border p-3">
      <p className="text-sm font-medium">VPN (v2ray)</p>
      <p className="text-xs leading-6 text-muted-foreground">
        {t("از VPN فقط")} <b>{t("تلگرام")}</b> {t("و")} <b>{t("پروایدرها")}</b> {t("(Claude، Cursor، OpenAI، OpenRouter")}{hosts.length ? <>{t("، و آدرس موتورهایی که تنظیم کرده‌ای:")} <bdi dir="ltr">{hosts.join(", ")}</bdi></> : null}{t(") رد می‌شوند. IPهای لوکال و شبکهٔ داخلی، دامنه‌ها و IPهای ایرانی و هر چیز دیگر مستقیم می‌مانند.")}
      </p>
      {servers.length ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={`font-medium ${liveCount ? "" : "text-amber-600"}`}>{t("{faN} سرور اضافه شده · {faN2} سالم{v}", { faN: faN(servers.length), faN2: faN(liveCount), v: offCount ? t(" · {faN} غیرفعال", { faN: faN(offCount) }) : "" })}</span>
            <span className="flex items-center gap-1.5">
              <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t("ترتیب فهرست")} className="rounded-md border bg-background px-1.5 py-1">
                <option value="delay">{t("به ترتیب تأخیر")}</option>
                <option value="added">{t("به ترتیب اضافه شدن")}</option>
              </select>
              <button type="button" onClick={() => recheck()} disabled={Boolean(busy)} className="press inline-flex items-center gap-1 rounded-md border px-2 py-1 disabled:opacity-60">
                <RefreshCw className={`size-3.5 ${busy === "recheck" ? "animate-spin" : ""}`} /> {busy === "recheck" ? t("دارم امتحان می‌کنم…") : t("بررسی دوباره")}
              </button>
              <button type="button" onClick={clear} disabled={Boolean(busy)} className="press inline-flex items-center gap-1 rounded-md border px-2 py-1 text-bad disabled:opacity-60">{t("حذف همه")}</button>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(servers.map((s) => s.id)))} />
              {chosen.length ? t("{faN} انتخاب شده", { faN: faN(chosen.length) }) : t("انتخاب همه")}
            </label>
            {chosen.length ? (
              <>
                <button type="button" onClick={() => turn(chosen, true)} disabled={Boolean(busy)} className="press rounded-md border px-2 py-1 disabled:opacity-60">{t("فعال کن")}</button>
                <button type="button" onClick={() => turn(chosen, false)} disabled={Boolean(busy)} className="press rounded-md border px-2 py-1 disabled:opacity-60">{t("غیرفعال کن")}</button>
                {busy === "turn" ? <Loader2 className="size-3.5 animate-spin" /> : null}
              </>
            ) : null}
          </div>
          {list?.claudeLarge === false && !(list?.routing?.direct || []).includes("api.anthropic.com") ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs leading-6">
              {t("سرورهای این VPN درخواست‌های بزرگ Claude را قطع می‌کنند؛ چت‌های طولانی با «اتصال قطع شد» می‌مانند. اگر این سرور بدون VPN به Claude می‌رسد، api.anthropic.com و platform.claude.com را در «همیشه مستقیم (بدون VPN)» بنویسید، یا سرور دیگری اضافه کنید.")}
            </p>
          ) : null}
          <ul className="divide-y rounded-lg border bg-background text-sm">
            {servers.map((s) => (
              <li key={s.id} className={`flex items-start gap-2 px-3 py-2 ${s.enabled === false ? "opacity-60" : ""}`}>
                <input type="checkbox" className="mt-1 shrink-0" checked={picked.has(s.id)} onChange={() => pick(s.id)} aria-label={t("انتخاب {name}", { name: s.name })} />
                {s.state === "live" ? <Check className="mt-0.5 size-4 shrink-0 text-ok" /> : s.state === "dead" ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" /> : <span className="mt-1.5 size-2.5 shrink-0 rounded-full bg-muted-foreground/40" />}
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <bdi className="truncate font-medium" dir="auto">{s.name}</bdi>
                    {s.country ? (
                      <span className="rounded bg-muted px-1.5 text-[11px]" title={s.countryFrom === "exit" ? t("کشوری که ترافیک از آن بیرون می‌رود (اندازه‌گیری‌شده)") : t("از روی اسم سرور؛ هنوز اندازه‌گیری نشده")}>
                        {flagOf(s.country)} {countryName(s.country)}{s.countryFrom === "exit" ? "" : t("؟")}
                      </span>
                    ) : null}
                    {s.enabled === false ? <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground">{t("غیرفعال")}</span> : s.inUse ? <span className="rounded bg-ok/10 px-1.5 text-[11px] text-ok">{t("در حال استفاده")}</span> : null}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground" dir="ltr">{s.protocol} · {s.address}{s.port ? `:${s.port}` : ""} · {s.network}{s.security !== "none" ? `/${s.security}` : ""}</span>
                  <span className="block text-[11px] leading-5 text-muted-foreground" title={s.checkedAt ? exactTime(s.checkedAt) : ""}>
                    {s.state === "live"
                      ? t("Claude {v} · تلگرام {v2}{v3}", { v: s.claude ? (s.claudeLarge === false ? t("✓ (فقط پیام کوچک)") : "✓") : "✗", v2: s.telegram ? "✓" : "✗", v3: s.ms ? t(" · {faN} میلی‌ثانیه", { faN: faN(s.ms) }) : "" })
                      : s.state === "dead" ? t("به Claude و تلگرام نرسید") : t("هنوز امتحان نشده")}
                    {s.checkedAt ? ` · ${clockLabel(s.checkedAt)}` : ""}
                  </span>
                </span>
                <UiSwitch className="mt-0.5" size="sm" checked={s.enabled !== false} onCheckedChange={() => turn([s.id], s.enabled === false)} disabled={Boolean(busy)} busy={busy === `turn:${s.id}`} title={s.enabled === false ? t("فعال کن") : t("غیرفعال کن")} label={s.enabled === false ? t("فعال کردن این سرور") : t("غیرفعال کردن این سرور")} />
                <button type="button" onClick={() => drop(s)} disabled={Boolean(busy)} aria-label={t("حذف این سرور")} title={t("حذف این سرور")} className="press mt-0.5 shrink-0 rounded-md p-1 text-muted-foreground hover:text-bad disabled:opacity-60">
                  {busy === s.id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {list?.builtin ? <RoutingBox list={list} onSaved={setList} /> : null}
      <div className="space-y-2">
        <p className="text-xs leading-6 text-muted-foreground">
          {servers.length ? (
            t("سرور تازه به فهرست بالا اضافه می‌شود (قبلی‌ها پاک نمی‌شوند).")
          ) : (
            <>{t("یک یا چند لینک")} <span dir="ltr">vless:// vmess:// trojan:// ss://</span>{t("، لینک اشتراک (subscription) یا متن کانفیگ JSON را بچسبان. هر سرور جدا امتحان می‌شود؛ فقط آن‌هایی که واقعاً به Claude یا تلگرام می‌رسند در کار می‌مانند و سریع‌ترینشان خودکار انتخاب می‌شود.")}</>
          )}
        </p>
        <textarea className={`${field} min-h-24 font-mono text-xs`} dir="ltr" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("vless://…  یا  https://…/sub/…")} />
        <button type="button" onClick={add} disabled={Boolean(busy) || !text.trim()} className={primary}>
          {busy === "add" ? <Loader2 className="size-4 animate-spin" /> : null} {busy === "add" ? t("دارم وصل می‌کنم و امتحان می‌کنم…") : servers.length ? t("اضافه کن و امتحان کن") : t("وصل کن")}
        </button>
      </div>
    </div>
  );
}

// غیرمتمرکز or متمرکز (owner's plan 2026-12-06). Only says how this install is used: neither choice turns
// the agents' network or a tool off; the steps that build on it read the same INSTALL_MODE setting.
const MODES = [
  { id: "personal", icon: User, title: t("غیرمتمرکز: گریفین خودم"), blurb: t("این نصب مال یک نفر است. هر همکار گریفین خودش را دارد و ایجنت‌ها از راه شبکه با هم حرف می‌زنند؛ همکاران از تلگرام یا بله هم به دستیارت می‌رسند."), tag: t("پیش‌فرض") },
  { id: "central", icon: Users, title: t("متمرکز: یک گریفین برای چند نفر"), blurb: t("یک سرور برای تیم یا شرکت. هر نفر با حساب خودش وارد می‌شود و دستیار، یادداشت‌ها، ریپوها، جاب‌ها و ربات تلگرام یا بلهٔ خودش را دارد؛ مدیر نصب تعیین می‌کند هر کس در کدام ریپوها و با کدام موتورها کار کند. هر کس بخواهد، دستیارش در شبکهٔ ایجنت‌ها دیده می‌شود.") },
];

function ModeStep({ onNext }) {
  const [mode, setMode] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/setup").then((r) => setMode(r.mode || "personal")).catch(() => setMode("personal"));
  }, []);
  const pick = async (id) => {
    setBusy(true);
    try {
      await api("/api/config", { method: "PATCH", body: { INSTALL_MODE: id === "personal" ? "" : id } });
      setMode(id);
      onNext();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Building2 className="size-5" /> {t("حالت نصب")}</h2>
      <p className="text-sm leading-7 text-muted-foreground">{t("هر دو حالت همهٔ ابزارها و شبکهٔ ایجنت‌ها را دارند؛ فرقشان این است که این سرور برای یک نفر است یا برای چند نفر.")}</p>
      <div className="space-y-2">
        {MODES.map((m) => {
          const Icon = m.icon;
          const on = mode === m.id;
          return (
            <button key={m.id} type="button" disabled={busy || !mode} onClick={() => pick(m.id)} aria-pressed={on} className={`press flex w-full gap-3 g-card rounded-xl border bg-card p-3 text-start hover:border-primary/60 disabled:opacity-60 ${on ? "border-primary" : ""}`}>
              <Icon className="mt-0.5 size-5 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-medium">{m.title}{m.tag ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">{m.tag}</span> : null}{on ? <Check className="size-4 text-ok" /> : null}</span>
                <span className="mt-1 block text-xs leading-6 text-muted-foreground">{m.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function NameStep({ onNext }) {
  const [name, setName] = useState("");
  const [latin, setLatin] = useState("");
  const [fromEnv, setFromEnv] = useState(false);
  useEffect(() => {
    api("/api/setup").then((r) => { setName(r.persona?.name || ""); setLatin(r.persona?.latin || ""); setFromEnv(r.personaFromEnv); }).catch(() => {});
  }, []);
  const shuffle = () => api(`/api/setup/random-name?not=${encodeURIComponent(name)}`).then((r) => { setName(r.name); setLatin(r.latin); }).catch((e) => toast.error(e.message));
  const save = async () => {
    try {
      const r = await api("/api/setup/persona", { method: "POST", body: { name, latin } });
      // The next steps (the monogram logo, the preview) show the new name at once.
      BRAND.name = AGENT_META.griffin.label = AGENT_META.griffin.short = name.trim();
      if (latin.trim()) BRAND.nameEn = latin.trim();
      if (r.restart) toast.message(t("نام تازه بعد از ری‌استارت سرور روی همه‌جا می‌نشیند."));
      onNext();
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Bot className="size-5" /> {t("نام دستیار")}</h2>
      <p className="text-sm leading-7 text-muted-foreground">{t("همکاران با این اسم صدایش می‌زنند و زیر پیام‌هایش امضا می‌شود. یک اسم تصادفی برایش گذاشته شده؛ نگهش دار، یکی دیگر بخواه یا خودت بنویس. «گریفین» (اسم خود برنامه) هم همچنان صدایش می‌زند.")}</p>
      {fromEnv ? <p className="text-xs text-muted-foreground">{t("اسم از متغیر محیطی GRIFFIN_ASSISTANT_NAME آمده؛ آن بر این فرم مقدم است.")}</p> : null}
      <div className="flex gap-2">
        <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("مثلاً آوا")} />
        <button type="button" onClick={shuffle} className="press inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-sm"><Shuffle className="size-4" /> {t("یک اسم دیگر")}</button>
      </div>
      <input className={field} dir="ltr" value={latin} onChange={(e) => setLatin(e.target.value)} placeholder="Latin, e.g. Ava" />
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={!name.trim()} className={primary}>{t("ذخیره")}</button>
        <button type="button" onClick={onNext} className="press rounded-lg border px-4 py-2 text-sm">{t("همین بماند")}</button>
      </div>
    </div>
  );
}

const SOURCES = [
  { id: "claude", label: t("Claude Code / Claude دسکتاپ"), blurb: t("گفتگوهای Claude Code (ترمینال، VS Code، تب Code دسکتاپ)") },
  { id: "cursor", label: "Cursor", blurb: t("گفتگوهای ایجنت Cursor") },
];
const PACK = "tar -czf claude-history.tgz -C ~/.claude projects";
const PACK_WIN = "tar -czf claude-history.tgz -C $env:USERPROFILE\\.claude projects";

// Brings the owner's history from the tool he used before. Claude Code sessions come in as chats that
// resume the same Claude session (history-import.mjs, scripts/from-claude-desktop.mjs).
export function ImportStep({ onNext }) {
  const [source, setSource] = useState(null);
  const [info, setInfo] = useState(null);
  const [where, setWhere] = useState("upload");
  const [dir, setDir] = useState("");
  const [upload, setUpload] = useState(null);
  const [sent, setSent] = useState(null); // upload progress 0..1
  const [preview, setPreview] = useState(null);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/setup/import").then((r) => { setInfo(r); setDir(r.defaultPath); if (r.found) setWhere("server"); }).catch(() => {});
  }, []);
  const target = () => (where === "upload" ? { upload } : { path: dir.trim() });
  const look = async (body = target()) => {
    setBusy(true);
    setPreview(null);
    setDone(null);
    try {
      setPreview(await api("/api/setup/import", { method: "POST", body: { ...body, dryRun: true } }));
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const send = (file) => {
    if (!file) return;
    setSent(0);
    setPreview(null);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/setup/import/upload");
    xhr.upload.onprogress = (e) => e.lengthComputable && setSent(e.loaded / e.total);
    xhr.onload = () => {
      setSent(null);
      let r = {};
      try {
        r = JSON.parse(xhr.responseText);
      } catch {
        r = {};
      }
      if (xhr.status !== 200) return toast.error(r.error || `http ${xhr.status}`);
      setUpload(r.upload);
      look({ upload: r.upload });
    };
    xhr.onerror = () => {
      setSent(null);
      toast.error(t("فرستادن فایل قطع شد"));
    };
    xhr.send(file);
  };
  const run = async () => {
    setBusy(true);
    try {
      setDone(await api("/api/setup/import", { method: "POST", body: { ...target(), dryRun: false } }));
      setPreview(null);
      setUpload(null);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const copy = async (text) => {
    if (await copyToClipboard(text)) toast.success(t("کپی شد"));
    else toast.error(t("کپی نشد"));
  };
  return (
    <div className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><History className="size-5" /> {t("انتقال از ابزار قبلی")}</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        {SOURCES.map((s) => (
          <button key={s.id} type="button" onClick={() => setSource(s.id)} aria-pressed={source === s.id} className={`press g-card rounded-xl border p-3 text-start ${source === s.id ? "border-primary bg-primary/10 g-choice-on" : "hover:bg-muted/50"}`}>
            <span className="block text-sm font-medium">{s.label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{s.blurb}</span>
          </button>
        ))}
      </div>
      {source === "cursor" ? (
        <p className="rounded-xl bg-muted/60 p-3 text-xs leading-6 text-muted-foreground">
          {t("فعلاً نمی‌شود. Cursor گفتگوهایش را در پایگاه‌دادهٔ داخلی خودش با قالب بسته نگه می‌دارد و جلسه‌هایش بیرون از خود Cursor ادامه پیدا نمی‌کنند؛ هر انتقالی فقط متن خام بدون حافظه می‌شد. قواعد پروژه‌ات (پوشهٔ ‎.cursor/rules‎) داخل ریپو است و با خود ریپو می‌آید.")}
        </p>
      ) : null}
      {source === "claude" ? (
        <div className="space-y-3 rounded-2xl border bg-card p-4">
          <p className="text-xs leading-6 text-muted-foreground">{t("هر جلسهٔ Claude Code یک گفتگو این‌جا می‌شود و همان جلسه با حافظهٔ کامل ادامه پیدا می‌کند. ادامه دادنشان یک موتور Claude (اشتراک یا کلید) می‌خواهد. گفتگوهای معمولی سایت claude.ai فایلی روی کامپیوترت ندارند و منتقل نمی‌شوند. چیزی که قبلاً منتقل شده دوباره نمی‌آید.")}</p>
          <div className="flex flex-wrap gap-2 text-sm">
            <button type="button" onClick={() => { setWhere("upload"); setPreview(null); }} aria-pressed={where === "upload"} className={`press rounded-lg border px-3 py-1.5 ${where === "upload" ? "border-primary bg-primary/10 g-choice-on" : ""}`}>{t("از کامپیوتر خودم")}</button>
            <button type="button" onClick={() => { setWhere("server"); setPreview(null); }} aria-pressed={where === "server"} className={`press rounded-lg border px-3 py-1.5 ${where === "server" ? "border-primary bg-primary/10 g-choice-on" : ""}`}>{t("از پوشه‌ای روی همین سرور")}</button>
          </div>
          {where === "upload" ? (
            <div className="space-y-2 text-xs leading-6 text-muted-foreground">
              <p>{t("روی کامپیوتری که Claude Code داشتی، این دستور تاریخچه را در یک فایل می‌گذارد (مک و لینوکس در ترمینال، ویندوز در PowerShell):")}</p>
              {[PACK, PACK_WIN].map((cmd) => (
                <div key={cmd} className="flex items-center gap-2">
                  <pre className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-muted p-2" dir="ltr">{cmd}</pre>
                  <button type="button" onClick={() => copy(cmd)} className="press shrink-0 rounded-lg border p-2" aria-label={t("کپی")}><Copy className="size-4" /></button>
                </div>
              ))}
              <p>{t("بعد فایل ‎claude-history.tgz‎ را این‌جا بده (تا ۱ گیگابایت؛ zip نه):")}</p>
              <input type="file" accept=".tgz,.gz,.tar,application/gzip,application/x-tar" onChange={(e) => send(e.target.files?.[0])} className="block w-full text-sm" />
              {sent !== null ? <p className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {t("فرستادن… {round}٪", { round: Math.round(sent * 100) })}</p> : null}
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs leading-6 text-muted-foreground">{t("پوشهٔ ‎.claude‎ (یا ‎projects‎ داخل آن) روی همین سرور. {v} فقط داخل:", { v: info?.found ? t("در پوشهٔ پیش‌فرض تاریخچه پیدا شد.") : t("در پوشهٔ پیش‌فرض چیزی نیست.") })} <span dir="ltr">{info?.roots?.join(", ")}</span></p>
              <div className="flex gap-2">
                <input className={field} dir="ltr" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="~/.claude" />
                <button type="button" onClick={() => look()} disabled={busy || !dir.trim()} className={`${primary} shrink-0`}>{busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("بررسی")}</button>
              </div>
            </div>
          )}
          {busy && !preview && !done ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t("دارم گفتگوها را می‌خوانم…")}</p> : null}
          {preview ? (
            <div className="space-y-2 g-card rounded-xl border p-3 text-sm">
              <p>{t("{sessions} گفتگو در {projects} پوشه پیدا شد:", { sessions: preview.sessions, projects: preview.projects })} <b>{preview.toImport}</b> {t("تازه{v}{v2}.", { v: preview.already ? t("، {already} قبلاً این‌جا هست", { already: preview.already }) : "", v2: preview.missing ? t("، {missing} بدون فایل", { missing: preview.missing }) : "" })}</p>
              {preview.titles?.length ? (
                <ul className="list-inside list-disc text-xs text-muted-foreground">
                  {preview.titles.map((t, i) => <li key={i} dir="auto" className="truncate">{t}</li>)}
                  {preview.toImport > preview.titles.length ? <li>…</li> : null}
                </ul>
              ) : null}
              {preview.toImport ? (
                <button type="button" onClick={run} disabled={busy} className={primary}>{busy ? <Loader2 className="size-4 animate-spin" /> : <History className="size-4" />} {t("انتقال {toImport} گفتگو", { toImport: preview.toImport })}</button>
              ) : <p className="text-xs text-muted-foreground">{t("چیز تازه‌ای برای انتقال نیست.")}</p>}
            </div>
          ) : null}
          {done ? <p className="flex items-center gap-2 text-sm text-ok"><Check className="size-4" /> {t("{imported} گفتگو منتقل شد؛ در فهرست گفتگوها هستند و با همان حافظه ادامه می‌دهند.", { imported: done.imported })}</p> : null}
        </div>
      ) : null}
      <button type="button" onClick={onNext} className="press rounded-lg border px-4 py-2 text-sm">{done ? t("بعدی") : t("فعلاً نه")}</button>
    </div>
  );
}

// Messenger: three ways, each spelled out (owner 2026-10-17: «اتصال تلگرام ویزارد درست ندارد»).
// A bot is the safe default; the owner's own account lets the assistant read and act in his chats.
const MESSENGERS = [
  { id: "telegram_bot", label: t("ربات تلگرام"), blurb: t("یک ربات تازه فقط برای تو؛ از گوشی با دستیار حرف می‌زنی و سؤال‌های تأیید را آن‌جا جواب می‌دهی."), link: "https://t.me/BotFather", where: t("در تلگرام ‎@BotFather را باز کن") },
  { id: "bale_bot", label: t("ربات بله"), blurb: t("همان ربات، در بله. اگر تلگرام از سرور در دسترس نیست، بله بدون پراکسی کار می‌کند."), link: "https://ble.ir/botfather", where: t("در بله ‎@botfather را باز کن") },
  { id: "telegram_account", label: t("اکانت تلگرام خودم"), blurb: t("دستیار با اکانت خودت وصل می‌شود: گروه‌ها و کانال‌ها را می‌خواند، در Saved Messages با تو حرف می‌زند و فقط با تأیید تو از طرفت پیام می‌فرستد.") },
];
const BOT_TOKEN = /^\d{5,}:[\w-]{30,}$/;

export function TelegramStep({ onNext = null, onPaired = null, heading = true }) {
  const [kind, setKind] = useState(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [bot, setBot] = useState(null);
  const [account, setAccount] = useState(false);
  const meta = MESSENGERS.find((m) => m.id === kind);
  const add = async () => {
    setBusy(true);
    try {
      const r = await api("/api/integrations", { method: "POST", body: { kind, token: token.trim(), name: kind === "bale_bot" ? "Bale" : "Telegram" } });
      setBot(r.integration);
      if (r.integration?.paired?.length) onPaired?.();
    } catch (e) {
      toast.error(t("{message} — توکن را دوباره از BotFather کپی کن؛ اگر درست است، احتمالاً سرور به {v} نمی‌رسد (قدم پراکسی).", { message: e.message, v: kind === "bale_bot" ? t("بله", { ctx: "messenger" }) : t("تلگرام") }));
    }
    setBusy(false);
  };
  // Waits for the Start press: the pairing link makes the owner's chat the bot's only chat.
  useEffect(() => {
    if (!bot || bot.paired?.length) return undefined;
    const timer = setInterval(() => {
      api("/api/integrations").then((r) => {
        const now = (r.integrations || []).find((i) => i.id === bot.id);
        if (now?.paired?.length) {
          setBot(now);
          onPaired?.();
        }
      }).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [bot, onPaired]);
  const link = bot?.username && bot?.pairingCode ? (kind === "bale_bot" ? `https://ble.ir/${bot.username}?start=${bot.pairingCode}` : `https://t.me/${bot.username}?start=${bot.pairingCode}`) : null;
  const done = account || bot?.paired?.length;
  const tokenBad = token.trim() && !BOT_TOKEN.test(token.trim());
  return (
    <div className="space-y-4">
      {heading ? <h2 className="flex items-center gap-2 text-lg font-semibold"><Send className="size-5" /> {t("پیام‌رسان")}</h2> : null}
      {!kind ? (
        <div className="grid gap-2">
          {MESSENGERS.map((m) => <Choice key={m.id} on={false} onClick={() => setKind(m.id)} label={m.label} blurb={m.blurb} />)}
        </div>
      ) : (
        <div className="space-y-3">
          <button type="button" onClick={() => { setKind(null); setBot(null); setToken(""); }} disabled={Boolean(bot) || account} className="press text-xs text-muted-foreground disabled:opacity-50">{t("← {label} (عوض کردن)", { label: meta.label })}</button>
          {kind === "telegram_account" ? (
            account ? (
              <p className="flex items-center gap-2 text-sm text-ok"><Check className="size-4" /> {t("اکانت تلگرام وصل شد. در Saved Messages به دستیار پیام بده.")}</p>
            ) : (
              <AccountLogin onDone={() => { setAccount(true); onPaired?.(); }} />
            )
          ) : bot ? (
            <ol className="space-y-3 rounded-2xl border bg-card p-4 text-sm">
              <li className="flex items-center gap-2 text-ok"><Check className="size-4" /> {t("ربات وصل شد{v}.", { v: bot.username ? ` (@${bot.username})` : "" })}</li>
              {bot.paired?.length ? (
                <li className="flex items-center gap-2 text-ok"><Check className="size-4" /> {t("چت تو جفت شد ({join}). یک پیام به ربات بده؛ جوابش همین‌جا هم دیده می‌شود.", { join: bot.paired.map((p) => p.name).join(t("، ")) })}</li>
              ) : (
                <li className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  {link ? <QrCodeSvg value={link} size={136} /> : null}
                  <div className="min-w-0 flex-1 space-y-2">
                    <p>{t("با دوربین گوشی اسکن کن یا این لینک را باز کن و Start را بزن تا ربات فقط مال تو شود:")}</p>
                    {link ? <a href={link} target="_blank" rel="noreferrer" className="block break-all font-mono text-xs text-primary underline" dir="ltr">{link}</a> : null}
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin text-primary" /> {t("منتظر زدن Start…")}</p>
                  </div>
                </li>
              )}
            </ol>
          ) : (
            <ol className="list-decimal space-y-2 ps-5 text-sm leading-7">
              <li>{meta.where}: <a href={meta.link} target="_blank" rel="noreferrer" className="text-primary underline" dir="ltr">{meta.link.replace("https://", "")}</a></li>
              <li>{t("بفرست")} <code dir="ltr">/newbot</code>{t("، یک اسم بده و بعد یک نام کاربری که به")} <code dir="ltr">bot</code> {t("ختم شود.")}</li>
              <li>{t("توکنی که می‌دهد (شبیه")} <code dir="ltr">123456:ABC…</code>{t(") را این‌جا بگذار:")}</li>
              <li className="list-none space-y-2">
                <input className={field} dir="ltr" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456:ABC…" />
                {tokenBad ? <p className="text-xs text-destructive">{t("این شبیه توکن ربات نیست؛ کل توکن را از پیام BotFather کپی کن (عدد، دونقطه، بعد حروف).")}</p> : null}
                <button type="button" onClick={add} disabled={busy || !token.trim() || tokenBad} className={primary}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Plug className="size-4" />} {t("وصل کن و تست کن")}</button>
              </li>
            </ol>
          )}
        </div>
      )}
      {onNext ? <button type="button" onClick={onNext} className="press rounded-lg border px-4 py-2 text-sm">{done ? t("بعدی") : t("رد شدن")}</button> : null}
    </div>
  );
}

function McpStep({ onNext }) {
  const [name, setName] = useState("");
  const [issued, setIssued] = useState(null);
  const [busy, setBusy] = useState(false);
  const issue = async () => {
    setBusy(true);
    try {
      const id = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "agent";
      const { user } = await api("/api/peers", { method: "POST", body: { id, label: name.trim() || id } });
      const client = await api(`/api/peers/${user.id}/clients`, { method: "POST", body: { label: "setup wizard" } });
      setIssued({ user, token: client.token });
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const command = issued ? `claude mcp add --transport http griffin ${window.location.origin}/mcp --header "Authorization: Bearer ${issued.token}"` : "";
  return (
    <div className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Plug className="size-5" /> {t("اتصال یک ایجنت دیگر")}</h2>
      <p className="text-sm leading-7 text-muted-foreground">{t("برای Claude Code یا هر کلاینت MCP یک توکن جدا می‌سازد. دسترسی‌اش پیش‌فرض فقط‌خواندنی است و از صفحهٔ «ایجنت‌های همکاران» قابل تغییر و ابطال است.")}</p>
      {issued ? (
        <div className="space-y-2 rounded-2xl border bg-card p-4">
          <p className="text-xs text-bad">{t("این توکن فقط همین یک بار نشان داده می‌شود.")}</p>
          <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs" dir="ltr">{command}</pre>
          <button type="button" onClick={async () => { if (await copyToClipboard(command)) toast.success(t("کپی شد")); else toast.error(t("کپی نشد")); }} className="press inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"><Copy className="size-4" /> {t("کپی")}</button>
        </div>
      ) : (
        <div className="flex gap-2">
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("نام (مثلاً laptop-claude)")} />
          <button type="button" onClick={issue} disabled={busy} className={primary}>{busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("ساخت توکن")}</button>
        </div>
      )}
      {issued ? <button type="button" onClick={onNext} className={primary}>{t("بعدی")}</button> : null}
    </div>
  );
}

// The last page: the doctor's own check of the install.
function Done({ onClose }) {
  const [report, setReport] = useState(null);
  useEffect(() => {
    api("/api/doctor").then(setReport).catch(() => {});
  }, []);
  const bad = report?.checks?.filter((c) => c.level !== "ok") || [];
  return (
    <div className="space-y-5">
      <Check className="size-8 text-ok" />
      <h2 className="text-xl font-semibold">{t("آماده است")}</h2>
      {!report ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> {t("چک نهایی…")}</p> : bad.length ? (
        <div className="space-y-1 text-sm">
          <p className="text-muted-foreground">{t("چک نهایی چند مورد پیدا کرد (تنظیمات → سلامت):")}</p>
          {bad.map((c) => <p key={c.id} className={c.level === "error" ? "text-bad" : "text-amber-600"}>• {fill(c.title, c.vars)}</p>)}
        </div>
      ) : <p className="text-sm text-ok">{t("چک نهایی: همه‌چیز سالم است.")}</p>}
      <button type="button" onClick={onClose} className={primary}>{t("تمام")}</button>
    </div>
  );
}

// #/setup/engine: the first run's model step until setup is done, then the Add-engine drawer on the
// engines page (the home's «وصل کردن مدل», the doctor's «ورود دوباره»).
function EngineRoute({ onClose }) {
  const [done, setDone] = useState(null);
  useEffect(() => {
    api("/api/setup").then((s) => setDone(Boolean(s.done)), () => setDone(false));
  }, []);
  useEffect(() => {
    if (done) window.location.replace("#/settings/providers/add");
  }, [done]);
  return done === false ? <SetupWizard onClose={onClose} start={0} /> : null;
}

/** A vector QR code for the messenger pairing link. */
export function QrCodeSvg({ value, size = 148 }) {
  const qr = useMemo(() => encodeQrMatrix(value), [value]);
  if (!qr) return null;
  const pad = 2;
  const total = qr.size + pad * 2;
  const cells = [];
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.grid[r][c]) cells.push(<rect key={`${r}-${c}`} x={c + pad} y={r + pad} width={1} height={1} rx={0.18} />);
    }
  }
  return (
    <div className="relative inline-flex items-center justify-center rounded-2xl border border-black/10 bg-white p-2.5 shadow-md dark:border-white/15">
      <svg viewBox={`0 0 ${total} ${total}`} width={size} height={size} fill="#111827" shapeRendering="geometricPrecision" aria-label={t("کد QR اتصال موبایل")}>
        <rect width={total} height={total} fill="#ffffff" rx={1.5} />
        {cells}
      </svg>
    </div>
  );
}

export { fill };
