import { useCallback, useEffect, useState } from "react";
import { Switch as UiSwitch } from "./Switch.jsx";
import { copyText as writeClipboard } from "../copy.js";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Building2,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  ExternalLink,
  Gauge,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Terminal,
  Trash2,
  User,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api, peekPolled, refreshPolled } from "../api.js";
import { ProbeResult } from "./Setup.jsx";
import { ClaudeResets, ZaiQuota } from "./PlanLimits.jsx";
import { EngineLogo, engineLogoId, engineIconSrc } from "./EngineLogo.jsx";
import { DEFAULT_ENGINE_EVENT } from "../engine-events.js";
import { AddEngineDrawer } from "./AddEngineDrawer.jsx";
import { askConfirm } from "../dialog.jsx";
import { useAuthMe } from "../auth-me.js";
import { DropdownMenu } from "radix-ui";
import { Help } from "./SettingsParts.jsx";
import { Button, Combobox, EnvList, Field, IconButton, KeyList, ListEditor, Section, SecretInput, Segmented, Select, SwitchRow, TextInput, Wide, buttonClass, contextOptions, timeZoneOptions } from "./form.jsx";
import { PROXY_SCHEMES, approxTokenSize, formatTokenSize, parseTokenSize, validTimeZone, validUrl } from "../form-values.js";

const DEFAULT_ENGINE_LABELS = new Set([
  "google antigravity",
  "google ai ultra",
  "google ai ultra (opencode)",
  "antigravity",
  "chatgpt (codex)",
  "chatgpt",
  "codex",
  "claude",
  "openai",
  "openai-compatible",
  "cursor",
  "qoder",
  "z.ai",
  "zai",
  "zcode",
  "openrouter",
  "ollama",
  t("حساب رسمی Claude").toLowerCase(),
  t("اشتراک Google Antigravity").toLowerCase(),
  t("اشتراک ChatGPT (Codex)").toLowerCase(),
  t("اشتراک Claude (Pro/Max)").toLowerCase(),
]);
const isDefaultEngineLabel = (raw) => {
  const s = String(raw || "").trim().toLowerCase().replace(/\s*·\s*\d+$/, "");
  return Boolean(s && DEFAULT_ENGINE_LABELS.has(s));
};
import { isRtl, locale, t, tWindow } from "../i18n.js";

export const KIND_LABEL = { claude: "Claude", openai: "OpenAI-compatible", cursor: "Cursor", qoder: "Qoder", opencode: "OpenCode" };
const KIND_NAME = { claude: "Claude", openai: "OpenAI", cursor: "Cursor", qoder: "Qoder", opencode: "OpenCode" };
export const PLAN_LABEL = {
  codex: "Codex",
  antigravity: "Antigravity",
  "antigravity-oauth": "Antigravity (OAuth)",
  "gemini-cli": "Gemini CLI",
  "google-ultra": "Google AI Ultra",
  copilot: "GitHub Copilot",
  kimi: "Kimi Coding",
  "kimi-ai": "Kimi Global",
  meta: "Meta Muse",
  xai: "xAI Grok",
  workbuddy: "WorkBuddy",
  "workbuddy-ai": "CodeBuddy Global",
  trae: "Trae",
  "trae-cn": "Trae CN",
  doubaowork: "Doubao Work",
  mimo: "Xiaomi MiMo",
  acp: "ACP",
};
const PROVIDER_LIMIT_MIN = 30;
const BASE_MODEL_HINT = { claude: "claude-opus-4-6", openai: "gpt-4o", cursor: "auto", qoder: "auto", opencode: "big-pickle" };
export { DEFAULT_ENGINE_EVENT };

export const resetLabel = (at) => new Date(at).toLocaleString(locale, { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit", ...(at - Date.now() > 20 * 60 * 60_000 ? { weekday: "long" } : {}) });

export function LoadFailed({ message, onRetry }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground" role="alert">
      <p>{t("بارگذاری نشد:")} <span dir="auto">{message}</span></p>
      <button type="button" onClick={onRetry} className="press rounded-lg border px-3 py-1.5 text-xs hover:bg-muted">{t("دوباره")}</button>
    </div>
  );
}

function formatPlanLabel(plan, kind) {
  if (!plan) return null;
  const key = String(plan).trim().toLowerCase();
  if (key === "free") return t("رایگان");
  if (kind === "claude") {
    if (key.includes("ultra") || key.includes("20x")) return "Claude Ultra";
    if (key.includes("max")) return "Claude Max";
    if (key.includes("pro")) return "Claude Pro";
    if (key.includes("team")) return "Claude Team";
    if (key.includes("enterprise")) return "Claude Enterprise";
  }
  return plan;
}

function formatAuthMethod(method) {
  if (!method) return null;
  const key = String(method).trim().toLowerCase();
  if (key === "claude.ai" || key === "claudeai" || key === "oauth" || key === "qoder-oauth") return t("ورود با اکانت");
  if (key === "oauth_token") return t("توکن اشتراک");
  if (key === "qoder") return t("توکن دسترسی شخصی");
  if (key === "apikey" || key === "api_key") return t("کلید API");
  return method;
}

function formatTehranTime(iso) {
  if (!iso) return "";
  const ms = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  try {
    const now = new Date();
    const target = new Date(ms);
    const dayFmt = new Intl.DateTimeFormat(locale, { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });
    const timeStr = new Intl.DateTimeFormat(locale, { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit", hour12: false }).format(target);
    if (dayFmt.format(now) === dayFmt.format(target)) return t("ساعت {time}", { time: timeStr });
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: "Asia/Tehran", weekday: "short" }).format(target);
    return `${weekday} ${timeStr}`;
  } catch {
    return "";
  }
}

function formatUsageLabel(row) {
  if (!row) return "";
  const id = String(row.id || "");
  if (id === "five_hour") return t("پنجرهٔ ۵ ساعته");
  if (id === "seven_day" || id === "weekly") return t("سهمیهٔ هفتگی");
  if (id === "seven_day_sonnet") return t("هفتگی Sonnet");
  if (id === "seven_day_opus") return t("هفتگی Opus");
  return tWindow(row.label || id);
}

export function accountLabel(p) {
  if (p.label) return p.label;
  if (p.name) return p.name;
  const base = PLAN_LABEL[p.plan] || KIND_NAME[p.kind] || p.kind;
  return p.id === p.kind ? base : `${base} · ${p.id.slice(p.kind.length + 1)}`;
}

function kindBadgeLabel(p) {
  if (p.plan) return PLAN_LABEL[p.plan] || p.plan;
  if (p.endpointLabel) return p.endpointLabel;
  return KIND_NAME[p.kind] || p.kind;
}

function computeStatus(p, { checking, probe }) {
  if (!p.enabled) return { tone: "muted", text: t("خاموش"), spin: false };
  if (p.licenseRequired) return { tone: "bad", text: t("مجوز آنتی‌گرویتی تأیید نشد"), spin: false };
  if (p.blocked) return { tone: "bad", text: t("دسترسی حساب مسدود است"), spin: false };
  if (!p.hasKey) return { tone: "warn", text: t("بدون ورود / کلید"), spin: false };
  if (checking) return { tone: "checking", text: t("در حال بررسی…"), spin: true };
  if (p.state === "limited") {
    const mins = p.limitedUntil ? Math.max(1, Math.ceil((p.limitedUntil - Date.now()) / 60_000)) : PROVIDER_LIMIT_MIN;
    return { tone: "warn", text: t("سقف موقت ({m} دقیقه)", { m: mins.toLocaleString(locale) }), spin: false };
  }
  if (p.state === "credit") return { tone: "bad", text: t("اعتبار تمام شده"), spin: false };
  if (p.state === "auth") return { tone: "bad", text: t("نیاز به ورود دوباره"), spin: false };
  if (probe && !probe.ok) return { tone: "bad", text: t("خطا در اتصال"), spin: false };
  if (!p.health?.ok) return { tone: "bad", text: t("پاسخ نداد"), spin: false };
  if (p.plan === "antigravity" && !p.checked) return { tone: "muted", text: t("وارد شده، در انتظار تست"), spin: false };
  return { tone: "ok", text: t("فعال و آماده"), spin: false };
}

const STATUS_STYLE = {
  ok: "bg-ok/12 text-ok border-ok/25",
  warn: "bg-warn/12 text-warn border-warn/25",
  bad: "bg-bad/12 text-bad border-bad/25",
  checking: "bg-primary/10 text-primary border-primary/20",
  muted: "bg-muted text-muted-foreground border-border/60",
};

function ProvidersSkeleton() {
  return (
    <div className="space-y-4" aria-label={t("در حال بارگذاری موتورها")}>
      <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card/60 p-4">
        <div className="space-y-2">
          <div className="h-4 w-36 animate-pulse rounded-md bg-muted" />
          <div className="h-3 w-56 animate-pulse rounded-md bg-muted/70" />
        </div>
        <div className="h-9 w-28 animate-pulse rounded-xl bg-muted" />
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-3 rounded-2xl border bg-card p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="size-9 animate-pulse rounded-xl bg-muted" />
              <div className="space-y-1.5">
                <div className="h-4 w-32 animate-pulse rounded bg-muted" />
                <div className="h-3 w-20 animate-pulse rounded bg-muted/70" />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-6 w-24 animate-pulse rounded-full bg-muted" />
              <div className="h-5 w-9 animate-pulse rounded-full bg-muted" />
            </div>
          </div>
          <div className="h-14 animate-pulse rounded-xl bg-muted/40" />
          <div className="flex gap-2 border-t pt-3">
            <div className="h-7 w-20 animate-pulse rounded-lg bg-muted/70" />
            <div className="h-7 w-24 animate-pulse rounded-lg bg-muted/70" />
            <div className="h-7 w-16 animate-pulse rounded-lg bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProvidersSection() {
  // The list is asked for at the app's start: the page draws the last answer at once and refreshes behind it.
  const [data, setData] = useState(() => peekPolled("/api/providers"));
  const [failed, setFailed] = useState(null);
  const [editing, setEditing] = useState(() => {
    const match = /^#\/settings\/providers\/edit\/([^/]+)$/.exec(window.location.hash);
    try { return match ? decodeURIComponent(match[1]) : null; } catch { return null; }
  });
  useEffect(() => {
    if (!editing || !data?.providers?.some((p) => p.id === editing)) return;
    document.getElementById(`provider-settings-${editing}`)?.scrollIntoView?.({ block: "nearest" });
  }, [editing, data]);
  const [showOff, setShowOff] = useState(false);
  // "#/settings/providers/add" (the home's «Connect a model» once setup is done) opens the drawer at once.
  const [addingOpen, setAddingOpen] = useState(() => {
    if (!/^#\/settings\/providers\/add$/.test(window.location.hash)) return false;
    window.history.replaceState(null, "", "#/settings/providers");
    return true;
  });

  const [reloading, setReloading] = useState(false);
  const load = useCallback((silent = false) => {
    if (!silent) setFailed(null);
    else refreshPolled("/api/models?provider=all").catch(() => {});
    return refreshPolled("/api/providers").then((res) => {
      setData(res);
      setFailed(null);
    }).catch((e) => {
      if (!silent) {
        toast.error(e.message);
        setFailed(e.message || t("بارگذاری نشد"));
      }
    });
  }, []);

  useEffect(() => {
    load();
    const onChanged = (ev) => {
      const kind = ev?.detail?.kind || "all";
      if (kind === "providers" || kind === "settings" || kind === "all") load(true);
    };
    window.addEventListener("griffin:settings-changed", onChanged);
    return () => window.removeEventListener("griffin:settings-changed", onChanged);
  }, [load]);

  if (!data && failed) return <LoadFailed message={failed} onRetry={() => load(false)} />;
  if (!data) return <ProvidersSkeleton />;

  const providers = data.providers || [];
  const on = providers.filter((p) => p.enabled);
  const off = providers.filter((p) => !p.enabled);
  const zaiCard = on.find((p) => p.hasKey && isZai(p))?.id; // the key the server reads the Z.ai quota with
  const activeCount = on.filter((p) => p.hasKey && p.state === "ok").length;
  const defaultItem = providers.find((p) => p.isDefault);
  const openWizard = () => setAddingOpen(true);


  return (
    <div className="space-y-4">
      {/* Top overview + controls */}
      <div className="rounded-2xl border bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{t("موتورهای هوش مصنوعی")}</h3>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                {t("{ok} آماده از {all}", { ok: activeCount.toLocaleString(locale), all: providers.length.toLocaleString(locale) })}
              </span>
            </div>
            <p className="text-xs leading-6 text-muted-foreground">
              {defaultItem
                ? t("موتور پیش‌فرض فعلی «{name}» است؛ در صورت محدودیت یا خطا، به‌صورت خودکار به موتور آمادهٔ بعدی می‌رود.", { name: accountLabel(defaultItem) })
                : t("گفتگوها و ایجنت‌ها روی اولین موتور آماده اجرا می‌شوند؛ با انتخاب «پیش‌فرض» اولویت اصلی را مشخص کنید.")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setReloading(true);
                load(false).finally(() => setReloading(false));
              }}
              disabled={reloading}
              className="press inline-flex size-9 items-center justify-center rounded-xl border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
              title={t("به‌روزرسانی فهرست")}
              aria-label={t("به‌روزرسانی فهرست")}
            >
              <RefreshCw className={`size-4 ${reloading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={openWizard}
              className="press inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground shadow-xs hover:opacity-95"
            >
              <Plus className="size-3.5" /> {t("افزودن موتور")}
            </button>
          </div>
        </div>

      </div>

      {on.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card/40 p-8 text-center">
          <Cpu className="mx-auto size-8 text-muted-foreground/60" />
          <p className="mt-2 text-sm font-medium">{providers.length === 0 ? t("هنوز موتوری اضافه نشده است") : t("هیچ موتور روشنی نیست")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("برای شروع، یک حساب Claude، Codex یا کلید OpenAI اضافه کنید.")}</p>
          <button
            type="button"
            onClick={openWizard}
            className="press mt-4 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
          >
            <Plus className="size-3.5" /> {t("افزودن موتور")}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {on.map((p) => (
            <EngineCard
              key={p.id}
              p={p}
              groupSiblings={providers.filter((other) => sameEngineGroup(p, other)).length}
              refreshModels={p.hasKey && (!p.modelRefreshGroup || providers.find((other) => other.enabled && other.hasKey && other.modelRefreshGroup === p.modelRefreshGroup)?.id === p.id)}
              presets={data.presets || []}
              claudeEndpoints={data.claudeEndpoints || []}
              zaiQuota={p.id === zaiCard}
              editing={editing === p.id}
              onEdit={() => setEditing(editing === p.id ? null : p.id)}
              onClose={() => setEditing(null)}
              reload={() => load(true)}
            />
          ))}
        </div>
      )}

      {off.length ? (
        <div>
          <button
            type="button"
            onClick={() => setShowOff((v) => !v)}
            className="press inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className={`size-3.5 transition-transform duration-200 ${showOff ? "" : "-rotate-90 rtl:rotate-90"}`} />
            {t("خاموش‌ها ({length})", { length: off.length.toLocaleString(locale) })}
          </button>
          <AnimatePresence initial={false}>
            {showOff ? (
              <motion.div
                key="off-list"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden"
              >
                <div className="mt-2.5 space-y-3">
                  {off.map((p) => (
                    <EngineCard
                      key={p.id}
                      p={p}
                      groupSiblings={providers.filter((other) => sameEngineGroup(p, other)).length}
                      presets={data.presets || []}
                      claudeEndpoints={data.claudeEndpoints || []}
                      editing={editing === p.id}
                      onEdit={() => setEditing(editing === p.id ? null : p.id)}
                      onClose={() => setEditing(null)}
                      reload={() => load(true)}
                    />
                  ))}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      ) : null}

      <AddEngineDrawer
        open={addingOpen}
        onClose={() => setAddingOpen(false)}
        data={data}
        onAdded={async (createdId) => {
          if (createdId) window.dispatchEvent(new CustomEvent("griffin:settings-changed", { detail: { kind: "providers" } }));
          await load(true);
          if (createdId) {
            toast.success(t("موتور جدید به فهرست اضافه شد"));
          }
        }}
      />
    </div>
  );
}

// The default for every chat and agent; new chats drop the model this browser kept from the picker,
// so they follow it too (App.jsx listens).
async function makeDefault(id, reload) {
  try {
    await api(`/api/providers/${id}`, { method: "PATCH", body: { default: true } });
    try {
      localStorage.removeItem("griffin:model");
      window.dispatchEvent(new CustomEvent(DEFAULT_ENGINE_EVENT));
    } catch {}
    toast.success(t("موتور پیش‌فرض ذخیره شد"));
    await reload();
  } catch (e) {
    toast.error(e.message);
  }
}

function UsageBar({ row }) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(row.percent))));
  const barTone = pct >= 90 ? "bg-bad" : pct >= 70 ? "bg-warn" : "bg-ok";
  const textTone = pct >= 90 ? "text-bad" : pct >= 70 ? "text-warn" : "text-foreground";
  const reset = formatTehranTime(row.resetsAt);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-medium text-muted-foreground">{formatUsageLabel(row)}</span>
        <div className="flex items-center gap-2 tabular-nums">
          {reset ? <span className="text-muted-foreground">{t("ریست {time}", { time: reset })}</span> : null}
          <span className={`font-semibold ${textTone}`}>{t("{n}٪", { n: pct.toLocaleString(locale) })}</span>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full transition-all duration-300 ${barTone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// Why a plan reading failed, in words: the server's codes, else its own line.
function usageError(error) {
  if (!error) return "";
  if (error === "token_expired") return t("توکن ورود Kimi پانزده دقیقه عمر دارد و فقط خود Kimi تازه‌اش می‌کند؛ بعد از نوبت بعدی این حساب خوانده می‌شود.");
  if (error === "no usage source") return t("این سرویس سهمیه‌اش را اعلام نمی‌کند.");
  if (/could not read the plan limits/.test(error)) return t("Claude Code این بار سهمیه را نخواند؛ یک دقیقهٔ دیگر دوباره بزن.");
  return String(error);
}

const compact = (n) => Number(n || 0).toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 });

// The plan's quota on an engine card: bars from the plan's own reading, or — for a plan that does not tell — what this
// install sent through the account (an estimate: other devices on the same plan are not in it).
function PlanUsage({ usage, loading, onRefresh }) {
  const refresh = (
    <button
      type="button"
      onClick={onRefresh}
      disabled={loading}
      title={t("به‌روزرسانی سهمیه")}
      aria-label={t("به‌روزرسانی سهمیه")}
      className="press inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
    >
      <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
    </button>
  );
  const rows = (usage?.rows || []).filter((row) => row.percent != null && Number.isFinite(Number(row.percent)));
  if (rows.length) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Gauge className="size-3.5" />
            {t("مصرف سهمیهٔ اشتراک")}
            {usage.updatedAt ? <span className="text-[10px] opacity-75">({usage.source === "run" ? t("از آخرین اجرا، {time}", { time: formatTehranTime(usage.updatedAt) }) : t("آخرین بررسی {time}", { time: formatTehranTime(usage.updatedAt) })})</span> : null}
          </span>
          {refresh}
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {rows.slice(0, 4).map((row) => <UsageBar key={row.id || row.label} row={row} />)}
        </div>
      </div>
    );
  }
  if (usage?.estimated) {
    const stat = (label, s) => (
      <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5">
        <div className="text-[10.5px] text-muted-foreground">{label}</div>
        <div className="text-xs font-medium tabular-nums">
          {t("{n} درخواست", { n: compact(s?.requests) })} <span className="text-muted-foreground">· {t("{n} توکن", { n: compact(s?.tokens) })}</span>
        </div>
      </div>
    );
    const until = usage.lastLimit?.until ? formatTehranTime(usage.lastLimit.until) : "";
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Gauge className="size-3.5" />
            {t("مصرف از همین نصب")}
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]" title={t("این سرویس سهمیه‌اش را اعلام نمی‌کند؛ اعداد فقط کار همین نصب روی این حساب است.")}>{t("برآورد")}</span>
          </span>
          {usage.readable ? refresh : null}
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {stat(t("۵ ساعت اخیر"), usage.last5h)}
          {stat(t("۷ روز اخیر"), usage.last7d)}
        </div>
        {usage.lastLimit?.at ? (
          <div className="text-[11px] text-muted-foreground">
            {t("آخرین سقف {at}", { at: formatTehranTime(usage.lastLimit.at) })}
            {until && Number(usage.lastLimit.until) > Date.now() ? ` · ${t("باز می‌شود {time}", { time: until })}` : ""}
          </div>
        ) : null}
        {usage.error ? <div className="text-[11px] text-muted-foreground">{usageError(usage.error)}</div> : null}
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <Gauge className="size-3.5" />
        {usage?.error ? usageError(usage.error) : t("سهمیهٔ ۵ ساعته و هفتگی هنوز خوانده نشده است.")}
      </span>
      <button
        type="button"
        onClick={onRefresh}
        disabled={loading}
        className="press inline-flex shrink-0 items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
      >
        {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
        {t("خواندن سهمیه")}
      </button>
    </div>
  );
}

// A Z.ai engine: Claude Code on its Anthropic-compatible endpoint, or the OpenAI-compatible preset.
const isZai = (p) => p.endpoint === "zai" || /\bz\.ai\b/.test(p.baseUrl || "");

function sameEngineGroup(a, b) {
  if (!a || !b || a.id === b.id || a.removed || b.removed) return false;
  if (a.plan || b.plan) return Boolean(a.plan && a.plan === b.plan);
  return a.kind === b.kind && (a.baseUrl || "") === (b.baseUrl || "") && (a.endpoint || "") === (b.endpoint || "");
}

const PROFILE_TONE = {
  trusted: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  isolated: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
};
const menuItem = "flex min-h-10 w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-start text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-50";

// The engine's security profile on its card: a badge everyone sees, a two-item menu for the install's owner only.
function ProfileMenu({ p, disabled, onPick }) {
  const owner = !useAuthMe()?.role;
  const level = p.securityProfile === "isolated" ? "isolated" : "trusted";
  const name = level === "isolated" ? t("ایزوله") : t("معتمد");
  const hint = level === "isolated"
    ? t("ایزوله به‌طور پیش‌فرض: در چت با حالت «بدون پرسیدن» دسترسی کامل می‌گیرد؛ حالت‌های دیگر ترمینال و فایل‌های سرور را ندارند.")
    : t("معتمد: ترمینال و فایل‌های سرور را مثل کدکس دارد.");
  const badge = `inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${PROFILE_TONE[level]}`;
  if (!owner) return <span className={badge} title={hint}>{name}</span>;
  return (
    <DropdownMenu.Root dir={isRtl ? "rtl" : "ltr"}>
      <DropdownMenu.Trigger asChild>
        <button type="button" disabled={disabled} title={hint} aria-label={t("سطح دسترسی: {level}", { level: name })} className={`press ${badge} max-sm:min-h-6 hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50`}>
          {name}
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={10} className="g-menu pop z-50 w-max max-w-[calc(100vw-20px)] overflow-hidden rounded-xl border bg-card p-1.5 text-foreground shadow-xl">
          <DropdownMenu.RadioGroup value={level} onValueChange={onPick}>
            {[
              ["trusted", t("معتمد — دسترسی کامل به ترمینال و ابزارها")],
              ["isolated", t("ایزوله — بدون شل و با سانسور اسرار")],
            ].map(([id, text]) => (
              <DropdownMenu.RadioItem key={id} value={id} className={menuItem}>
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <DropdownMenu.ItemIndicator><Check className="size-4 text-primary" /></DropdownMenu.ItemIndicator>
                </span>
                <span className="min-w-0 flex-1">{text}</span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function EngineCard({ p, groupSiblings = 0, refreshModels = false, presets, claudeEndpoints, editing, onEdit, onClose, reload, zaiQuota = false }) {
  const shouldProbeOnMount = Boolean(p.enabled && p.hasKey);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(shouldProbeOnMount);
  const [probe, setProbe] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const [draftLabel, setDraftLabel] = useState(p.label || "");
  const [usage, setUsage] = useState(p.usage || null);
  const [loadingUsage, setLoadingUsage] = useState(false);

  useEffect(() => { setDraftLabel(p.label || ""); }, [p.label]);
  useEffect(() => { if (p.usage) setUsage(p.usage); }, [p.usage]);
  // A custom endpoint's site icon (GET /api/engines/:id/icon), asked for again on demand; `iconRev` busts the browser's copy.
  const [iconRev, setIconRev] = useState(0);
  const [iconBusy, setIconBusy] = useState(false);
  const siteIcon = engineLogoId(p) ? null : engineIconSrc(p)?.startsWith("/api/engines/") ? `${engineIconSrc(p)}${iconRev ? `?r=${iconRev}` : ""}` : null;
  const refetchIcon = () => {
    setIconBusy(true);
    api(`/api/providers/${encodeURIComponent(p.id)}/icon`, { method: "POST" })
      .then((r) => (r?.ok ? toast.success(t("آیکون تازه شد")) : toast.message(t("سایت این موتور آیکونی نداد"))))
      .catch((error) => toast.error(t("سایت این موتور آیکونی نداد"), { description: String(error?.message || error) }))
      .finally(() => (setIconBusy(false), setIconRev(Date.now())));
  };

  // Run the live doctor check on mount / when key or enabled changes, WITH an explicit loading state
  // so status or errors never pop in out of nowhere after looking green.
  useEffect(() => {
    if (!p.enabled || !p.hasKey) {
      setChecking(false);
      setProbe(null);
      return;
    }
    let live = true;
    setChecking(true);
    // Passive by default: reports the account's own recorded state; only probes when the install
    // turned phone-home-on-open on (CLAUDE_PROBE=on). «تست» always probes.
    api(`/api/doctor/engine/${p.id}`)
      .then((r) => {
        if (!live) return;
        setProbe(r);
        setChecking(false);
        const now = r.state || (r.ok ? "ok" : null);
        if (now && now !== p.state && (now !== "ok" || p.state === "limited" || p.state === "credit" || p.state === "auth")) {
          reload();
        }
      })
      .catch((e) => {
        if (!live) return;
        setProbe({ ok: false, detail: e.message || t("بررسی انجام نشد") });
        setChecking(false);
      });
    return () => { live = false; };
  }, [p.id, p.enabled, p.hasKey]);

  const status = computeStatus(p, { checking, probe });

  const run = (fn) => async () => {
    setBusy(true);
    try {
      await fn();
      await reload();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  const testNow = async () => {
    setChecking(true);
    setProbe(null);
    try {
      const r = await api(`/api/doctor/engine/${p.id}?fresh=1`);
      setProbe(r);
      if (r.ok) toast.success(t("اتصال «{name}» سالم است", { name: accountLabel(p) }));
      await reload();
    } catch (e) {
      setProbe({ ok: false, detail: e.message });
      toast.error(e.message);
    }
    setChecking(false);
  };

  const refreshUsage = async () => {
    setLoadingUsage(true);
    try {
      const r = await api(`/api/providers/${p.id}/usage`, { method: "POST" });
      if (r?.usage && !r.usage.quotaUnavailable) {
        setUsage(r.usage);
        toast.success(t("سهمیه به‌روزرسانی شد"));
      } else {
        const why = usageError(r?.usage?.error || r?.error);
        toast.message(t("اطلاعات سهمیه برای این حساب در دسترس نبود"), why ? { description: why } : undefined);
      }
    } catch (e) {
      toast.error(e.message);
    }
    setLoadingUsage(false);
  };

  const saveLabel = async () => {
    setRenaming(false);
    const next = draftLabel.trim();
    if (next === (p.label || "")) return;
    if (next && isDefaultEngineLabel(next)) {
      toast.error(t("نام پیش‌فرض نوع سرویس قابل ثبت نیست؛ نام صاحب اکانت یا برچسب اختصاصی وارد کنید."));
      setDraftLabel(p.label || "");
      return;
    }
    setBusy(true);
    try {
      await api(`/api/providers/${p.id}`, { method: "PATCH", body: { label: next } });
      await reload();
    } catch (e) {
      toast.error(e.message);
      setDraftLabel(p.label || "");
    }
    setBusy(false);
  };

  const toggle = (enabled) => run(() => api(`/api/providers/${p.id}`, { method: "PATCH", body: { enabled } }))();
  // معتمد / ایزوله, the owner's choice for every engine. Lifting one that starts isolated (a free/anonymous gateway) asks once.
  const setProfile = async (next) => {
    if (next === p.securityProfile) return;
    if (next === "trusted" && p.securityDefault === "isolated") {
      const ok = await askConfirm(t("این سرویس رایگان ممکن است درخواست‌ها را ذخیره کند؛ با معتمد، ترمینال، فایل‌های سرور و اسرار هم به آن می‌رسد."), { yes: t("معتمد شود") });
      if (!ok) return;
    }
    await run(() => api(`/api/providers/${p.id}`, { method: "PATCH", body: { securityProfile: next } }))();
  };
  const clearLimit = run(() => api(`/api/providers/${p.id}`, { method: "PATCH", body: { clearLimit: true } }));
  const remove = run(async () => {
    const ok = await askConfirm(t("حساب «{name}» و کلیدش حذف شود؟", { name: accountLabel(p) }), { yes: t("حذف"), danger: true });
    if (!ok) return;
    await api(`/api/providers/${p.id}`, { method: "DELETE" });
  });

  const isPlainClaude = p.kind === "claude" && !p.endpoint;
  // Claude and Antigravity always show their bars (or «not read yet»); any other engine once the server has a reading or an estimate.
  // A Z.ai card shows its own quota box (ZaiQuota).
  const showUsage = p.enabled && p.hasKey && !zaiQuota && (isPlainClaude || p.plan === "antigravity" || Boolean(usage));
  const planChip = formatPlanLabel(p.signedInAs?.plan, p.kind);
  const authChip = formatAuthMethod(p.signedInAs?.method);
  const showErrorBanner = !checking && (
    (probe && !probe.ok) ||
    p.state === "credit" ||
    p.state === "auth" ||
    p.state === "limited" ||
    Boolean(p.limitedPools) ||
    (!probe && p.enabled && p.hasKey && p.health && !p.health.ok)
  );
  const actionBtn = buttonClass("secondary", "sm");

  return (
    <div id={`provider-settings-${p.id}`} data-engine={p.id} className={`rounded-2xl border bg-card transition-colors ${p.isDefault ? "border-primary/35 shadow-xs" : "border-border/80"} ${!p.enabled ? "opacity-75" : ""}`}>
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 pb-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          {siteIcon ? (
            // A custom endpoint wears its site's icon: a click asks the site again («آیکون را دوباره بگیر»).
            <button type="button" onClick={refetchIcon} disabled={iconBusy} title={t("آیکون را دوباره بگیر")} aria-label={t("آیکون را دوباره بگیر")}
              className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border bg-muted/40 hover:bg-muted disabled:opacity-60 pointer-coarse:size-11">
              <EngineLogo key={siteIcon} id={null} iconSrc={siteIcon} name={accountLabel(p)} className="size-5" bare />
            </button>
          ) : (
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border bg-muted/40">
              <EngineLogo id={engineLogoId(p)} iconSrc={engineIconSrc(p)} fallbackId={p.plan || p.kind} name={accountLabel(p)} className="size-5" bare />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {renaming ? (
                <input
                  autoFocus
                  value={draftLabel}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  onBlur={saveLabel}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveLabel();
                    if (e.key === "Escape") { setDraftLabel(p.label || ""); setRenaming(false); }
                  }}
                  placeholder={t("نام صاحب اکانت یا برچسب (مثلاً ali)")}
                  className="g-field h-9 w-48 rounded-lg border border-border bg-background px-2.5 text-sm font-semibold focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
                  aria-label={t("نام نمایشی موتور")}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setRenaming(true)}
                  className="group inline-flex min-w-0 items-center gap-1.5 text-start text-sm font-semibold hover:text-primary max-sm:min-h-6"
                  title={t("تغییر نام نمایشی")}
                >
                  <span className="truncate">{accountLabel(p)}</span>
                  <Pencil className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              )}

              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground" dir="ltr">
                {kindBadgeLabel(p)}
              </span>

              <ProfileMenu p={p} disabled={busy} onPick={setProfile} />

              {p.isDefault ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary">
                  <Star className="size-3 fill-current" /> {t("پیش‌فرض")}
                </span>
              ) : null}

              {p.enabled && p.auto === false ? (
                <span className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                  {t("فقط انتخاب دستی")}
                </span>
              ) : null}
              {p.keyCount > 1 ? (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                  {t("{n} کلید در چرخش", { n: p.keyCount })}
                </span>
              ) : null}
              {p.poolCount > 0 ? (
                <span className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                  {t("{n} مسیر Fallback", { n: p.poolCount })}
                </span>
              ) : null}
              {p.proxyUrl ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-[10px] text-primary" title={t("این موتور از خروجی پراکسی اختصاصی خودش عبور می‌کند")}>
                  <Globe className="size-2.5" /> {t("پروکسی اختصاصی")}
                </span>
              ) : null}
              {p.acpEnvKeys?.length > 0 ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground" title={p.acpEnvKeys.join(", ")}>
                  {t("{n} متغیر محیطی", { n: p.acpEnvKeys.length.toLocaleString(locale) })}
                </span>
              ) : null}
              {p.qoderAuth === "qoder" || p.qoderAuth === "qoder-cn" ? (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                  {p.qoderAuth === "qoder-cn" ? "Qoder CN OAuth" : "Qoder OAuth"}
                </span>
              ) : null}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
              <span>{t("شناسه:")} <bdi dir="ltr" className="font-mono text-foreground/80">{p.id}</bdi></span>
              <span aria-hidden="true">·</span>
              <span>{t("مدل:")} <bdi dir="ltr" className="font-mono text-foreground/90">{p.defaultModel || BASE_MODEL_HINT[p.kind] || t("خودکار")}</bdi></span>
              {p.offModels?.length ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span title={p.offModels.join(", ")}>{t("{n} مدل خاموش", { n: p.offModels.length.toLocaleString(locale) })}</span>
                </>
              ) : null}
              {p.baseUrl ? (
                <>
                  <span aria-hidden="true">·</span>
                  <bdi dir="ltr" className="max-w-[220px] truncate font-mono text-muted-foreground">{p.baseUrl}</bdi>
                </>
              ) : null}
            </div>
          </div>
        </div>

        {/* Status badge (with explicit loading spinner) + Enable toggle */}
        <div className="flex shrink-0 items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${STATUS_STYLE[status.tone]}`}
            aria-live="polite"
          >
            {status.spin ? <Loader2 className="size-3 animate-spin" /> : (
              <span className={`size-1.5 rounded-full ${
                status.tone === "ok" ? "bg-ok" : status.tone === "warn" ? "bg-warn" : status.tone === "bad" ? "bg-bad" : "bg-muted-foreground/60"
              }`} />
            )}
            {status.text}
          </span>
          <UiSwitch
            checked={p.enabled}
            onCheckedChange={toggle}
            disabled={busy}
            label={t("روشن کردن {name}", { name: accountLabel(p) })}
            size="md"
          />
        </div>
      </div>

      {/* Account identity + plan quota panel */}
      {(p.signedInAs || isPlainClaude || showUsage) ? (
        <div className="mx-4 mb-3 space-y-2.5 rounded-xl border border-border/60 bg-muted/25 p-3">
          {p.signedInAs ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
              {p.signedInAs.email ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Mail className="size-3.5 shrink-0 text-muted-foreground" />
                  <bdi dir="ltr" className="truncate font-mono text-foreground">{p.signedInAs.email}</bdi>
                  {p.signedInAs.cached ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t("ذخیره‌شده")}</span>
                  ) : null}
                </div>
              ) : null}

              {p.signedInAs.name && !(p.signedInAs.email && p.signedInAs.name.toLowerCase().includes(p.signedInAs.email.toLowerCase())) ? (
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <User className="size-3.5 shrink-0" />
                  <bdi dir="auto" className="text-foreground/90">{p.signedInAs.name}</bdi>
                </div>
              ) : null}

              {p.signedInAs.org && !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(p.signedInAs.org).trim()) ? (
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <Building2 className="size-3.5 shrink-0" />
                  <bdi dir="auto" className="text-foreground/90">{p.signedInAs.org}</bdi>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5">
                {planChip ? (
                  <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary" dir="auto">
                    {planChip}
                  </span>
                ) : null}
                {authChip ? (
                  <span className="rounded-md border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                    {authChip}
                  </span>
                ) : null}
              </div>
            </div>
          ) : isPlainClaude ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <KeyRound className="size-3.5 shrink-0" />
              <span>
                {p.hasKey
                  ? t("متصل است، اما اطلاعات ایمیل و پلن این حساب هنوز از Claude خوانده نشده است.")
                  : t("هنوز وارد حساب Claude نشده‌اید؛ دکمهٔ «ورود به حساب» را بزنید.")}
              </span>
            </div>
          ) : null}

          {/* Plan quota bars (Claude, Antigravity, and every engine with a reading or an estimate) */}
          {showUsage ? (
            <div className={p.signedInAs || isPlainClaude ? "border-t border-border/50 pt-2.5" : ""}>
              <PlanUsage usage={usage} loading={loadingUsage} onRefresh={refreshUsage} />
              {/* At its limit: the account's free resets (asked only then: it is the same usage endpoint) */}
              {isPlainClaude && p.hasKey && p.state === "limited" ? <div className="mt-2"><ClaudeResets account={p.id} onReset={reload} /></div> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Z.ai coding-plan usage, its reset cards and the one-time Z.ai sign-in (the same bars as Claude's) */}
      {zaiQuota ? (
        <div className="mx-4 mb-3 rounded-xl border border-border/60 bg-muted/25 p-3">
          <ZaiQuota UsageRow={UsageBar} />
        </div>
      ) : null}

      {/* Smooth status / error banner — only AFTER live check finishes */}
      <AnimatePresence initial={false}>
        {showErrorBanner ? (
          <motion.div
            key="status-banner"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden px-4 pb-3"
          >
            {p.limitedPools && p.state !== "limited" && (
              <div className="mb-2 flex items-center gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn">
                <AlertCircle className="size-4 shrink-0" />
                <span>
                  {Object.entries(p.limitedPools)
                    .map(([pool, until]) => t("سقف مدل‌های {pool} پر است (تا {time}).", { pool: pool === "claude" ? t("Claude و GPT") : "Gemini", time: formatTehranTime(until) }))
                    .join(" ")}{" "}
                  {t("مدل‌های بقیهٔ خانواده‌ها همچنان کار می‌کنند.")}
                </span>
              </div>
            )}
            {probe && !probe.ok ? (
              <ProbeResult result={probe} />
            ) : p.state === "limited" ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-xs text-warn">
                <div className="flex items-center gap-2">
                  <AlertCircle className="size-4 shrink-0" />
                  <span>
                    {p.limitedUntil
                      ? t("این حساب موقتاً به سقف مصرف رسیده (تا {time}).", { time: formatTehranTime(p.limitedUntil) })
                      : t("این حساب موقتاً به سقف مصرف رسیده است.")}
                  </span>
                </div>
                <button type="button" onClick={clearLimit} disabled={busy} className="press inline-flex items-center gap-1 rounded-lg border border-warn/40 bg-background px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-muted">
                  <RotateCcw className="size-3" /> {t("رفع محدودیت و امتحان دوباره")}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bad/25 bg-bad/8 px-3 py-2 text-xs text-bad">
                <div className="flex min-w-0 items-center gap-2">
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="truncate">
                    {p.state === "auth"
                      ? t("نشست یا کلید این موتور معتبر نیست؛ دوباره وارد شوید.")
                      : p.state === "credit"
                        ? t("اعتبار این حساب تمام شده است.")
                        : t("موتور پاسخ نداد: {err}", { err: p.health?.error || "error" })}
                  </span>
                </div>
                <button type="button" onClick={onEdit} className="press shrink-0 rounded-lg border border-bad/30 bg-background px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-muted">
                  {p.kind === "claude" || p.plan ? t("ورود دوباره") : t("بررسی کلید")}
                </button>
              </div>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Account health (owner 2026-11-25): the shapes that preceded the bans we saw — a repeated
          login, an exit that moved, a plan always at its ceiling, a «region» answer. Read-only
          bookkeeping, shown so a person can act before the account does; never a verdict. */}
      {p.risk && p.risk.notes?.length ? (
        <div className="mx-4 mb-3 rounded-xl border border-warn/25 bg-warn/8 px-3 py-2 text-[11px] leading-relaxed text-warn">
          <div className="mb-1 flex items-center gap-1.5 font-medium">
            <ShieldAlert className="size-3.5 shrink-0" />
            {t("سلامت این اکانت (پنجرهٔ {days} روز)", { days: p.risk.windowDays })}
          </div>
          <ul className="list-disc space-y-0.5 ps-4">
            {p.risk.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Footer actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {!p.isDefault && p.enabled && p.hasKey ? (
            <button type="button" onClick={() => makeDefault(p.id, reload)} disabled={busy} className={actionBtn}>
              <Star className="size-3.5" /> {t("پیش‌فرض کن")}
            </button>
          ) : null}

          {p.enabled && p.hasKey ? (
            <button type="button" onClick={testNow} disabled={checking || busy} className={actionBtn}>
              {checking ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              {t("آزمایش اتصال")}
            </button>
          ) : null}

          {refreshModels ? (
            <button type="button" disabled={busy} className={`${actionBtn} max-sm:min-h-11`} onClick={run(async () => {
              await api(`/api/providers/${encodeURIComponent(p.id)}/models/refresh`, { method: "POST" });
              window.dispatchEvent(new CustomEvent("griffin:settings-changed", { detail: { kind: "providers" } }));
              toast.success(t("فهرست مدل‌ها تازه شد"));
            })}>
              <RefreshCw className="size-3.5" aria-hidden />
              {t("تازه‌سازی مدل‌ها")}
            </button>
          ) : null}

          <button type="button" onClick={onEdit} aria-expanded={editing} className={`${actionBtn} ${editing ? "border-primary/40 bg-primary/8 text-primary" : ""}`}>
            {!p.hasKey ? <KeyRound className="size-3.5" /> : <SlidersHorizontal className="size-3.5" />}
            {!p.hasKey ? (p.kind === "claude" || p.plan ? t("ورود به حساب") : t("تنظیم کلید")) : t("تنظیمات و ورود")}
            <ChevronDown className={`size-3.5 transition-transform ${editing ? "rotate-180" : ""}`} />
          </button>

          {(p.state === "limited" || p.state === "credit" || p.state === "auth") ? (
            <button type="button" onClick={clearLimit} disabled={busy} className={actionBtn}>
              <RotateCcw className="size-3.5" /> {t("پاک کردن خطا")}
            </button>
          ) : null}
        </div>

        {p.removable ? (
          <button
            type="button"
            onClick={remove}
            disabled={busy}
            className={buttonClass("danger", "sm")}
            title={t("حذف این موتور")}
          >
            <Trash2 className="size-3.5" /> {t("حذف")}
          </button>
        ) : null}
      </div>

      {/* Expandable editor drawer */}
      <AnimatePresence initial={false}>
        {editing ? (
          <motion.div
            key="editor"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden border-t border-border/60 bg-muted/20"
          >
            <div className="p-4">
              <ProviderEditor
                provider={p}
                groupSiblings={groupSiblings}
                presets={presets}
                claudeEndpoints={claudeEndpoints}
                onDone={async () => {
                  onClose();
                  await reload();
                }}
                onCancel={onClose}
              />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

const EFFORT_OPTIONS = [
  { value: "default", label: t("پیش‌فرض") },
  { value: "low", label: t("سبک"), title: "low" },
  { value: "medium", label: t("متوسط"), title: "medium" },
  { value: "high", label: t("عمیق"), title: "high" },
  { value: "xhigh", label: t("خیلی بالا"), title: "xhigh" },
];

// Every model of the account in one list (owner 2026-12-22: «عدد کانتکست میشد دراپ داون یا کمبو … باشه»):
// its context window — the engine's own number unless the owner writes one — and its on/off switch.
function ModelRows({ models, model, off, onToggle, showSwitch, windows, effective, onWindow, disabled }) {
  const grid = showSwitch ? "sm:grid-cols-[minmax(0,1fr)_10rem_4.5rem]" : "sm:grid-cols-[minmax(0,1fr)_10rem]";
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className={`hidden h-9 items-center gap-3 border-b border-border bg-muted/40 px-3 text-xs font-medium text-muted-foreground sm:grid ${grid}`}>
        <span>{t("مدل")}</span>
        <span className="flex items-center gap-1">
          {t("کانتکست")}
          <Help title={t("کانتکست")}>{t("خالی یعنی عددی که خود موتور می‌گوید (کم‌رنگ نشان داده می‌شود). فقط وقتی عدد موتور غلط است عدد بنویسید: 1M، 400K یا 1.5M.")}</Help>
        </span>
        {showSwitch ? <span className="text-end">{t("روشن")}</span> : null}
      </div>
      <ul className="divide-y divide-border/70">
        {models.map((m) => {
          const id = String(m.id);
          const isDefault = Boolean(model) && id.toLowerCase() === model.trim().toLowerCase();
          const isOff = isDefault ? false : off.has(id.toLowerCase());
          const eff = Number(effective[id] || 0);
          const value = windows[id] ?? "";
          const bad = Number.isNaN(parseTokenSize(value));
          // A name that only repeats the id's tail («deepseek-v4» for «deepseek/deepseek-v4») adds nothing.
          const shown = m.name && m.name !== id && !id.endsWith(`/${m.name}`) ? m.name : id;
          return (
            <li key={id} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-2 ${grid}`}>
              <span dir="ltr" className={`min-w-0 truncate font-mono text-xs ${isRtl ? "text-end" : ""} ${isOff ? "text-muted-foreground line-through" : "text-foreground/90"}`} title={shown === id ? id : `${shown} · ${id}`}>
                {shown}
              </span>
              <div className={`col-span-2 sm:order-none sm:col-span-1 ${showSwitch ? "order-last" : ""}`}>
                <Combobox
                  value={value}
                  onChange={(v) => onWindow(id, v)}
                  onBlur={() => parseTokenSize(value) === null && value && onWindow(id, "")}
                  options={contextOptions()}
                  placeholder={eff ? t("خودکار · {n}", { n: approxTokenSize(eff) }) : t("خودکار")}
                  disabled={disabled}
                  aria-invalid={bad || undefined}
                  aria-label={t("کانتکست {name}", { name: m.name || id })}
                />
                {bad ? <p role="alert" className="mt-1 text-xs text-bad">{t("یک عدد بنویسید، مثل 200K یا 1M")}</p> : null}
              </div>
              {showSwitch ? (
                <span className="flex justify-end">
                  {isDefault ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t("پیش‌فرض")}</span>
                  ) : (
                    <UiSwitch checked={!isOff} onCheckedChange={() => onToggle(id)} disabled={disabled} label={t("مدل {name}", { name: m.name || id })} size="md" />
                  )}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ProviderEditor({ provider, groupSiblings = 0, presets, claudeEndpoints, onDone, onCancel }) {
  const isPlan = Boolean(provider.plan);
  const [label, setLabel] = useState(provider.label || "");
  const [auto, setAuto] = useState(provider.auto !== false);
  const [endpoint, setEndpoint] = useState(provider.endpoint || "");
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl || "");
  const [model, setModel] = useState(provider.defaultModel || "");
  // Models switched off on this account (owner 2026-11-28: «نمی‌شه برای یک موتور یک سری از مدل‌ها
  // رو خاموش یا روشن کرد»): never routed to here and out of the picker, except a chat's own pin.
  const [off, setOff] = useState(() => new Set((provider.offModels || []).map((m) => String(m).toLowerCase())));
  // The context window of each model, as the owner wrote it (kv provider:<id> contextWindows): «1M», «400K»
  // or a number. Empty = the engine's own number (contextWindowsEffective, the placeholder).
  const [windows, setWindows] = useState(() => Object.fromEntries(Object.entries(provider.contextWindows || {}).map(([k, v]) => [k, formatTokenSize(v)])));
  const [applyToGroup, setApplyToGroup] = useState(false);
  // This account's own exit and clock (claude-safety plan, 2026-11-25): one fixed IP per account is
  // what keeps a subscription looking like one person. Empty = share the install's path, as before.
  const [proxyUrl, setProxyUrl] = useState(provider.proxyUrl || "");
  const [timezone, setTimezone] = useState(provider.timezone || "");
  const [effort, setEffort] = useState(provider.reasoningEffort || "");
  const [selectedPreset, setSelectedPreset] = useState(provider.preset || presets.find((p) => p.baseUrl === (provider.baseUrl || ""))?.id || "");
  // The keys typed now (one field, or one per row when the engine rotates keys); empty = keep what is stored.
  const [keys, setKeys] = useState([]);
  // Every OpenAI-compatible engine rotates through several keys when one hits its limit.
  const multiKey = provider.kind === "openai";
  const apiKey = keys.map((k) => k.trim()).filter(Boolean).join("\n");
  const [poolItems, setPoolItems] = useState(
    Array.isArray(provider.fallbackEndpoints)
      ? provider.fallbackEndpoints.map((e, i) => ({
          baseUrl: e.baseUrl || "",
          model: e.model || "",
          apiKey: "",
          keepKey: Boolean(e.hasKey),
          prevIndex: i,
        }))
      : [],
  );
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probe, setProbe] = useState(null);
  const [probedModels, setProbedModels] = useState([]);
  const [probingModels, setProbingModels] = useState(false);
  const [savedAcpKeys] = useState(() => (Array.isArray(provider.acpEnvKeys) ? provider.acpEnvKeys : []));
  const [removedAcpKeys, setRemovedAcpKeys] = useState(() => new Set());
  const [acpEnvRows, setAcpEnvRows] = useState([]);

  const presetOfUrl = selectedPreset || presets.find((p) => p.baseUrl === baseUrl)?.id || "";
  const isCustomClaude = provider.kind === "claude" && Boolean(endpoint);
  const needsTest = Boolean(apiKey) || baseUrl.trim() !== (provider.baseUrl || "") || endpoint !== (provider.endpoint || "");
  const badWindow = Object.entries(windows).find(([, v]) => Number.isNaN(parseTokenSize(v)));
  const badBaseUrl = provider.kind === "openai" && !isPlan && !validUrl(baseUrl);
  const badProxy = !validUrl(proxyUrl, PROXY_SCHEMES);
  const badZone = !validTimeZone(timezone);
  const invalid = Boolean(badWindow || badBaseUrl || badProxy || badZone);

  const probeLiveModels = async () => {
    setProbingModels(true);
    try {
      const r = await api("/api/providers/probe-models", {
        method: "POST",
        body: {
          accountId: provider.id,
          baseUrl: baseUrl.trim(),
          preset: presetOfUrl,
          apiKey,
          proxyUrl: proxyUrl.trim(),
        },
      });
      if (!r?.ok) {
        toast.error(r?.error || t("خواندن فهرست مدل‌ها ناموفق بود"));
      } else if (!r.models?.length) {
        toast.message(t("این سرویس فهرست مدلی برنگرداند؛ نام مدل را دستی بنویسید."));
      } else {
        setProbedModels(r.models);
        if (!model && r.models[0]?.id) setModel(r.models[0].id);
        toast.success(t("{n} مدل از سرویس خوانده شد", { n: r.models.length.toLocaleString(locale) }));
      }
    } catch (e) {
      toast.error(e.message);
    }
    setProbingModels(false);
  };

  const mintMethodForEditor = (() => {
    if (isPlan) return null;
    if (provider.kind === "claude") {
      if (endpoint === "zai") return "zcode-zai";
      if (endpoint === "bigmodel") return "zcode-bigmodel";
      if (endpoint === "stepcode") return "stepcode";
      if (endpoint === "stepcode-oversea") return "stepcode-oversea";
      if (endpoint === "openrouter") return "openrouter";
      return null;
    }
    if (provider.kind === "openai") {
      if (presetOfUrl === "zai" || /\bz\.ai\b/i.test(baseUrl)) return "zcode-zai";
      if (presetOfUrl === "bigmodel" || /bigmodel\.cn/i.test(baseUrl)) return "zcode-bigmodel";
      if (presetOfUrl === "stepcode" || /api\.stepfun\.com/i.test(baseUrl)) return "stepcode";
      if (presetOfUrl === "stepcode-oversea" || /api\.stepfun\.ai/i.test(baseUrl)) return "stepcode-oversea";
      if (presetOfUrl === "openrouter" || /openrouter\.ai/i.test(baseUrl)) return "openrouter";
    }
    return null;
  })();

  const save = async () => {
    if (label.trim() && isDefaultEngineLabel(label)) {
      toast.error(t("نام پیش‌فرض نوع سرویس قابل ثبت نیست؛ نام صاحب اکانت یا برچسب اختصاصی وارد کنید."));
      return;
    }
    if (invalid) {
      toast.error(t("یکی از فیلدها درست نیست؛ متن قرمز زیر آن را ببینید."));
      return;
    }
    setSaving(true);
    setProbe(null);
    try {
      const acpEnvPatch = {};
      for (const k of removedAcpKeys) acpEnvPatch[k] = null;
      for (const row of acpEnvRows) {
        const k = String(row.key || "").trim().toUpperCase();
        const v = String(row.value || "").trim();
        if (k && v) acpEnvPatch[k] = v;
      }
      const body = {
        label: label.trim(),
        auto,
        model: model.trim(),
        proxyUrl: proxyUrl.trim(),
        timezone: timezone.trim(),
        ...(provider.models?.length || provider.offModels?.length ? { offModels: [...off], ...(applyToGroup ? { applyOffToGroup: true } : {}) } : {}),
        ...(provider.models?.length ? { contextWindows: Object.fromEntries(Object.entries(windows).map(([k, v]) => [k, parseTokenSize(v)]).filter(([k, v]) => v > 0 && provider.models.some((m) => String(m.id) === k))) } : {}),
        ...(provider.kind === "claude" ? { endpoint } : {}),
        ...(provider.acpAgent && Object.keys(acpEnvPatch).length ? { acpEnv: acpEnvPatch } : {}),
        ...(provider.kind === "openai" && !isPlan
          ? {
              baseUrl: baseUrl.trim(),
              ...(selectedPreset ? { preset: selectedPreset } : {}),
              fallbackEndpoints: poolItems
                .filter((x) => x.baseUrl.trim())
                .map((x) => ({
                  baseUrl: x.baseUrl.trim(),
                  model: x.model.trim(),
                  ...(x.apiKey.trim() ? { apiKey: x.apiKey.trim() } : x.keepKey ? { keepKey: true, prevIndex: x.prevIndex } : {}),
                })),
            }
          : {}),
        ...(provider.kind === "openai" ? { reasoningEffort: effort } : {}),
        ...(provider.kind === "opencode" ? { baseUrl: baseUrl.trim(), ...(clearKey ? { clearKey: true, opencodeMode: "cli" } : {}) } : {}),
        ...(apiKey && !isPlan ? { apiKey } : {}),
      };
      const saved = await api(`/api/providers/${provider.id}`, { method: "PATCH", body });
      if (needsTest) {
        const r = await api(`/api/doctor/engine/${provider.id}`).catch((e) => ({ ok: false, detail: e.message }));
        setProbe(r);
        if (!r.ok) {
          toast.error(t("تنظیمات ذخیره شد ولی تست اتصال خطا داد"));
          setSaving(false);
          return;
        }
      }
      toast.success(saved?.appliedTo?.length ? t("تنظیمات ذخیره شد و روی {n} حساب هم‌گروه هم اعمال شد", { n: saved.appliedTo.length.toLocaleString(locale) }) : t("تنظیمات موتور ذخیره شد"));
      await onDone();
    } catch (e) {
      toast.error(e.message);
    }
    setSaving(false);
  };

  const modelList = probedModels.length ? probedModels : provider.models || [];
  const toggleOff = (id) => setOff((prev) => {
    const next = new Set(prev);
    if (next.has(id.toLowerCase())) next.delete(id.toLowerCase());
    else next.add(id.toLowerCase());
    return next;
  });
  const showModels = provider.models?.length > 1 || provider.offModels?.length;
  const isGeminiWeb = ["gemini-web", "gemini-web2api", "gemini-web3"].includes(provider.preset);
  const keyLabel = provider.kind === "claude" && !isCustomClaude
    ? t("کلید API یا توکن (اختیاری)")
    : provider.kind === "qoder"
      ? t("توکن دسترسی شخصی Qoder (PAT)")
      : multiKey
        ? t("کلیدهای API")
        : t("کلید API");
  const signin = (
    <>
      {provider.kind === "claude" && !isCustomClaude ? <ClaudeSignin id={provider.id} onDone={onDone} /> : null}
      {provider.kind === "qoder" ? (
        <OAuthMintSignin
          id={provider.id}
          method={provider.qoderAuth === "qoder-cn" ? "qoder-cn" : "qoder"}
          allowQoderSiteSwitch
          signedIn={provider.qoderAuth === "qoder" || provider.qoderAuth === "qoder-cn"}
          onDone={onDone}
        />
      ) : null}
      {mintMethodForEditor ? <OAuthMintSignin id={provider.id} method={mintMethodForEditor} signedIn={provider.hasKey} onDone={onDone} /> : null}
      {isPlan ? <PlanSignin id={provider.id} plan={provider.plan} signedIn={provider.hasKey} onDone={onDone} /> : null}
    </>
  );
  const hasSignin = (provider.kind === "claude" && !isCustomClaude) || provider.kind === "qoder" || Boolean(mintMethodForEditor) || isPlan;

  return (
    <div className="space-y-4">
      <Section title={t("حساب و ورود")}>
        <Field label={t("نام نمایشی")}>
          <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("نام صاحب اکانت یا برچسب (مثلاً ali)")} />
        </Field>

        {provider.kind === "claude" && claudeEndpoints.length && provider.id !== "claude" ? (
          <Field label={t("سرویس‌دهنده")}>
            <Select value={endpoint} onChange={setEndpoint} options={[{ value: "", label: t("حساب رسمی Claude") }, ...claudeEndpoints.map((ep) => ({ value: ep.id, label: ep.label }))]} />
          </Field>
        ) : null}

        {provider.kind === "openai" && !isPlan ? (
          <>
            <Field label={t("سرویس آماده")}>
              <Select
                value={presetOfUrl}
                onChange={(v) => {
                  const found = presets.find((pr) => pr.id === v);
                  setSelectedPreset(found ? found.id : "");
                  setBaseUrl(found ? found.baseUrl : "");
                  if (found?.defaultModel && !model) setModel(found.defaultModel);
                }}
                options={[{ value: "", label: t("آدرس دلخواه") }, ...presets.map((pr) => ({ value: pr.id, label: pr.label }))]}
              />
            </Field>
            <Field label={t("آدرس API (Base URL)")} error={badBaseUrl ? t("آدرس باید با http:// یا https:// شروع شود") : null}>
              <TextInput ltr mono type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
            </Field>
          </>
        ) : null}

        {hasSignin ? <Wide className="space-y-3">{signin}</Wide> : null}
        {isPlan && provider.plan === "codex" ? <Wide><TransportToggle provider={provider} onDone={onDone} /></Wide> : null}
        {provider.mode === "agy-acp" ? <Wide><p className="text-xs text-muted-foreground" dir="ltr">ACP · agy</p></Wide> : null}

        {!isPlan && provider.kind === "opencode" ? (
          <Wide className="space-y-3">
            <Field
              label={t("کلید OpenCode Zen (اختیاری)")}
              hint={provider.opencodeMode === "zen" ? t("حالت فعلی: OpenCode Zen با کلید") : t("حالت فعلی: CLI رایگان، بی‌کلید")}
            >
              <SecretInput value={apiKey} onChange={(v) => { setKeys([v]); if (v) setClearKey(false); }} saved={provider.opencodeMode === "zen"} savedLabel={t("کلید Zen ذخیره‌شده")} placeholder={t("خالی = CLI رایگان")} />
            </Field>
            {provider.opencodeMode === "zen" ? <SwitchRow label={t("حذف کلید Zen و برگشت به CLI رایگان")} checked={clearKey} onChange={setClearKey} /> : null}
          </Wide>
        ) : !isPlan ? (
          <Field
            className="sm:col-span-2"
            group={multiKey}
            label={keyLabel}
            hint={provider.kind === "qoder" ? null : provider.allowAnonymous && !provider.hasStoredKey ? t("اختیاری؛ بدون کلید هم کار می‌کند") : null}
            action={provider.kind === "qoder" ? (
              <a href="https://qoder.com/account/integrations" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                {t("ساخت توکن")} <ExternalLink className="size-3" />
              </a>
            ) : null}
          >
            <KeyList keys={keys} onChange={setKeys} multi={multiKey} saved={provider.hasStoredKey} savedCount={provider.keyCount || 1} label={keyLabel} />
          </Field>
        ) : null}

        {provider.acpAgent ? (
          <Field className="sm:col-span-2" group label={t("متغیرهای محیطی ایجنت")} help={t("برای ایجنت‌هایی که به‌جای ورود مرورگری با متغیر محیطی مثل OPENAI_API_KEY یا ANTHROPIC_API_KEY احراز هویت می‌شوند.")}>
            {savedAcpKeys.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {savedAcpKeys.map((k) => {
                  const gone = removedAcpKeys.has(k);
                  return (
                    <span key={k} className={`inline-flex h-8 items-center gap-1.5 rounded-md border border-border ps-2 font-mono text-[11px] ${gone ? "bg-bad/8 text-bad line-through" : "bg-muted/40"}`}>
                      <span dir="ltr">{k}</span>
                      <IconButton
                        label={gone ? t("نگه داشتن {name}", { name: k }) : t("حذف {name} در ذخیرهٔ بعدی", { name: k })}
                        tone={gone ? "muted" : "danger"}
                        className="!size-8"
                        onClick={() => setRemovedAcpKeys((prev) => { const next = new Set(prev); if (gone) next.delete(k); else next.add(k); return next; })}
                      >
                        {gone ? <RotateCcw className="size-3.5" /> : <X className="size-3.5" />}
                      </IconButton>
                    </span>
                  );
                })}
              </div>
            ) : null}
            <EnvList rows={acpEnvRows} onChange={setAcpEnvRows} />
          </Field>
        ) : null}

        {provider.hasKey && provider.keyIn === "legacy" ? (
          <Wide><p className="text-xs text-muted-foreground">{t("کلید فعلی از فایل قدیمی سرور خوانده می‌شود؛ با ثبت کلید تازه به خزانهٔ امن منتقل می‌شود.")}</p></Wide>
        ) : null}
      </Section>

      <Section title={t("مدل‌ها")} aside={off.size ? t("{n} مدل خاموش", { n: off.size.toLocaleString(locale) }) : null}>
        <Field
          className="sm:col-span-2"
          label={t("مدل پیش‌فرض")}
          action={provider.kind === "openai" && !isPlan ? (
            <Button size="sm" variant="ghost" icon={RefreshCw} busy={probingModels} onClick={probeLiveModels}>{t("خواندن مدل‌ها")}</Button>
          ) : null}
        >
          {modelList.length ? (
            <Select
              ltr
              value={model}
              onChange={(v) => { setModel(v); setOff((prev) => { const next = new Set(prev); next.delete(v.toLowerCase()); return next; }); }}
              options={[{ value: "", label: t("خودکار (پیشنهادی)") }, ...modelList.map((m) => ({ value: m.id, label: m.name || m.id }))]}
            />
          ) : (
            <TextInput ltr mono value={model} onChange={(e) => setModel(e.target.value)} placeholder={BASE_MODEL_HINT[provider.kind] || ""} />
          )}
        </Field>

        {provider.kind === "openai" ? (
          <Field className="sm:col-span-2" group label={t("عمق استدلال")}>
            <Segmented full="mobile" label={t("عمق استدلال")} value={effort || "default"} onChange={(v) => setEffort(v === "default" ? "" : v)} options={EFFORT_OPTIONS} />
          </Field>
        ) : null}

        {provider.models?.length ? (
          <Wide>
            <ModelRows
              models={provider.models}
              model={model}
              off={off}
              onToggle={toggleOff}
              showSwitch={Boolean(showModels)}
              windows={windows}
              effective={provider.contextWindowsEffective || {}}
              onWindow={(id, v) => setWindows((prev) => ({ ...prev, [id]: v }))}
              disabled={saving}
            />
          </Wide>
        ) : null}

        {showModels && groupSiblings > 0 ? (
          <Wide>
            <SwitchRow label={t("همین مدل‌های خاموش/روشن روی {n} حساب دیگر این سرویس هم", { n: groupSiblings.toLocaleString(locale) })} checked={applyToGroup} onChange={setApplyToGroup} disabled={saving} />
          </Wide>
        ) : null}

        <Wide>
          <SwitchRow
            label={t("جابه‌جایی خودکار")}
            hint={t("وقتی موتور اصلی به سقف یا خطا می‌خورد، کار به این موتور هم می‌آید.")}
            checked={auto}
            onChange={setAuto}
          />
        </Wide>
      </Section>

      <Section title={t("امنیت و شبکه")}>
        <Field
          label={t("پروکسی اختصاصی")}
          hint={isGeminiWeb ? t("فقط Gemini Web همین حساب از این خروجی می‌رود.") : t("خالی = مسیر مشترک سرور.")}
          help={isGeminiWeb ? t("با عوض‌کردن خروجی، کوکی تازه از همان آی‌پی بگیرید.") : t("ورود، تمدید توکن و همهٔ درخواست‌های این حساب فقط از این پروکسی می‌روند و به آی‌پی اصلی سرور نشت نمی‌کنند.")}
          error={badProxy ? t("آدرس پروکسی باید با http:// یا socks5:// شروع شود") : null}
        >
          <TextInput ltr mono value={proxyUrl} onChange={(e) => setProxyUrl(e.target.value)} placeholder="socks5://user:pass@127.0.0.1:1080" />
        </Field>
        <Field label={t("منطقهٔ زمانی")} hint={t("هم‌راستا با کشور پروکسی؛ خالی = ساعت سرور.")} error={badZone ? t("این منطقهٔ زمانی شناخته نیست") : null}>
          <Combobox ltr value={timezone} onChange={setTimezone} options={timeZoneOptions()} placeholder={t("مثلاً {tz}", { tz: "America/Toronto" })} />
        </Field>
      </Section>

      {provider.kind === "openai" && !isPlan ? (
        <Section collapsible open={selectedPreset === "free-openai-pool" || poolItems.length > 0} title={t("پیشرفته")} aside={poolItems.length ? t("{n} مسیر Fallback", { n: poolItems.length.toLocaleString(locale) }) : null}>
          <Field className="sm:col-span-2" group label={t("مسیرهای Fallback")} help={t("وقتی آدرس اصلی جواب نداد یا به سقف خورد، به ترتیب سراغ این آدرس‌ها می‌رود.")}>
            <ListEditor
              items={poolItems}
              onChange={setPoolItems}
              blank={{ baseUrl: "", model: "", apiKey: "", keepKey: false, prevIndex: -1 }}
              addLabel={t("مسیر دیگر")}
              render={(ep, patch) => (
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
                  <TextInput ltr mono value={ep.baseUrl} onChange={(e) => patch({ baseUrl: e.target.value })} placeholder="https://…/v1" aria-label={t("آدرس")} aria-invalid={!validUrl(ep.baseUrl) || undefined} />
                  <TextInput ltr mono value={ep.model} onChange={(e) => patch({ model: e.target.value })} placeholder={t("مدل (اختیاری)")} aria-label={t("مدل")} />
                  <SecretInput value={ep.apiKey} onChange={(v) => patch({ apiKey: v })} saved={ep.keepKey} placeholder={t("کلید (اختیاری)")} aria-label={t("کلید")} />
                </div>
              )}
            />
          </Field>
        </Section>
      ) : null}

      {probe ? <ProbeResult result={probe} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" icon={Check} busy={saving} onClick={save}>{needsTest ? t("ذخیره و آزمایش") : t("ذخیره تغییرات")}</Button>
        <Button onClick={onCancel}>{t("بستن")}</Button>
      </div>
    </div>
  );
}

// Sign in with a Claude subscription without leaving the page: three numbered steps.
function SigninStep({ n, title, active = true, done = false, children = null }) {
  return (
    <li className={`flex gap-3 transition-opacity duration-200 ${active ? "" : "opacity-60"}`}>
      <span className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums ${done ? "bg-ok/15 text-ok" : "bg-primary/10 text-primary"}`}>
        {done ? <Check className="size-3.5" /> : n.toLocaleString(locale)}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-medium leading-7">{title}</p>
        {children}
      </div>
    </li>
  );
}

// Step 1 once the sign-in page exists: open it here, copy it for whoever owns the account, or start over.
function LinkActions({ url, onCopy, onRestart }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <a href={url} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}><ExternalLink className="size-4" /> {t("باز کردن لینک")}</a>
      <Button size="sm" icon={Copy} onClick={onCopy}>{t("کپی لینک")}</Button>
      <Button size="sm" variant="ghost" icon={RotateCcw} onClick={onRestart}>{t("شروع دوباره")}</Button>
    </div>
  );
}

// The last step of a sign-in that hands back a code or a redirect address: paste it, Enter or the button sends it.
function CodePaste({ value, onChange, onSubmit, enabled, busy, placeholder, label, submitLabel = t("وصل کن") }) {
  const ready = enabled && !busy && Boolean(value.trim());
  return (
    <div className="flex gap-2">
      <TextInput ltr mono value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && ready) onSubmit(); }} disabled={!enabled} placeholder={placeholder} aria-label={label} />
      <Button variant="primary" busy={busy} disabled={!ready} onClick={onSubmit}>{submitLabel}</Button>
    </div>
  );
}

export function ClaudeSignin({ id, onDone }) {
  const [target, setTarget] = useState(null);
  const [url, setUrl] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const start = async () => {
    setBusy(true);
    setProblem("");
    try {
      const account = typeof id === "function" ? await id() : id;
      const r = await api(`/api/providers/${account}/signin`, { method: "POST" });
      setTarget(account);
      setUrl(r.url);
      setCode("");
    } catch (e) {
      setProblem(e.message);
    }
    setBusy(false);
  };
  const submit = async () => {
    setBusy(true);
    setProblem("");
    try {
      await api(`/api/providers/${target}/signin/code`, { method: "POST", body: { code: code.trim() } });
      toast.success(t("حساب Claude وصل شد"));
      onDone(target);
    } catch (e) {
      if (e.body?.restarted && e.body.url) {
        setUrl(e.body.url);
        setCode("");
        setProblem(t("ورود قبلی تمام شده بود؛ لینک تازه ساخته شد. «باز کردن لینک» یا «کپی لینک» را بزنید و کد تازه را بگذارید."));
      } else {
        setProblem(t("کد پذیرفته نشد؛ «شروع دوباره» را بزنید و کد تازه بگیرید. پاسخ Claude: {message}", { message: e.message }));
      }
    }
    setBusy(false);
  };
  const copyLink = async () => {
    if (await writeClipboard(url)) toast.success(t("لینک کپی شد"));
    else toast.error(t("کپی نشد؛ لینک را با دست انتخاب کنید"));
  };
  return (
    <div className="space-y-3 rounded-xl border bg-background p-4">
      <ol className="space-y-4">
        <SigninStep n={1} title={t("صفحهٔ ورود Claude را باز کنید")} done={Boolean(url)}>
          {url ? (
            <LinkActions url={url} onCopy={copyLink} onRestart={() => { setUrl(null); setCode(""); setProblem(""); }} />
          ) : (
            <Button variant="primary" icon={KeyRound} busy={busy} onClick={start}>{t("ورود با اکانت Claude")}</Button>
          )}
        </SigninStep>
        <SigninStep n={2} title={t("در آن صفحه وارد حساب Claude شوید و دکمهٔ تأیید (Authorize) را بزنید")} active={Boolean(url)}>
          <p className="text-xs leading-6 text-muted-foreground">{t("در پایان صفحه یک کد بلند نشان می‌دهد. همهٔ آن را کپی کنید.")}</p>
        </SigninStep>
        <SigninStep n={3} title={t("کد را این‌جا بگذارید")} active={Boolean(url)}>
          <CodePaste value={code} onChange={setCode} onSubmit={submit} enabled={Boolean(url)} busy={busy && Boolean(url)} placeholder={t("کد را این‌جا بچسبانید")} label={t("کد ورود")} />
        </SigninStep>
      </ol>
      {problem ? <p className="rounded-lg bg-bad/10 px-3 py-2 text-xs leading-6 text-bad" role="alert">{problem}</p> : null}
      <p className="border-t pt-3 text-xs leading-6 text-muted-foreground">
        {t("اشتراک مال شخص دیگری است؟ «کپی لینک» را برای خودش بفرستید؛ او لینک را باز می‌کند، وارد می‌شود و کدِ آخر را برایتان می‌فرستد. این لینک و کد فقط چند دقیقه کار می‌کنند و فقط باید به صاحب اشتراک برسند.")}
      </p>
    </div>
  );
}

const PLAN_COPY = {
  codex: {
    button: t("ورود با حساب ChatGPT"),
    open: t("صفحهٔ ورود OpenAI را باز کنید"),
    enter: t("وارد حساب ChatGPT شوید و این کد دستگاه را وارد کنید"),
    hint: t("اگر OpenAI گفت ورود با کد دستگاه بسته است: در ChatGPT به Settings ← Security بروید و «Device code authorization for Codex» را روشن کنید."),
  },
  "codex-browser": {
    button: t("ورود با حساب ChatGPT"),
    open: t("صفحهٔ ورود OpenAI را باز کنید"),
    enter: t("وارد حساب ChatGPT شوید؛ در پایان صفحه‌ای باز نمی‌شود و این طبیعی است"),
    hint: t("ورود با مرورگر برای حساب‌هایی است که ادمین workspace ورود با کد دستگاه را بسته است."),
  },
  antigravity: {
    button: t("ورود با حساب Google (باینری رسمی agy)"),
    open: t("صفحهٔ ورود Google را باز کنید"),
    enter: t("وارد حساب Google دارای اشتراک Antigravity شوید و «Allow» را بزنید"),
    hint: t("ورود و اجرای درخواست‌ها از طریق باینری رسمی Antigravity ACP انجام می‌شود."),
  },
  "antigravity-oauth": {
    button: t("ورود مستقیم Google Antigravity"),
    open: t("صفحهٔ ورود Google را باز کنید"),
    enter: t("وارد حساب Google شوید؛ در انتها آدرس کامل نوار مرورگر (localhost) یا کد را کپی کنید"),
    hint: t("هشدار: اتصال مستقیم OAuth بدون باینری رسمی agy ریسک مسدودی اکانت گوگل دارد؛ حتماً از پروکسی ثابت اختصاصی استفاده کنید."),
  },
  "google-ultra": {
    button: t("ورود با حساب Google (AI Ultra)"),
    open: t("صفحهٔ ورود Google را باز کنید"),
    enter: t("با حسابی که پلن Google AI Ultra دارد وارد شوید و دسترسی را تأیید کنید"),
    hint: t("درخواست‌های این پلن طبق شرایط سرویس‌های رایگان گوگل ثبت می‌شوند و ممکن است افراد آن‌ها را بخوانند؛ برای کد یا دادهٔ محرمانه به کار نبرید."),
  },
  "gemini-cli": {
    button: t("ورود مستقیم Google Gemini CLI"),
    open: t("صفحهٔ ورود Google را باز کنید"),
    enter: t("وارد حساب Google شوید؛ پس از هدایت به localhost، آدرس کامل نوار مرورگر یا کد را کپی کنید"),
    hint: t("این روش مستقیماً از سهمیهٔ OAuth کلاینت Gemini CLI استفاده می‌کند؛ تنظیم آی‌پی ثابت اختصاصی توصیه می‌شود."),
  },
  copilot: {
    button: t("ورود با حساب GitHub Copilot"),
    open: t("صفحهٔ تأیید دستگاه GitHub را باز کنید"),
    enter: t("وارد GitHub شوید و کد ۸ رقمی زیر را وارد کنید"),
    hint: t("نیازمند اشتراک فعال GitHub Copilot روی اکانت گیت‌هاب است."),
  },
  kimi: {
    button: t("ورود با حساب Kimi (.com)"),
    open: t("صفحهٔ ورود Kimi را باز کنید"),
    enter: t("در صفحهٔ Kimi وارد شوید و کد دستگاه را تأیید کنید"),
    hint: t("اتصال مستقیم به اشتراک Kimi Coding؛ پس از تأیید در مرورگر به‌طور خودکار وصل می‌شود."),
  },
  "kimi-ai": {
    button: t("ورود با حساب Kimi Global (.ai)"),
    open: t("صفحهٔ ورود Kimi Global را باز کنید"),
    enter: t("در صفحهٔ Kimi.ai وارد شوید و کد دستگاه را تأیید کنید"),
    hint: t("نسخهٔ بین‌المللی Kimi Coding (auth.kimi.ai)."),
  },
  meta: {
    button: t("ورود با حساب Meta Muse"),
    open: t("صفحهٔ تأیید دستگاه Meta AI را باز کنید"),
    enter: t("وارد حساب Meta شوید و کد دستگاه زیر را ثبت کنید"),
    hint: t("دسترسی به مدل‌های Llama / Muse از طریق احراز هویت دستگاهی Meta."),
  },
  xai: {
    button: t("ورود با حساب xAI (Grok)"),
    open: t("صفحهٔ ورود xAI را باز کنید"),
    enter: t("وارد حساب xAI شوید و کد دستگاه را تأیید کنید"),
    hint: t("احراز هویت OAuth کلاینت Grok CLI برای دسترسی به مدل‌های Grok-4."),
  },
  workbuddy: {
    button: t("ورود با حساب Tencent WorkBuddy (CN)"),
    open: t("صفحهٔ ورود Tencent Copilot را باز کنید"),
    enter: t("در مرورگر وارد حساب خود شوید؛ اتصال خودکار کامل می‌شود"),
    hint: t("نسخهٔ چین Tencent WorkBuddy (copilot.tencent.com)."),
  },
  "workbuddy-ai": {
    button: t("ورود با حساب CodeBuddy Global (.ai)"),
    open: t("صفحهٔ ورود CodeBuddy را باز کنید"),
    enter: t("در مرورگر وارد حساب CodeBuddy شوید؛ اتصال خودکار کامل می‌شود"),
    hint: t("نسخهٔ جهانی Tencent CodeBuddy (codebuddy.ai)."),
  },
  trae: {
    button: t("ورود با حساب ByteDance Trae (.ai)"),
    open: t("صفحهٔ ورود Trae را باز کنید"),
    enter: t("وارد Trae شوید و پس از هدایت نهایی، آدرس کامل برگشتی (trae:// یا لینک حاوی token) را کپی کنید"),
    hint: t("گواهی دستگاه ECDSA P-256 به‌صورت خودکار برای نشست Trae ساخته و ذخیره می‌شود."),
  },
  "trae-cn": {
    button: t("ورود با حساب Trae CN (.cn)"),
    open: t("صفحهٔ ورود Trae چین را باز کنید"),
    enter: t("وارد Trae.cn شوید و لینک برگشتی نهایی را در مرحلهٔ سوم بچسبانید"),
    hint: t("نسخهٔ چین ByteDance Trae (trae.cn)."),
  },
  doubaowork: {
    button: t("دریافت کد QR ورود Doubao Work"),
    open: t("کد QR ورود Doubao را بسازید"),
    enter: t("کد QR زیر را با اپلیکیشن موبایل Doubao اسکن و تأیید کنید"),
    hint: t("نشست Doubao Work با پروتکل Samantha متصل می‌شود؛ استفاده از پروکسی ثابت توصیه می‌شود."),
  },
  mimo: {
    button: t("ورود با حساب Xiaomi (MiMo)"),
    open: t("صفحهٔ ورود یا QR شیائومی را باز کنید"),
    enter: t("با حساب Xiaomi وارد شوید یا کد QR را با اپ Xiaomi اسکن کنید"),
    hint: t("حساب رایگان Xiaomi MiMo (مدل‌های MiMo Pro و Flash با کانتکست ۱ میلیون) در پروفایل ایزوله و بدون دسترسی به اسرار پروژه اجرا می‌شود."),
  },
  acp: {
    button: t("ورود با حساب ایجنت"),
    open: t("صفحهٔ ورود ایجنت را باز کنید"),
    enter: t("در صفحهٔ باز شده وارد حساب خودتان شوید و تأیید کنید؛ خودش وصل می‌شود"),
    hint: t("این ایجنت از رجیستری رسمی ACP می‌آید و با برنامهٔ خودش وارد می‌شود. شرایط استفادهٔ فروشنده دربارهٔ استفادهٔ خودکار را پیش از اتصال حساب بخوانید."),
  },
};

// Codex / Antigravity subscriptions: run them on the vendor's own program (the sign-in and the calls are
// the vendor's, the way the providers' terms expect) instead of Griffin's direct calls. Switching signs in again.
function TransportToggle({ provider, onDone }) {
  const cli = provider.transport === "cli";
  const [busy, setBusy] = useState(false);
  const program = "codex";
  const flip = async (next) => {
    setBusy(true);
    try {
      await api(`/api/providers/${provider.id}`, { method: "PATCH", body: { transport: next ? "cli" : "direct" } });
      toast.success(next ? t("حالا با برنامهٔ رسمی اجرا می‌شود؛ دوباره وارد شوید") : t("به اتصال مستقیم برگشت؛ دوباره وارد شوید"));
      onDone?.(provider.id);
    } catch (e) {
      toast.error(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };
  return <SwitchRow label={`${t("اجرا با برنامهٔ رسمی")} (${program})`} hint={t("ورود و درخواست‌ها را خود برنامه انجام می‌دهد.")} checked={cli} busy={busy} onChange={flip} />;
}

const PASTE_PLANS = new Set(["antigravity", "antigravity-oauth", "gemini-cli", "google-ultra", "trae", "trae-cn"]);

export function PlanSignin({ id, plan, signedIn = false, onDone }) {
  const [target, setTarget] = useState(null);
  const [flow, setFlow] = useState(null);
  const copy = (flow?.url && plan === "codex" ? PLAN_COPY["codex-browser"] : PLAN_COPY[plan]) || PLAN_COPY.codex;
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const name = PLAN_LABEL[plan] || plan;

  useEffect(() => {
    if (!target || flow?.status !== "pending") return undefined;
    let live = true;
    const timer = setInterval(async () => {
      const r = await api(`/api/providers/${target}/plan-signin`).catch(() => null);
      if (!live || !r) return;
      if (r.status === "ready") {
        setFlow(r);
        toast.success(t("حساب {name} وصل شد", { name }));
        onDone(target);
      } else if (r.status === "failed") {
        setFlow(null);
        setProblem(r.error || t("ورود انجام نشد؛ دوباره شروع کنید."));
      } else if (r.qrImage && r.qrImage !== flow?.qrImage) {
        setFlow((prev) => ({ ...prev, ...r }));
      }
    }, 2_800);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [plan, target, flow?.status, flow?.qrImage]);

  const start = async (method = "") => {
    setBusy(true);
    setProblem("");
    try {
      const account = typeof id === "function" ? await id() : id;
      const r = await api(`/api/providers/${account}/plan-signin`, { method: "POST", body: method ? { method } : {} });
      setTarget(account);
      setFlow(r);
      setCode("");
      if (r?.status === "ready") {
        toast.success(t("حساب {name} وصل شد", { name }));
        onDone(account);
      } else if (r?.status === "failed") {
        setFlow(null);
        setProblem(r.error || t("ورود انجام نشد؛ دوباره شروع کنید."));
      }
    } catch (e) {
      setProblem(e.message);
    }
    setBusy(false);
  };
  const submit = async () => {
    setBusy(true);
    setProblem("");
    try {
      const r = await api(`/api/providers/${target}/plan-signin/code`, { method: "POST", body: { code: code.trim() } });
      setFlow(r);
      if (r?.status === "ready") {
        toast.success(t("حساب {name} وصل شد", { name }));
        onDone(target);
      }
    } catch (e) {
      setProblem(e.message);
    }
    setBusy(false);
  };
  const restart = () => {
    if (target) api(`/api/providers/${target}/plan-signin`, { method: "DELETE" }).catch(() => {});
    setFlow(null);
    setCode("");
    setProblem("");
  };
  const copyText = async (text, done) => {
    if (await writeClipboard(text)) toast.success(done);
    else toast.error(t("کپی نشد؛ با دست انتخاب کنید"));
  };
  const started = Boolean(flow && flow.status !== "idle");
  const link = flow?.verificationUrl || flow?.url || null;
  const needsPaste = Boolean(flow?.needsCodePaste || PASTE_PLANS.has(plan));
  return (
    <div className="space-y-3 rounded-xl border bg-background p-4">
      {signedIn && !started ? <p className="text-xs leading-6 text-muted-foreground">{t("این حساب وصل است. برای ورود با حساب دیگر دوباره وارد شوید.")}</p> : null}
      <ol className="space-y-4">
        <SigninStep n={1} title={copy.open} done={started}>
          {started && link ? (
            <LinkActions url={link} onCopy={() => copyText(link, t("لینک کپی شد"))} onRestart={restart} />
          ) : started ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-ok">{t("نشست ورود آماده شد")}</span>
              <Button size="sm" variant="ghost" icon={RotateCcw} onClick={restart}>{t("شروع دوباره")}</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" busy={busy} onClick={() => start()}>
                {busy ? null : <EngineLogo id={engineLogoId({ plan }) || plan} className="size-4" bare />} {copy.button}
              </Button>
              {plan === "codex" ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => start("browser")}>{t("ورود با مرورگر")}</Button> : null}
            </div>
          )}
        </SigninStep>
        <SigninStep n={2} title={copy.enter} active={started}>
          {flow?.userCode ? (
            <div className="flex flex-wrap items-center gap-2">
              <span dir="ltr" className="rounded-lg border bg-muted/40 px-3 py-1.5 font-mono text-base font-semibold tracking-widest">{flow.userCode}</span>
              <Button size="sm" icon={Copy} onClick={() => copyText(flow.userCode, t("کد کپی شد"))}>{t("کپی کد")}</Button>
            </div>
          ) : null}
          {plan === "codex" && flow?.userCode ? (
            <p className="text-xs leading-6 text-muted-foreground">
              {t("OpenAI گفت ورود با کد دستگاه بسته است؟")}{" "}
              <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" disabled={busy} onClick={() => start("browser")}>{t("با مرورگر وارد شوید")}</button>
            </p>
          ) : null}
          {flow?.qrImage ? (
            <div className="flex flex-col items-start gap-2">
              <img src={flow.qrImage} alt="QR Code" className="size-44 rounded-xl border bg-white p-2 object-contain shadow-xs" />
              {flow.hint ? <p className="text-xs text-muted-foreground">{flow.hint}</p> : null}
            </div>
          ) : plan === "mimo" && started ? (
            <p className="text-xs leading-6 text-muted-foreground">{t("در صفحهٔ شیائومی کد QR یا نام کاربری را تأیید کنید؛ اتصال خودکار کامل می‌شود.")}</p>
          ) : flow?.hint && !needsPaste ? (
            <p className="text-xs leading-6 text-muted-foreground">{flow.hint}</p>
          ) : null}
        </SigninStep>
        {plan === "acp" ? (
          <SigninStep n={3} title={flow?.status === "ready" ? t("وصل شد") : t("منتظر تأیید در صفحهٔ ورود")} active={started} done={flow?.status === "ready"}>
            {flow?.status === "pending" ? <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> {t("بعد از وارد شدن در صفحهٔ ورود، خودش وصل می‌شود؛ نیازی به کپی کردن لینک نیست.")}</p> : null}
            {flow?.status === "pending" ? (
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t("اگر ایجنت کد یا آدرس صفحه خواست")}</summary>
                <div className="mt-2">
                  <CodePaste value={code} onChange={setCode} onSubmit={submit} enabled busy={busy} placeholder="…" label={t("کد یا لینک تأیید")} />
                </div>
              </details>
            ) : null}
          </SigninStep>
        ) : needsPaste ? (
          <SigninStep n={3} title={t("آدرس نهایی نوار مرورگر یا کد تأیید را اینجا بچسبانید")} active={started}>
            {flow?.hint ? <p className="text-xs leading-6 text-muted-foreground">{flow.hint}</p> : null}
            <CodePaste value={code} onChange={setCode} onSubmit={submit} enabled={started} busy={busy && started} placeholder={t("http://localhost:.../?code=... یا کد تأیید")} label={t("کد یا لینک تأیید")} />
          </SigninStep>
        ) : (
          <SigninStep n={3} title={flow?.status === "ready" ? t("وصل شد") : t("منتظر تأیید حساب در مرورگر")} active={started} done={flow?.status === "ready"}>
            {flow?.status === "pending" ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                {t("به‌محض تأیید در صفحهٔ سرویس‌دهنده، اتصال به‌صورت خودکار کامل می‌شود.")}
              </p>
            ) : null}
          </SigninStep>
        )}
      </ol>
      {problem ? <p className="rounded-lg bg-bad/10 px-3 py-2 text-xs leading-6 text-bad" role="alert">{problem}</p> : null}
      <p className="border-t pt-3 text-xs leading-6 text-muted-foreground">{copy.hint}</p>
    </div>
  );
}

const MINT_COPY = {
  "zcode-zai": {
    name: "ZCode (Z.ai)",
    logo: "zai",
    button: t("ورود با اکانت Z.ai و صدور خودکار کلید"),
    open: t("صفحهٔ ورود ZCode (Z.ai) را باز کنید"),
    enter: t("وارد حساب Z.ai شوید و اجازهٔ دسترسی بدهید؛ کلید API و سهمیهٔ ریست خودکار ثبت می‌شوند"),
    hint: t("با یک بار ورود، کلید Coding Plan از پروژهٔ شخصی یا تیمی حساب شما صادر شده و کارت‌های ریست ۵ ساعته/هفتگی هم فعال می‌شوند."),
  },
  "zcode-bigmodel": {
    name: "ZCode (BigModel CN)",
    logo: "zai",
    button: t("ورود با اکانت BigModel و صدور کلید"),
    open: t("صفحهٔ ورود ZCode (BigModel) را باز کنید"),
    enter: t("وارد حساب BigModel.cn شوید و تأیید کنید؛ کلید API خودکار ساخته و ذخیره می‌شود"),
    hint: t("مخصوص حساب‌های Zhipu BigModel چین (bigmodel.cn)."),
  },
  stepcode: {
    name: "StepCode (CN)",
    logo: "stepcode",
    button: t("ورود با اکانت StepFun CN و صدور کلید"),
    open: t("صفحهٔ ورود StepCode چین را باز کنید"),
    enter: t("در platform.stepfun.com وارد شوید و تأیید کنید"),
    hint: t("کلید اختصاصی step_plan به‌صورت خودکار صادر و در خزانه ذخیره می‌شود."),
  },
  "stepcode-oversea": {
    name: "StepCode Global",
    logo: "stepcode",
    button: t("ورود با اکانت StepFun Global و صدور کلید"),
    open: t("صفحهٔ ورود StepCode Global را باز کنید"),
    enter: t("در platform.stepfun.ai وارد شوید و تأیید کنید"),
    hint: t("کلید اختصاصی step_plan_oversea به‌صورت خودکار صادر و در خزانه ذخیره می‌شود."),
  },
  openrouter: {
    name: "OpenRouter",
    logo: "openrouter",
    button: t("ورود با اکانت OpenRouter (PKCE)"),
    open: t("صفحهٔ ساخت کلید OpenRouter را باز کنید"),
    enter: t("در OpenRouter اجازهٔ ساخت کلید بدهید و آدرس نهایی مرورگر (?code=...) را کپی کنید"),
    hint: t("کلید API مستقیم از طریق پروتکل رسمی OAuth PKCE صادر می‌شود و نیازی به کپی دستی کلید از پنل نیست."),
  },
  qoder: {
    name: "Qoder",
    logo: "qoder",
    button: t("ورود مستقیم با اکانت Qoder (.com)"),
    open: t("صفحهٔ ورود Qoder را باز کنید"),
    enter: t("در مرورگر حساب Qoder خود را انتخاب و تأیید کنید"),
    hint: t("با استفاده از jobToken رسمی Qoder Agent SDK متصل می‌شود و توکن نشست را خودکار تمدید می‌کند (بدون نیاز به ساخت PAT دستی)."),
  },
  "qoder-cn": {
    name: "Qoder CN",
    logo: "qoder",
    button: t("ورود مستقیم با اکانت Qoder CN (.cn)"),
    open: t("صفحهٔ ورود Qoder.cn را باز کنید"),
    enter: t("در مرورگر حساب Qoder چین خود را انتخاب و تأیید کنید"),
    hint: t("مخصوص حساب‌های Qoder نسخهٔ چین (qoder.cn / openapi.qoder.com.cn)."),
  },
};

export function OAuthMintSignin({ id, method: initialMethod = "zcode-zai", allowQoderSiteSwitch = false, signedIn = false, onDone }) {
  const [method, setMethod] = useState(initialMethod);
  const [target, setTarget] = useState(null);
  const [flow, setFlow] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!allowQoderSiteSwitch) setMethod(initialMethod);
  }, [initialMethod, allowQoderSiteSwitch]);

  const copy = MINT_COPY[method] || MINT_COPY["zcode-zai"];

  useEffect(() => {
    if (!target || flow?.status !== "pending") return undefined;
    let live = true;
    const timer = setInterval(async () => {
      const r = await api(`/api/providers/${target}/oauth-mint`).catch(() => null);
      if (!live || !r) return;
      if (r.status === "ready") {
        setFlow(r);
        toast.success(t("حساب {name} با موفقیت متصل شد", { name: copy.name }));
        onDone?.(target);
      } else if (r.status === "failed") {
        setFlow(null);
        setProblem(r.error || t("ورود انجام نشد؛ دوباره تلاش کنید."));
      }
    }, 2_500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [target, flow?.status, copy.name]);

  const start = async () => {
    setBusy(true);
    setProblem("");
    try {
      const account = typeof id === "function" ? await id() : id;
      const r = await api(`/api/providers/${account}/oauth-mint`, { method: "POST", body: { method } });
      setTarget(account);
      setFlow(r);
      setCode("");
      if (r?.status === "ready") {
        toast.success(t("حساب {name} با موفقیت متصل شد", { name: copy.name }));
        onDone?.(account);
      }
    } catch (e) {
      setProblem(e.message);
    }
    setBusy(false);
  };

  const submit = async () => {
    setBusy(true);
    setProblem("");
    try {
      const r = await api(`/api/providers/${target}/oauth-mint/code`, { method: "POST", body: { code: code.trim() } });
      setFlow(r);
      if (r?.status === "ready") {
        toast.success(t("حساب {name} با موفقیت متصل شد", { name: copy.name }));
        onDone?.(target);
      }
    } catch (e) {
      setProblem(e.message);
    }
    setBusy(false);
  };

  const restart = () => {
    if (target) api(`/api/providers/${target}/oauth-mint`, { method: "DELETE" }).catch(() => {});
    setFlow(null);
    setCode("");
    setProblem("");
  };

  const copyText = async (text, done) => {
    if (await writeClipboard(text)) toast.success(done);
    else toast.error(t("کپی نشد؛ با دست انتخاب کنید"));
  };
  const started = Boolean(flow && flow.status !== "idle");
  const link = flow?.url || null;

  return (
    <div className="space-y-3 rounded-xl border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("ورود سریع با اکانت")} <bdi dir="ltr">{copy.name}</bdi></span>
        {allowQoderSiteSwitch && !started ? (
          <Segmented label={t("نسخهٔ Qoder")} value={method} onChange={setMethod} options={[{ value: "qoder", label: "Qoder (.com)" }, { value: "qoder-cn", label: "Qoder CN (.cn)" }]} />
        ) : null}
      </div>
      {signedIn && !started ? (
        <p className="text-xs leading-6 text-muted-foreground">{t("کلید/نشست این حساب ذخیره شده است؛ در صورت نیاز به تمدید یا تعویض اکانت می‌توانید دوباره وارد شوید.")}</p>
      ) : null}
      <ol className="space-y-4">
        <SigninStep n={1} title={copy.open} done={started}>
          {started && link ? (
            <LinkActions url={link} onCopy={() => copyText(link, t("لینک کپی شد"))} onRestart={restart} />
          ) : (
            <Button variant="primary" busy={busy} onClick={start}>
              {busy ? null : <EngineLogo id={copy.logo} className="size-4" bare />} {copy.button}
            </Button>
          )}
        </SigninStep>
        <SigninStep n={2} title={copy.enter} active={started}>
          {flow?.hint ? <p className="text-xs leading-6 text-muted-foreground">{flow.hint}</p> : null}
        </SigninStep>
        {flow?.needsCodePaste ? (
          <SigninStep n={3} title={t("آدرس برگشتی مرورگر (حاوی ?code=...) یا کد را اینجا بگذارید")} active={started}>
            <CodePaste value={code} onChange={setCode} onSubmit={submit} enabled={started} busy={busy && started} placeholder="http://127.0.0.1:.../?code=..." label={t("کد یا لینک تأیید")} submitLabel={t("تأیید و ساخت کلید")} />
          </SigninStep>
        ) : (
          <SigninStep n={3} title={flow?.status === "ready" ? t("متصل شد") : t("منتظر تأیید در مرورگر")} active={started} done={flow?.status === "ready"}>
            {flow?.status === "pending" ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                {t("پس از تأیید در صفحهٔ بازشده، کلید یا توکن به‌صورت خودکار دریافت و ذخیره می‌شود.")}
              </p>
            ) : null}
          </SigninStep>
        )}
      </ol>
      {problem ? <p className="rounded-lg bg-bad/10 px-3 py-2 text-xs leading-6 text-bad" role="alert">{problem}</p> : null}
      <p className="border-t pt-3 text-xs leading-6 text-muted-foreground">{copy.hint}</p>
    </div>
  );
}
