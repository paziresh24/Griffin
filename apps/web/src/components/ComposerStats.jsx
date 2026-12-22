import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Popover } from "radix-ui";
import { AlertCircle, Minimize2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { loadLevel } from "../host-health.js";
import { EngineLogo } from "./EngineLogo.jsx";
import { NovaSheet, useIsMobile } from "./NovaSheet.jsx";
import { isRtl, num, t, tWindow } from "../i18n.js";
import { clockLabel } from "../elapsed.js";
import { allEngines, chatEngine, contextNear, contextRows, ringLevel } from "../usage-ring.js";

// The server's live resources (GET /api/host) behind the sidebar's alert line (HostNotice); the
// composer's context bar with its breakdown and the usage ring of the chat's engine
// (GET /api/chats/:id/context, GET /api/usage); the sidebar's usage chip with every engine.
// Owner 2026-12-22 (direction A of the prototype): «نواره هم میتونه کوتاه تر باشه، به جای درصد هم دایره
// بزاریم که پر میشه … دایره وسطش لوگوی پروایدر باشه». Pure parts: usage-ring.js.
// Styles: .kc-usage-*, .kc-ctx-*, .kc-ring-* in styles.css.

const fa = (n) => num(Number(n || 0));
const round1 = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : "—");
const gb = (bytes) => round1((bytes || 0) / 1024 ** 3);
// Status colours (green / orange / red), whatever the install's palette (host-health.js).
const level = loadLevel;

function Bar({ percent, warnings = true }) {
  return (
    <div className="kc-usage-bar" data-level={warnings ? level(percent) : undefined} aria-hidden>
      <span style={{ width: `${Math.max(0, Math.min(100, percent || 0))}%` }} />
    </div>
  );
}

function uptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 60) return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d) parts.push(t("{n} روز", { n: fa(d) }));
  if (h) parts.push(t("{n} ساعت", { n: fa(h) }));
  if (!d && m) parts.push(t("{n} دقیقه", { n: fa(m) }));
  return parts.join(t(" و "));
}

// Polls while the tab is visible; faster while the details are open.
export function useHost(open, slow = 10_000) {
  const [host, setHost] = useState(null);
  const load = useCallback(() => api("/api/host").then(setHost, () => setHost({ available: false })), []);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState !== "hidden" && load(), open ? 5_000 : slow);
    return () => clearInterval(timer);
  }, [load, open]);
  return host;
}

// The details behind the sidebar's line when the server is busy (HostNotice).
export function HostDetails({ host }) {
  const down = host?.available === false;
  return (
    <section>
      <div className="kc-usage-head kc-usage-title">
        <span>{t("منابع سرور")}</span>
        {host?.uptimeS ? <span className="kc-usage-num font-normal">{t("کارکرد {time}", { time: uptime(host.uptimeS) })}</span> : null}
      </div>
      {!host ? (
        <div className="kc-note">{t("در حال خواندن…")}</div>
      ) : down ? (
        <div className="kc-note">{t("در دسترس نیست")}</div>
      ) : (
        <>
          <div className="kc-usage-limit">
            <div className="kc-usage-head">
              <span>{t("پردازنده")}</span>
              <span className="ltr kc-usage-num">{round1(host.cpu?.percent)}% · {t("{n} هسته", { n: fa(host.cpu?.cores) })}</span>
            </div>
            <Bar percent={host.cpu?.percent} />
          </div>
          <div className="kc-usage-limit">
            <div className="kc-usage-head">
              <span>{t("حافظه")}</span>
              <span className="ltr kc-usage-num">{gb(host.memory?.used)} / {gb(host.memory?.total)} GB ({host.memory?.percent}%)</span>
            </div>
            <Bar percent={host.memory?.percent} />
          </div>
          {host.disk ? (
            <div className="kc-usage-limit">
              <div className="kc-usage-head">
                <span>{t("دیسک")}</span>
                <span className="ltr kc-usage-num">{gb(host.disk.used)} / {gb(host.disk.total)} GB{host.disk.percent == null ? "" : ` (${host.disk.percent}%)`}</span>
              </div>
              <Bar percent={host.disk.percent} />
              <div className="kc-usage-head">
                <span className="kc-note">{t("آزاد")}</span>
                <span className="ltr kc-usage-num">{gb(host.disk.available)} GB</span>
              </div>
            </div>
          ) : null}
          {Array.isArray(host.load) ? (
            <div className="kc-usage-head">
              <span className="kc-note">{t("بار سیستم")}</span>
              <span className="ltr kc-usage-num">{host.load.map(round1).join(" · ")}</span>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

// The plan windows (GET /api/usage), one copy for every ring on the page: read when a ring first
// shows and again every two minutes while the tab is visible, so a tap opens on numbers already
// there (a colleague 2026-10-24: it only started reading once opened, and showed nothing quickly).
const PLAN_EVERY_MS = 2 * 60_000;
const plan = { data: null, at: 0, loading: false, error: null, req: null, snap: { data: null, at: 0, loading: false, error: null }, listeners: new Set(), timer: null };
function emitPlan() {
  plan.snap = { data: plan.data, at: plan.at, loading: plan.loading, error: plan.error };
  for (const listener of plan.listeners) listener();
}
function loadPlan(force = false) {
  if (plan.req || (!force && plan.data && Date.now() - plan.at < 60_000)) return plan.req;
  plan.loading = true;
  plan.error = null;
  emitPlan();
  plan.req = api("/api/usage")
    .then((data) => {
      plan.data = data;
      plan.at = Date.now();
      plan.error = null;
    })
    .catch((err) => {
      plan.error = String(err?.message || t("خواندن سهمیه ناموفق بود"));
    })
    .finally(() => {
      plan.loading = false;
      plan.req = null;
      emitPlan();
    });
  return plan.req;
}
function subscribePlan(onChange) {
  plan.listeners.add(onChange);
  // Defer the first live quota fetch off the initial mount / chat-switch critical path.
  if (plan.data) loadPlan();
  else setTimeout(() => { if (plan.listeners.size) loadPlan(); }, 3_500);
  plan.timer ??= setInterval(() => document.visibilityState !== "hidden" && loadPlan(true), PLAN_EVERY_MS);
  return () => {
    plan.listeners.delete(onChange);
    if (!plan.listeners.size) {
      clearInterval(plan.timer);
      plan.timer = null;
    }
  };
}
const usePlanState = () => useSyncExternalStore(subscribePlan, () => plan.snap, () => plan.snap);


function resetIn(at) {
  const ms = new Date(at).getTime() - Date.now();
  if (!at || !Number.isFinite(ms) || ms <= 0) return null;
  const h = Math.round(ms / 3_600_000);
  return h >= 24 ? t("{n} روز", { n: fa(Math.round(h / 24)) }) : h >= 1 ? t("{n} ساعت", { n: fa(h) }) : t("{n} دقیقه", { n: fa(Math.max(1, Math.round(ms / 60_000))) });
}
const go = (hash) => {
  window.location.hash = hash;
};
// «۱۸۶ هزار», «۱ میلیون»: the header's sizes.
const sizeWords = (n) => (Math.round(n / 1e3) >= 1e3 ? t("{n} میلیون", { n: num(round1(n / 1e6)) }) : t("{n} هزار", { n: fa(Math.round(n / 1e3)) }));
const oneDecimal = (n) => num(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// The composer's popovers open above the box, not over it: the readouts sit under the box (griffin) or inside
// it (nova), so they anchor to the trigger's columns and the box's top edge. Outside a composer: the trigger.
function useAboveComposer() {
  const trigger = useRef(null);
  const anchor = useRef({
    getBoundingClientRect() {
      const el = trigger.current;
      if (!el) return new DOMRect();
      const r = el.getBoundingClientRect();
      const bar = el.closest(".g-composer-bar");
      const box = el.closest(".composer-box") || (bar?.previousElementSibling?.classList.contains("composer-box") ? bar.previousElementSibling : null);
      const top = box ? Math.min(r.top, box.getBoundingClientRect().top) : r.top;
      return new DOMRect(r.left, top, r.width, r.bottom - top);
    },
  });
  return [trigger, anchor];
}

// ── Context: the short bar and its breakdown ───────────────────────────────────────────────────

const ROW_LABEL = {
  messages: () => t("پیام‌ها"),
  mcp_tools: () => t("ابزارهای MCP"),
  system_tools: () => t("ابزارهای داخلی"),
  other: () => t("سایر"),
  system_prompt: () => t("دستور سیستم"),
  skills: () => t("مهارت‌ها"),
  memory: () => t("فایل‌های حافظه"),
  agents: () => t("زیرایجنت‌ها"),
  autocompact_buffer: () => t("ذخیرهٔ فشرده‌سازی"),
  free: () => t("فضای آزاد"),
};

function ContextDetails({ chatId, ctx, running, onCompact }) {
  if (!chatId) return <div className="kc-note p-4">{t("پس از اولین پیام نمایش داده می‌شود")}</div>;
  if (!ctx)
    return (
      <div className="space-y-2 p-4" aria-busy="true">
        <div className="h-4 w-32 animate-pulse rounded bg-muted" />
        <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
      </div>
    );
  if (!ctx.available) return <div className="kc-note p-4">{t("پس از پیامِ بعدی نمایش داده می‌شود")}</div>;
  const { main, segments } = contextRows(ctx.categories);
  const window = Number(ctx.window) || 1;
  const share = (n) => t("{n}٪", { n: oneDecimal((n / window) * 100) });
  const approx = ctx.estimated ? "≈" : "";
  const row = (r, sub = false) => (
    <tr key={r.key} className={sub ? "kc-ctx-sub" : ""}>
      <td>
        {sub ? null : <span className="kc-ctx-dot" data-key={r.key} aria-hidden />}
        {ROW_LABEL[r.key]()}
      </td>
      <td className="kc-ctx-n">{oneDecimal(r.tokens / 1e3)}</td>
      <td className="kc-ctx-p">{share(r.tokens)}</td>
    </tr>
  );
  return (
    <>
      <div className="px-4 pt-4" data-near={contextNear(ctx) ? "" : undefined}>
        <div className="kc-ctx-head">
          <strong>{approx}{t("{n}٪", { n: fa(ctx.percent) })}</strong>
          <span className="text-muted-foreground">{t("پر")}</span>
          <span className="kc-ctx-of">{t("{used} از {window}", { used: sizeWords(ctx.used), window: sizeWords(window) })}</span>
        </div>
        <div className="kc-ctx-seg" aria-hidden>
          {segments.map((s) => (
            <span key={s.key} data-key={s.key} style={{ flexGrow: s.tokens }} />
          ))}
        </div>
        {ctx.compactAt ? <div className="kc-note mb-2">{t("فشرده‌سازی خودکار در {at}", { at: sizeWords(ctx.compactAt) })}</div> : null}
        <table className="kc-ctx-table">
          <caption className="sr-only">{t("ریز پنجرهٔ زمینه، به هزار توکن")}</caption>
          <tbody>{main.flatMap((r) => [row(r), ...(r.parts || []).map((p) => row(p, true))])}</tbody>
        </table>
      </div>
      <div className="kc-ctx-foot">
        {ctx.estimated ? <span>{t("≈ تخمینی؛ این موتور عدد دقیق نمی‌دهد")}</span> : null}
        <button
          type="button"
          disabled={running}
          onClick={onCompact}
          title={running ? t("بعد از تمام شدن کار") : t("گفتگو خلاصه می‌شود تا جای پنجرهٔ زمینه باز شود (/compact)")}
          className="kc-ctx-btn press"
        >
          <Minimize2 className="size-3.5" aria-hidden />
          {t("فشرده کن")}
        </button>
      </div>
    </>
  );
}

function ContextBar({ chatId, ctx, running, onCompacted }) {
  const [open, setOpen] = useState(false);
  const [triggerRef, anchorRef] = useAboveComposer();
  const mobile = useIsMobile();
  const has = Boolean(ctx?.available);
  const pct = has ? Math.max(0, Math.min(100, Number(ctx.percent) || 0)) : 0;
  const near = has && contextNear(ctx);
  const label = has ? t("زمینهٔ این گفتگو: {n}٪ پر", { n: `${ctx.estimated ? "≈" : ""}${fa(pct)}` }) : t("زمینهٔ این گفتگو");
  const compact = () => {
    setOpen(false);
    api(`/api/chats/${chatId}/messages`, { method: "POST", body: { text: "/compact", intent: "send" } })
      .then(() => (toast.success(t("خلاصه‌سازی گفتگو شروع شد")), onCompacted?.()))
      .catch((error) => toast.error(t("خلاصه‌سازی شروع نشد"), { description: String(error?.message || error) }));
  };
  const trigger = (
    <button ref={triggerRef} type="button" className="kc-ctx press" data-near={near ? "" : undefined} aria-label={label} title={label} onClick={mobile ? () => setOpen(true) : undefined}>
      <span className="kc-ctx-mini" aria-hidden>
        {/* No fill until there is a reading: a chat switch must not animate up from 0. */}
        {has ? <i style={{ width: `${pct}%` }} /> : null}
      </span>
      {near ? <span className="kc-ctx-lab">{ctx.estimated ? "≈" : ""}{t("{n}٪", { n: fa(pct) })}</span> : null}
    </button>
  );
  const details = <ContextDetails chatId={chatId} ctx={ctx} running={running} onCompact={compact} />;
  if (mobile)
    return (
      <>
        {trigger}
        <NovaSheet open={open} onOpenChange={setOpen} title={t("زمینهٔ این گفتگو")}>
          <div className="kc-ctx-panel -mx-2 -mb-3.5">{details}</div>
        </NovaSheet>
      </>
    );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor virtualRef={anchorRef} />
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-label={t("زمینهٔ این گفتگو")}
          className="g-menu pop kc-ctx-panel scrollbar-thin z-50 w-96 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-2xl border bg-card shadow-xl"
          style={{ maxHeight: "min(36rem, var(--radix-popover-content-available-height))" }}
          dir={isRtl ? "rtl" : "ltr"}
        >
          {details}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ── Usage: the ring, one engine's windows, every engine ────────────────────────────────────────

/** A small circle filling to `pct` with `center` (a logo, a mark) in its middle; `children` is the
 *  panel it opens on hover (mouse) or tap. The source is the caller's: the chat's engine in public,
 *  a G-Coin balance where an install has one. */
export function UsageRing({ pct = null, center, label, children, badge = null }) {
  const [open, setOpen] = useState(false);
  const byHover = useRef(false);
  const isOpen = useRef(open);
  isOpen.current = open;
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The mouse opens it on hover and closes it on leaving; a click pins it open until Escape or a click outside.
  const hover = (next) => (e) => {
    if (e.pointerType !== "mouse") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (next ? isOpen.current : !byHover.current) return;
      byHover.current = next;
      setOpen(next);
    }, next ? 150 : 250);
  };
  const [triggerRef, anchorRef] = useAboveComposer();
  const level = ringLevel(pct);
  const c = 2 * Math.PI * 10.5;
  return (
    <Popover.Root open={open} onOpenChange={(next) => ((byHover.current = false), setOpen(next))}>
      <Popover.Anchor virtualRef={anchorRef} />
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="kc-ring press"
          data-level={level}
          aria-label={label}
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          // A click on a ring the pointer has already opened pins it (it would toggle it shut).
          onClick={(e) => {
            if (byHover.current) {
              e.preventDefault();
              byHover.current = false;
            }
          }}
        >
          <span className="kc-ring-dial">
            <svg viewBox="0 0 24 24" aria-hidden>
              <circle cx="12" cy="12" r="10.5" />
              {pct != null ? <circle cx="12" cy="12" r="10.5" data-fill="" strokeDasharray={`${(Math.max(0, Math.min(100, pct)) / 100) * c} ${c}`} /> : null}
            </svg>
            <span className="kc-ring-center">{center}</span>
          </span>
          {badge != null ? <span className="kc-ring-badge">{badge}</span> : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-label={label}
          onOpenAutoFocus={(e) => byHover.current && e.preventDefault()}
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          className="g-menu pop z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border bg-card p-2 shadow-xl"
          dir={isRtl ? "rtl" : "ltr"}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const TROUBLE = {
  auth: () => t("ورود دوباره لازم است"),
  blocked: () => t("مسدود شده"),
  license: () => t("مجوز لازم است"),
  credit: () => t("اعتبار تمام شده"),
};

/** One engine: its name, each window with its reset time, or the trouble that stops it. */
function EngineBlock({ engine, onLeave }) {
  return (
    <div className="kc-eng">
      <div className="kc-eng-head">
        <EngineLogo id={engine.logo} iconSrc={engine.iconSrc} className="kc-eng-logo" />
        <span className="truncate font-medium" dir="auto">{engine.label}</span>
        {engine.providerName ? <span className="truncate text-xs text-muted-foreground" dir="auto">{engine.providerName}</span> : null}
      </div>
      {engine.windows.map((w, i) => (
        <div key={`${w.label}-${i}`} className="kc-win" data-level={ringLevel(w.pct)}>
          <span className="kc-win-label truncate">{tWindow(w.label)}</span>
          <span className="kc-win-meter" aria-hidden>
            <i style={{ width: `${Math.max(0, Math.min(100, w.pct || 0))}%` }} />
          </span>
          <span className="kc-win-pct">{w.pct == null ? "—" : t("{n}٪", { n: fa(w.pct) })}</span>
          <span className="kc-win-reset">{resetIn(w.resetAt) ? t("تازه تا {time}", { time: resetIn(w.resetAt) }) : ""}</span>
        </div>
      ))}
      {engine.trouble ? (
        <div className="kc-eng-trouble">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden />
          <span className="flex-1">{TROUBLE[engine.trouble]()}</span>
          {engine.trouble === "credit" ? null : (
            <button type="button" className="kc-link press" onClick={() => (onLeave?.(), go("/settings/providers"))}>
              {engine.trouble === "auth" ? t("ورود") : t("تنظیمات")}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function PlanState({ loading, error, empty }) {
  if (loading)
    return (
      <div className="space-y-2 p-2" aria-busy="true">
        <div className="h-3 w-24 animate-pulse rounded bg-muted" />
        <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
      </div>
    );
  if (error)
    return (
      <div className="flex items-center justify-between gap-2 p-2 text-xs text-[var(--bad-text)]">
        <span className="flex min-w-0 items-center gap-1.5"><AlertCircle className="size-3.5 shrink-0" /> <span className="truncate">{error}</span></span>
        <button type="button" onClick={() => loadPlan(true)} title={t("تلاش دوباره")} aria-label={t("تلاش دوباره")} className="kc-iconbtn press">
          <RefreshCw className="size-3.5" />
        </button>
      </div>
    );
  return empty ? <div className="kc-note p-2">{empty}</div> : null;
}

/** The ring of the engine this chat runs on: its fullest plan window, its logo in the middle. */
export function EngineRing({ provider }) {
  const { data: usage, loading, error } = usePlanState();
  const engine = chatEngine(usage, provider);
  if (!engine) return null;
  const pct = engine.worst?.pct ?? null;
  const label = pct == null ? t("مصرف {engine}", { engine: engine.label }) : t("مصرف {engine}: {n}٪", { engine: engine.label, n: fa(pct) });
  return (
    <UsageRing pct={pct} label={label} center={<EngineLogo id={engine.logo} iconSrc={engine.iconSrc} className="size-full" bare />}>
      {!usage ? <PlanState loading={loading || !error} error={error} /> : <EngineBlock engine={engine} />}
      {usage && !engine.windows.length && !engine.trouble ? <PlanState empty={t("این موتور سهمیهٔ پلن گزارش نمی‌دهد.")} /> : null}
      <div className="kc-pop-foot">
        <button type="button" className="kc-link press" onClick={() => go("/settings/providers")}>
          {t("همهٔ موتورها")}
        </button>
      </div>
    </UsageRing>
  );
}

/** The composer's readouts: the context bar and the ring of the chat's engine. The context answer names the
 *  account the next turn runs on; a model pinned in the picker names its own. */
export function ComposerUsage({ chatId, running, provider = null, model = "" }) {
  const [ctx, setCtx] = useState(null);
  const sawRun = useRef(false);
  const loadContext = useCallback(() => {
    if (!chatId) return setCtx(null);
    return api(`/api/chats/${chatId}/context`).then(setCtx, () => setCtx({ available: false }));
  }, [chatId]);
  useEffect(() => {
    setCtx(null);
    loadContext();
  }, [loadContext]);
  // A model switch changes the window (DeepSeek's 128k → Neon's 1M) before any turn runs on it.
  const firstModel = useRef(true);
  useEffect(() => {
    if (firstModel.current) firstModel.current = false;
    else loadContext();
  }, [model, loadContext]);
  // After each turn the window has grown and the plan has been used: read both again.
  useEffect(() => {
    if (running) sawRun.current = true;
    else if (sawRun.current) {
      sawRun.current = false;
      loadContext();
      loadPlan(true);
    }
  }, [running, loadContext]);
  const pinned = String(model || "").includes(":");
  const engine = pinned ? provider : ctx?.provider || provider;
  return (
    <span className="kc-composer-usage">
      {chatId ? <ContextBar chatId={chatId} ctx={ctx} running={running} onCompacted={loadContext} /> : null}
      <EngineRing provider={engine} />
    </span>
  );
}

/** Every engine's windows, for the sidebar chip's popover (or sheet on a phone). */
function EnginesUsage({ onLeave, titled = true }) {
  const { data: usage, loading, error, at } = usePlanState();
  const { list } = allEngines(usage);
  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-1">
        {/* On a phone the sheet's own title says it. */}
        <span className="text-[13px] font-semibold">{titled ? t("مصرف موتورها") : null}</span>
        <span className="flex items-center gap-1">
          {at ? <span className="text-[11px] text-muted-foreground tabular-nums">{clockLabel(new Date(at).toISOString())}</span> : null}
          <button type="button" onClick={() => loadPlan(true)} disabled={loading} title={t("به‌روزرسانی سهمیه")} aria-label={t("به‌روزرسانی سهمیه")} className="kc-iconbtn press">
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </span>
      </div>
      {!usage ? (
        <PlanState loading={loading || !error} error={error} />
      ) : list.length ? (
        <div className={loading ? "opacity-65 transition-opacity" : ""}>
          {list.map((e) => <EngineBlock key={e.id} engine={e} onLeave={onLeave} />)}
        </div>
      ) : (
        <PlanState empty={(usage.providers || []).find((p) => p.error)?.error || t("موتور فعلی سهمیهٔ پلن گزارش نمی‌دهد.")} />
      )}
      <div className="kc-pop-foot">
        <button type="button" className="kc-link press" onClick={() => (onLeave?.(), go("/settings/providers"))}>
          {t("همهٔ موتورها")}
        </button>
        <button type="button" className="kc-link press" onClick={() => (onLeave?.(), go("/settings/tokens"))}>
          {t("گزارش کامل مصرف")}
        </button>
      </div>
    </div>
  );
}

/** Beside the account at the sidebar's foot: the fullest engine's logo and percent, a red dot when an engine
 *  needs signing in; opens every engine's windows. Nothing when no engine reports a plan or a problem. */
export function UsageChip({ onNavigate }) {
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();
  const { data: usage } = usePlanState();
  const { list, top, signIn } = allEngines(usage);
  if (!list.length && !signIn) return null;
  const shown = top || list[0];
  const pct = top?.worst?.pct ?? null;
  const label = [pct == null ? t("مصرف موتورها") : t("مصرف موتورها: پرترین {engine} {n}٪", { engine: shown.label, n: fa(pct) }), signIn ? t("یک موتور ورود دوباره می‌خواهد") : null].filter(Boolean).join(" · ");
  const leave = () => {
    setOpen(false);
    onNavigate?.();
  };
  const trigger = (
    <button type="button" className="kc-uchip press" data-level={ringLevel(pct)} aria-label={label} title={label} onClick={mobile ? () => setOpen(true) : undefined}>
      {shown ? <EngineLogo id={shown.logo} iconSrc={shown.iconSrc} className="size-4" bare /> : null}
      {pct != null ? <span>{t("{n}٪", { n: fa(pct) })}</span> : null}
      {signIn ? <span className="kc-uchip-dot" aria-hidden /> : null}
    </button>
  );
  if (mobile)
    return (
      <>
        {trigger}
        <NovaSheet open={open} onOpenChange={setOpen} title={t("مصرف موتورها")}>
          <EnginesUsage onLeave={leave} titled={false} />
        </NovaSheet>
      </>
    );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label={t("مصرف موتورها")}
          className="g-menu pop scrollbar-thin z-50 w-[22rem] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-2xl border bg-card p-2 shadow-xl"
          style={{ maxHeight: "min(36rem, var(--radix-popover-content-available-height))" }}
          dir={isRtl ? "rtl" : "ltr"}
        >
          <EnginesUsage onLeave={leave} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
