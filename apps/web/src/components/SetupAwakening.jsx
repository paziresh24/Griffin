import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronsUpDown,
  Copy,
  CornerDownLeft,
  History,
  Loader2,
  Plug,
  Shuffle,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { runAction, useAction } from "../action.js";
import { AGENT_META, BRAND, applyAgentColor } from "../brand.js";
import { PALETTES, findLogo, findPalette, renderLogo } from "../brand-presets.js";
import { reloadBrandAssets } from "./BrandPicker.jsx";
import { copyText as copyToClipboard } from "../copy.js";
import { askConfirm } from "../dialog.jsx";
import { lang, setLang, t } from "../i18n.js";
import { encodeQrMatrix } from "../lib/qr-svg.js";
import { setUiPrefs, useLook } from "../ui-prefs.js";
import { EngineLogo, engineLogoId } from "./EngineLogo.jsx";
import { ClaudeSignin, PlanSignin } from "./Providers.jsx";
import { AccountLogin } from "./Settings.jsx";
import {
  AgentStep,
  ENGINES,
  ProbeResult,
  ProxyStep,
} from "./Setup.jsx";

/** Crisp vector QR Code SVG for Telegram/Bale mobile pairing links. */
export function QrCodeSvg({ value, size = 148 }) {
  const qr = useMemo(() => encodeQrMatrix(value), [value]);
  if (!qr) return null;
  const pad = 2;
  const total = qr.size + pad * 2;
  const cells = [];
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.grid[r][c]) {
        cells.push(<rect key={`${r}-${c}`} x={c + pad} y={r + pad} width={1} height={1} rx={0.18} />);
      }
    }
  }
  return (
    <div className="relative inline-flex items-center justify-center rounded-2xl border border-black/10 bg-white p-2.5 shadow-md dark:border-white/15">
      <svg
        viewBox={`0 0 ${total} ${total}`}
        width={size}
        height={size}
        fill="#111827"
        shapeRendering="geometricPrecision"
        aria-label={t("کد QR اتصال موبایل")}
      >
        <rect width={total} height={total} fill="#ffffff" rx={1.5} />
        {cells}
      </svg>
    </div>
  );
}

/** Monochrome floating Griffin constellation mark (Antigravity Desktop style). */
// The first line of the first setup: the language, already picked from the server's time zone and this
// browser's language (apps/server/src/i18n.mjs). A change is the install's default too, then this page's.
function LanguagePick({ ui }) {
  const pick = async (id) => {
    if (id === lang) return;
    await api("/api/config", { method: "PATCH", body: { LANGUAGE: id } }).catch(() => {});
    setLang(id);
  };
  return (
    <div className={`mb-6 inline-flex rounded-full border p-0.5 ${ui.tabWrap}`} role="group" aria-label="Language · زبان">{/* i18n-ignore */}
      {[["fa", "فارسی"], ["en", "English"]].map(([id, label]) => ( // i18n-ignore
        <button key={id} type="button" onClick={() => pick(id)} aria-pressed={lang === id} className={`press rounded-full px-3.5 py-1 text-[12.5px] font-medium transition ${lang === id ? ui.tabActive : ui.tabIdle}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

function GriffinMark({ className = "size-12" }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle cx="32" cy="32" r="22" stroke="currentColor" strokeWidth="2.2" opacity="0.28" />
      <path
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        opacity="0.72"
        d="M32 23.5 V17.5 M38.6 36 L44.8 39.8 M25.4 36 L19.2 39.8"
      />
      <circle cx="32" cy="32" r="8" fill="currentColor" />
      <circle cx="32" cy="12.5" r="5" fill="currentColor" opacity="0.92" />
      <circle cx="48.5" cy="42.5" r="5" fill="currentColor" opacity="0.92" />
      <circle cx="15.5" cy="42.5" r="5" fill="currentColor" opacity="0.82" />
    </svg>
  );
}

const ENGINE_GROUPS = {
  sub: {
    label: () => t("اشتراک"),
    heading: () => t("اشتراک‌های هوش مصنوعی"),
    featured: ["claude-sub", "antigravity-sub", "codex-sub", "google-ultra-sub"],
    more: ["mimo-sub", "qoder", "acp-gemini", "acp-kimi-code", "acp-qwen-code", "acp-kiro"],
  },
  key: {
    label: () => t("کلید API"),
    heading: () => t("اتصال با کلید API"),
    featured: ["claude-api", "openrouter", "openai", "zai"],
    more: ["opencode-go", "synthetic", "cursor", "custom"],
  },
  free: {
    label: () => t("رایگان و محلی"),
    heading: () => t("مدل‌های رایگان و محلی"),
    featured: ["gemini-aistudio", "ollama", "kilo-free", "opencode"],
    more: ["nvidia-nim", "openrouter-free", "groq", "mistral-free", "github-models", "free-openai-pool", "gemini-web", "gemini-web2api"],
  },
};

const WORK_ROLES = [
  {
    id: "engineering",
    label: () => t("مهندسی نرم‌افزار"),
    caption: () => t("گریفین کدها را می‌خواند، تغییر می‌دهد، تست اجرا می‌کند و ریپوها را مدیریت می‌کند."),
  },
  {
    id: "knowledge",
    label: () => t("کارهای دانشی"),
    caption: () => t("گریفین یادداشت‌ها و مستندات را به برنامهٔ اجرایی، گزارش و خلاصه تبدیل می‌کند."),
  },
  {
    id: "data",
    label: () => t("داده و تحلیل"),
    caption: () => t("گریفین داده‌ها را واکشی و تحلیل می‌کند و گزارش‌های دقیق می‌سازد."),
  },
  {
    id: "ops",
    label: () => t("عملیات و زیرساخت"),
    caption: () => t("گریفین سلامت سرویس‌ها را پایش می‌کند، لاگ‌ها را می‌کاود و رخدادها را ریشه‌یابی می‌کند."),
  },
  {
    id: "product",
    label: () => t("طراحی و محصول"),
    caption: () => t("گریفین ایده‌ها، بک‌لاگ و فلوهای محصول را ساختار می‌دهد و پروتوتایپ می‌سازد."),
  },
  {
    id: "other",
    label: () => t("سایر"),
    caption: () => t("گریفین در کارهای روزمره، جست‌وجو، زمان‌بندی و خودکارسازی کنار شماست."),
  },
];

const SKIN_OPTIONS = [
  { id: "nova", label: () => t("نُوا"), badge: () => t("جدید"), blurb: () => t("چیدمان خلوت و مدرن") },
  { id: "griffin", label: () => t("گریفین"), badge: null, blurb: () => t("کلاسیک با گوشه‌های گرد") },
];

const PACK_UNIX = "tar -czf claude-history.tgz -C ~/.claude projects";
const PACK_WIN = "tar -czf claude-history.tgz -C $env:USERPROFILE\\.claude projects";
const BOT_TOKEN_RE = /^\d{5,}:[\w-]{30,}$/;

const PILL_PRIMARY =
  "press inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[var(--wiz-accent,#3478F6)] px-8 text-[14px] font-medium text-white shadow-sm transition hover:brightness-110 active:brightness-95 disabled:pointer-events-none disabled:opacity-50";

function themeTokens(isDark) {
  if (isDark) {
    return {
      canvas: "dark bg-black text-[#F5F7FA]",
      glow: "radial-gradient(92% 52% at 50% 106%, rgba(35, 92, 168, 0.38) 0%, rgba(18, 50, 98, 0.19) 46%, rgba(0, 0, 0, 0) 80%)",
      card: "border-white/[0.09] bg-[#101216]/90 shadow-[0_24px_64px_rgba(0,0,0,0.5)]",
      cardPlain: "border-white/[0.09] bg-[#101216]/90 hover:border-white/[0.17] hover:bg-[#151820]",
      cardActive: "border-[#387FF5] bg-[#131F35]/95 text-white shadow-[0_0_0_0.5px_#387FF5]",
      iconBox: "border-white/[0.08] bg-[#0A0C0F]",
      input:
        "h-10 w-full min-w-0 rounded-xl border border-white/[0.11] bg-[#090B0E] px-3.5 text-[13.5px] text-[#F5F7FA] placeholder:text-[#636B78] outline-none transition focus:border-[#387FF5] focus:ring-2 focus:ring-[#387FF5]/20 disabled:opacity-60",
      muted: "text-[#8B929E]",
      subtle: "text-[#7D8590]",
      heading: "text-[#F5F7FA]",
      divider: "border-white/[0.08]",
      divideY: "divide-white/[0.07]",
      ghostBtn: "text-[#9AA1AC] hover:bg-white/[0.07] hover:text-white",
      cornerBtn: "text-white/40 hover:bg-white/[0.07] hover:text-white/90",
      tabWrap: "border-white/[0.08] bg-[#101216]",
      tabActive: "bg-[#1B2A47] text-white shadow-2xs",
      tabIdle: "text-[#8B929E] hover:text-[#E5E7EB]",
      dotIdle: "bg-white/20 hover:bg-white/40",
    };
  }
  return {
    canvas: "bg-[#F8FAFC] text-[#0F172A]",
    glow: "radial-gradient(92% 52% at 50% 106%, rgba(52, 120, 246, 0.14) 0%, rgba(52, 120, 246, 0.05) 46%, rgba(248, 250, 252, 0) 80%)",
    card: "border-slate-200/90 bg-white/95 shadow-[0_16px_44px_rgba(15,23,42,0.07)]",
    cardPlain: "border-slate-200/90 bg-white/95 hover:border-slate-300 hover:bg-white",
    cardActive: "border-[#2563EB] bg-[#EFF6FF] text-[#0F172A] shadow-[0_0_0_0.5px_#2563EB]",
    iconBox: "border-slate-200 bg-slate-50",
    input:
      "h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-[#F8FAFC] px-3.5 text-[13.5px] text-[#0F172A] placeholder:text-slate-400 outline-none transition focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/15 disabled:opacity-60",
    muted: "text-slate-500",
    subtle: "text-slate-500",
    heading: "text-[#0F172A]",
    divider: "border-slate-200",
    divideY: "divide-slate-200/80",
    ghostBtn: "text-slate-500 hover:bg-slate-200/60 hover:text-slate-900",
    cornerBtn: "text-slate-400 hover:bg-slate-200/60 hover:text-slate-800",
    tabWrap: "border-slate-200 bg-slate-100/90",
    tabActive: "bg-white text-slate-900 shadow-2xs",
    tabIdle: "text-slate-500 hover:text-slate-900",
    dotIdle: "bg-slate-300 hover:bg-slate-400",
  };
}

function SubHeader({ title, subtitle = null, onBack, ui }) {
  return (
    <div className="mb-5 w-full">
      <div className="grid w-full grid-cols-[36px_1fr_36px] items-center">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("برگشت")}
          title={t("برگشت")}
          className={`press inline-flex size-9 items-center justify-center rounded-full transition ${ui.ghostBtn}`}
        >
          <ArrowRight className="size-4.5 rtl:rotate-0 ltr:rotate-180" />
        </button>
        <h1 className={`truncate text-center text-[21px] font-medium tracking-tight ${ui.heading}`}>
          {title}
        </h1>
        <span aria-hidden="true" />
      </div>
      {subtitle ? (
        <p className={`mt-2 text-center text-[13.5px] ${ui.muted}`}>{subtitle}</p>
      ) : null}
    </div>
  );
}

/** Antigravity-native engine connection card (handles OAuth subscriptions, API keys, and local endpoints). */
function EngineConnectPanel({ engine, ui, onBack, onConnected, onOpenProxy }) {
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(engine?.poolMode ? "https://api.kilo.ai/api/gateway" : "");
  const [poolText, setPoolText] = useState("");
  const [model, setModel] = useState(engine?.model ?? "");
  const [models, setModels] = useState([]);
  const [account, setAccount] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [verified, setVerified] = useState(false);
  const [showInlineProxy, setShowInlineProxy] = useState(false);

  const keyWarning =
    engine && key.trim() && engine.keyRe && !engine.keyRe.test(key.trim())
      ? t("این شبیه کلید {label} نیست: {keyHint}.", { label: engine.label, keyHint: engine.keyHint })
      : null;

  const resolveAccount = async () => {
    if (account) return account.id;
    const { providers } = await api("/api/providers");
    const base = providers.find((p) => p.id === engine.provider);
    let id;
    if (engine.plan) {
      const idle = providers.find(
        (p) => (engine.acpAgent ? p.acpAgent === engine.acpAgent : p.plan === engine.plan) && !p.hasKey,
      );
      ({ id } =
        idle ||
        (await api("/api/providers", {
          method: "POST",
          body: engine.acpAgent
            ? { kind: "openai", acpAgent: engine.acpAgent }
            : { kind: "openai", plan: engine.plan },
        })));
      if (engine.plan === "codex") {
        await api(`/api/providers/${id}`, { method: "PATCH", body: { transport: "cli" } });
      }
    } else if (engine.endpoint) {
      ({ id } = await api("/api/providers", {
        method: "POST",
        body: { kind: "claude", label: engine.label, slug: engine.endpoint },
      }));
      await api(`/api/providers/${id}`, { method: "PATCH", body: { endpoint: engine.endpoint } });
    } else if (base && !base.hasKey) {
      id = base.id;
      await api(`/api/providers/${id}`, { method: "PATCH", body: { enabled: true } });
    } else {
      ({ id } = await api("/api/providers", {
        method: "POST",
        body: {
          kind: engine.provider,
          label: engine.provider === "claude" ? "" : engine.label,
          preset: engine.preset || "",
        },
      }));
    }
    setAccount({ id, kind: engine.provider });
    return id;
  };

  const verify = async (id) => {
    const r = await api(`/api/doctor/engine/${id}`);
    setResult(r);
    if (!r.ok) {
      if (r.cause === "region" || r.cause === "network") setShowInlineProxy(true);
      return;
    }
    await api("/api/doctor/heal", { method: "POST" }).catch(() => {});
    const list = await api(`/api/models?provider=${encodeURIComponent(id)}`)
      .then((d) => d.models || [])
      .catch(() => []);
    setModels(list);
    setVerified(true);
  };

  const testConnection = async () => {
    setBusy(true);
    setResult(null);
    try {
      const id = await resolveAccount();
      const body = {};
      const apiKey =
        key.trim() || (engine.noKey && !engine.optionalKey && engine.provider !== "opencode" ? "ollama" : "");
      if (apiKey) body.apiKey = apiKey;
      if (engine.preset) body.preset = engine.preset;
      if (engine.custom && baseUrl.trim()) body.baseUrl = baseUrl.trim();
      if (model.trim()) body.model = model.trim();
      if (engine.poolMode && poolText.trim()) {
        body.fallbackEndpoints = poolText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [u = "", m = "", k = ""] = line.split("|").map((s) => s.trim());
            return { baseUrl: u, model: m, apiKey: k };
          })
          .filter((ep) => ep.baseUrl);
      }
      if (engine.provider === "opencode" && !key.trim()) body.opencodeMode = "cli";
      await api(`/api/providers/${id}`, { method: "PATCH", body });
      await verify(id);
    } catch (e) {
      setResult({ ok: false, cause: "other", detail: e.message });
    } finally {
      setBusy(false);
    }
  };

  const saveModel = async (value) => {
    setModel(value);
    if (account && value) {
      await api(`/api/providers/${account.id}`, { method: "PATCH", body: { model: value } }).catch((e) =>
        toast.error(e.message),
      );
    }
  };

  const completeEngine = async () => {
    setBusy(true);
    try {
      if (account) {
        await api("/api/agents/griffin", { method: "PATCH", body: { provider: account.id } }).catch(() => {});
      }
      onConnected(engine);
    } finally {
      setBusy(false);
    }
  };

  if (!engine) return null;

  return (
    <div className="w-full max-w-[520px]">
      <SubHeader title={engine.label} onBack={onBack} ui={ui} />

      <div className={`rounded-2xl border p-5 backdrop-blur-md ${ui.card}`}>
        {verified ? (
          <div className="space-y-4">
            <div className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-[14px] font-medium ${ui.cardActive}`}>
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#387FF5] text-white">
                <Check className="size-3.5" />
              </span>
              <span>{t("وصل شد و جواب داد.")}</span>
            </div>

            {models.length > 1 ? (
              <label className="block space-y-1.5">
                <span className={`text-[13px] ${ui.muted}`}>{t("مدل پیش‌فرض")}</span>
                <select
                  dir="ltr"
                  value={model}
                  onChange={(e) => saveModel(e.target.value)}
                  className={ui.input}
                >
                  <option value="">{t("پیش‌فرض سرویس")}</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <div className="pt-2">
              <button type="button" onClick={completeEngine} disabled={busy} className={`${PILL_PRIMARY} w-full`}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                <span>{t("ادامه")}</span>
                <CornerDownLeft className="size-3.5 opacity-75" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 pb-1">
              <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${ui.iconBox}`}>
                <EngineLogo id={engineLogoId(engine) || engine.logo || "openai"} bare className="size-5" />
              </span>
              <div className="min-w-0">
                <p className={`truncate text-[14px] font-medium ${ui.heading}`}>{engine.label}</p>
                <p className={`truncate text-[12.5px] ${ui.muted}`}>{engine.blurb}</p>
              </div>
            </div>

            {engine.id === "claude-sub" ? (
              <ClaudeSignin
                id={() => resolveAccount()}
                onDone={(id) => verify(id).catch((e) => setResult({ ok: false, cause: "other", detail: e.message }))}
              />
            ) : engine.plan ? (
              <PlanSignin
                id={() => resolveAccount()}
                plan={engine.plan}
                onDone={(id) => verify(id).catch((e) => setResult({ ok: false, cause: "other", detail: e.message }))}
              />
            ) : (
              <div className="space-y-3.5">
                {engine.link ? (
                  <p className={`text-[13px] ${ui.muted}`}>
                    {engine.noKey && !engine.optionalKey
                      ? t("دریافت برنامه: ")
                      : t("دریافت کلید از: ")}
                    <a
                      href={engine.link}
                      target="_blank"
                      rel="noreferrer"
                      dir="ltr"
                      className="font-medium text-[#3478F6] hover:underline"
                    >
                      {engine.linkLabel}
                    </a>
                  </p>
                ) : null}

                {engine.custom ? (
                  <input
                    dir="ltr"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={t("آدرس سرویس، مثلاً https://api.example.com/v1")}
                    aria-label={t("آدرس سرویس")}
                    className={ui.input}
                  />
                ) : null}

                {engine.noKey && !engine.optionalKey ? null : (
                  <div className="space-y-1.5">
                    <label className={`block text-[12.5px] ${ui.muted}`}>
                      {engine.multiKey
                        ? t("کلید(های) API — هر خط یک کلید")
                        : engine.optionalKey
                          ? t("کلید API (اختیاری)")
                          : t("کلید API")}
                    </label>
                    {engine.multiKey ? (
                      <textarea
                        rows={3}
                        dir="ltr"
                        autoComplete="off"
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        placeholder={engine.placeholder}
                        className={`${ui.input} h-auto py-2.5 font-mono text-xs`}
                      />
                    ) : (
                      <input
                        dir="ltr"
                        type="password"
                        autoComplete="off"
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (engine.noKey || engine.optionalKey || key.trim())) {
                            e.preventDefault();
                            testConnection();
                          }
                        }}
                        placeholder={engine.placeholder}
                        className={ui.input}
                      />
                    )}
                  </div>
                )}

                {engine.poolMode ? (
                  <div className="space-y-1.5">
                    <label className={`block text-[12.5px] ${ui.muted}`}>
                      {t("مسیرهای Fallback استخر (اختیاری — هر خط: URL | model | apiKey)")}
                    </label>
                    <textarea
                      rows={2}
                      dir="ltr"
                      autoComplete="off"
                      value={poolText}
                      onChange={(e) => setPoolText(e.target.value)}
                      placeholder="https://openrouter.ai/api/v1 | openrouter/free | sk-or-..."
                      className={`${ui.input} h-auto py-2 font-mono text-xs`}
                    />
                  </div>
                ) : null}

                {keyWarning ? <p className="text-xs text-amber-500">{keyWarning}</p> : null}

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={testConnection}
                    disabled={
                      busy ||
                      (!engine.noKey && !engine.optionalKey && !key.trim()) ||
                      (engine.custom && !baseUrl.trim())
                    }
                    className={`${PILL_PRIMARY} w-full`}
                  >
                    {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                    <span>{t("اتصال و بررسی")}</span>
                  </button>
                </div>
              </div>
            )}

            {result && !result.ok ? (
              <ProbeResult result={result} engine={engine} onProxy={onOpenProxy} />
            ) : null}

            {showInlineProxy ? (
              <div className="pt-1">
                <ProxyStep onSaved={testConnection} inline />
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/** Step 4 (Dedicated Migration Step — Antigravity "Choose setup flow" style). */
function MigrationStepPanel({ ui, onBack, onNext }) {
  const [choice, setChoice] = useState("fresh"); // "fresh" | "claude"
  const [info, setInfo] = useState(null);
  const [where, setWhere] = useState("upload");
  const [dir, setDir] = useState("");
  const [upload, setUpload] = useState(null);
  const [sent, setSent] = useState(null);
  const [preview, setPreview] = useState(null);
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api("/api/setup/import")
      .then((r) => {
        setInfo(r);
        setDir(r.defaultPath || "");
        if (r.found) setWhere("server");
      })
      .catch(() => {});
  }, []);

  const target = () => (where === "upload" ? { upload } : { path: dir.trim() });

  const inspectArchive = async (body = target()) => {
    setBusy(true);
    setPreview(null);
    setDone(null);
    try {
      setPreview(await api("/api/setup/import", { method: "POST", body: { ...body, dryRun: true } }));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const uploadArchive = (file) => {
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
      inspectArchive({ upload: r.upload });
    };
    xhr.onerror = () => {
      setSent(null);
      toast.error(t("فرستادن فایل قطع شد"));
    };
    xhr.send(file);
  };

  const runImport = async () => {
    setBusy(true);
    try {
      const res = await api("/api/setup/import", { method: "POST", body: { ...target(), dryRun: false } });
      setDone(res);
      setPreview(null);
      setUpload(null);
      toast.success(t("گفتگوها منتقل شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const copyCmd = async (cmd) => {
    if (await copyToClipboard(cmd)) toast.success(t("کپی شد"));
    else toast.error(t("کپی نشد"));
  };

  const FLOW_OPTIONS = [
    {
      id: "fresh",
      title: t("شروع تازه"),
      blurb: t("بدون انتقال تاریخچهٔ قبلی — شروع با فضای کار تمیز"),
    },
    {
      id: "claude",
      title: t("انتقال از Claude Code / دسکتاپ"),
      blurb: t("آوردن جلسات و گفتگوهای قبلی Claude با حافظهٔ کامل"),
    },
  ];

  return (
    <div className="w-full max-w-[540px]">
      <SubHeader
        title={t("انتقال و شروع")}
        subtitle={t("چطور می‌خواهید فضای کارتان را شروع کنید؟")}
        onBack={onBack}
        ui={ui}
      />

      <div className="space-y-2.5">
        {FLOW_OPTIONS.map((opt) => {
          const active = choice === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setChoice(opt.id)}
              aria-pressed={active}
              className={`press flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-start transition-all ${
                active ? ui.cardActive : ui.cardPlain
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className={`block text-[14px] font-medium ${ui.heading}`}>{opt.title}</span>
                <span className={`mt-0.5 block text-[12.5px] ${ui.muted}`}>{opt.blurb}</span>
              </span>
              {active ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
            </button>
          );
        })}
      </div>

      {choice === "claude" ? (
        <div className={`mt-3.5 space-y-3 rounded-2xl border p-4 ${ui.card}`}>
          <div className={`inline-flex rounded-full border p-0.5 ${ui.tabWrap}`}>
            <button
              type="button"
              onClick={() => {
                setWhere("upload");
                setPreview(null);
              }}
              className={`press rounded-full px-3 py-1 text-xs font-medium transition ${
                where === "upload" ? ui.tabActive : ui.tabIdle
              }`}
            >
              {t("آپلود از کامپیوتر من")}
            </button>
            <button
              type="button"
              onClick={() => {
                setWhere("server");
                setPreview(null);
              }}
              className={`press rounded-full px-3 py-1 text-xs font-medium transition ${
                where === "server" ? ui.tabActive : ui.tabIdle
              }`}
            >
              {t("پوشه‌ای روی همین سرور")}
            </button>
          </div>

          {where === "upload" ? (
            <div className="space-y-2 text-xs">
              <p className={ui.muted}>
                {t("در ترمینال سیستم قبلی این دستور را بزنید و فایل ساخته‌شده را انتخاب کنید:")}
              </p>
              {[PACK_UNIX, PACK_WIN].map((cmd) => (
                <div key={cmd} className="flex items-center gap-2">
                  <pre dir="ltr" className={`min-w-0 flex-1 overflow-x-auto rounded-xl border px-3 py-2 font-mono text-[11.5px] ${ui.iconBox}`}>
                    {cmd}
                  </pre>
                  <button
                    type="button"
                    onClick={() => copyCmd(cmd)}
                    aria-label={t("کپی")}
                    className={`press inline-flex size-8 shrink-0 items-center justify-center rounded-xl border ${ui.iconBox}`}
                  >
                    <Copy className="size-3.5" />
                  </button>
                </div>
              ))}
              <input
                type="file"
                accept=".tgz,.gz,.tar,application/gzip,application/x-tar"
                onChange={(e) => uploadArchive(e.target.files?.[0])}
                className="block w-full pt-1 text-xs"
              />
              {sent !== null ? (
                <p className="flex items-center gap-2 text-xs text-[#387FF5]">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("فرستادن… {round}٪", { round: Math.round(sent * 100) })}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">
              <p className={`text-xs ${ui.muted}`}>
                {info?.found ? t("در پوشهٔ پیش‌فرض تاریخچه پیدا شد.") : t("مسیر پوشهٔ ‎.claude‎ روی سرور:")}
              </p>
              <div className="flex gap-2">
                <input
                  dir="ltr"
                  value={dir}
                  onChange={(e) => setDir(e.target.value)}
                  placeholder="~/.claude"
                  className={ui.input}
                />
                <button
                  type="button"
                  onClick={() => inspectArchive()}
                  disabled={busy || !dir.trim()}
                  className={`${PILL_PRIMARY} h-10 shrink-0 px-5 text-[13px]`}
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  <span>{t("بررسی")}</span>
                </button>
              </div>
            </div>
          )}

          {preview ? (
            <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${ui.iconBox}`}>
              <span>
                {t("{sessions} گفتگو پیدا شد ({toImport} تازه)", {
                  sessions: preview.sessions,
                  toImport: preview.toImport,
                })}
              </span>
              {preview.toImport ? (
                <button
                  type="button"
                  onClick={runImport}
                  disabled={busy}
                  className={`${PILL_PRIMARY} h-8 px-4 text-xs`}
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <History className="size-3.5" />}
                  <span>{t("انتقال {toImport} گفتگو", { toImport: preview.toImport })}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {done ? (
            <p className="flex items-center gap-2 text-xs font-medium text-emerald-500">
              <Check className="size-4" />
              {t("{imported} گفتگو با موفقیت منتقل شد.", { imported: done.imported })}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-7 flex items-center justify-center">
        <button type="button" onClick={onNext} className={`${PILL_PRIMARY} min-w-[250px]`}>
          <span>{t("ادامه")}</span>
        </button>
      </div>
    </div>
  );
}

/** Step 5 (Dedicated Connections & Mobile Pairing Step). */
function ConnectionsStepPanel({ ui, existingIntegrations, finishing, onBack, onFinish, onRefreshIntegrations }) {
  const [kind, setKind] = useState(null); // null | "telegram_bot" | "bale_bot" | "telegram_account"
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [bot, setBot] = useState(null);
  const [accountDone, setAccountDone] = useState(false);

  const CHANNELS = [
    {
      id: "telegram_bot",
      title: t("ربات تلگرام"),
      blurb: t("ساخت ربات اختصاصی از BotFather و اتصال سریع با اسکن QR"),
      link: "https://t.me/BotFather",
      linkText: "t.me/BotFather",
    },
    {
      id: "bale_bot",
      title: t("ربات بله"),
      blurb: t("کارکرد مستقیم در شبکهٔ ایران بدون نیاز به پراکسی"),
      link: "https://ble.ir/botfather",
      linkText: "ble.ir/botfather",
    },
    {
      id: "telegram_account",
      title: t("اکانت تلگرام شخصی"),
      blurb: t("گفتگو در Saved Messages و مدیریت گروه‌ها با تأیید شما"),
    },
  ];

  const activeChannel = CHANNELS.find((c) => c.id === kind) || null;
  const tokenInvalid = token.trim() && !BOT_TOKEN_RE.test(token.trim());

  const connectBot = async () => {
    setBusy(true);
    try {
      const r = await api("/api/integrations", {
        method: "POST",
        body: { kind, token: token.trim(), name: kind === "bale_bot" ? "Bale" : "Telegram" },
      });
      setBot(r.integration);
      onRefreshIntegrations?.();
    } catch (e) {
      toast.error(
        t("{message} — توکن را چک کنید یا در صورت فیلتر بودن، پراکسی شبکه را تنظیم کنید.", {
          message: e.message,
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!bot || bot.paired?.length) return undefined;
    const timer = setInterval(() => {
      api("/api/integrations")
        .then((r) => {
          const now = (r.integrations || []).find((i) => i.id === bot.id);
          if (now?.paired?.length) {
            setBot(now);
            onRefreshIntegrations?.();
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [bot, onRefreshIntegrations]);

  const pairLink =
    bot?.username && bot?.pairingCode
      ? kind === "bale_bot"
        ? `https://ble.ir/${bot.username}?start=${bot.pairingCode}`
        : `https://t.me/${bot.username}?start=${bot.pairingCode}`
      : null;

  const connectedList = (existingIntegrations || []).filter((i) => /telegram|bale/.test(i.kind || ""));

  return (
    <div className="w-full max-w-[540px]">
      <SubHeader
        title={t("اتصال‌ها و پیام‌رسان")}
        subtitle={t("برای گفتگو و تأیید درخواست‌ها از موبایل، یک پیام‌رسان وصل کنید (اختیاری).")}
        onBack={onBack}
        ui={ui}
      />

      {connectedList.length > 0 ? (
        <div className="mb-3 space-y-2">
          {connectedList.map((item) => (
            <div
              key={item.id}
              className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px] ${ui.cardActive}`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#387FF5] text-white">
                  <Check className="size-3" />
                </span>
                <span className="truncate font-medium">
                  {item.name || item.kind}
                  {item.username ? ` (@${item.username})` : ""}
                </span>
              </span>
              <span className="shrink-0 text-xs text-[#387FF5]">{t("متصل")}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="space-y-2.5">
        {CHANNELS.map((ch) => {
          const active = kind === ch.id;
          return (
            <button
              key={ch.id}
              type="button"
              onClick={() => {
                setKind(active ? null : ch.id);
                setBot(null);
                setToken("");
              }}
              aria-pressed={active}
              className={`press flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-start transition-all ${
                active ? ui.cardActive : ui.cardPlain
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className={`block text-[14px] font-medium ${ui.heading}`}>{ch.title}</span>
                <span className={`mt-0.5 block text-[12.5px] ${ui.muted}`}>{ch.blurb}</span>
              </span>
              {active ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
            </button>
          );
        })}
      </div>

      {activeChannel ? (
        <div className={`mt-3.5 rounded-2xl border p-4 ${ui.card}`}>
          {kind === "telegram_account" ? (
            accountDone ? (
              <p className="flex items-center gap-2 text-sm font-medium text-emerald-500">
                <Check className="size-4" />
                {t("اکانت تلگرام وصل شد.")}
              </p>
            ) : (
              <AccountLogin
                onDone={() => {
                  setAccountDone(true);
                  onRefreshIntegrations?.();
                }}
              />
            )
          ) : bot ? (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2 font-medium text-emerald-500">
                <Check className="size-4" />
                {t("ربات وصل شد{v}.", { v: bot.username ? ` (@${bot.username})` : "" })}
              </p>
              {bot.paired?.length ? (
                <p className="flex items-center gap-2 text-xs text-emerald-500">
                  <Check className="size-4" />
                  {t("گوشی شما با موفقیت جفت شد.")}
                </p>
              ) : (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  {pairLink ? <QrCodeSvg value={pairLink} size={132} /> : null}
                  <div className="min-w-0 flex-1 space-y-2 text-xs">
                    <p className={ui.heading}>
                      {t("کد QR را با گوشی اسکن کنید یا لینک زیر را باز کرده و Start بزنید:")}
                    </p>
                    {pairLink ? (
                      <a
                        href={pairLink}
                        target="_blank"
                        rel="noreferrer"
                        dir="ltr"
                        className="block break-all font-mono text-[#3478F6] hover:underline"
                      >
                        {pairLink}
                      </a>
                    ) : null}
                    <p className={`flex items-center gap-1.5 ${ui.muted}`}>
                      <Loader2 className="size-3.5 animate-spin text-[#387FF5]" />
                      {t("منتظر زدن Start…")}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <p className={ui.muted}>
                {t("۱. وارد")} {" "}
                <a
                  href={activeChannel.link}
                  target="_blank"
                  rel="noreferrer"
                  dir="ltr"
                  className="font-medium text-[#3478F6] hover:underline"
                >
                  {activeChannel.linkText}
                </a>{" "}
                {t("شوید، دستور")} <code dir="ltr">/newbot</code> {t("بفرستید و توکن ربات را این‌جا بگذارید:")}
              </p>
              <div className="flex gap-2">
                <input
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="123456:ABC…"
                  className={ui.input}
                />
                <button
                  type="button"
                  onClick={connectBot}
                  disabled={busy || !token.trim() || Boolean(tokenInvalid)}
                  className={`${PILL_PRIMARY} h-10 shrink-0 px-5 text-[13px]`}
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
                  <span>{t("اتصال")}</span>
                </button>
              </div>
              {tokenInvalid ? (
                <p className="text-amber-500">
                  {t("فرمت توکن معتبر نیست (باید شبیه 123456:ABC… باشد).")}
                </p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <div className="mt-7 flex flex-col items-center gap-2.5">
        <button
          type="button"
          disabled={finishing}
          onClick={onFinish}
          className={`${PILL_PRIMARY} min-w-[250px]`}
        >
          {finishing ? <Loader2 className="size-4 animate-spin" /> : null}
          <span>{t("شروع کار")}</span>
        </button>
      </div>
    </div>
  );
}

export function SetupAwakening({ onClose, theme: propTheme, onTheme }) {
  const reduced = useReducedMotion();
  const currentLook = useLook();

  // 5 Dedicated Antigravity Steps:
  // 0: Welcome & Engine, 1: Work Role, 2: Workspace Appearance & Name, 3: Migration, 4: Connections
  const [step, setStep] = useState(0);
  const [subView, setSubView] = useState(null); // null | "picker" | "connect" | "proxy" | "agent"

  // Live Dark / Light Theme (drives both the app and the onboarding stage itself!)
  const [darkChoice, setDarkChoice] = useState(() =>
    propTheme
      ? propTheme === "dark"
      : typeof document !== "undefined"
        ? document.documentElement.classList.contains("dark")
        : true,
  );
  useEffect(() => {
    if (propTheme) setDarkChoice(propTheme === "dark");
  }, [propTheme]);
  const ui = useMemo(() => themeTokens(darkChoice), [darkChoice]);

  // Engine picker state
  const [groupKey, setGroupKey] = useState("sub");
  const [selectedEngineId, setSelectedEngineId] = useState("claude-sub");
  const [showMoreEngines, setShowMoreEngines] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [connectedLabel, setConnectedLabel] = useState("");
  const [egressBlocked, setEgressBlocked] = useState(false);

  // Step 1: Work role tailoring
  const [role, setRole] = useState(() => {
    try {
      return localStorage.getItem("griffin.work-role") || "engineering";
    } catch {
      return "engineering";
    }
  });

  // Step 2: Live Workspace Appearance, Brand Palette, Persona & Install Mode
  const [paletteId, setPaletteId] = useState("griffin");
  const [logoPreset, setLogoPreset] = useState("hub");
  const [paletteBusy, setPaletteBusy] = useState(false);

  const [name, setName] = useState(BRAND.name || t("گریفین"));
  const [latin, setLatin] = useState(BRAND.nameEn || "Griffin");
  const [fromEnv, setFromEnv] = useState(false);
  const [nameState, setNameState] = useState("idle"); // "idle" | "saving" | "saved"
  const typedRef = useRef(false);

  const [installMode, setInstallMode] = useState("personal");
  const [modeBusy, setModeBusy] = useState(false);

  // Step 4: Existing integrations
  const [integrations, setIntegrations] = useState([]);
  const [finishing, setFinishing] = useState(false);

  const refreshIntegrations = useCallback(() => {
    api("/api/integrations")
      .then((r) => setIntegrations(r?.integrations || []))
      .catch(() => {});
  }, []);

  // Fast hydration (< 50ms): NEVER blocked behind the slow /api/setup/egress probe!
  useEffect(() => {
    let alive = true;
    api("/api/setup")
      .then((s) => {
        if (!alive || !s) return;
        setInstallMode(s.mode || "personal");
        if (!typedRef.current) {
          if (s.persona?.name) setName(s.persona.name);
          if (s.persona?.latin) setLatin(s.persona.latin);
        }
        setFromEnv(Boolean(s.personaFromEnv));
        setEngineReady(!s.needsEngine);
      })
      .catch(() => {});

    api("/api/setup/brand")
      .then((b) => {
        if (!alive || !b) return;
        if (b.palette?.preset && findPalette(b.palette.preset)) setPaletteId(b.palette.preset);
        if (b.logo?.preset && findLogo(b.logo.preset)) setLogoPreset(b.logo.preset);
      })
      .catch(() => {});

    refreshIntegrations();

    // Separate non-blocking background egress check
    Promise.all([api("/api/setup/proxy").catch(() => null), api("/api/setup/egress").catch(() => null)]).then(
      ([proxyInfo, probe]) => {
        if (!alive) return;
        const hasProxy = Boolean(proxyInfo?.url || proxyInfo?.fromEnv);
        const direct = probe?.direct || [];
        const viaOk = probe?.viaProxy?.some((r) => r.result === "ok");
        const allDirect = direct.length > 0 && direct.every((r) => r.result === "ok");
        if (direct.length > 0 && !allDirect && !viaOk && !hasProxy) {
          setEgressBlocked(true);
        }
      },
    );

    return () => {
      alive = false;
    };
  }, [refreshIntegrations]);

  // Live theme toggle
  const pickTheme = (dark) => {
    setDarkChoice(dark);
    if (onTheme) onTheme(dark ? "dark" : "light");
    else if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("dark", dark);
      try {
        localStorage.setItem("theme", dark ? "dark" : "light");
      } catch {
        // ignore
      }
    }
  };

  // Live skin / look toggle («نُوا» / «گریفین»)
  const pickSkin = (lookId) => {
    setUiPrefs({ look: lookId });
  };

  // Live brand palette save
  const pickPalette = async (nextPaletteId) => {
    const pal = findPalette(nextPaletteId);
    if (!pal || paletteBusy) return;
    setPaletteId(pal.id);
    setPaletteBusy(true);
    try {
      const svg = renderLogo(logoPreset || "hub", pal, name || BRAND.name || t("گریفین"));
      const saved = await api("/api/setup/brand", {
        method: "PUT",
        body: {
          logo: { preset: logoPreset || "hub", svg },
          palette: { preset: pal.id, light: pal.light, dark: pal.dark },
        },
      });
      applyAgentColor(saved);
      reloadBrandAssets();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setPaletteBusy(false);
    }
  };

  // Live persona save (works on blur, random shuffle, and step advance)
  const savePersonaLive = useCallback(
    async (nextName = name, nextLatin = latin, { quiet = false } = {}) => {
      const cleanName = String(nextName || "").trim();
      const cleanLatin = String(nextLatin || "").trim();
      if (!cleanName) return false;
      setNameState("saving");
      try {
        await api("/api/setup/persona", {
          method: "POST",
          body: { name: cleanName, latin: cleanLatin },
        });
        BRAND.name = AGENT_META.griffin.label = AGENT_META.griffin.short = cleanName;
        if (cleanLatin) BRAND.nameEn = cleanLatin;
        setNameState("saved");
        return true;
      } catch (e) {
        setNameState("idle");
        if (!quiet) toast.error(e.message);
        return false;
      }
    },
    [name, latin],
  );

  const shufflePersona = async () => {
    try {
      const r = await api(`/api/setup/random-name?not=${encodeURIComponent(name)}`);
      if (r?.name) {
        typedRef.current = true;
        setName(r.name);
        setLatin(r.latin || "");
        await savePersonaLive(r.name, r.latin || "");
      }
    } catch (e) {
      toast.error(e.message);
    }
  };

  // Live install mode save («شخصی» / «تیمی»)
  const pickInstallMode = async (nextMode) => {
    if (modeBusy || nextMode === installMode) return;
    const prev = installMode;
    setInstallMode(nextMode);
    setModeBusy(true);
    try {
      await api("/api/config", {
        method: "PATCH",
        body: { INSTALL_MODE: nextMode === "personal" ? "" : nextMode },
      });
      toast.success(nextMode === "central" ? t("حالت نصب تیمی فعال شد") : t("حالت نصب شخصی فعال شد"));
    } catch (e) {
      setInstallMode(prev);
      toast.error(e.message);
    } finally {
      setModeBusy(false);
    }
  };

  const selectRole = (nextRole) => {
    setRole(nextRole);
    try {
      localStorage.setItem("griffin.work-role", nextRole);
    } catch {
      // ignore
    }
  };

  const openEnginePicker = (group) => {
    const g = ENGINE_GROUPS[group] ? group : "sub";
    setGroupKey(g);
    setShowMoreEngines(false);
    setSelectedEngineId(ENGINE_GROUPS[g].featured[0]);
    setSubView("picker");
  };

  const switchGroup = (g) => {
    setGroupKey(g);
    setShowMoreEngines(false);
    setSelectedEngineId(ENGINE_GROUPS[g].featured[0]);
  };

  const activeGroup = ENGINE_GROUPS[groupKey] || ENGINE_GROUPS.sub;
  const featuredEngines = useMemo(
    () => activeGroup.featured.map((id) => ENGINES.find((e) => e.id === id)).filter(Boolean),
    [activeGroup],
  );
  const extraEngines = useMemo(
    () => activeGroup.more.map((id) => ENGINES.find((e) => e.id === id)).filter(Boolean),
    [activeGroup],
  );
  const visibleEngines = showMoreEngines ? [...featuredEngines, ...extraEngines] : featuredEngines;
  const activeEngine = useMemo(
    () => ENGINES.find((e) => e.id === selectedEngineId) || featuredEngines[0],
    [selectedEngineId, featuredEngines],
  );

  const activeRole = WORK_ROLES.find((r) => r.id === role) || WORK_ROLES[0];

  const advanceFromWorkspace = async () => {
    if (name.trim()) await savePersonaLive(name, latin, { quiet: true });
    setStep(3);
  };

  const completeOnboarding = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      try {
        localStorage.setItem("griffin.work-role", role);
      } catch {
        // ignore
      }
      if (name.trim()) {
        await savePersonaLive(name, latin, { quiet: true });
      }
      const state = await api("/api/setup").catch(() => null);
      const stillNeedsEngine = state ? Boolean(state.needsEngine) : !engineReady;
      if (stillNeedsEngine) {
        const ok = await askConfirm(
          t("هنوز موتور هوش مصنوعی وصل نشده و بدون آن دستیار نمی‌تواند پاسخ بدهد. فعلاً وارد برنامه شوید؟"),
          { yes: t("ورود به برنامه") },
        );
        if (!ok) {
          setFinishing(false);
          setStep(0);
          setSubView(null);
          return;
        }
        onClose();
        return;
      }
      const marked = await runAction(() => api("/api/setup/done", { method: "POST" }), [], {
        failText: t("پایان راه‌اندازی ثبت نشد"),
      });
      if (!marked.ok) {
        setFinishing(false);
        return;
      }
      onClose();
    } finally {
      setFinishing(false);
    }
  }, [finishing, role, name, latin, savePersonaLive, engineReady, onClose]);

  const [leave, leaving] = useAction(async () => {
    const state = await api("/api/setup").catch(() => null);
    if (state?.needsEngine) {
      if (
        !(await askConfirm(
          t("فعلاً رد شوید؟ تا یک مدل وصل نکنید، دستیارتان نمی‌تواند جواب بدهد."),
          { yes: t("فعلاً رد شو"), no: t("وصل کردن مدل") },
        ))
      ) {
        return;
      }
      onClose();
      return;
    }
    await runAction(() => api("/api/setup/done", { method: "POST" }), [], {
      failText: t("پایان راه‌اندازی ثبت نشد"),
    });
    onClose();
  });

  // Antigravity keyboard shortcuts: Enter advances primary step, Escape backs out of sub-views
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented) return;
      const tag = document.activeElement?.tagName;
      const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape" && subView) {
        e.preventDefault();
        setSubView(subView === "connect" ? "picker" : null);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !inField) {
        if (subView === "picker" && activeEngine) {
          e.preventDefault();
          setSubView("connect");
        } else if (!subView && step === 0 && engineReady) {
          e.preventDefault();
          setStep(1);
        } else if (!subView && step === 1) {
          e.preventDefault();
          setStep(2);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [subView, step, activeEngine, engineReady]);

  const viewKey = subView ? `sub-${subView}` : `step-${step}`;
  const motionProps = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : {
        initial: { opacity: 0, y: 10 },
        animate: { opacity: 1, y: 0 },
        exit: { opacity: 0, y: -8 },
        transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] },
      };

  return (
    <div
      className={`relative flex h-dvh min-w-0 flex-1 flex-col overflow-y-auto transition-colors duration-300 selection:bg-[#3478F6]/30 ${ui.canvas}`}
      // The primary buttons follow the signature colour picked on the workspace step (PILL_PRIMARY).
      style={{ colorScheme: darkChoice ? "dark" : "light", "--wiz-accent": findPalette(paletteId)?.[darkChoice ? "dark" : "light"]?.brand }}
    >
      {/* Signature Antigravity Desktop bottom horizon radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden transition-opacity duration-300"
        style={{ background: ui.glow }}
      />

      {/* Minimal top-corner close button */}
      <button
        type="button"
        onClick={leave}
        disabled={leaving}
        aria-label={t("بستن")}
        title={t("بستن")}
        className={`press fixed end-5 top-5 z-20 inline-flex size-9 items-center justify-center rounded-full transition disabled:opacity-40 ${ui.cornerBtn}`}
      >
        <X className="size-4.5" />
      </button>

      {/* Top-start back button on Step 1 */}
      {!subView && step === 1 ? (
        <button
          type="button"
          onClick={() => setStep(0)}
          aria-label={t("برگشت")}
          title={t("برگشت")}
          className={`press fixed start-5 top-5 z-20 inline-flex size-9 items-center justify-center rounded-full transition ${ui.cornerBtn}`}
        >
          <ArrowRight className="size-4.5 rtl:rotate-0 ltr:rotate-180" />
        </button>
      ) : null}

      {/* Centered Single-Focus Stage (div[role=main] avoids [data-look="nova"] main background override) */}
      <div role="main" className="relative z-10 my-auto flex w-full flex-col items-center px-5 py-7 sm:px-8">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={viewKey}
            {...motionProps}
            className="flex w-full flex-col items-center"
          >
            {/* ================= SUB-VIEW: ENGINE PICKER ================= */}
            {subView === "picker" ? (
              <div className="w-full max-w-[540px]">
                <SubHeader title={t("انتخاب موتور")} onBack={() => setSubView(null)} ui={ui} />

                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                  <span className={`text-[13.5px] font-medium ${ui.heading}`}>
                    {activeGroup.heading()}
                  </span>
                  <div className={`inline-flex rounded-full border p-0.5 ${ui.tabWrap}`}>
                    {Object.entries(ENGINE_GROUPS).map(([id, g]) => {
                      const active = groupKey === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => switchGroup(id)}
                          className={`press rounded-full px-3 py-1 text-[12px] font-medium transition ${
                            active ? ui.tabActive : ui.tabIdle
                          }`}
                        >
                          {g.label()}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  {visibleEngines.map((e) => {
                    const selected = activeEngine?.id === e.id;
                    return (
                      <button
                        key={e.id}
                        type="button"
                        onClick={() => setSelectedEngineId(e.id)}
                        onDoubleClick={() => {
                          setSelectedEngineId(e.id);
                          setSubView("connect");
                        }}
                        aria-pressed={selected}
                        className={`press flex w-full items-center gap-3.5 rounded-2xl border px-4 py-3 text-start transition-all ${
                          selected ? ui.cardActive : ui.cardPlain
                        }`}
                      >
                        <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${ui.iconBox}`}>
                          <EngineLogo id={engineLogoId(e) || e.logo || "openai"} bare className="size-5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-[14px] font-medium ${ui.heading}`}>
                            {e.label}
                          </span>
                          <span className={`mt-0.5 block truncate text-[12.5px] ${ui.muted}`}>
                            {e.blurb}
                          </span>
                        </span>
                        {selected ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>
                    );
                  })}
                </div>

                {!showMoreEngines && extraEngines.length > 0 ? (
                  <div className={`mt-3 border-t pt-2.5 ${ui.divider}`}>
                    <button
                      type="button"
                      onClick={() => setShowMoreEngines(true)}
                      className="press flex w-full items-center justify-between rounded-xl px-2 py-2 text-start transition hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                    >
                      <span>
                        <span className={`block text-[13.5px] font-medium ${ui.heading}`}>
                          {t("سایر گزینه‌ها")}
                        </span>
                        <span className={`mt-0.5 block text-[12px] ${ui.subtle}`}>
                          {t("نمایش سرویس‌های بیشتر در این دسته")}
                        </span>
                      </span>
                      <ArrowLeft className={`size-4 shrink-0 rtl:rotate-0 ltr:rotate-180 ${ui.muted}`} />
                    </button>
                  </div>
                ) : null}

                <div className="mt-6 flex items-center justify-end">
                  <button
                    type="button"
                    disabled={!activeEngine}
                    onClick={() => setSubView("connect")}
                    className={`${PILL_PRIMARY} min-w-[140px] px-7`}
                  >
                    <span>{t("ادامه")}</span>
                    <CornerDownLeft className="size-3.5 opacity-75" />
                  </button>
                </div>
              </div>
            ) : null}

            {/* ================= SUB-VIEW: CONNECT SELECTED ENGINE ================= */}
            {subView === "connect" ? (
              <EngineConnectPanel
                engine={activeEngine}
                ui={ui}
                onBack={() => setSubView("picker")}
                onOpenProxy={() => setSubView("proxy")}
                onConnected={(eng) => {
                  setEngineReady(true);
                  setConnectedLabel(eng?.label || t("موتور متصل"));
                  setSubView(null);
                  setStep(1);
                }}
              />
            ) : null}

            {/* ================= SUB-VIEW: NETWORK PROXY / VPN ================= */}
            {subView === "proxy" ? (
              <div className="w-full max-w-[540px]">
                <SubHeader title={t("پراکسی و شبکه")} onBack={() => setSubView(null)} ui={ui} />
                <div className={`rounded-2xl border p-5 ${ui.card}`}>
                  <ProxyStep
                    heading={false}
                    onSaved={() => {
                      setEgressBlocked(false);
                      setSubView(null);
                    }}
                  />
                </div>
              </div>
            ) : null}

            {/* ================= SUB-VIEW: TERMINAL AGENT SETUP ================= */}
            {subView === "agent" ? (
              <div className="w-full max-w-[560px]">
                <SubHeader title={t("راه‌اندازی با ایجنت ترمینال")} onBack={() => setSubView(null)} ui={ui} />
                <div className={`max-h-[72dvh] overflow-y-auto rounded-2xl border p-5 ${ui.card}`}>
                  <AgentStep onNext={() => setSubView(null)} />
                </div>
              </div>
            ) : null}

            {/* ================= STEP 0: WELCOME TO GRIFFIN ================= */}
            {!subView && step === 0 ? (
              <div className="flex w-full max-w-[430px] flex-col items-center">
                <LanguagePick ui={ui} />
                <GriffinMark className={`mb-7 size-12 ${ui.heading}`} />

                <h1 className={`mb-8 text-center text-[26px] font-medium tracking-tight sm:text-[28px] ${ui.heading}`}>
                  {t("به گریفین خوش آمدید")}
                </h1>

                <div className={`w-full rounded-2xl border p-4 backdrop-blur-md ${ui.card}`}>
                  {engineReady ? (
                    <>
                      <div className={`mb-3.5 flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[13.5px] ${ui.cardActive}`}>
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#387FF5] text-white">
                          <Check className="size-3" />
                        </span>
                        <span className="truncate font-medium">
                          {connectedLabel || t("موتور هوش مصنوعی متصل است")}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className={`${PILL_PRIMARY} w-full`}
                      >
                        <span>{t("ادامه")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEnginePicker("sub")}
                        className={`press mt-2 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13px] transition ${ui.ghostBtn}`}
                      >
                        <span>{t("افزودن یا تغییر موتور هوش مصنوعی")}</span>
                        <ChevronsUpDown className="size-3.5 shrink-0 opacity-65" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => openEnginePicker("sub")}
                        className={`${PILL_PRIMARY} w-full`}
                      >
                        <span>{t("ورود با اشتراک هوش مصنوعی")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEnginePicker("key")}
                        className={`press mt-2.5 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13.5px] transition ${ui.ghostBtn}`}
                      >
                        <span>{t("استفاده از کلید API یا مدل محلی")}</span>
                        <ChevronsUpDown className="size-3.5 shrink-0 opacity-65" />
                      </button>
                    </>
                  )}
                </div>

                <div className={`mt-5 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5 text-[12.5px] ${ui.subtle}`}>
                  <button
                    type="button"
                    onClick={() => setSubView("proxy")}
                    className={`press inline-flex items-center gap-1.5 transition hover:${ui.heading}`}
                  >
                    {egressBlocked ? <span className="size-1.5 rounded-full bg-amber-400" /> : null}
                    <span>{t("پراکسی شبکه")}</span>
                  </button>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <button
                    type="button"
                    onClick={() => setSubView("agent")}
                    className="press transition hover:opacity-100"
                  >
                    {t("راه‌اندازی با ایجنت ترمینال")}
                  </button>
                  {!engineReady ? (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className="press transition hover:opacity-100"
                      >
                        {t("رد کردن")}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* ================= STEP 1: 3x2 WORK ROLE TAILORING ================= */}
            {!subView && step === 1 ? (
              <div className="flex w-full max-w-[650px] flex-col items-center">
                <GriffinMark className={`mb-6 size-12 ${ui.heading}`} />

                <h1 className={`text-center text-[26px] font-medium tracking-tight sm:text-[28px] ${ui.heading}`}>
                  {t("سلام!")}
                </h1>
                <p className={`mt-2.5 mb-8 max-w-lg text-center text-[14.5px] ${ui.muted}`}>
                  {t("تجربهٔ گریفین را برایتان شخصی کنیم. کدام گزینه به کار شما نزدیک‌تر است؟")}
                </p>

                <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
                  {WORK_ROLES.map((item) => {
                    const selected = role === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectRole(item.id)}
                        aria-pressed={selected}
                        className={`press flex h-[54px] items-center justify-between rounded-xl border px-4 text-start text-[14px] font-medium transition-all ${
                          selected ? ui.cardActive : ui.cardPlain
                        }`}
                      >
                        <span className="truncate">{item.label()}</span>
                        {selected ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>
                    );
                  })}
                </div>

                <p className={`mt-7 min-h-[22px] max-w-lg text-center text-[13.5px] ${ui.subtle}`}>
                  {activeRole.caption()}
                </p>

                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className={`${PILL_PRIMARY} mt-8 min-w-[250px]`}
                >
                  <span>{t("ادامه")}</span>
                </button>
              </div>
            ) : null}

            {/* ================= STEP 2: WORKSPACE APPEARANCE, SKIN, THEME & NAME ================= */}
            {!subView && step === 2 ? (
              <div className="w-full max-w-[540px]">
                <SubHeader
                  title={t("تنظیم فضای کار")}
                  subtitle={t("هر تغییر در لحظه روی برنامه ذخیره و اعمال می‌شود.")}
                  onBack={() => setStep(1)}
                  ui={ui}
                />

                <div className="space-y-3.5">
                  {/* 1. Live UI Skin / Look («نُوا» جدید / «گریفین») */}
                  <div className={`space-y-2 rounded-2xl border p-4 ${ui.card}`}>
                    <span className={`block text-[12.5px] font-medium ${ui.muted}`}>
                      {t("پوستهٔ محیط کار")}
                    </span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {SKIN_OPTIONS.map((sk) => {
                        const active = currentLook === sk.id;
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() => pickSkin(sk.id)}
                            aria-pressed={active}
                            className={`press flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
                              active ? ui.cardActive : ui.cardPlain
                            }`}
                          >
                            <span className="flex w-full items-center justify-between gap-1.5">
                              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold">
                                {sk.label()}
                                {sk.badge ? (
                                  <span className="rounded-full bg-[#3478F6]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#387FF5]">
                                    {sk.badge()}
                                  </span>
                                ) : null}
                              </span>
                              {active ? <Check className="size-3.5 shrink-0 text-[#387FF5]" /> : null}
                            </span>
                            <span className={`mt-1 text-[11.5px] ${ui.muted}`}>{sk.blurb()}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2. Live Dark / Light Theme + Signature Brand Palette */}
                  <div className={`space-y-3.5 rounded-2xl border p-4 ${ui.card}`}>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => pickTheme(true)}
                        aria-pressed={darkChoice}
                        className={`press flex items-center gap-3 rounded-xl border p-3 text-start transition-all ${
                          darkChoice ? ui.cardActive : ui.cardPlain
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 flex-col justify-between rounded-lg border border-white/15 bg-[#090B0E] p-1.5"
                        >
                          <span className="h-1 w-3.5 rounded-full bg-white/75" />
                          <span className="h-1.5 w-full rounded-sm bg-[#3478F6]" />
                        </span>
                        <span className="min-w-0 flex-1 text-[13.5px] font-medium">{t("تم تیره")}</span>
                        {darkChoice ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>

                      <button
                        type="button"
                        onClick={() => pickTheme(false)}
                        aria-pressed={!darkChoice}
                        className={`press flex items-center gap-3 rounded-xl border p-3 text-start transition-all ${
                          !darkChoice ? ui.cardActive : ui.cardPlain
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 flex-col justify-between rounded-lg border border-slate-300 bg-[#F8FAFC] p-1.5"
                        >
                          <span className="h-1 w-3.5 rounded-full bg-slate-700" />
                          <span className="h-1.5 w-full rounded-sm bg-[#2563EB]" />
                        </span>
                        <span className="min-w-0 flex-1 text-[13.5px] font-medium">{t("تم روشن")}</span>
                        {!darkChoice ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className={`text-[12.5px] ${ui.muted}`}>{t("رنگ امضا")}</span>
                      <div className="flex flex-wrap items-center gap-2">
                        {PALETTES.map((pal) => {
                          const active = paletteId === pal.id;
                          const color = darkChoice ? pal.dark.brand : pal.light.brand;
                          return (
                            <button
                              key={pal.id}
                              type="button"
                              disabled={paletteBusy}
                              onClick={() => pickPalette(pal.id)}
                              aria-label={pal.label}
                              title={pal.label}
                              aria-pressed={active}
                              className={`press relative flex size-6.5 items-center justify-center rounded-full transition-transform ${
                                active ? "scale-110 ring-2 ring-[#387FF5] ring-offset-2 ring-offset-transparent" : "opacity-85 hover:scale-105 hover:opacity-100"
                              }`}
                              style={{ backgroundColor: color }}
                            >
                              {active ? <Check className="size-3.5 text-white drop-shadow-xs" /> : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* 3. Live Assistant Name (Persian + Latin + Shuffle) & Install Mode */}
                  <div className={`space-y-3.5 rounded-2xl border p-4 ${ui.card}`}>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className={`text-[12.5px] ${ui.muted}`}>{t("نام دستیار")}</label>
                        {nameState === "saving" ? (
                          <span className={`inline-flex items-center gap-1 text-[11.5px] ${ui.muted}`}>
                            <Loader2 className="size-3 animate-spin" />
                            {t("در حال ذخیره…")}
                          </span>
                        ) : nameState === "saved" ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-emerald-500">
                            <Check className="size-3" />
                            {t("ذخیره شد")}
                          </span>
                        ) : null}
                      </div>

                      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto]">
                        <input
                          value={name}
                          onChange={(e) => {
                            typedRef.current = true;
                            setName(e.target.value);
                            setNameState("idle");
                          }}
                          onBlur={() => {
                            if (typedRef.current && name.trim()) savePersonaLive(name, latin);
                          }}
                          placeholder={t("مثلاً آوا")}
                          className={ui.input}
                        />
                        <input
                          dir="ltr"
                          value={latin}
                          onChange={(e) => {
                            typedRef.current = true;
                            setLatin(e.target.value);
                            setNameState("idle");
                          }}
                          onBlur={() => {
                            if (typedRef.current && name.trim()) savePersonaLive(name, latin);
                          }}
                          placeholder="Latin, e.g. Ava"
                          className={ui.input}
                        />
                        <button
                          type="button"
                          onClick={shufflePersona}
                          title={t("انتخاب یک نام تصادفی دیگر")}
                          className={`press inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 text-[12.5px] font-medium transition ${ui.cardPlain}`}
                        >
                          <Shuffle className="size-3.5" />
                          <span>{t("تصادفی")}</span>
                        </button>
                      </div>

                      {fromEnv ? (
                        <p className={`text-[11.5px] ${ui.subtle}`}>
                          {t("توجه: متغیر محیطی GRIFFIN_ASSISTANT_NAME روی سرور فعال است و تا وقتی ست باشد اولویت دارد.")}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <span className={`block text-[12.5px] ${ui.muted}`}>{t("حالت نصب")}</span>
                      <div className="grid grid-cols-2 gap-2">
                        {[
                          { id: "personal", label: t("شخصی (تک‌نفره)") },
                          { id: "central", label: t("تیمی (چندکاربره)") },
                        ].map((m) => {
                          const on = installMode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              disabled={modeBusy}
                              onClick={() => pickInstallMode(m.id)}
                              aria-pressed={on}
                              className={`press flex h-10 items-center justify-between rounded-xl border px-3 text-[13px] font-medium transition ${
                                on ? ui.cardActive : ui.cardPlain
                              }`}
                            >
                              <span className="truncate">{m.label}</span>
                              {on ? <Check className="size-3.5 shrink-0 text-[#387FF5]" /> : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={advanceFromWorkspace}
                    className={`${PILL_PRIMARY} min-w-[250px]`}
                  >
                    <span>{t("ادامه")}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* ================= STEP 3: DEDICATED MIGRATION STEP ================= */}
            {!subView && step === 3 ? (
              <MigrationStepPanel
                ui={ui}
                onBack={() => setStep(2)}
                onNext={() => setStep(4)}
              />
            ) : null}

            {/* ================= STEP 4: DEDICATED CONNECTIONS & MOBILE PAIRING STEP ================= */}
            {!subView && step === 4 ? (
              <ConnectionsStepPanel
                ui={ui}
                existingIntegrations={integrations}
                finishing={finishing}
                onBack={() => setStep(3)}
                onFinish={completeOnboarding}
                onRefreshIntegrations={refreshIntegrations}
              />
            ) : null}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* 5 Subtle Antigravity Step Dots at Bottom */}
      {!subView ? (
        <nav
          aria-label={t("قدم‌ها")}
          className="relative z-10 flex items-center justify-center gap-2.5 pb-6 pt-2"
        >
          {[0, 1, 2, 3, 4].map((idx) => {
            const active = step === idx;
            const past = idx < step;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx)}
                // No jumping past the engine step: without a model the assistant cannot answer.
                disabled={idx > step && !engineReady}
                aria-label={t("گام {n}", { n: idx + 1 })}
                aria-current={active ? "step" : undefined}
                className={`press size-2 rounded-full transition-all duration-300 disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? "scale-110 bg-[#387FF5]"
                    : past
                      ? "bg-[#387FF5]/45 hover:bg-[#387FF5]/75"
                      : ui.dotIdle
                }`}
              />
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
