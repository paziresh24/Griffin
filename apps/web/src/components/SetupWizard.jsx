import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Check, Copy, Loader2, Plus, Send, Shuffle, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { runAction, useAction } from "../action.js";
import { AGENT_META, BRAND, applyAgentColor } from "../brand.js";
import { LOGOS, PALETTES, findLogo, findPalette, renderLogo, svgDataUrl } from "../brand-presets.js";
import { copyText } from "../copy.js";
import { askConfirm } from "../dialog.jsx";
import { lang, num, setLang, t } from "../i18n.js";
import { EnginePicker } from "./AddEngineDrawer.jsx";
import { Preview, reloadBrandAssets, showLive } from "./BrandPicker.jsx";
import { TelegramStep } from "./Setup.jsx";
import { StageLogo } from "./StageLogo.jsx";

// First run (owner 2026-12-21: «این ویزارد نباید بهتر بشه یا حذف بشه؟»): three screens, one primary
// action each. 1) a model — the same picker as the Add-engine drawer, the only step that can't be
// skipped; 2) name, logo and colours with a live preview; 3) team and messenger, both optional.
// The install mode is not asked (INSTALL_MODE / installer default; Settings changes it); the proxy is
// asked only when the picked engine is unreachable (EnginePicker's ReachHint).
// The stage (owner 2026-12-27): one thing in the middle under the turning logo, all in the look's own
// colours (styles.css .g-stage); `role="main"` and not <main>, whose nova rules repaint the page.
const STEPS = [
  { id: "model", label: t("مدل") },
  { id: "yours", label: t("شخصی‌سازی") },
  { id: "team", label: t("تیم و پیام‌رسان") },
];
const STEP_KEY = "griffin.setup-step"; // a language switch reloads the page: come back to the same step
const readStep = () => {
  try {
    return Math.min(Number(sessionStorage.getItem(STEP_KEY)) || 0, STEPS.length - 1);
  } catch {
    return 0;
  }
};
const writeStep = (n) => {
  try {
    if (n === null) sessionStorage.removeItem(STEP_KEY);
    else sessionStorage.setItem(STEP_KEY, String(n));
  } catch {
    // no storage: the step lasts for this page only
  }
};

const primary = "press g-stage-cta inline-flex h-11 min-w-44 sm:min-w-60 items-center justify-center gap-1.5 rounded-full px-6 text-sm font-medium transition hover:brightness-110 disabled:pointer-events-none disabled:opacity-50";
const quiet = "press inline-flex h-11 items-center justify-self-start rounded-full px-4 text-sm text-muted-foreground transition hover:text-foreground";
const corner = "press inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50";
const field = "g-input h-11 w-full min-w-0 rounded-xl border bg-background px-3 text-sm";

// The language, already picked from the server's time zone and this browser (server i18n.mjs). A change
// is the install's default too (PR #21: the first line of the first screen).
function LanguagePick() {
  const pick = async (id) => {
    if (id === lang) return;
    await api("/api/config", { method: "PATCH", body: { LANGUAGE: id } }).catch(() => {});
    setLang(id);
  };
  return (
    <div dir="ltr" className="inline-flex rounded-full border bg-muted/50 p-0.5" role="group" aria-label="Language · زبان">{/* i18n-ignore */}
      {[["fa", "فارسی"], ["en", "English"]].map(([id, label]) => ( // i18n-ignore
        <button key={id} type="button" onClick={() => pick(id)} aria-pressed={lang === id} className={`press min-h-10 rounded-full px-4 text-xs font-medium transition sm:min-h-8 ${lang === id ? "bg-background text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:text-foreground"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function SetupWizard({ onClose, start = null }) {
  const reduced = useReducedMotion();
  const [step, setStepRaw] = useState(() => start ?? readStep());
  const [engineReady, setEngineReady] = useState(null); // null = not known yet
  const [providers, setProviders] = useState(null);
  const yoursRef = useRef(null); // step 2 saves itself on «ادامه»
  const scroller = useRef(null);
  const [logo, setLogo] = useState(null); // step 2: { ink } or { src, ink }, the logo being picked; null = Griffin's own

  useEffect(() => {
    api("/api/setup").then((s) => setEngineReady(!s.needsEngine), () => setEngineReady(false));
    api("/api/providers").then(setProviders, () => setProviders({}));
  }, []);
  // No model yet: nothing past the first step (the assistant would answer nothing).
  useEffect(() => {
    if (engineReady === false && step > 0) setStepRaw(0);
  }, [engineReady, step]);

  const go = (n) => {
    setStepRaw(n);
    writeStep(n);
    scroller.current?.scrollTo(0, 0);
  };
  const [finish, finishing] = useAction(async () => {
    const marked = await runAction(() => api("/api/setup/done", { method: "POST" }), [], { failText: t("پایان راه‌اندازی ثبت نشد") });
    if (!marked.ok) return;
    writeStep(null);
    onClose();
  });
  // ×: without a model it leaves without marking setup done (it opens again next visit).
  const [leave, leaving] = useAction(async () => {
    if (!engineReady) {
      if (!(await askConfirm(t("فعلاً رد شوید؟ تا یک مدل وصل نکنید، دستیارتان نمی‌تواند جواب بدهد."), { yes: t("فعلاً رد شو"), no: t("وصل کردن مدل") }))) return;
      showLive(null);
      writeStep(null);
      onClose();
      return;
    }
    showLive(null);
    await finish();
  });
  const [next, saving] = useAction(async () => {
    if (step === 1 && !(await yoursRef.current?.())) return;
    if (step === STEPS.length - 1) return finish();
    go(step + 1);
  });
  const skip = () => {
    showLive(null);
    setLogo(null);
    go(step + 1);
  };

  const meta = [
    { title: t("به گریفین خوش آمدید"), sub: t("یک مدل وصل کنید تا دستیارتان راه بیفتد؛ بعداً می‌توانید مدل‌های بیشتری اضافه کنید.") },
    { title: t("دستیارتان را شخصی کنید"), sub: t("اسم، لوگو و رنگ. همه را بعداً از تنظیمات هم می‌شود عوض کرد.") },
    { title: t("تیم و پیام‌رسان"), sub: t("هر دو اختیاری است؛ می‌توانید بعداً از تنظیمات انجامشان دهید.") },
  ][step];
  const move = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -6 }, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] } };

  return (
    <div className="g-stage flex h-dvh min-w-0 flex-1 flex-col">
      <header className="grid grid-cols-[1fr_auto_1fr] items-center p-3 sm:p-4">
        <span>
          {step > 0 ? (
            <button type="button" onClick={() => go(step - 1)} aria-label={t("قبلی")} title={t("قبلی")} className={corner}>
              <ArrowRight className="size-5 ltr:rotate-180" />
            </button>
          ) : null}
        </span>
        <LanguagePick />
        <button type="button" onClick={leave} disabled={leaving} aria-label={t("بستن")} title={t("بستن")} className={`${corner} justify-self-end`}>
          <X className="size-5" />
        </button>
      </header>

      <div ref={scroller} role="main" className="g-stage-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center px-4 pb-8">
          <StageLogo {...logo} className="g-stage-logo" />
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={step} {...move} className="flex w-full flex-col items-center">
              <h1 className="mt-3 text-center text-2xl font-semibold tracking-tight sm:text-3xl">{meta.title}</h1>
              <p className="mt-2 max-w-xl text-balance text-center text-sm text-muted-foreground">{meta.sub}</p>
              <div className={`mt-5 w-full sm:mt-6 ${step === 1 ? "max-w-2xl" : "max-w-xl"}`}>
                {step === 0 ? <ModelStep ready={engineReady} providers={providers} onConnected={() => setEngineReady(true)} /> : null}
                {step === 1 ? <YoursStep saveRef={yoursRef} onLogo={setLogo} /> : null}
                {step === 2 ? <TeamStep /> : null}
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      <footer className="flex flex-col items-center px-4 pb-2 pt-1">
        {engineReady ? (
          <div className="grid w-full max-w-md grid-cols-[1fr_auto_1fr] items-center">
            <button type="button" onClick={next} disabled={saving || finishing} className={`${primary} col-start-2`}>
              {saving || finishing ? <Loader2 className="size-4 animate-spin" /> : null}
              {step === STEPS.length - 1 ? t("شروع گفتگو") : t("ادامه")}
            </button>
            {step === 1 ? <button type="button" onClick={skip} className={quiet}>{t("بعداً")}</button> : null}
          </div>
        ) : null}
        <ol className="flex" aria-label={t("قدم‌ها")}>
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => go(i)}
                // Not past the first step: without a model the assistant cannot answer.
                disabled={i > step && !engineReady}
                aria-label={t("قدم {n}: {label}", { n: num(i + 1), label: s.label })}
                title={s.label}
                aria-current={i === step ? "step" : undefined}
                className="group flex h-11 w-11 items-center justify-center disabled:cursor-not-allowed sm:h-8 sm:w-9"
              >
                <span className={`h-2 rounded-full transition-all duration-300 ${i === step ? "w-6 bg-primary" : i < step ? "w-2 bg-primary/50 group-hover:bg-primary" : "w-2 bg-foreground/20 group-enabled:group-hover:bg-foreground/40"}`} />
              </button>
            </li>
          ))}
        </ol>
      </footer>
    </div>
  );
}

// 1) The model: the Add-engine drawer's own list; once one works, a short «connected» line instead.
function ModelStep({ ready, providers, onConnected }) {
  const [adding, setAdding] = useState(false);
  if (ready === null || !providers) return <div className="h-64 animate-pulse rounded-2xl bg-muted/50" />;
  if (ready && !adding) {
    return (
      <div className="g-stage-card flex items-center gap-3 p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ok/15 text-ok"><Check className="size-5" /></span>
        <span className="min-w-0 flex-1 text-sm font-medium">{t("یک مدل وصل است.")}</span>
        <button type="button" onClick={() => setAdding(true)} className="press inline-flex min-h-11 items-center gap-1 rounded-full border px-4 text-xs font-medium sm:min-h-9"><Plus className="size-3.5" /> {t("یکی دیگر")}</button>
      </div>
    );
  }
  return (
    <div className="g-stage-card g-stage-picker flex flex-col overflow-hidden">
      <EnginePicker data={providers} heading={false} onAdded={(id) => { if (id) { window.dispatchEvent(new CustomEvent("griffin:settings-changed", { detail: { kind: "providers" } })); onConnected(); setAdding(false); } }} />
    </div>
  );
}

// 2) Name, logo and colour, drawn live; saved together on «ادامه» (`saveRef`), never on each click.
function YoursStep({ saveRef, onLogo }) {
  const [name, setName] = useState(BRAND.name || "");
  const [latin, setLatin] = useState(BRAND.nameEn || "");
  const [saved, setSaved] = useState({ name: "", palette: "griffin", logo: "hub" });
  const [paletteId, setPaletteId] = useState("griffin");
  const [logoId, setLogoId] = useState("hub");
  const [custom, setCustom] = useState(false); // an uploaded logo or own colour from Settings: kept unless changed here
  const typed = useRef(false);
  useEffect(() => {
    api("/api/setup").then((s) => {
      if (typed.current || !s.persona?.name) return;
      // An English page shows the name's Latin form (the install's random name is picked in both).
      const shown = lang === "en" && s.persona.latin ? s.persona.latin : s.persona.name;
      setName(shown);
      setLatin(s.persona.latin || "");
      setSaved((v) => ({ ...v, name: shown }));
    }, () => {});
    api("/api/setup/brand").then((b) => {
      const pal = findPalette(b.palette?.preset)?.id;
      const logo = findLogo(b.logo?.preset)?.id;
      if (pal) setPaletteId(pal);
      if (logo) setLogoId(logo);
      setCustom(Boolean(b.custom && (!pal || !logo)));
      setSaved((v) => ({ ...v, palette: pal || "", logo: logo || "" }));
    }, () => {});
  }, []);
  const palette = findPalette(paletteId) || PALETTES[0];
  const shown = name.trim() || BRAND.name || "G";
  const logoSrc = useMemo(() => svgDataUrl(renderLogo(logoId, palette, shown)), [logoId, palette, shown]);
  // The stage shows the logo being picked: the hub in the palette's colours, any other as its picture.
  useEffect(() => {
    onLogo(custom || (logoId === "hub" && palette.id === "griffin") ? null : logoId === "hub" ? { ink: palette.ink } : { src: logoSrc, ink: palette.ink });
  }, [custom, logoId, logoSrc, palette, onLogo]);
  const mode = document.documentElement.classList.contains("dark") ? "dark" : "light";

  const shuffle = () => api(`/api/setup/random-name?not=${encodeURIComponent(name)}`).then((r) => { typed.current = true; setName(r.name); setLatin(r.latin || ""); }, (e) => toast.error(e.message));
  const pickPalette = (id) => {
    setPaletteId(id);
    setCustom(false);
    showLive(findPalette(id)); // the page takes the colour at once; brand.css has it after the save
  };

  saveRef.current = async () => {
    const clean = name.trim();
    if (!clean) {
      toast.error(t("یک اسم برای دستیار بنویسید."));
      return false;
    }
    const ok = await runAction(async () => {
      if (clean !== saved.name) {
        await api("/api/setup/persona", { method: "POST", body: { name: clean, latin: latin.trim() || (lang === "en" ? clean : "") } });
        BRAND.name = AGENT_META.griffin.label = AGENT_META.griffin.short = clean;
        if (latin.trim() || lang === "en") BRAND.nameEn = latin.trim() || clean;
      }
      if (!custom && (paletteId !== saved.palette || logoId !== saved.logo || (logoId === "monogram" && clean !== saved.name))) {
        const r = await api("/api/setup/brand", { method: "PUT", body: { logo: { preset: logoId, svg: renderLogo(logoId, palette, clean) }, palette: { preset: palette.id, light: palette.light, dark: palette.dark } } });
        applyAgentColor(r);
        reloadBrandAssets();
        setTimeout(() => showLive(null), 1500);
      }
      setSaved({ name: clean, palette: paletteId, logo: logoId });
    }, [], { failText: t("ذخیره نشد") });
    return ok.ok;
  };

  const tile = (on) => `press rounded-xl border transition ${on ? "border-primary ring-2 ring-primary/30" : "hover:border-primary/40"}`;
  return (
    <div className="g-stage-card grid gap-6 p-5 sm:grid-cols-[minmax(0,1fr)_15rem]">
      <div className="space-y-6">
        <label className="block space-y-2">
          <span className="block text-sm font-medium">{t("اسم دستیار")}</span>
          <span className="flex gap-2">
            <input className={field} value={name} maxLength={40} dir="auto" onChange={(e) => { typed.current = true; setName(e.target.value); setLatin(""); }} placeholder={t("مثلاً آوا")} />
            <button type="button" onClick={shuffle} className="press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm" title={t("یک اسم تصادفی")}>
              <Shuffle className="size-4" /> <span className="hidden sm:inline">{t("تصادفی")}</span>
            </button>
          </span>
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t("رنگ")}</legend>
          <div role="radiogroup" aria-label={t("رنگ")} className="flex sm:justify-between">
            {PALETTES.map((p) => {
              const on = !custom && paletteId === p.id;
              return (
                <button key={p.id} type="button" role="radio" aria-checked={on} aria-label={p.label} title={p.label} onClick={() => pickPalette(p.id)} className="press group flex h-11 flex-1 items-center justify-center rounded-full sm:size-9 sm:flex-none">
                  <span className={`flex size-7 items-center justify-center rounded-full transition sm:size-9 ${on ? "ring-2 ring-primary ring-offset-2 ring-offset-card" : "group-hover:scale-105"}`} style={{ background: p[mode].brand || p.light.brand }}>
                    {on ? <Check className="size-4 text-white drop-shadow" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{t("لوگو")}</legend>
          <div role="radiogroup" aria-label={t("لوگو")} className="grid grid-cols-5 gap-2">
            {LOGOS.map((l) => {
              const on = !custom && logoId === l.id;
              return (
                <button key={l.id} type="button" role="radio" aria-checked={on} aria-label={l.label} title={l.label} onClick={() => { setLogoId(l.id); setCustom(false); }} className={`${tile(on)} p-1`}>
                  <img src={svgDataUrl(l.render(palette.ink, shown))} alt="" className="aspect-square w-full rounded-lg" />
                </button>
              );
            })}
          </div>
        </fieldset>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">{t("پیش‌نمایش")}</p>
        <Preview mode={mode} palette={palette} logoSrc={logoSrc} name={shown} />
      </div>
    </div>
  );
}

// 3) Team and messenger: two closed rows; each opens in place.
function TeamStep() {
  const [open, setOpen] = useState(null);
  const row = (id, Icon, title, line, children) => (
    <section className="g-stage-card">
      <div className="flex items-center gap-3 p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Icon className="size-4.5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">{line}</span>
        </span>
        <button type="button" onClick={() => setOpen(open === id ? null : id)} aria-expanded={open === id} className="press min-h-11 shrink-0 rounded-full border px-4 text-xs font-medium sm:min-h-9">
          {open === id ? t("بستن") : t("تنظیم")}
        </button>
      </div>
      {open === id ? <div className="border-t p-4">{children}</div> : null}
    </section>
  );
  return (
    <div className="space-y-3">
      {row("invite", UserPlus, t("دعوت همکار"), t("یک لینک یک‌بارمصرف؛ هر نفر دستیار خودش را دارد."), <Invite />)}
      {row("telegram", Send, t("تلگرام یا بله"), t("از گوشی با دستیار حرف بزنید و تأییدها را همان‌جا بدهید."), <TelegramStep heading={false} />)}
    </div>
  );
}

function Invite() {
  const [name, setName] = useState("");
  const [link, setLink] = useState(null);
  const [create, busy] = useAction(async () => {
    const r = await runAction(() => api("/api/users", { method: "POST", body: { displayName: name.trim() } }), [], { failText: t("دعوت ساخته نشد") });
    if (r.ok) setLink(r.value.invite?.url || null);
  });
  if (link) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{t("این لینک را برای {name} بفرستید؛ یک بار کار می‌کند.", { name: name.trim() })}</p>
        <div className="flex gap-2">
          <input readOnly value={link} dir="ltr" className={`${field} font-mono text-xs`} onFocus={(e) => e.target.select()} />
          <button type="button" onClick={async () => (await copyText(link)) ? toast.success(t("کپی شد")) : toast.error(t("کپی نشد"))} className="press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm"><Copy className="size-4" /> {t("کپی")}</button>
        </div>
        <button type="button" onClick={() => { setLink(null); setName(""); }} className="press text-xs text-primary hover:underline">{t("دعوت نفر بعدی")}</button>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create(); }} className="flex gap-2">
      <input className={field} value={name} maxLength={60} dir="auto" onChange={(e) => setName(e.target.value)} placeholder={t("نام همکار")} aria-label={t("نام همکار")} />
      <button type="submit" disabled={!name.trim() || busy} className="press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium disabled:opacity-50">
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} {t("ساخت لینک")}
      </button>
    </form>
  );
}
