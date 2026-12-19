import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronsUpDown,
  CornerDownLeft,
  Loader2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { runAction, useAction } from "../action.js";
import { AGENT_META, BRAND } from "../brand.js";
import { askConfirm } from "../dialog.jsx";
import { t } from "../i18n.js";
import { encodeQrMatrix } from "../lib/qr-svg.js";
import { EngineLogo, engineLogoId } from "./EngineLogo.jsx";
import { ClaudeSignin, PlanSignin } from "./Providers.jsx";
import {
  AgentStep,
  ENGINES,
  ImportStep,
  ProbeResult,
  ProxyStep,
  TelegramStep,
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
    <div className="relative inline-flex items-center justify-center rounded-2xl border border-white/15 bg-white p-2.5 shadow-md">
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

const PILL_PRIMARY =
  "press inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#3478F6] px-8 text-[14px] font-medium text-white shadow-sm transition hover:bg-[#2767E3] active:bg-[#1E58C8] disabled:pointer-events-none disabled:opacity-50";

const DARK_INPUT =
  "h-10 w-full min-w-0 rounded-xl border border-white/[0.1] bg-[#090B0E] px-3.5 text-[13.5px] text-[#F5F7FA] placeholder:text-[#636B78] outline-none transition focus:border-[#387FF5] focus:ring-2 focus:ring-[#387FF5]/20 disabled:opacity-60";

function SubHeader({ title, onBack }) {
  return (
    <div className="mb-5 grid w-full grid-cols-[36px_1fr_36px] items-center">
      <button
        type="button"
        onClick={onBack}
        aria-label={t("برگشت")}
        title={t("برگشت")}
        className="press inline-flex size-9 items-center justify-center rounded-full text-[#9AA1AC] transition hover:bg-white/[0.07] hover:text-white"
      >
        <ArrowRight className="size-4.5 rtl:rotate-0 ltr:rotate-180" />
      </button>
      <h1 className="truncate text-center text-[21px] font-medium tracking-tight text-[#F5F7FA]">
        {title}
      </h1>
      <span aria-hidden="true" />
    </div>
  );
}

/** Antigravity-native engine connection card (handles OAuth subscriptions, API keys, and local endpoints). */
function EngineConnectPanel({ engine, onBack, onConnected, onOpenProxy }) {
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
      <SubHeader title={engine.label} onBack={onBack} />

      <div className="rounded-2xl border border-white/[0.09] bg-[#101216]/92 p-5 shadow-[0_24px_64px_rgba(0,0,0,0.55)] backdrop-blur-md">
        {verified ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-[#387FF5]/45 bg-[#131F35]/80 px-4 py-3 text-[14px] font-medium text-white">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#387FF5] text-white">
                <Check className="size-3.5" />
              </span>
              <span>{t("وصل شد و جواب داد.")}</span>
            </div>

            {models.length > 1 ? (
              <label className="block space-y-1.5">
                <span className="text-[13px] text-[#9AA1AC]">{t("مدل پیش‌فرض")}</span>
                <select
                  dir="ltr"
                  value={model}
                  onChange={(e) => saveModel(e.target.value)}
                  className={DARK_INPUT}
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
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#090B0E]">
                <EngineLogo id={engineLogoId(engine) || engine.logo || "openai"} bare className="size-5" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[14px] font-medium text-[#F5F7FA]">{engine.label}</p>
                <p className="truncate text-[12.5px] text-[#8B929E]">{engine.blurb}</p>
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
                  <p className="text-[13px] text-[#9AA1AC]">
                    {engine.noKey && !engine.optionalKey
                      ? t("دریافت برنامه: ")
                      : t("دریافت کلید از: ")}
                    <a
                      href={engine.link}
                      target="_blank"
                      rel="noreferrer"
                      dir="ltr"
                      className="font-medium text-[#5899FF] hover:underline"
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
                    className={DARK_INPUT}
                  />
                ) : null}

                {engine.noKey && !engine.optionalKey ? null : (
                  <div className="space-y-1.5">
                    <label className="block text-[12.5px] text-[#9AA1AC]">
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
                        className={`${DARK_INPUT} h-auto py-2.5 font-mono text-xs`}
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
                        className={DARK_INPUT}
                      />
                    )}
                  </div>
                )}

                {engine.poolMode ? (
                  <div className="space-y-1.5">
                    <label className="block text-[12.5px] text-[#9AA1AC]">
                      {t("مسیرهای Fallback استخر (اختیاری — هر خط: URL | model | apiKey)")}
                    </label>
                    <textarea
                      rows={2}
                      dir="ltr"
                      autoComplete="off"
                      value={poolText}
                      onChange={(e) => setPoolText(e.target.value)}
                      placeholder="https://openrouter.ai/api/v1 | openrouter/free | sk-or-..."
                      className={`${DARK_INPUT} h-auto py-2 font-mono text-xs`}
                    />
                  </div>
                ) : null}

                {keyWarning ? <p className="text-xs text-amber-400">{keyWarning}</p> : null}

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

export function SetupAwakening({ onClose, theme: propTheme, onTheme }) {
  const reduced = useReducedMotion();

  const [step, setStep] = useState(0); // 0: Welcome/Auth, 1: Role Tailoring, 2: Workspace Preferences
  const [subView, setSubView] = useState(null); // null | "picker" | "connect" | "proxy" | "agent" | "import" | "telegram"

  // Engine picker state
  const [groupKey, setGroupKey] = useState("sub");
  const [selectedEngineId, setSelectedEngineId] = useState("claude-sub");
  const [showMoreEngines, setShowMoreEngines] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [connectedLabel, setConnectedLabel] = useState("");
  const [egressBlocked, setEgressBlocked] = useState(false);

  // Step 1: Work role tailoring (Antigravity 3x2 grid)
  const [role, setRole] = useState(() => {
    try {
      return localStorage.getItem("griffin.work-role") || "engineering";
    } catch {
      return "engineering";
    }
  });

  // Step 2: Workspace preferences
  const [darkChoice, setDarkChoice] = useState(() =>
    propTheme
      ? propTheme === "dark"
      : typeof document !== "undefined"
        ? document.documentElement.classList.contains("dark")
        : true,
  );
  const [name, setName] = useState(BRAND.name || t("گریفین"));
  const [latin, setLatin] = useState(BRAND.nameEn || "Griffin");
  const [fromEnv, setFromEnv] = useState(false);
  const typedRef = useRef(false);
  const [installMode, setInstallMode] = useState("personal");
  const [importedDone, setImportedDone] = useState(false);
  const [messengerDone, setMessengerDone] = useState(false);
  const [finishing, setFinishing] = useState(false);

  // Silent initial hydration & quiet egress check
  useEffect(() => {
    let alive = true;
    Promise.all([
      api("/api/setup").catch(() => null),
      api("/api/integrations").catch(() => null),
      api("/api/setup/proxy").catch(() => null),
      api("/api/setup/egress").catch(() => null),
    ]).then(([s, integ, proxyInfo, probe]) => {
      if (!alive) return;
      if (s) {
        setInstallMode(s.mode || "personal");
        setName((prev) => (typedRef.current ? prev : s.persona?.name || prev));
        setLatin((prev) => (typedRef.current ? prev : s.persona?.latin || prev));
        setFromEnv(Boolean(s.personaFromEnv));
        setEngineReady(!s.needsEngine);
      }
      if (integ?.integrations?.some((i) => /telegram|bale/.test(i.kind || "") && i.paired?.length)) {
        setMessengerDone(true);
      }
      const hasProxy = Boolean(proxyInfo?.url || proxyInfo?.fromEnv);
      const direct = probe?.direct || [];
      const viaOk = probe?.viaProxy?.some((r) => r.result === "ok");
      const allDirect = direct.length > 0 && direct.every((r) => r.result === "ok");
      if (direct.length > 0 && !allDirect && !viaOk && !hasProxy) {
        setEgressBlocked(true);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const pickTheme = (dark) => {
    setDarkChoice(dark);
    if (onTheme) onTheme(dark ? "dark" : "light");
    else if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("dark", dark);
      try {
        localStorage.setItem("griffin.theme", dark ? "dark" : "light");
      } catch {
        // ignore storage error
      }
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

  const completeOnboarding = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      try {
        localStorage.setItem("griffin.work-role", role);
      } catch {
        // ignore storage error
      }
      if (!fromEnv && name.trim()) {
        await api("/api/setup/persona", {
          method: "POST",
          body: { name: name.trim(), latin: latin.trim() },
        }).catch(() => {});
        BRAND.name = AGENT_META.griffin.label = AGENT_META.griffin.short = name.trim();
        if (latin.trim()) BRAND.nameEn = latin.trim();
      }
      await api("/api/config", {
        method: "PATCH",
        body: { INSTALL_MODE: installMode === "personal" ? "" : installMode },
      }).catch(() => {});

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
  }, [finishing, role, fromEnv, name, latin, installMode, engineReady, onClose]);

  const [leave, leaving] = useAction(async () => {
    const state = await api("/api/setup").catch(() => null);
    if (state?.needsEngine) {
      if (
        !(await askConfirm(
          t("هنوز هیچ موتوری وصل نیست و بدون آن دستیار جواب نمی‌دهد. راه‌اندازی را نیمه‌کاره ببندید؟ دفعهٔ بعد دوباره باز می‌شود."),
          { yes: t("فعلاً ببند") },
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
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (subView === "picker" && !inField && activeEngine) {
          e.preventDefault();
          setSubView("connect");
        } else if (!subView && step === 0 && engineReady && !inField) {
          e.preventDefault();
          setStep(1);
        } else if (!subView && step === 1 && !inField) {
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
      className="dark relative flex h-dvh min-w-0 flex-1 flex-col overflow-y-auto bg-black text-[#F5F7FA] selection:bg-[#3478F6]/30"
      style={{ colorScheme: "dark" }}
    >
      {/* Signature Antigravity Desktop bottom horizon radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
        style={{
          background:
            "radial-gradient(92% 52% at 50% 106%, rgba(35, 92, 168, 0.38) 0%, rgba(18, 50, 98, 0.19) 46%, rgba(0, 0, 0, 0) 80%)",
        }}
      />

      {/* Minimal top-corner close button (no top header bar) */}
      <button
        type="button"
        onClick={leave}
        disabled={leaving}
        aria-label={t("بستن")}
        title={t("بستن")}
        className="press fixed end-5 top-5 z-20 inline-flex size-9 items-center justify-center rounded-full text-white/35 transition hover:bg-white/[0.07] hover:text-white/85 disabled:opacity-40"
      >
        <X className="size-4.5" />
      </button>

      {/* Top-start back button on Step 1 when no sub-view header is shown */}
      {!subView && step === 1 ? (
        <button
          type="button"
          onClick={() => setStep(0)}
          aria-label={t("برگشت")}
          title={t("برگشت")}
          className="press fixed start-5 top-5 z-20 inline-flex size-9 items-center justify-center rounded-full text-white/40 transition hover:bg-white/[0.07] hover:text-white/90"
        >
          <ArrowRight className="size-4.5 rtl:rotate-0 ltr:rotate-180" />
        </button>
      ) : null}

      {/* Centered Single-Focus Stage */}
      <main className="relative z-10 my-auto flex w-full flex-col items-center px-5 py-8 sm:px-8">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={viewKey}
            {...motionProps}
            className="flex w-full flex-col items-center"
          >
            {/* ================= SUB-VIEW: ENGINE PICKER (Antigravity Select Plan style) ================= */}
            {subView === "picker" ? (
              <div className="w-full max-w-[540px]">
                <SubHeader title={t("انتخاب موتور")} onBack={() => setSubView(null)} />

                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13.5px] font-medium text-[#E6EDF3]">
                    {activeGroup.heading()}
                  </span>
                  <div className="inline-flex rounded-full border border-white/[0.08] bg-[#101216] p-0.5">
                    {Object.entries(ENGINE_GROUPS).map(([id, g]) => {
                      const active = groupKey === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => switchGroup(id)}
                          className={`press rounded-full px-3 py-1 text-[12px] font-medium transition ${
                            active
                              ? "bg-[#1B2A47] text-white shadow-2xs"
                              : "text-[#8B929E] hover:text-[#E5E7EB]"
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
                          selected
                            ? "border-[#387FF5] bg-[#131F35]/90 shadow-[0_0_0_0.5px_#387FF5]"
                            : "border-white/[0.08] bg-[#101216]/90 hover:border-white/[0.16] hover:bg-[#151820]"
                        }`}
                      >
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#0A0C0F]">
                          <EngineLogo id={engineLogoId(e) || e.logo || "openai"} bare className="size-5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-[#F5F7FA]">
                            {e.label}
                          </span>
                          <span className="mt-0.5 block truncate text-[12.5px] text-[#8B929E]">
                            {e.blurb}
                          </span>
                        </span>
                        {selected ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>
                    );
                  })}
                </div>

                {!showMoreEngines && extraEngines.length > 0 ? (
                  <div className="mt-3 border-t border-white/[0.08] pt-2.5">
                    <button
                      type="button"
                      onClick={() => setShowMoreEngines(true)}
                      className="press flex w-full items-center justify-between rounded-xl px-2 py-2 text-start transition hover:bg-white/[0.04]"
                    >
                      <span>
                        <span className="block text-[13.5px] font-medium text-[#E6EDF3]">
                          {t("سایر گزینه‌ها")}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-[#7D8590]">
                          {t("نمایش سرویس‌های بیشتر در این دسته")}
                        </span>
                      </span>
                      <ArrowLeft className="size-4 shrink-0 text-[#8B929E] rtl:rotate-0 ltr:rotate-180" />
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
                <SubHeader title={t("پراکسی و شبکه")} onBack={() => setSubView(null)} />
                <div className="rounded-2xl border border-white/[0.09] bg-[#101216]/92 p-5 shadow-2xl">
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
                <SubHeader title={t("راه‌اندازی با ایجنت ترمینال")} onBack={() => setSubView(null)} />
                <div className="max-h-[72dvh] overflow-y-auto rounded-2xl border border-white/[0.09] bg-[#101216]/92 p-5 shadow-2xl">
                  <AgentStep onNext={() => setSubView(null)} />
                </div>
              </div>
            ) : null}

            {/* ================= SUB-VIEW: IMPORT FROM CLAUDE CODE ================= */}
            {subView === "import" ? (
              <div className="w-full max-w-[560px]">
                <SubHeader title={t("انتقال از ابزار قبلی")} onBack={() => setSubView(null)} />
                <div className="rounded-2xl border border-white/[0.09] bg-[#101216]/92 p-5 shadow-2xl">
                  <ImportStep
                    onNext={() => {
                      setImportedDone(true);
                      setSubView(null);
                    }}
                  />
                </div>
              </div>
            ) : null}

            {/* ================= SUB-VIEW: TELEGRAM / BALE PAIRING ================= */}
            {subView === "telegram" ? (
              <div className="w-full max-w-[540px]">
                <SubHeader title={t("اتصال موبایل (تلگرام یا بله)")} onBack={() => setSubView(null)} />
                <div className="rounded-2xl border border-white/[0.09] bg-[#101216]/92 p-5 shadow-2xl">
                  <TelegramStep
                    optional
                    onPaired={() => setMessengerDone(true)}
                    onNext={() => setSubView(null)}
                  />
                </div>
              </div>
            ) : null}

            {/* ================= STEP 0: WELCOME TO GRIFFIN (1:1 Antigravity Sign-In) ================= */}
            {!subView && step === 0 ? (
              <div className="flex w-full max-w-[430px] flex-col items-center">
                <GriffinMark className="mb-7 size-12 text-white" />

                <h1 className="mb-8 text-center text-[26px] font-medium tracking-tight text-[#F5F7FA] sm:text-[28px]">
                  {t("به گریفین خوش آمدید")}
                </h1>

                <div className="w-full rounded-2xl border border-white/[0.09] bg-[#101216]/90 p-4 shadow-[0_24px_64px_rgba(0,0,0,0.55)] backdrop-blur-md">
                  {engineReady ? (
                    <>
                      <div className="mb-3.5 flex items-center gap-3 rounded-xl border border-[#387FF5]/45 bg-[#131F35]/80 px-3.5 py-2.5 text-[13.5px]">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#387FF5] text-white">
                          <Check className="size-3" />
                        </span>
                        <span className="truncate font-medium text-white">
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
                        className="press mt-2 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13px] text-[#9AA1AC] transition hover:bg-white/[0.04] hover:text-[#F3F4F6]"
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
                        className="press mt-2.5 flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13.5px] text-[#9AA1AC] transition hover:bg-white/[0.04] hover:text-[#F3F4F6]"
                      >
                        <span>{t("استفاده از کلید API یا مدل محلی")}</span>
                        <ChevronsUpDown className="size-3.5 shrink-0 opacity-65" />
                      </button>
                    </>
                  )}
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5 text-[12.5px] text-[#7D8590]">
                  <button
                    type="button"
                    onClick={() => setSubView("proxy")}
                    className="press inline-flex items-center gap-1.5 transition hover:text-[#C9D1D9]"
                  >
                    {egressBlocked ? <span className="size-1.5 rounded-full bg-amber-400" /> : null}
                    <span>{t("پراکسی شبکه")}</span>
                  </button>
                  <span aria-hidden="true" className="opacity-40">·</span>
                  <button
                    type="button"
                    onClick={() => setSubView("agent")}
                    className="press transition hover:text-[#C9D1D9]"
                  >
                    {t("راه‌اندازی با ایجنت ترمینال")}
                  </button>
                  {!engineReady ? (
                    <>
                      <span aria-hidden="true" className="opacity-40">·</span>
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className="press transition hover:text-[#C9D1D9]"
                      >
                        {t("رد کردن")}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* ================= STEP 1: TAILOR YOUR WORKSPACE (1:1 Antigravity 3x2 Role Grid) ================= */}
            {!subView && step === 1 ? (
              <div className="flex w-full max-w-[650px] flex-col items-center">
                <GriffinMark className="mb-6 size-12 text-white" />

                <h1 className="text-center text-[26px] font-medium tracking-tight text-[#F5F7FA] sm:text-[28px]">
                  {t("سلام!")}
                </h1>
                <p className="mt-2.5 mb-8 max-w-lg text-center text-[14.5px] text-[#8B929E]">
                  {t("تجربهٔ گریفین را برایتان شخصی کنیم. کدام گزینه به کار شما نزدیک‌تر است؟")}
                </p>

                <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
                  {WORK_ROLES.map((item) => {
                    const selected = role === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setRole(item.id)}
                        aria-pressed={selected}
                        className={`press flex h-[54px] items-center justify-between rounded-xl border px-4 text-start text-[14px] font-medium transition-all ${
                          selected
                            ? "border-[#387FF5] bg-[#131F35]/95 text-white shadow-[0_0_0_0.5px_#387FF5]"
                            : "border-white/[0.09] bg-[#101216]/90 text-[#E6EDF3] hover:border-white/[0.18] hover:bg-[#151820]"
                        }`}
                      >
                        <span className="truncate">{item.label()}</span>
                        {selected ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                      </button>
                    );
                  })}
                </div>

                <p className="mt-7 min-h-[22px] max-w-lg text-center text-[13.5px] text-[#7D8590]">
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

            {/* ================= STEP 2: WORKSPACE PREFERENCES & OPTIONAL MIGRATION ================= */}
            {!subView && step === 2 ? (
              <div className="w-full max-w-[500px]">
                <SubHeader title={t("تنظیم فضای کار")} onBack={() => setStep(1)} />

                <div className="space-y-4">
                  {/* Visual Dark / Light Theme Cards */}
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => pickTheme(true)}
                      aria-pressed={darkChoice}
                      className={`press flex items-center gap-3 rounded-2xl border p-3.5 text-start transition-all ${
                        darkChoice
                          ? "border-[#387FF5] bg-[#131F35]/90 shadow-[0_0_0_0.5px_#387FF5]"
                          : "border-white/[0.09] bg-[#101216]/90 hover:border-white/[0.16]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-9 shrink-0 flex-col justify-between rounded-lg border border-white/15 bg-[#090B0E] p-1.5"
                      >
                        <span className="h-1 w-4 rounded-full bg-white/70" />
                        <span className="h-1.5 w-full rounded-sm bg-[#3478F6]/80" />
                      </span>
                      <span className="min-w-0 flex-1 text-[14px] font-medium text-[#F5F7FA]">
                        {t("تم تیره")}
                      </span>
                      {darkChoice ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                    </button>

                    <button
                      type="button"
                      onClick={() => pickTheme(false)}
                      aria-pressed={!darkChoice}
                      className={`press flex items-center gap-3 rounded-2xl border p-3.5 text-start transition-all ${
                        !darkChoice
                          ? "border-[#387FF5] bg-[#131F35]/90 shadow-[0_0_0_0.5px_#387FF5]"
                          : "border-white/[0.09] bg-[#101216]/90 hover:border-white/[0.16]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-9 shrink-0 flex-col justify-between rounded-lg border border-black/15 bg-[#F4F6F9] p-1.5"
                      >
                        <span className="h-1 w-4 rounded-full bg-slate-700" />
                        <span className="h-1.5 w-full rounded-sm bg-[#3478F6]" />
                      </span>
                      <span className="min-w-0 flex-1 text-[14px] font-medium text-[#F5F7FA]">
                        {t("تم روشن")}
                      </span>
                      {!darkChoice ? <Check className="size-4 shrink-0 text-[#387FF5]" /> : null}
                    </button>
                  </div>

                  {/* Minimal Assistant Name + Personal/Team Mode Card */}
                  <div className="space-y-3.5 rounded-2xl border border-white/[0.09] bg-[#101216]/90 p-4">
                    <div className="space-y-1.5">
                      <label className="block text-[12.5px] text-[#8B929E]">{t("نام دستیار")}</label>
                      <input
                        value={name}
                        disabled={fromEnv}
                        onChange={(e) => {
                          typedRef.current = true;
                          setName(e.target.value);
                        }}
                        placeholder={t("گریفین")}
                        className={DARK_INPUT}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-[12.5px] text-[#8B929E]">{t("حالت نصب")}</span>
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
                              onClick={() => setInstallMode(m.id)}
                              aria-pressed={on}
                              className={`press flex h-10 items-center justify-between rounded-xl border px-3 text-[13px] font-medium transition ${
                                on
                                  ? "border-[#387FF5] bg-[#131F35]/90 text-white"
                                  : "border-white/[0.08] bg-[#090B0E]/80 text-[#9AA1AC] hover:border-white/[0.16] hover:text-white"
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

                  {/* Optional Single-Line Rows (Antigravity divider list style) */}
                  <div className="divide-y divide-white/[0.07] border-t border-white/[0.08] pt-2">
                    <button
                      type="button"
                      onClick={() => setSubView("import")}
                      className="press flex w-full items-center justify-between rounded-xl px-2 py-3 text-start transition hover:bg-white/[0.04]"
                    >
                      <span>
                        <span className="block text-[13.5px] font-medium text-[#E6EDF3]">
                          {t("انتقال تنظیمات و گفتگوها از Claude Code")}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-[#7D8590]">
                          {importedDone
                            ? t("انجام شد")
                            : t("اختیاری — آوردن تاریخچهٔ جلسات قبلی با حافظهٔ کامل")}
                        </span>
                      </span>
                      {importedDone ? (
                        <Check className="size-4 shrink-0 text-[#387FF5]" />
                      ) : (
                        <ArrowLeft className="size-4 shrink-0 text-[#8B929E] rtl:rotate-0 ltr:rotate-180" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSubView("telegram")}
                      className="press flex w-full items-center justify-between rounded-xl px-2 py-3 text-start transition hover:bg-white/[0.04]"
                    >
                      <span>
                        <span className="block text-[13.5px] font-medium text-[#E6EDF3]">
                          {t("اتصال ربات تلگرام یا بله")}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-[#7D8590]">
                          {messengerDone
                            ? t("متصل شد")
                            : t("اختیاری — دسترسی به دستیار از موبایل با اسکن QR")}
                        </span>
                      </span>
                      {messengerDone ? (
                        <Check className="size-4 shrink-0 text-[#387FF5]" />
                      ) : (
                        <ArrowLeft className="size-4 shrink-0 text-[#8B929E] rtl:rotate-0 ltr:rotate-180" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="mt-8 flex justify-center">
                  <button
                    type="button"
                    disabled={finishing}
                    onClick={completeOnboarding}
                    className={`${PILL_PRIMARY} min-w-[250px]`}
                  >
                    {finishing ? <Loader2 className="size-4 animate-spin" /> : null}
                    <span>{t("شروع کار")}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Subtle Antigravity step dots at bottom */}
      {!subView ? (
        <nav
          aria-label={t("قدم‌ها")}
          className="relative z-10 flex items-center justify-center gap-2.5 pb-7 pt-2"
        >
          {[0, 1, 2].map((idx) => {
            const active = step === idx;
            const past = idx < step;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx)}
                aria-label={t("گام {n}", { n: idx + 1 })}
                aria-current={active ? "step" : undefined}
                className={`press size-2 rounded-full transition-all duration-300 ${
                  active
                    ? "bg-[#387FF5] scale-110"
                    : past
                      ? "bg-[#387FF5]/45 hover:bg-[#387FF5]/70"
                      : "bg-white/20 hover:bg-white/40"
                }`}
              />
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
