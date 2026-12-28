import { humanModelName, modelMatches, modelName } from "../model-names.js";
import { useEffect, useRef, useState } from "react";
import { EngineLogo, engineLogoId, engineIconSrc } from "./EngineLogo.jsx";
import { ENGINE_LOGOS } from "../engine-logos.js";
import { createPortal, flushSync } from "react-dom";
import { ContextMenu, Popover } from "radix-ui";
import { Command } from "cmdk";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Pin, PinOff, RefreshCw, SlidersHorizontal, ArrowRightLeft, Check, ChevronDown, Search, ChevronLeft, ChevronRight, ChevronsUpDown, CircleHelp, FilePen, Hand, Infinity as InfinityIcon, Layers, List, ListTree, Moon, Plus, Sparkles, Sun, Bot } from "lucide-react";
import { toast } from "sonner";
import { api, refreshPolled, usePolling } from "../api.js";
import { useFlag, useLook } from "../ui-prefs.js";
import { NovaSheet, useIsMobile } from "./NovaSheet.jsx";
import { agentMeta, PROVIDER_META } from "../brand.js";
import { DEFAULT_EFFORT, clampEffort, isHeavyModel, modelHeld } from "../model-policy.js";
import { isMember } from "../auth-me.js";
import { askConfirm } from "../dialog.jsx";
import { locale, t, isRtl } from "../i18n.js";

// Interactive access is selected here for every provider.
export const MODES = [
  { value: "auto", label: t("خودکار"), icon: Sparkles, hint: t("مثل قبل: همه‌چیز را انجام می‌دهد؛ فقط کارهای حساس (گارد و بازبین) از شما پرسیده می‌شود (پیش‌فرض)") },
  { value: "ask", label: t("دستی"), icon: Hand, hint: t("قبل از هر تغییری از شما اجازه می‌گیرد") },
  { value: "edits", label: t("پذیرش ویرایش‌ها"), icon: FilePen, hint: t("ویرایش فایل‌ها بدون پرسیدن؛ بقیهٔ تغییرها با اجازهٔ شما") },
  { value: "plan", label: t("برنامه‌ریزی"), icon: ListTree, hint: t("اول نقشهٔ کار را می‌نویسد و بدون اجرای تغییر منتظر تأیید می‌ماند") },
  { value: "agent", label: t("بدون پرسیدن"), icon: InfinityIcon, hint: t("هیچ محدودیتی ندارد: بدون بازبین، بدون کارت تأیید، بدون گارد؛ فقط وقتی منظورتان روشن نیست می‌پرسد") },
];

// The doctor's report, shared by every composer and the new-chat card. It makes a real call per
// engine, so it is asked at most once per 15 minutes per page.
let doctorCache = { at: 0, promise: null };
export function loadDoctor() {
  if (isMember()) return Promise.resolve(null);
  if (!doctorCache.promise || Date.now() - doctorCache.at > 15 * 60_000) doctorCache = { at: Date.now(), promise: api("/api/doctor").catch(() => null) };
  return doctorCache.promise;
}
export function useDoctor(active = true) {
  const [report, setReport] = useState(() => (doctorCache.promise && Date.now() - doctorCache.at <= 15 * 60_000 ? null : null));
  useEffect(() => {
    if (!active && !doctorCache.promise) return undefined;
    let alive = true;
    loadDoctor().then((r) => alive && setReport(r));
    return () => {
      alive = false;
    };
  }, [active]);
  return report;
}
// Engine accounts whose key or access the provider refused (doctor cause bad_key/blocked/license): an amber dot in the model picker.
const badKeys = (report) => new Set((report?.engines || []).filter((e) => ["bad_key", "blocked", "license"].includes(e.cause)).map((e) => e.id));
const BadKeyDot = () => <span className="size-1.5 shrink-0 rounded-full bg-amber-500" role="img" aria-label={t("کلید این موتور رد شده است")} title={t("کلید این موتور رد شده است")} />;

export function AgentGlyph({ id, className = "size-8" }) {
  const meta = agentMeta(id);
  if (meta.icon) {
    return <img src={meta.icon} alt="" className={`shrink-0 rounded-[22%] ${className}`} />;
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-lg ${className}`}
      style={{ background: `${meta.color}22`, color: meta.color }}
    >
      <Bot className="size-[55%]" />
    </span>
  );
}

// The mode under the box: a small framed button with an arrow, so it reads as changeable (owner,
// 2026-10-12). In a chat it is the mode's icon; on the new-chat page (`named`) its name too. The
// menu lists both modes with what each does.
export function ModeToggle({ mode, onChange, named = false, chatId = null }) {
  const [open, setOpen] = useState(false);
  // Effective access of this chat's next run (GET /api/chats/:id/access): the menu is the one place
  // that shows it, with every automatic reason the chat runs below what its mode says.
  const access = usePolling(chatId ? `/api/chats/${chatId}/access` : null, 30_000);
  const warned = (access?.notes || []).some((n) => n.level === "warn");
  const nova = useLook() === "nova";
  const mobile = useIsMobile();
  // «حالت اجرا: فقط Bypass و Plan» (ui-prefs.js): two modes, by these names.
  const member = isMember();
  const simple = useFlag("modeSimple");
  if (simple) return <ModeMenu mode={mode} onChange={onChange} access={access} chatId={chatId} />;
  const list = member ? MODES.filter((m) => m.value !== "agent") : MODES;
  const current = list.find((m) => m.value === mode) || list.find((m) => m.value === "auto");
  const tone = (value) => (value === "plan" ? "text-amber-600 dark:text-amber-400" : "text-primary");
  const Icon = current.icon;
  if (nova && mobile) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t("حالت: {label}", { label: current.label })}
          title={`${current.label} — ${current.hint}`}
          className="group press flex h-8 shrink-0 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground transition-colors active:bg-muted"
        >
          <Icon className={`size-4 shrink-0 ${tone(current.value)}`} />
          <ChevronDown className="size-3 shrink-0 opacity-70" />
        </button>
        <NovaSheet open={open} onOpenChange={setOpen} title={t("حالت اجرا")}>
          <div className="space-y-1">
            {list.map((m) => (
              <button
                key={m.value}
                type="button"
                onClick={() => { onChange(m.value); setOpen(false); }}
                className="flex min-h-[54px] w-full items-start gap-3 rounded-xl px-3.5 py-3 text-start active:bg-muted"
              >
                <m.icon className={`mt-0.5 size-[18px] shrink-0 ${tone(m.value)}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium text-foreground">{m.label}</span>
                  <span className="block text-xs leading-5 text-muted-foreground">{m.hint}</span>
                </span>
                {mode === m.value ? <Check className="mt-1 size-4 shrink-0 text-primary" /> : null}
              </button>
            ))}
            <AccessPanel access={access} chatId={chatId} />
          </div>
        </NovaSheet>
      </>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t("حالت: {label}", { label: current.label })}
          title={`${current.label} — ${current.hint}`}
          className="group press flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
        >
          <Icon className={`size-4 shrink-0 ${tone(current.value)}`} />
          {warned ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" role="img" aria-label={t("دسترسی این چت خودکار محدود شده")} /> : null}
          {named ? <SwapText text={current.label} className="text-foreground" /> : null}
          <ChevronDown className="size-3 shrink-0 opacity-70 transition-transform duration-200 group-data-[state=open]:rotate-180" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" side="top" sideOffset={8} collisionPadding={16} className={`${MENU} p-1`}>
          {list.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => {
                onChange(m.value);
                setOpen(false);
              }}
              className="g-menu-row flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-start hover:bg-muted"
            >
              <m.icon className={`mt-0.5 size-4 shrink-0 ${tone(m.value)}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px]">{m.label}</span>
                <span className="block text-xs leading-5 text-muted-foreground">{m.hint}</span>
              </span>
              {mode === m.value ? <Check className="mt-0.5 size-3.5 shrink-0 text-primary" /> : null}
            </button>
          ))}
          <AccessPanel access={access} chatId={chatId} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// What this chat can really do right now, under the modes: the engine and its tier, and each
// automatic limit with its reason (isolated engine, shell closed by someone else's words, reroute).
// The reasons are written out (they used to sit in a tooltip, which a phone never shows), and the
// owner can open the shell of a chat closed by someone else's words in one click (after a confirm):
// the login-cookie route /api/chats/:id/access/unlock (a script's bearer token is refused there).
function AccessPanel({ access, chatId = null }) {
  const [busy, setBusy] = useState(false);
  if (!access) return null;
  const tier = { full: t("دسترسی کامل"), held: t("شل بسته"), isolated: t("ایزوله") }[access.tier] || access.tier;
  const notes = (access.notes || []).filter((n) => n?.text);
  const canUnlock = Boolean(chatId) && access.tier === "held" && !isMember();
  const unlock = async () => {
    const yes = await askConfirm(t("شل این گفتگو باز شود؟ متنی از دیگران (تلگرام، وب، همکار) در آن آمده؛ از این به بعد ابزارها بدون این محدودیت اجرا می‌شوند."), { yes: t("باز کن"), danger: true });
    if (!yes) return;
    setBusy(true);
    try {
      await api(`/api/chats/${chatId}/access/unlock`, { method: "POST" });
      refreshPolled(`/api/chats/${chatId}/access`);
      toast.success(t("شل این گفتگو باز شد"));
    } catch (error) {
      toast.error(t("باز نشد"), { description: String(error?.message || error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1 space-y-1.5 border-t px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-muted-foreground">{access.engine.label}{access.engine.model ? ` · ${access.engine.model}` : ""}</span>
        <span className={`shrink-0 rounded-md px-1.5 py-0.5 ${access.tier === "full" ? "bg-primary/10 text-primary" : "bg-amber-500/15 text-amber-700 dark:text-amber-400"}`}>{tier}</span>
      </div>
      {notes.length ? (
        <ul className="max-w-72 space-y-1 leading-5 text-muted-foreground">
          {notes.map((n, i) => (
            <li key={i} className={n.level === "warn" ? "text-amber-700 dark:text-amber-400" : ""}>{n.text}</li>
          ))}
        </ul>
      ) : null}
      {canUnlock ? (
        <button type="button" onClick={unlock} disabled={busy} className="press w-full rounded-lg border border-amber-500/40 px-2 py-1 text-amber-700 hover:bg-amber-500/10 disabled:opacity-60 dark:text-amber-400">
          {busy ? t("در حال باز کردن…") : t("باز کردن شل همین گفتگو")}
        </button>
      ) : null}
    </div>
  );
}

// Flag modeSimple: «Bypass permissions ▾» («Bypass» on a phone) and «Plan», each with a Persian description.
const SIMPLE_MODES = [
  { value: "agent", label: "Bypass permissions", short: "Bypass", hint: t("اجرای مستقیم؛ ابزارها بدون پرسشِ اجازه کار می‌کنند") },
  { value: "plan", label: "Plan", short: "Plan", hint: t("اول نقشه را می‌نویسد و منتظر تأیید شما می‌ماند") },
];
function ModeMenu({ mode, onChange, access = null, chatId = null }) {
  const [open, setOpen] = useState(false);
  const current = SIMPLE_MODES.find((m) => m.value === mode) || SIMPLE_MODES[0];
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="g-text-btn ltr inline-flex shrink-0 items-center gap-1 px-1 text-[13px] text-muted-foreground hover:text-foreground" aria-label={t("حالت اجرا: {label}", { label: current.label })} title={t("حالت اجرا — از منو انتخاب کنید")}>
          {current.short}<span className="max-[480px]:hidden">{current.label.slice(current.short.length)}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" side="top" sideOffset={8} collisionPadding={16} className="g-menu pop z-50 w-64 rounded-xl border bg-card p-1 shadow-xl" dir={isRtl ? "rtl" : "ltr"}>
          {SIMPLE_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => {
                onChange(m.value);
                setOpen(false);
              }}
              className="g-menu-row flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-start hover:bg-muted"
            >
              <span className="min-w-0">
                <span className="block text-[13px]">{m.label}</span>
                <span className="block text-xs text-muted-foreground">{m.hint}</span>
              </span>
              {mode === m.value ? <Check className="mt-0.5 size-3.5 shrink-0 text-primary" /> : null}
            </button>
          ))}
          <AccessPanel access={access} chatId={chatId} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Wide rectangular agent switcher — shell chrome, not a tiny chat-header pill. */
// onAdd: a last row «افزودن ایجنت» (the sidebar's picker; a colleague 2026-10-24: the menu had no way to add one).
export function AgentPicker({ agent, onChange, onAdd = null, locked = false, className = "" }) {
  const data = usePolling("/api/agents", 5 * 60_000);
  const agents = data?.agents || [];
  const [open, setOpen] = useState(false);
  const current = agents.find((a) => a.id === agent) || agents.find((a) => a.id === "griffin");
  const id = current?.id || agent || "griffin";
  const meta = agentMeta(id);
  const label = current?.label || meta.label;
  const main = agents.filter((a) => a.id === "griffin");
  const specialists = agents.filter((a) => a.id !== "griffin");

  const pick = (next) => {
    if (locked) return;
    onChange(next);
    setOpen(false);
  };

  const row = (a) => {
    const m = agentMeta(a.id);
    const selected = id === a.id;
    return (
      <Command.Item
        key={a.id}
        value={`${a.label} ${a.id}`}
        onSelect={() => pick(a.id)}
        className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm data-[selected=true]:bg-muted"
      >
        <AgentGlyph id={a.id} className="size-8" />
        <span className="min-w-0 flex-1 truncate text-start font-medium" dir="auto">{a.label}</span>
        {selected ? <Check className="size-4 shrink-0" style={{ color: m.color }} /> : null}
      </Command.Item>
    );
  };

  return (
    <Popover.Root open={locked ? false : open} onOpenChange={locked ? undefined : setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={locked}
          title={locked ? t("تا پایان کار فعلی نمی‌شود ایجنت را عوض کرد") : t("انتخاب ایجنت")}
          className={`g-agent-picker press flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl border bg-background px-3 text-start transition-colors hover:border-primary/50 data-[state=open]:border-primary/60 data-[state=open]:bg-accent/40 disabled:cursor-default disabled:opacity-80 ${className}`}
          aria-label={t("ایجنت")}
          style={{ boxShadow: open ? `0 0 0 1px ${meta.color}44` : undefined }}
        >
          <AgentGlyph id={id} className="size-7" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">{label}</span>
          {locked ? null : <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={8} className="pop z-50 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border bg-card shadow-xl">
          <Command loop className="flex flex-col">
            <Command.Input autoFocus placeholder={t("جستجوی ایجنت…")} className="border-b bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-muted-foreground" />
            <Command.List className="scrollbar-thin max-h-80 overflow-y-auto p-1">
              <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">{t("ایجنتی پیدا نشد")}</Command.Empty>
              {main.map(row)}
              {specialists.length ? (
                <>
                  <div className="my-1 border-t px-2 pb-1 pt-2 text-[11px] text-muted-foreground" dir="auto">{t("متخصص‌ها")}</div>
                  {specialists.map(row)}
                </>
              ) : null}
            </Command.List>
            {onAdd ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onAdd();
                }}
                className="press flex items-center gap-2.5 border-t px-3 py-2.5 text-start text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-dashed"><Plus className="size-4" /></span>
                {t("افزودن ایجنت")}
              </button>
            ) : null}
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const KIND_NAME = { cursor: "Cursor", claude: "Claude", openai: "OpenAI-compatible" };
const kindOfAccount = (id) => String(id || "").split("-")[0];
// The server's name for the account (its label or login email, before «@»); before the accounts load,
// the one its model rows carry — never the raw id while the menu opens (owner 2026-11-23).
function accountName(id, accounts, models = []) {
  const account = accounts.find((a) => a.id === id);
  if (account?.name) return account.name;
  if (account?.label) return String(account.label).replace(/@.*$/, "");
  const tagged = models.find((m) => m.provider === id && m.accountName)?.accountName;
  if (tagged) return tagged;
  if (PROVIDER_META[id]) return PROVIDER_META[id].label;
  const kind = kindOfAccount(id);
  return `${KIND_NAME[kind] || kind} · ${String(id).slice(kind.length + 1)}`;
}
function accountTag(account) {
  if (!account) return null;
  if (!account.enabled) return t("خاموش");
  if (!account.hasKey) return t("بی‌کلید");
  if (account.limitedUntil) return t("سقف پر");
  return null;
}
const SHOWN_PER_ACCOUNT = 5;
// The engine an unpinned chat of this agent runs on: the server's route (the agent's own provider can
// be turned off and the run moves on), else the profile (an older server without `route`).
const runsOn = (profile) => (profile?.route?.provider ? profile.route : { provider: profile?.provider, model: profile?.model });

// The model menu: this account's models first — «خودکار» (the agent's priority list),
// the account's default tagged, keys 1–9 pick — and every other account behind «مدل‌های بیشتر».
// A pick is "<account>:<model>" and moves only this chat; "" = the agent's default.
// Model and effort menus share one width and frame, like Claude's.
export const MENU = "g-menu pop z-50 w-64 max-w-[calc(100vw-2rem)] rounded-xl border bg-card shadow-xl";

// What a chat is pinned on: «provider:model» (or nothing, for «خودکار»).
const pinnedOf = (model) => {
  const text = String(model || "");
  const at = text.indexOf(":");
  return at > 0 ? { provider: text.slice(0, at), model: text.slice(at + 1) } : null;
};

// One rail entry per service, not per account (owner 2026-12-03: «همه پروایدرا رو یکی کن، اکانتا توی همون
// لیست دوم باشه»): six Antigravity logins are one «Antigravity», Claude on Anthropic and Synthetic's Claude
// endpoint are two. The key: the plan (antigravity/codex), the ACP agent, the vendor endpoint or preset, else the base URL's host.
const FAMILY_LABEL = { claude: "Claude", antigravity: "Antigravity", codex: "ChatGPT", cursor: "Cursor", qoder: "Qoder", opencode: "OpenCode", "opencode-go": "OpenCode Go", zai: "Z.ai", synthetic: "Synthetic", openrouter: "OpenRouter", openai: "OpenAI", ollama: "Ollama", mimo: "MiMo", "acp:kimi-code": "Kimi Code" };
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^(api|www)\./, "");
  } catch {
    return "";
  }
};
export function familyOf(info, id) {
  const kind = info?.kind || kindOfAccount(id);
  if (!info) return kind === "cursor" || kind === "qoder" ? kind : String(id);
  if (info.acpAgent) return `acp:${info.acpAgent}`;
  if (info.plan) return info.plan;
  if (kind === "cursor" || kind === "qoder" || kind === "opencode") return kind;
  if (kind === "claude") return info.endpoint && info.endpoint !== "custom" ? info.endpoint : info.baseUrl ? hostOf(info.baseUrl) || "claude" : "claude";
  if (info.preset && info.preset !== "openai") return info.preset;
  const host = hostOf(info.baseUrl);
  return !host || host === "openai.com" ? "openai" : host;
}
// When the account (or, for an Antigravity model, its quota pool: server `limitedPools`, model row `pool`) opens again; 0 = open now.
const limitUntil = (info, m = null) => {
  const until = Math.max(info?.limitedUntil || 0, (m?.pool && info?.limitedPools?.[m.pool]) || 0);
  return until > Date.now() ? until : 0;
};
const limitedNow = (info, m = null) => limitUntil(info, m) > 0;
// An account with one pool spent still runs the other's models: its row says which pool waits, and until when.
const poolNote = (info) =>
  Object.entries(info?.limitedPools || {})
    .filter(([, until]) => until > Date.now())
    .map(([pool, until]) => t("سقف {pool} پر تا {time}", { pool: pool === "claude" ? t("Claude و GPT") : "Gemini", time: untilText(until) }))
    .join(" · ") || null;
// The fullest window of the account's last plan reading (server `usage.rows`, the Engines card's bars), or null.
const usedPercent = (info) => {
  const pcts = (info?.usage?.rows || []).map((r) => Number(r.percent)).filter(Number.isFinite);
  return pcts.length ? Math.round(Math.max(...pcts)) : null;
};
const brokenInfo = (info) => Boolean(info?.blocked || info?.licenseRequired || info?.state === "auth" || info?.state === "credit");
const accountIssueTag = (info) => {
  if (!info) return null;
  if (info.licenseRequired) return t("مجوز آنتی‌گرویتی تأیید نشد");
  if (info.blocked) return t("دسترسی حساب مسدود است");
  if (info.state === "auth") return t("نیاز به ورود دوباره");
  if (info.state === "credit") return t("اعتبار تمام شده");
  return null;
};
function untilText(ms) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(locale, sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}
function FamilyMark({ logo, account, label }) {
  const initial = <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground/10 text-[11px] font-semibold text-foreground">{String(label || "?").slice(0, 1).toUpperCase()}</span>;
  // The mark in the 16px of a 20px box, like the lucide glyphs beside it («خودکار», «همه»), so every rail
  // entry has the same visual size and the same gap to its label.
  return <EngineLogo id={logo} iconSrc={engineIconSrc(account)} fallback={initial} className="size-5 p-0.5" bare />;
}

// Claude's own words under the box in English; the Persian UI says them in Persian.
const EFFORT_SHORT_EN = { low: "Low", medium: "Medium", high: "High", xhigh: "Xhigh", max: "Max" };
const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
const isDeepByName = (id) => isHeavyModel(id) || /gpt-?6\.\d+-astra|gpt-?5(?:\.\d+)?-pro|\bo[134]-pro\b|ultra|heavy/i.test(String(id || ""));

function orbitLevel(score, ceiling = 65) {
  if (score == null) return 0;
  const r = score / Math.max(40, ceiling);
  if (r >= 0.84) return 4;
  if (r >= 0.7) return 3;
  if (r >= 0.53) return 2;
  return 1;
}

function modelGroupId(id, score, ceiling = 65) {
  if (isDeepByName(id)) return "deep";
  if (score == null) return "other";
  const r = score / Math.max(40, ceiling);
  if (r >= 0.83) return "deep";
  if (r >= 0.61) return "daily";
  return "fast";
}

function OrbitGlyph({ score, id, ceiling = 65 }) {
  if (score == null) return null;
  const lvl = orbitLevel(score, ceiling);
  const grp = modelGroupId(id, score, ceiling);
  const tone = grp === "deep" ? "text-emerald-600 dark:text-emerald-400" : grp === "daily" ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground";
  return (
    <span className={`inline-flex size-5 shrink-0 items-center justify-center ${tone}`} aria-label={t("سطح {n} از ۴", { n: lvl.toLocaleString(locale) })}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <circle cx="9" cy="9" r="7.4" fill="none" stroke="currentColor" strokeWidth={lvl >= 3 ? "1.35" : "1.15"} opacity={lvl === 4 ? "0.95" : lvl === 3 ? "0.48" : "0.18"} />
        <circle cx="9" cy="9" r="4.6" fill="none" stroke="currentColor" strokeWidth={lvl >= 2 ? "1.45" : "1.15"} opacity={lvl >= 3 ? "0.95" : lvl === 2 ? "0.7" : "0.22"} />
        <circle cx="9" cy="9" r={lvl === 4 ? "2.4" : "1.9"} fill="currentColor" />
      </svg>
    </span>
  );
}

function ModelScoreTooltip({ tip, ceiling, sameRank }) {
  if (!tip?.entry || !tip?.rect || typeof document === "undefined") return null;
  const { entry, rect } = tip;
  const score = entry.m?.score;
  if (score == null) return null;
  const lvl = orbitLevel(score, ceiling);
  const scores = entry.m?.scores;
  const resolved = entry.m?.scoreEffortResolved;
  const capped = Boolean(entry.m?.scoreCappedAtMax);
  const heavy = isDeepByName(entry.id);
  const eq = sameRank(score) && !entry.selected;
  const fa = (n) => Number(n).toLocaleString(locale);
  const width = 272;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2));
  const above = rect.top > 135;
  const top = above ? rect.top - 10 : rect.bottom + 10;

  return createPortal(
    <div
      dir={isRtl ? "rtl" : "ltr"}
      role="tooltip"
      className="pointer-events-none fixed z-[80] w-[17rem] rounded-xl border bg-card p-2.5 text-xs text-card-foreground shadow-xl"
      style={{ left, top, transform: above ? "translateY(-100%)" : "none" }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">{t("سطح {n} از ۴", { n: fa(lvl) })}</span>
        <span className="tabular-nums text-[11px] text-muted-foreground">{t("امتیاز {n} از ۱۰۰", { n: fa(score) })}</span>
      </div>
      {scores?.fixed != null ? (
        <div dir="ltr" className="mt-1.5 flex flex-wrap gap-1">
          <span className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-primary tabular-nums">
            <span>{t("ثابت")}</span>
            <span>{scores.fixed}</span>
          </span>
        </div>
      ) : scores ? (
        <div dir="ltr" className="mt-1.5 flex flex-wrap gap-1">
          {EFFORT_ORDER.filter((ef) => scores[ef] != null).map((ef) => {
            const active = ef === resolved;
            return (
              <span
                key={ef}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] tabular-nums ${
                  active
                    ? "border-primary/40 bg-primary/15 font-semibold text-primary"
                    : "border-border bg-muted/60 text-muted-foreground"
                }`}
              >
                <span>{EFFORT_SHORT_EN[ef]}</span>
                <span>{scores[ef]}</span>
              </span>
            );
          })}
        </div>
      ) : null}
      {capped && resolved && EFFORT_SHORT_EN[resolved] ? (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>{t("بیشترین سطح این مدل:")}</span>
          <span dir="ltr" className="rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">{EFFORT_SHORT_EN[resolved]}</span>
        </div>
      ) : null}
      {heavy ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-amber-500" />
          <span>{t("مدل سنگین (مناسب کارهای عمیق)")}</span>
        </p>
      ) : null}
      {eq ? (
        <p className="mt-1 flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
          <span>{t("جایگزین هم‌رده هنگام سقف")}</span>
        </p>
      ) : null}
    </div>,
    document.body,
  );
}

const pickerPrefsKey = "griffin.modelPickerMenu";
const emptyPickerPrefs = { favorites: [], hidden: [], order: [] };
let pickerPrefs = emptyPickerPrefs;
try {
  const saved = JSON.parse(localStorage.getItem(pickerPrefsKey));
  pickerPrefs = Object.fromEntries(Object.keys(emptyPickerPrefs).map((key) => [
    key, Array.isArray(saved?.[key]) ? saved[key].filter((value) => typeof value === "string") : [],
  ]));
} catch {}

function PickerContext({ children, actions, onOpen }) {
  return (
    <ContextMenu.Root modal={false} onOpenChange={(open) => { if (open) onOpen(); }}>
      <ContextMenu.Trigger asChild onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        event.stopPropagation();
        const target = event.currentTarget;
        const rect = target.getBoundingClientRect();
        target.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.bottom,
        }));
      }}>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content data-picker-context dir={document.documentElement.dir || "ltr"} className="g-menu z-[100] min-w-44 rounded-lg border bg-card p-1 text-sm text-foreground shadow-xl" collisionPadding={8}>
          {actions.map(({ label, icon: Icon, run, disabled }) => (
            <ContextMenu.Item key={label} disabled={disabled} onSelect={run} className="flex min-h-9 cursor-default items-center gap-2 rounded-md px-2 outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-40 max-sm:min-h-11">
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export function ModelPicker({ model, onChange, agent = "griffin", compact = false, icons = false, footer = null, mobileFooter = null, effort = "", onEffortChange = null, route = null }) {
  const agentData = usePolling("/api/agents", 60_000);
  const profile = agentData?.agents?.find((a) => a.id === agent);
  // The score is read at the chat's effort (the server falls back to medium; high efforts beyond a model's cap use its max).
  const scoreEffort = EFFORT_ORDER.includes(effort) ? effort : "medium";
  const data = usePolling(`/api/models?provider=all&effort=${scoreEffort}`, 10 * 60_000);
  const models = (data?.models || []).filter((m) => m.id !== "default");
  const ceiling = data?.scoreCeiling || 65;
  const [prefs, setPrefs] = useState(() => pickerPrefs);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const sync = () => setPrefs(pickerPrefs);
    window.addEventListener("griffin:picker-prefs", sync);
    return () => window.removeEventListener("griffin:picker-prefs", sync);
  }, []);
  const savePrefs = (patch) => {
    pickerPrefs = { ...pickerPrefs, ...patch };
    try { localStorage.setItem(pickerPrefsKey, JSON.stringify(pickerPrefs)); } catch {}
    window.dispatchEvent(new Event("griffin:picker-prefs"));
  };
  const entryKey = (family, id) => JSON.stringify([family, id]);
  const toggleFavorite = (key) => savePrefs({
    favorites: prefs.favorites.includes(key) ? prefs.favorites.filter((id) => id !== key) : [...prefs.favorites, key],
  });
  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ kind: "models", account: null });
  const accounts = usePolling("/api/providers", 60_000)?.providers || [];
  const [showOlder, setShowOlder] = useState(false);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const [picked, setPicked] = useState({}); // the account chosen per service, while the page lives
  const [acctOpen, setAcctOpen] = useState(false); // the account list of the shown service, in place of its models
  const [groupInProvider, setGroupInProvider] = useState(() => {
    try { return localStorage.getItem("griffin.modelPickerGroup") === "1"; } catch { return false; }
  });
  const [tip, setTip] = useState(null);
  const [filter, setFilter] = useState("");
  const nova = useLook() === "nova";
  const mobile = useIsMobile();
  const labels = useFlag("modelLabels"); // «نام نسخهٔ مدل‌ها» (ui-prefs.js)
  // Only probe engines when the picker is actually opened (or reuse an existing doctor report): running
  // /api/doctor on every page mount probed 21 engines for ~5.7 s right while chats were opening.
  const bad = badKeys(useDoctor(open));

  const setGroupedPref = (next) => {
    setGroupInProvider(next);
    try { localStorage.setItem("griffin.modelPickerGroup", next ? "1" : "0"); } catch {}
  };

  const runs = runsOn(profile);
  const [pinnedAccount, pinnedId] = String(model || "").includes(":") ? model.split(/:(.*)/s) : [runs.provider || "cursor", model || ""];
  const current = pinnedAccount;
  // What the next run really uses when it is not the pinned model — the pinned account at its plan
  // limit, its login refused, out of credit. Shown on the chip and at the top of the menu, so nobody
  // is left believing the chat runs the model they picked (owner 2026-11-28: «با اینکه مدل دیگه‌ای
  // انتخاب شده ولی با یک مدل خیلی ضعیف‌تر کار پیش می‌ره»). `route` = GET /api/chats/:id/route.
  const pin = pinnedOf(model);
  // Artificial Analysis Intelligence Index of a model (server: /api/models `score`), so the rank is read here, not searched
  // elsewhere (owner 2026-12-16). «هم‌رده» = what the automatic switch may move this chat to: at most `below` weaker, `above` stronger.
  const scoreFor = (accountId, id) => models.find((m) => m.provider === accountId && m.id === id)?.score ?? null;
  const pinScore = model ? scoreFor(pinnedAccount, pinnedId) : null;
  const band = data?.scoreBand || { below: 3, above: 10 };
  // The model this chat is on (its pin, else what it runs now): the score every other row is read against.
  const curProvider = model ? pinnedAccount : route?.run?.provider || runs.provider || "";
  const curId = model ? pinnedId : route?.run?.model || runs.model || "";
  const baseScore = curId ? scoreFor(curProvider, curId) : null;
  const sameRank = (score) => baseScore !== null && score !== null && score >= baseScore - band.below && score <= baseScore + band.above;
  const moved = Boolean(route && pin && route.run?.model && !(route.run.provider === pin.provider && route.run.model === pin.model));
  // The same model on another account of its kind IS the chosen model (keepPinnedModel): fine, no warning.
  const keptModel = moved && pin.model === route.run?.model;
  // Its own account removed or turned off by the owner (route.retired): no «X → Y» and no amber dot, the chip
  // names the model that runs.
  const retired = Boolean(moved && route?.retired);
  const otherModel = moved && !keptModel && !retired;
  const account = accounts.find((a) => a.id === current);
  // The chip writes the model as a person says it, as the menu does.
  const nameOf = (accountId, id) => {
    const row = models.find((m) => m.provider === accountId && m.id === id);
    return humanModelName(row || { id }, familyOf(accounts.find((a) => a.id === accountId), accountId));
  };
  // Flag modelLabels: no «خودکار» on the chip — it names the model that will run (the agent's own).
  const name = retired ? nameOf(route.run.provider, route.run.model) : model ? nameOf(pinnedAccount, pinnedId) : labels && runs.model ? nameOf(runs.provider, runs.model) : t("خودکار");
  const actualName = otherModel && route?.run?.model ? nameOf(route.run.provider, route.run.model) : null;
  const chipName = actualName && actualName !== name ? `${name} → ${actualName}` : name;
  const activeAccountId = route?.run?.provider || current;
  const activeAccount = accountName(activeAccountId, accounts, models);
  const chipLabel = t("مدل {name}، حساب {account}", { name: chipName, account: activeAccount });
  const infoOf = (id) => accounts.find((a) => a.id === id);
  const ready = (id) => {
    const info = infoOf(id);
    return info ? Boolean(info.enabled && info.hasKey) : true;
  };
  const isBroken = (id) => bad.has(id) || brokenInfo(infoOf(id));
  // Runs now: on, with a key, not blocked/broken, and not at its plan limit.
  const usable = (id, m = null) => ready(id) && !isBroken(id) && !limitedNow(infoOf(id), m);
  const families = [];
  for (const id of [...new Set([...accounts.map((a) => a.id), ...models.map((m) => m.provider)])]) {
    const info = infoOf(id) || models.find((m) => m.provider === id)?.engine;
    if (!info) continue;
    const key = familyOf(info, id);
    let f = families.find((x) => x.key === key);
    if (!f) families.push((f = { key, ids: [] }));
    f.ids.push(id);
  }
  // A service with no account switched on is not offered; only this chat's own pin keeps it in view.
  const shown = families.filter((f) => f.ids.some(ready) || (Boolean(model) && f.ids.includes(current)));
  const railRank = (key) => prefs.order.indexOf(key) < 0 ? Infinity : prefs.order.indexOf(key);
  shown.sort((a, b) => railRank(a.key) - railRank(b.key));
  const moveFamily = (family, offset) => {
    const order = shown.map((f) => f.key);
    const from = order.indexOf(family);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= order.length) return;
    [order[from], order[to]] = [order[to], order[from]];
    savePrefs({ order: [...order, ...prefs.order.filter((key) => !order.includes(key))] });
  };
  const activeFamily = families.find((f) => f.ids.includes(activeAccountId));
  const activeAccountNumber = activeFamily ? activeFamily.ids.indexOf(activeAccountId) + 1 : 0;
  // A service with one account switched on is named after it («Xingchi Codex»), not its host.
  const familyLabel = (f) => {
    const on = f.ids.filter(ready);
    return FAMILY_LABEL[f.key] || (on.length === 1 ? accountName(on[0], accounts, models) : f.ids.length === 1 ? accountName(f.ids[0], accounts, models) : f.key);
  };
  const familyLogo = (f) => engineLogoId(infoOf(f.ids[0])) || (ENGINE_LOGOS[f.key] ? f.key : null);
  // The service's account (owner 2026-12-03: «منطقا باید حساب در دسترس و آماده کار انتخاب شده باشه»): the one
  // chosen here while it can run, else this chat's, else the first that can run now, else the first switched on.
  const accountIn = (f) => {
    const chosen = picked[f.key];
    if (chosen && f.ids.includes(chosen) && usable(chosen)) return chosen;
    if (f.ids.includes(current) && usable(current)) return current;
    return f.ids.find(usable) || f.ids.find(ready) || f.ids[0];
  };
  // Every model of the service, once, whichever of its accounts has it. A pick goes to the chosen account when it
  // has the model, else by itself to one that has it and can run now («gemini 4 neon» is not on every Antigravity
  // login); with none able to run it now the row is shown but off — at the limit until when, or with no account.
  // A model switched off on the Engines page on every account is not offered, except this chat's own pin.
  const entriesOf = (f) => {
    const sel = accountIn(f);
    const byId = new Map();
    const explicit = picked[f.key] === sel;
    const accountIds = explicit ? [sel] : [sel, ...f.ids.filter((x) => x !== sel)];
    for (const id of accountIds) {
      for (const m of models) {
        if (m.provider !== id) continue;
        const pinnedHere = Boolean(model) && pinnedAccount === id && pinnedId === m.id;
        if (m.off && !pinnedHere) continue;
        if (prefs.hidden.includes(entryKey(f.key, m.id))) continue;
        let e = byId.get(m.id);
        if (!e) byId.set(m.id, (e = { id: m.id, m, more: Boolean(m.more), has: [] }));
        e.has.push(id);
      }
    }
    return [...byId.values()].map((e) => {
      const target = e.has.includes(sel) && usable(sel, e.m) ? sel : e.has.find((id) => usable(id, e.m)) || null;
      const waiting = target ? [] : e.has.filter((id) => ready(id) && !isBroken(id) && limitedNow(infoOf(id), e.m));
      const until = waiting.length ? Math.min(...waiting.map((id) => limitUntil(infoOf(id), e.m))) : null;
      const selected = Boolean(model) && pinnedId === e.id && e.has.includes(pinnedAccount);
      return { ...e, target, until, selected, favorite: prefs.favorites.includes(entryKey(f.key, e.id)), name: humanModelName(e.m, f.key) };
    }).sort((a, b) => Number(b.favorite) - Number(a.favorite));
  };
  const isAllView = view.family === "__all__";
  const browseFamily = shown.find((f) => f.key === (view.family && view.family !== "__all__" ? view.family : familyOf(infoOf(current), current))) || shown[0] || { key: "", ids: [] };
  const browse = accountIn(browseFamily) || current;
  const browsingInfo = infoOf(browse);
  const browseInfo = browsingInfo;
  const entries = browseFamily.ids.length ? entriesOf(browseFamily) : [];
  // The main list shows only frontier/non-more models; dated/legacy/flash ones stay under «قدیمی‌تر» (or search).
  const listed = entries.filter((e) => !e.more || e.favorite);
  const visibleRows = listed.length ? listed : entries;
  const olderBrowsing = listed.length ? entries.filter((e) => e.more && !e.favorite) : [];
  const needle = filter.trim().toLowerCase();
  // Cross-provider «همه» list: every visible model across every shown service, grouped by capability/level.
  const allViewEntries = (() => {
    if (!isAllView || needle) return [];
    const out = [];
    for (const f of shown) {
      const fEntries = entriesOf(f);
      const fListed = fEntries.filter((e) => !e.more || e.favorite);
      for (const e of fListed.length ? fListed : fEntries) out.push({ ...e, family: f });
    }
    return out;
  })();
  const GROUP_META = [
    { id: "deep", title: t("کارهای سخت و عمیق"), sub: t("معماری، دیباگ، تحلیل"), pip: "bg-emerald-500" },
    { id: "daily", title: t("کدنویسی و کار روزمره"), sub: t("متعادل، سریع و دقیق"), pip: "bg-sky-500" },
    { id: "fast", title: t("پاسخ سریع و سبک"), sub: t("خلاصه، جستجو، کار ساده"), pip: "bg-muted-foreground/60" },
    { id: "other", title: t("سایر مدل‌ها"), sub: t("بدون رتبهٔ عمومی"), pip: "bg-border" },
  ];
  const groupEntries = (list) => {
    const readyList = list.filter((e) => Boolean(e.target));
    const offList = list.filter((e) => !e.target);
    const byScore = (a, b) => (b.m.score ?? -1) - (a.m.score ?? -1);
    const sections = [];
    const favorites = readyList.filter((e) => e.favorite).sort(byScore);
    if (favorites.length) sections.push({ id: "favorites", title: t("سنجاق‌شده‌ها"), pip: "bg-primary", items: favorites });
    for (const g of GROUP_META) {
      const items = readyList.filter((e) => !e.favorite && modelGroupId(e.id, e.m.score, ceiling) === g.id).sort(byScore);
      if (items.length) sections.push({ ...g, items });
    }
    if (offList.length) {
      sections.push({
        id: "limited",
        title: t("موقتاً سقف پر"),
        sub: t("پس از باز شدن سقف دوباره آماده می‌شوند"),
        pip: "bg-amber-500",
        items: [...offList].sort(byScore),
      });
    }
    return sections;
  };
  const groupedSections = needle
    ? []
    : isAllView
    ? groupEntries(allViewEntries)
    : groupInProvider
    ? groupEntries(visibleRows.map((e) => ({ ...e, family: browseFamily })))
    : null;
  const byScoreDesc = (a, b) => Number(b.favorite) - Number(a.favorite) || (b.m.score ?? -1) - (a.m.score ?? -1);
  const flatProviderRows = visibleRows.some((e) => e.m.score != null) ? [...visibleRows].sort(byScoreDesc) : visibleRows;
  const rows = needle
    ? []
    : groupedSections
    ? groupedSections.flatMap((s) => s.items).filter((e) => e.target)
    : flatProviderRows.filter((e) => e.target);
  const defaultId = browsingInfo?.defaultModel || (browse === runs.provider ? runs.model : "") || "";
  const matches = (e) => modelMatches(e.m, needle, labels) || e.name.toLowerCase().includes(needle);
  const openEngines = (account) => {
    setTip(null);
    setOpen(false);
    window.location.hash = typeof account === "string" ? `#/settings/providers/edit/${encodeURIComponent(account)}` : "#/settings/providers";
  };

  const refreshFamily = async (id) => {
    setRefreshing(true);
    try {
      await api(`/api/providers/${encodeURIComponent(id)}/models/refresh`, { method: "POST" });
      window.dispatchEvent(new CustomEvent("griffin:settings-changed", { detail: { kind: "providers" } }));
      await refreshPolled(`/api/models?provider=all&effort=${scoreEffort}`);
      toast.success(t("فهرست مدل‌ها تازه شد"));
    } catch (error) {
      toast.error(t("تازه‌سازی مدل‌ها انجام نشد"), { description: error.message });
    } finally {
      setRefreshing(false);
    }
  };

  const onOpenChange = (next) => {
    setOpen(next);
    setTip(null);
    if (next) {
      setView({ kind: "models", account: null });
      setShowOlder(false);
      setAcctOpen(false);
      setFilter("");
    }
  };
  const pick = (id) => {
    setTip(null);
    onChange(id);
    setOpen(false);
  };
  const onKeyDown = (e) => {
    if (e.target?.closest?.("[data-picker-context]")) return;
    const typing = e.target.tagName === "INPUT";
    // Up/Down walk the model rows from the search box and from each other.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = [...(menuRef.current?.querySelectorAll("[data-model-row]") || [])];
      if (!items.length) return;
      e.preventDefault();
      const at = items.indexOf(document.activeElement);
      const next = e.key === "ArrowDown" ? (at < 0 ? 0 : Math.min(items.length - 1, at + 1)) : at <= 0 ? -1 : at - 1;
      if (next < 0) menuRef.current?.querySelector("input")?.focus();
      else items[next].focus();
      return;
    }
    if (typing || needle) return;
    const n = Number(e.key);
    if (n >= 1 && n <= Math.min(9, rows.length)) {
      e.preventDefault();
      pick(`${rows[n - 1].target}:${rows[n - 1].id}`);
    }
  };

  // The menu (owner 2026-12-03, after T3 Chat's): a search box; a rail of services, each with its name
  // (a row on a phone); and one list of the service's models, under a single «account» button that opens
  // its accounts in place. What a person cares about: the model, by its name, and whether it runs now.
  const rowStyle = "g-menu-row flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:min-h-9";
  const muted = "text-xs text-muted-foreground";
  const tag = "shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground";
  const railItem = "relative flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none sm:w-full sm:flex-col sm:gap-1 sm:px-0.5 sm:py-1.5";
  const railText = "whitespace-nowrap sm:w-full sm:whitespace-normal sm:break-words sm:text-center sm:text-[10px] sm:leading-tight";
  const searchGroups = needle ? shown.map((f) => ({ f, own: entriesOf(f).filter(matches) })).filter((g) => g.own.length) : [];
  const typedId = filter.trim();
  // A model id the list lacks, on an OpenAI-compatible endpoint (not a plan or a CLI agent): offered when the search finds nothing.
  const offerTyped = Boolean(needle) && !searchGroups.length && kindOfAccount(browse) === "openai" && !browsingInfo?.plan && !browsingInfo?.acpAgent && !prefs.hidden.includes(entryKey(browseFamily.key, typedId));
  const dot = (id) => (isBroken(id) ? "bg-red-500" : !ready(id) ? "bg-muted-foreground/40" : limitedNow(infoOf(id)) ? "bg-amber-500" : "bg-emerald-500");
  const showTip = (entry, el) => {
    // No hover tips on touch: the tip drawn on the first tap made iOS ask for a second one.
    if (entry.m?.score == null || !el || window.matchMedia?.("(pointer: coarse)").matches) return;
    setTip({ entry, rect: el.getBoundingClientRect() });
  };
  const modelRow = (e, i, numbered, f = browseFamily, showMark = false) => {
    const off = !e.target;
    const elsewhere = !showMark && e.target && e.target !== accountIn(f) && f.ids.filter(ready).length > 1;
    const key = entryKey(f.key, e.id);
    return (
      <PickerContext key={key} onOpen={() => setTip(null)} actions={[
        { label: e.favorite ? t("برداشتن سنجاق") : t("سنجاق کردن مدل"), icon: e.favorite ? PinOff : Pin, run: () => toggleFavorite(key) },
        { label: t("پنهان کردن مدل"), icon: EyeOff, run: () => savePrefs({ hidden: [...prefs.hidden, key] }) },
      ]}>
      <button
        type="button"
        data-model-row
        className={rowStyle}
        aria-disabled={off || undefined}
        title={off ? (e.until ? t("سقف حساب‌های این مدل تا {time} پر است.", { time: untilText(e.until) }) : t("هیچ حساب روشنی این مدل را ندارد.")) : e.id}
        onMouseEnter={(ev) => showTip(e, ev.currentTarget)}
        onMouseLeave={() => setTip(null)}
        onFocus={(ev) => showTip(e, ev.currentTarget)}
        onBlur={() => setTip(null)}
        onClick={() => { if (!off) pick(`${e.target}:${e.id}`); }}
      >
        {showMark ? <span className="inline-flex size-4 shrink-0 items-center justify-center"><FamilyMark logo={familyLogo(f)} account={infoOf(accountIn(f))} label={familyLabel(f)} /></span> : null}
        <span className={`min-w-0 truncate text-start ${off ? "text-muted-foreground/60" : ""}`}><span className="ltr">{e.name}</span></span>
        {!off && !needle && !showMark && e.id === defaultId && f.key === browseFamily.key ? <span className={tag}>{t("پیش‌فرض")}</span> : null}
        {off ? <span className={tag}>{e.until ? t("تا {time}", { time: untilText(e.until) }) : t("در دسترس نیست")}</span> : null}
        {!off && elsewhere ? <span className={`${muted} ltr max-w-[6rem] truncate`}>{accountName(e.target, accounts, models)}</span> : null}
        <span className="flex-1" />
        {e.favorite ? <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label={t("سنجاق‌شده")} /> : null}
        <OrbitGlyph score={e.m.score} id={e.id} ceiling={ceiling} />
        <span className="flex w-4 shrink-0 justify-center">{e.selected ? <Check className="size-4 text-primary" /> : null}</span>
        <span className="hidden w-4 shrink-0 text-center sm:block">{numbered && !off && i >= 0 && i < 9 ? <kbd className="font-sans text-[11px] text-muted-foreground">{(i + 1).toLocaleString(locale)}</kbd> : null}</span>
      </button>
      </PickerContext>
    );
  };
  const railButton = (f) => {
    const on = !needle && !isAllView && browseFamily.key === f.key;
    const label = familyLabel(f);
    const index = shown.indexOf(f);
    const account = accountIn(f);
    const refreshAccount = [account, ...f.ids].find((id) => infoOf(id)?.hasKey && infoOf(id)?.enabled);
    const hiddenHere = new Set(models.filter((m) => f.ids.includes(m.provider)).map((m) => entryKey(f.key, m.id)));
    return (
      <PickerContext key={f.key} onOpen={() => setTip(null)} actions={[
        { label: t("تنظیمات پروایدر"), icon: SlidersHorizontal, run: () => openEngines(account) },
        { label: t("تازه‌سازی مدل‌ها"), icon: RefreshCw, disabled: refreshing || !refreshAccount || isMember(), run: () => refreshFamily(refreshAccount) },
        { label: t("یک خانه جلوتر"), icon: ArrowUp, disabled: index === 0, run: () => moveFamily(f.key, -1) },
        { label: t("یک خانه عقب‌تر"), icon: ArrowDown, disabled: index === shown.length - 1, run: () => moveFamily(f.key, 1) },
        ...(prefs.hidden.some((key) => hiddenHere.has(key)) ? [{ label: t("نمایش مدل‌های پنهان"), icon: Eye, run: () => savePrefs({ hidden: prefs.hidden.filter((key) => !hiddenHere.has(key)) }) }] : []),
      ]}>
      <button
        type="button"
        onClick={() => { setFilter(""); setShowOlder(false); setAcctOpen(false); setTip(null); setView({ kind: "models", family: f.key }); listRef.current?.scrollTo?.({ top: 0 }); }}
        title={f.ids.some(usable) ? label : `${label} · ${f.ids.some((id) => ready(id) && !isBroken(id) && limitedNow(infoOf(id))) ? t("سقف پر") : t("در دسترس نیست")}`}
        aria-current={on || undefined}
        className={`${railItem} ${on ? "bg-muted text-foreground" : "text-muted-foreground"}`}
      >
        <FamilyMark logo={familyLogo(f)} account={infoOf(accountIn(f))} label={label} />
        <span dir="ltr" className={railText}>{label}</span>
        {f.ids.some(isBroken) ? <span className="absolute end-1 top-1"><BadKeyDot /></span> : null}
        {/* Where this chat's model lives, seen from any other service. */}
        {model && f.ids.includes(current) ? <span aria-hidden className="absolute start-1 top-1 size-1.5 rounded-full bg-primary" /> : null}
      </button>
      </PickerContext>
    );
  };
  const readyAccounts = browseFamily.ids.filter(ready);
  const browseName = accountName(browse, accounts, models);
  const browseLabel = familyLabel(browseFamily);
  // One button: the account in use; a tap lists the service's accounts (with their state) in place of the models.
  const accountButton = readyAccounts.length > 1 ? (
    <button type="button" onClick={() => setAcctOpen((v) => !v)} aria-expanded={acctOpen} aria-label={t("حساب: {name}", { name: browseName })} className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-lg border px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground">
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${dot(browse)}`} />
      <span className="ltr min-w-0 max-w-[9rem] truncate">{browseName}</span>
      <ChevronDown className={`size-3.5 shrink-0 transition-transform ${acctOpen ? "rotate-180" : ""}`} />
    </button>
  ) : browseName !== browseLabel ? <span className="ltr min-w-0 truncate text-xs font-normal text-muted-foreground">{browseName}</span> : null;
  // Rock-steady 2-icon segmented toggle inside any provider: flat list vs grouped by capability level (zero morphing/jumping).
  const viewSwitch = !acctOpen && visibleRows.length > 1 ? (
    <div role="group" aria-label={t("نحوهٔ نمایش")} className="inline-flex shrink-0 items-center rounded-lg border bg-muted p-0.5">
      <button
        type="button"
        onClick={() => setGroupedPref(false)}
        aria-pressed={!groupInProvider}
        title={t("فهرست ساده")}
        className={`grid size-6 place-items-center rounded-md transition-colors ${!groupInProvider ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
      >
        <List className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => setGroupedPref(true)}
        aria-pressed={groupInProvider}
        title={t("دسته‌بندی بر اساس سطح و کاربرد")}
        className={`grid size-6 place-items-center rounded-md transition-colors ${groupInProvider ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
      >
        <Layers className="size-3.5" aria-hidden />
      </button>
    </div>
  ) : null;
  const accountList = (
    <div role="radiogroup" aria-label={t("حساب")}>
      {readyAccounts.map((id) => {
        const info = infoOf(id);
        const can = usable(id);
        const reason = accountIssueTag(info) || (bad.has(id) ? t("کلید این موتور رد شده است") : limitedNow(info) ? t("سقف پر تا {time}", { time: untilText(info.limitedUntil) }) : null);
        const pools = can ? poolNote(info) : null;
        const used = can ? usedPercent(info) : null;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === browse}
            aria-disabled={!can || undefined}
            className={rowStyle}
            onClick={() => {
              if (!can) return;
              const sameModel = curId && models.find((m) => m.provider === id && m.id === curId && !m.off && usable(id, m));
              if (sameModel && model !== `${id}:${sameModel.id}`) {
                pick(`${id}:${sameModel.id}`);
                return;
              }
              setPicked((p) => ({ ...p, [browseFamily.key]: id }));
              setAcctOpen(false);
            }}
          >
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot(id)}`} />
            <span className={`min-w-0 flex-1 truncate text-start ${can ? "" : "text-muted-foreground/60"}`}><span className="ltr">{accountName(id, accounts, models)}</span></span>
            {!can && reason ? <span className={tag}>{reason}</span> : null}
            {pools ? <span className={tag}>{pools}</span> : null}
            {used != null ? <span className={`${tag} tabular-nums`} title={t("مصرف سهمیه (پرترین پنجره)")}>{t("{n}٪", { n: used.toLocaleString(locale) })}</span> : null}
            {id === browse ? <Check className="size-4 shrink-0 text-primary" /> : null}
          </button>
        );
      })}
    </div>
  );
  const renderGroupedSections = (sections, showMark) => sections.map((sec) => (
    <div key={sec.id} className="pb-1">
      <div className="flex items-baseline justify-between gap-2 px-2.5 pb-1 pt-2 first:pt-1">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-semibold text-foreground">
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${sec.pip}`} />
          <span>{sec.title}</span>
        </span>
        <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">{sec.sub}</span>
      </div>
      {sec.items.map((e) => modelRow(e, rows.indexOf(e), true, e.family || browseFamily, showMark))}
    </div>
  ));
  const menuBody = (
    <div ref={menuRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 items-center gap-1 px-3 pt-2 text-xs text-muted-foreground">
        <span className="shrink-0">{t("حساب اجرا")}</span>
        <b dir="ltr" className="truncate font-medium text-foreground" title={activeAccount}>{activeAccount}</b>
      </div>
      {picked[browseFamily.key] === browse && browse !== curProvider && !acctOpen ? (
        <p className="px-3 pt-1.5 text-xs text-muted-foreground">{t("برای جابه‌جایی، یک مدل روی {account} انتخاب کنید.", { account: browseName })}</p>
      ) : null}
      {moved && !retired ? (() => {
        // One line: what runs now and whether it is the same tier; account, scores and the reason in the tooltip (owner 2026-12-21: «خیلی متنیه»).
        const runScore = scoreFor(route.run.provider, route.run.model);
        const same = pinScore !== null && runScore !== null ? sameRank(runScore) : !otherModel;
        const fmt = (n) => Number(n).toLocaleString(locale);
        const detail = [
          t("روی {account}", { account: accountName(route.run.provider, accounts, models) }),
          pinScore !== null && runScore !== null ? `${route.run.model} ${fmt(runScore)} · ${pin.model} ${fmt(pinScore)}` : "",
          route.why || "",
        ].filter(Boolean).join(" · ");
        return (
          <div className="m-1 flex items-center gap-2 rounded-lg bg-muted/70 px-2.5 py-1.5 text-xs" role="status" title={detail}>
            <ArrowRightLeft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1">
                <span className="shrink-0 text-muted-foreground">{t("فعلاً با")}</span>
                <b className="ltr min-w-0 truncate font-medium text-foreground">{route.run.model}</b>
              </span>
              {route.why ? <span className="block truncate text-[11px] text-muted-foreground">{route.why}</span> : null}
            </span>
            <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${same ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/15 text-amber-700 dark:text-amber-400"}`}>
              {same ? t("هم‌رده") : t("مدل دیگر")}
            </span>
          </div>
        );
      })() : null}
      <div className="shrink-0 px-2 pb-1 pt-2">
        <div className="flex items-center gap-2 rounded-lg border bg-background px-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input dir="ltr" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("جستجوی مدل…")} aria-label={t("جستجوی مدل")} className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none" />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col sm:h-[22.5rem] sm:flex-initial sm:flex-row">
        {/* Wraps on a phone: a sideways rail hid OpenAI/Qoder/«افزودن» off-screen in RTL. «خودکار» is a choice
            (ringed when chosen); a service is only the list being browsed (grey), so the two never both look pressed. */}
        <div className="scrollbar-thin flex shrink-0 flex-wrap gap-1 px-2 py-1 sm:w-[4.75rem] sm:flex-nowrap sm:flex-col sm:overflow-y-auto sm:overflow-x-hidden sm:border-e sm:px-1.5" aria-label={t("موتورها")}>
          <button
            type="button"
            onClick={() => pick("")}
            title={t("خودکار — به ترتیب اولویت ایجنت{v}", { v: runs.provider ? ` (${accountName(runs.provider, accounts, models)}${runs.model ? ` · ${runs.model}` : ""})` : "" })}
            aria-pressed={!model}
            className={`${railItem} ${!model ? "bg-primary/10 text-primary ring-1 ring-inset ring-primary/40" : "text-muted-foreground"}`}
          >
            <Sparkles className="size-5 shrink-0" />
            <span className={railText}>{t("خودکار")}</span>
          </button>
          <button
            type="button"
            onClick={() => { setFilter(""); setShowOlder(false); setAcctOpen(false); setTip(null); setView({ kind: "models", family: "__all__" }); listRef.current?.scrollTo?.({ top: 0 }); }}
            title={t("همهٔ مدل‌های در دسترس با دسته‌بندی سطح و کاربرد")}
            aria-current={(!needle && isAllView) || undefined}
            className={`${railItem} ${!needle && isAllView ? "bg-muted text-primary" : "text-muted-foreground"}`}
          >
            <Layers className="size-5 shrink-0" />
            <span className={railText}>{t("همه")}</span>
          </button>
          <div className="mx-1.5 my-0.5 hidden h-px bg-border sm:block" aria-hidden />
          {shown.map(railButton)}
          <button type="button" onClick={openEngines} title={t("افزودن یا تنظیم موتور")} className={`${railItem} text-muted-foreground`}>
            <Plus className="size-5 shrink-0" />
            <span className={railText}>{t("افزودن")}</span>
          </button>
        </div>
        <div ref={listRef} onScroll={() => tip && setTip(null)} className="scrollbar-thin max-h-[50vh] min-w-0 flex-1 overflow-y-auto px-1.5 py-1 sm:h-full sm:max-h-none">
          {needle ? (
            <>
              {searchGroups.map(({ f, own }) => (
                <div key={f.key} className="pb-1">
                  <p className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-medium text-muted-foreground">{familyLabel(f)}</p>
                  {own.map((e, i) => modelRow(e, i, false, f))}
                </div>
              ))}
              {offerTyped ? (
                <button type="button" data-model-row className={`${rowStyle} ${muted}`} onClick={() => pick(`${browse}:${typedId}`)}>
                  <Plus className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{t("استفاده از «{id}» روی {account}", { id: typedId, account: browseName })}</span>
                </button>
              ) : null}
              {!searchGroups.length && !offerTyped ? <p className="px-2.5 py-3 text-xs text-muted-foreground">{t("مدلی با این نام نیست.")}</p> : null}
            </>
          ) : isAllView ? (
            <>
              <div className="flex min-h-9 items-center justify-between gap-2 px-2.5 pb-1 pt-1">
                <span className="min-w-0 truncate text-xs font-medium">{t("همهٔ مدل‌ها")}</span>
                <span dir="ltr" className="shrink-0 rounded-md border bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">{EFFORT_SHORT_EN[scoreEffort]}</span>
              </div>
              {groupedSections?.length ? renderGroupedSections(groupedSections, true) : (
                <p className="px-2.5 py-3 text-xs text-muted-foreground">{t("مدلی پیدا نشد")}</p>
              )}
            </>
          ) : (
            <>
              <div className="flex min-h-9 items-center gap-1.5 px-2.5 pb-1 pt-1">
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  {browseLabel}
                  {/* Browsing is not choosing: say what a tap here does. */}
                  {model && browseFamily.ids.includes(current) ? null : <span className="ms-1.5 font-normal text-muted-foreground">{t("· برای انتخاب، روی یک مدل بزنید")}</span>}
                </span>
                {viewSwitch}
                {accountButton}
              </div>
              {acctOpen ? accountList : (
                <>
                  {groupedSections ? renderGroupedSections(groupedSections, false) : flatProviderRows.map((e) => modelRow(e, rows.indexOf(e), true))}
                  {!entries.length ? (
                    <div className="px-2.5 py-3 text-xs text-muted-foreground">
                      <p>{t("فهرست مدل این موتور در دسترس نیست.")}</p>
                      <button type="button" className="mt-1 text-primary" onClick={openEngines}>{t("تنظیم")}</button>
                    </div>
                  ) : null}
                  {olderBrowsing.length ? (
                    <>
                      <button type="button" className={`${rowStyle} ${muted}`} onClick={() => setShowOlder((v) => !v)} aria-expanded={showOlder}>
                        <span className="flex-1">{t("قدیمی‌تر ({n})", { n: olderBrowsing.length.toLocaleString(locale) })}</span>
                        <ChevronDown className={`size-3.5 transition-transform ${showOlder ? "rotate-180" : ""}`} />
                      </button>
                      {showOlder ? olderBrowsing.map((e) => modelRow(e, 99, false)) : null}
                    </>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {footer ? <div className="shrink-0 border-t px-1 pt-1 empty:hidden">{footer}</div> : null}
      {open ? <ModelScoreTooltip tip={tip} ceiling={ceiling} sameRank={sameRank} /> : null}
    </div>
  );
  if (nova && mobile) {
    return (
      <>
        <span className="inline-flex min-w-0 shrink-0">{<button onClick={() => onOpenChange(true)}
          type="button"
          aria-label={chipLabel}
          title={`${name} · ${accountName(current, accounts, models)}${isBroken(current) ? t(" — کلید این موتور رد شده") : ""}${moved ? t(" — اجرا: {model} روی {account}{why}", { model: route.run.model, account: accountName(route.run.provider, accounts, models), why: route.why ? ` (${route.why})` : "" }) : ""}`}
          className={`g-text-btn press inline-flex min-w-0 shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground data-[state=open]:text-foreground h-8 ${otherModel ? "max-w-60" : "max-w-48"} px-1.5 text-xs`}
        >
          {isBroken(current) ? <BadKeyDot /> : null}
          {otherModel ? <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full bg-amber-500" /> : null}
          {!data || !agentData ? <span className="inline-block h-3 w-16 animate-pulse rounded bg-muted" aria-hidden /> : <SwapText text={chipName} className={model || otherModel ? "ltr" : ""} />}
          {data && agentData && activeAccountNumber > 0 ? <span aria-hidden className="shrink-0 rounded bg-muted px-1 text-[10px] tabular-nums text-muted-foreground" title={activeAccount}>{activeAccountNumber.toLocaleString(locale)}</span> : null}
        </button>}</span>
        <NovaSheet open={open} onOpenChange={onOpenChange} title={t("انتخاب مدل")}>
          <div className="g-nova-model-sheet">
            {menuBody}
            {mobileFooter ? <div className="mt-2 border-t border-border/60 pt-2">{mobileFooter}</div> : null}
          </div>
        </NovaSheet>
      </>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={chipLabel}
          title={`${name} · ${accountName(current, accounts, models)}${isBroken(current) ? t(" — کلید این موتور رد شده") : ""}${moved ? t(" — اجرا: {model} روی {account}{why}", { model: route.run.model, account: accountName(route.run.provider, accounts, models), why: route.why ? ` (${route.why})` : "" }) : ""}`}
          className={`g-text-btn press inline-flex min-w-0 shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground data-[state=open]:text-foreground h-8 ${otherModel ? "max-w-60" : "max-w-48"} px-1.5 text-xs`}
        >
          {isBroken(current) ? <BadKeyDot /> : null}
          {otherModel ? <span aria-hidden className="inline-block size-1.5 shrink-0 rounded-full bg-amber-500" /> : null}
          {!data || !agentData ? <span className="inline-block h-3 w-16 animate-pulse rounded bg-muted" aria-hidden /> : <SwapText text={chipName} className={model || otherModel ? "ltr" : ""} />}
          {data && agentData && activeAccountNumber > 0 ? <span aria-hidden className="shrink-0 rounded bg-muted px-1 text-[10px] tabular-nums text-muted-foreground" title={activeAccount}>{activeAccountNumber.toLocaleString(locale)}</span> : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" side="top" sideOffset={8} onKeyDown={onKeyDown} onInteractOutside={(event) => { if (event.target?.closest?.("[data-picker-context]")) event.preventDefault(); }} collisionPadding={16} className="g-menu pop z-50 flex max-h-[min(30rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border bg-card shadow-xl">
          {menuBody}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// How hard the model thinks, per chat: Claude's effort panel — «تلاش زیاد», then a slider from
// «سریع‌تر» to «باهوش‌تر». Only the word under the box is English, as Claude writes it (owner,
// 2026-10-12). Claude takes all five levels; OpenAI-style endpoints (GLM) get low/medium/high; Cursor
// ignores it. The tick «پیشنهادی» is the model's default; picking what would run anyway stores no override.
const EFFORT_LABELS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const EFFORT_FA = EFFORT_LABELS; // effort levels are product terms: English in both languages
const SPRING = { type: "spring", stiffness: 520, damping: 40, mass: 0.9 };

// A label that slides to its new text (the choices under the box, the effort panel's title).
export function SwapText({ text, className = "" }) {
  const reduce = useReducedMotion();
  return (
    <span className={`relative inline-flex min-w-0 overflow-hidden ${className}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className="block truncate"
          initial={reduce ? false : { y: "70%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { y: "-70%", opacity: 0 }}
          transition={SPRING}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** The engine account a chat runs on: its pinned «account:model», else the agent's route. */
export function useRunAccount(model = "", agent = "griffin") {
  const agentData = usePolling("/api/agents", 60_000);
  const profile = agentData?.agents?.find((a) => a.id === agent);
  return String(model || "").includes(":") ? model.split(":")[0] : runsOn(profile).provider;
}

export function EffortPicker({ effort = "", model = "", agent = "griffin", onChange, inline = false }) {
  const agentData = usePolling("/api/agents", 60_000);
  const profile = agentData?.agents?.find((a) => a.id === agent);
  const runs = runsOn(profile);
  const account = String(model || "").includes(":") ? model.split(":")[0] : runs.provider;
  const kind = kindOfAccount(account);
  const simple = useFlag("effortSimple"); // «تلاش: فهرست ساده، فقط برای Claude»
  // «پیشنهادی» is the model's own default (Claude Code's per-model catalog, via /api/models), not one
  // fixed level; with no pinned model, the one the agent or the engine would use.
  const models = usePolling("/api/models?provider=all", 10 * 60_000)?.models || [];
  const accounts = usePolling("/api/providers", 60_000)?.providers || [];
  if (!account || kind === "cursor") return null;
  const pinnedId = String(model || "").includes(":") ? model.split(/:(.*)/s)[1] : "";
  const modelId = pinnedId || (runs.provider === account ? runs.model : "") || accounts.find((a) => a.id === account)?.defaultModel || "";
  const row = models.find((m) => m.provider === account && m.id === modelId);
  // A model that names its own levels offers exactly those (Antigravity: Neon low … xhigh, Carbon up to high,
  // an orchestrator none — then there is no effort control); else what the engine kind can send.
  const levels = Array.isArray(row?.efforts) ? row.efforts : kind === "claude" ? ["low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high"];
  if (!levels.length) return null;
  const modelDefault = row?.defaultEffort;
  const recommended = levels.includes(modelDefault) ? modelDefault : kind === "claude" ? "high" : "medium";
  // What runs with no choice here: a plain Claude login is held to the default (model-policy.mjs).
  const plainClaude = kind === "claude" && !accounts.find((a) => a.id === account)?.endpoint;
  const applied = plainClaude && modelHeld() ? DEFAULT_EFFORT : levels.includes(profile?.effort) ? profile.effort : recommended;
  // A chat's effort from another model (max, then moved to Neon) shows as the level it runs at here.
  const current = clampEffort(levels, effort) || applied;
  // Inline mode: renders EffortPanel directly inside mobile bottom sheets (no nested popover)
  if (inline) {
    return levels.length ? (
      <div className="w-full px-1 py-1">
        <EffortPanel levels={levels} value={current} recommended={recommended} onPick={(level) => onChange(level === applied ? "" : level)} />
      </div>
    ) : null;
  }
  // The simple list: a plain list of levels.
  if (simple) return levels.length ? <SimpleEffort levels={levels} effort={clampEffort(levels, effort) || ""} onChange={onChange} /> : null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t("تلاش: {v}", { v: EFFORT_FA[current] })}
          title={t("میزان فکر کردن مدل")}
          className={`g-text-btn inline-flex shrink-0 items-center text-muted-foreground hover:text-foreground data-[state=open]:text-foreground h-8 px-1.5 text-xs`}
        >
          <SwapText text={EFFORT_LABELS[current]} className="ltr" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" side="top" sideOffset={8} collisionPadding={16} className={`${MENU} p-1`}>
          <EffortPanel levels={levels} value={current} recommended={recommended} onPick={(level) => onChange(level === applied ? "" : level)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// Flag effortSimple: a Persian pill «تلاش پیش‌فرض ⇅» and a list — the default (no override stored),
// then each level.
function SimpleEffort({ levels, effort, onChange }) {
  const [open, setOpen] = useState(false);
  const label = effort ? EFFORT_FA[effort] : t("تلاش پیش‌فرض");
  const pick = (value) => {
    onChange(value);
    setOpen(false);
  };
  const row = "g-menu-row flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-start text-[13px] hover:bg-muted";
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={t("تلاش: {label}", { label })} title={label} className="g-text-btn inline-flex shrink-0 items-center gap-1 px-1 text-[13px] text-muted-foreground hover:text-foreground data-[state=open]:text-foreground">
          {label}
          <ChevronsUpDown className="size-3 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" side="top" sideOffset={8} collisionPadding={16} className="g-menu pop z-50 w-56 rounded-xl border bg-card p-1 shadow-xl" dir={isRtl ? "rtl" : "ltr"}>
          <button type="button" onClick={() => pick("")} className={row}>
            {t("تلاش پیش‌فرض")}
            {!effort ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
          </button>
          {levels.map((level) => (
            <button key={level} type="button" onClick={() => pick(level)} className={row}>
              {EFFORT_FA[level]}
              {effort === level ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function EffortPanel({ levels, value, recommended, onPick }) {
  const last = levels.length - 1;
  const [picked, setPicked] = useState(null); // chosen, until the chat's new value comes back
  const [live, setLive] = useState(null); // the level under the finger while dragging
  const [help, setHelp] = useState(false);
  const shown = picked ?? Math.max(0, levels.indexOf(value));
  const title = EFFORT_FA[levels[live ?? shown]];
  const rail = useRef(null);
  const frac = useMotionValue(shown / last); // the thumb's place, 0–1, as --f for the CSS
  const reduce = useReducedMotion();
  const drag = useRef(false);

  useEffect(() => setPicked(null), [value]);
  useEffect(() => {
    if (drag.current) return;
    if (reduce) frac.jump(shown / last);
    else animate(frac, shown / last, SPRING);
  }, [shown, last, reduce, frac]);

  const fracAt = (clientX) => {
    const r = rail.current.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return getComputedStyle(rail.current).direction === "rtl" ? 1 - f : f;
  };
  const choose = (i) => {
    const next = Math.min(last, Math.max(0, i));
    setPicked(next);
    if (levels[next] !== value) onPick(levels[next]);
  };
  const release = (clientX) => {
    if (!drag.current) return;
    drag.current = false;
    setLive(null);
    const i = Math.round(fracAt(clientX) * last);
    if (i === shown) animate(frac, shown / last, SPRING);
    choose(i);
  };
  const onKeyDown = (e) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = { ArrowUp: 1, ArrowDown: -1, ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key];
    if (step) choose(shown + step);
    else if (e.key === "Home") choose(0);
    else if (e.key === "End") choose(last);
    else return;
    e.preventDefault();
  };

  return (
    <div className="effort-panel p-2.5">
      <div className="flex items-center gap-1.5 text-sm">
        <span className="text-muted-foreground">{t("تلاش")}</span>
        <SwapText text={title} className="font-medium" />
        <span className="flex-1" />
        <button
          type="button"
          aria-label={t("راهنمای تلاش")}
          aria-expanded={help}
          onClick={() => setHelp((v) => !v)}
          className={`-m-1 rounded-full p-1 transition-colors hover:text-foreground ${help ? "text-foreground" : "text-muted-foreground"}`}
        >
          <CircleHelp className="size-4" />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {help ? (
          <motion.p
            key="help"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
            className="overflow-hidden text-xs leading-5 text-muted-foreground"
          >
            <span className="block pt-1.5">{t("هرچه بیشتر، مدل عمیق‌تر فکر می‌کند ولی کندتر و پرمصرف‌تر است. فقط برای همین گفتگو؛ «پیشنهادی» پیش‌فرض ایجنت است.")}</span>
          </motion.p>
        ) : null}
      </AnimatePresence>
      <div className="mt-3 flex justify-between text-[13px] text-muted-foreground">
        <span>{t("سریع‌تر")}</span>
        <span>{t("باهوش‌تر")}</span>
      </div>
      <motion.div
        role="slider"
        tabIndex={0}
        aria-label={t("میزان تلاش")}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={shown}
        aria-valuetext={EFFORT_FA[levels[shown]]}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = true;
          const f = fracAt(e.clientX);
          setLive(Math.round(f * last));
          if (reduce) frac.jump(f);
          else animate(frac, f, { type: "spring", stiffness: 700, damping: 45 });
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const f = fracAt(e.clientX);
          frac.jump(f);
          setLive(Math.round(f * last));
        }}
        onPointerUp={(e) => release(e.clientX)}
        onPointerCancel={() => {
          drag.current = false;
          setLive(null);
          animate(frac, shown / last, SPRING);
        }}
        data-dragging={live != null ? "" : undefined}
        style={{ "--f": frac }}
        className="effort-track mt-1.5"
      >
        <span className="effort-fill" />
        <span ref={rail} className="effort-rail">
          {levels.map((level, i) => (
            <span key={level} className={level === recommended ? "effort-tick" : "effort-dot"} style={{ "--at": i / last }} />
          ))}
          <span className="effort-thumb" />
        </span>
      </motion.div>
      <div className="relative mt-1.5 h-4">
        <span className="effort-rail">
          <span className="effort-under" style={{ "--at": levels.indexOf(recommended) / last }}>
            <span>{t("پیشنهادی")}</span>
          </span>
        </span>
      </div>
    </div>
  );
}

// Light/dark switch: the new theme spreads as a circle from the button (View Transitions API),
// with a plain cross-fade where that API is missing or the owner prefers reduced motion.
export function ThemeToggle({ theme, onChange }) {
  const next = theme === "dark" ? "light" : "dark";
  const toggle = (event) => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || reduce) {
      onChange(next);
      return;
    }
    const x = event.clientX || window.innerWidth / 2;
    const y = event.clientY || 0;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const transition = document.startViewTransition(() => flushSync(() => onChange(next)));
    transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 520, easing: "cubic-bezier(0.2, 0, 0, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    });
  };
  return (
    <button type="button" onClick={toggle} className="press relative flex size-8 items-center justify-center overflow-hidden rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label={next === "dark" ? t("تم تیره") : t("تم روشن")}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={theme}
          initial={{ rotate: -90, scale: 0.4, opacity: 0 }}
          animate={{ rotate: 0, scale: 1, opacity: 1 }}
          exit={{ rotate: 90, scale: 0.4, opacity: 0 }}
          transition={{ duration: 0.25 }}
          className="flex"
        >
          {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}
