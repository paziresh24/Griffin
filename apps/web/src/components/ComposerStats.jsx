import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Popover } from "radix-ui";
import { AlertCircle, ArrowUpLeft, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { loadLevel } from "../host-health.js";
import { EngineLogo, engineLogoId, engineIconSrc } from "./EngineLogo.jsx";
import { isRtl, locale, num, t, tWindow } from "../i18n.js";
import { clockLabel } from "../elapsed.js";

// The server's live resources (GET /api/host) behind the sidebar's alert line (HostNotice), and the
// composer's ring for the chat's context window with the plan limits behind it
// (GET /api/chats/:id/context, GET /api/usage). There is no resources gauge in the composer: the
// alerts say what matters.
// Styles: .kc-usage-* in styles.css.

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

function resetIn(at) {
  const ms = new Date(at).getTime() - Date.now();
  if (!at || !Number.isFinite(ms) || ms <= 0) return null;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  return h >= 24 ? t("{n} روز", { n: fa(Math.floor(h / 24)) }) : h ? t("{h} ساعت و {m} دقیقه", { h: fa(h), m: fa(m) }) : t("{n} دقیقه", { n: fa(m) });
}
const windowPercent = (w) => (w.percentage != null ? Math.round(Number(w.percentage)) : w.limit ? Math.round((Number(w.used) / Number(w.limit)) * 100) : null);
const tokens = (n) => (n >= 1e6 ? `${round1(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));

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

const planWindows = (usage) =>
  (usage?.providers || []).flatMap((p) =>
    (p.windows || []).map((w) => ({
      ...w,
      pct: windowPercent(w),
      provider: p.id,
      engine: p.label || p.id,
      providerName: p.providerName || "",
      logo: engineLogoId(p) || p.logo || p.plan || p.kind,
      iconSrc: engineIconSrc(p),
    })),
  );
// The fullest plan window, for the ring's tooltip and its second colour.
const worstWindow = (windows) => windows.reduce((worst, w) => (w.pct != null && (!worst || w.pct > worst.pct) ? w : worst), null);

// The ring: how full this chat's context window is, with its number beside it; the popover adds the
// plan's windows, by engine.
export function UsageRing({ chatId, running, provider = null, model = "" }) {
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState(null);
  const { data: usage, loading: planLoading, error: planError, at: planAt } = usePlanState();
  const sawRun = useRef(false);
  const loadContext = useCallback(() => {
    if (!chatId) return setContext(null);
    return api(`/api/chats/${chatId}/context`).then(setContext, () => setContext({ available: false }));
  }, [chatId]);
  useEffect(() => {
    setContext(null);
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
  const onOpenChange = (next) => {
    setOpen(next);
    if (next) {
      loadContext();
      loadPlan();
    }
  };
  const hasContext = Boolean(context?.available);
  const percent = hasContext ? context.percent : 0;
  const circumference = 2 * Math.PI * 6;
  const windows = planWindows(usage);
  // Only show the status dot next to the context ring for THIS chat's own active engine (not an unrelated backup engine).
  const ownWindows = provider ? windows.filter((w) => w.provider === provider) : [];
  const worst = worstWindow(ownWindows);
  const engineGroups = [];
  const seenProviders = new Set();
  for (const w of windows) {
    if (seenProviders.has(w.provider)) continue;
    seenProviders.add(w.provider);
    engineGroups.push({ id: w.provider, label: w.engine, providerName: w.providerName, logo: w.logo, iconSrc: w.iconSrc });
  }
  const troubleProviders = (usage?.providers || []).filter(
    (p) => !seenProviders.has(p.id) && p.enabled && (p.blocked || p.licenseRequired || p.limitedUntil || ["auth", "credit"].includes(p.state)),
  );
  const title = [hasContext ? t("پنجرهٔ زمینه {fa}٪", { fa: fa(percent) }) : t("پنجرهٔ زمینه"), worst ? t("سهمیهٔ موتور این گفتگو ({engine} · {label}): {fa}٪", { engine: worst.engine, label: tWindow(worst.label), fa: fa(worst.pct) }) : null].filter(Boolean).join(" · ");
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button type="button" className="kc-usage-trigger gap-1 text-muted-foreground hover:text-foreground" aria-label={t("مصرف: {n}٪ از پنجرهٔ زمینه", { n: fa(percent) })} title={title}>
          <svg viewBox="0 0 16 16" className="kc-usage-ring" data-level={level(percent)} aria-hidden>
            <circle cx="8" cy="8" r="6" />
            <circle cx="8" cy="8" r="6" data-fill="" strokeDasharray={`${(percent / 100) * circumference} ${circumference}`} />
          </svg>
          {chatId ? <span className="inline-block w-7 text-start text-[11px] tabular-nums">{hasContext ? t("{fa}٪", { fa: fa(percent) }) : ""}</span> : null}
          {worst && level(worst.pct) !== "ok" ? <span className="kc-usage-dot" data-level={level(worst.pct)} aria-hidden /> : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          side="top"
          sideOffset={6}
          collisionPadding={16}
          className="g-menu pop kc-usage scrollbar-thin z-50 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-2xl border bg-card p-3.5 shadow-xl"
          style={{ maxHeight: "min(32rem, var(--radix-popover-content-available-height))" }}
          dir={isRtl ? "rtl" : "ltr"}
        >
          <section>
            <div className="kc-usage-head">
              <span className="kc-usage-title">{t("پنجرهٔ زمینه")}</span>
              {hasContext ? <span className="kc-usage-big ltr">{t("{fa}٪", { fa: fa(context.percent) })}</span> : null}
            </div>
            {!chatId ? (
              <div className="kc-note">{t("پس از اولین پیام نمایش داده می‌شود")}</div>
            ) : !context ? (
              <div className="mt-1.5 space-y-1.5" aria-busy="true">
                <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
                <div className="ms-auto h-2.5 w-20 animate-pulse rounded bg-muted" />
              </div>
            ) : !hasContext ? (
              <div className="kc-note">{t("پس از پیامِ بعدی نمایش داده می‌شود")}</div>
            ) : (
              <>
                <Bar percent={context.percent} />
                <div className="flex items-center justify-between gap-2">
                  {/* «خلاصه‌سازی»: the chat's own /compact, from where the fullness shows (it used to be typed only). */}
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      setOpen(false);
                      api(`/api/chats/${chatId}/messages`, { method: "POST", body: { text: "/compact", intent: "send" } })
                        .then(() => toast.success(t("خلاصه‌سازی گفتگو شروع شد")))
                        .catch((error) => toast.error(t("خلاصه‌سازی شروع نشد"), { description: String(error?.message || error) }));
                    }}
                    title={running ? t("بعد از تمام شدن کار") : t("گفتگو خلاصه می‌شود تا جای پنجرهٔ زمینه باز شود (/compact)")}
                    className="press rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    {t("خلاصه‌سازی")}
                  </button>
                  <div className="kc-note ltr text-end">
                    {tokens(context.used)} / {tokens(context.window)}
                  </div>
                </div>
              </>
            )}
          </section>
          <div className="my-3 h-px bg-border/80" />
          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="kc-usage-title m-0">{t("سهمیهٔ موتورها")}</span>
              <div className="flex items-center gap-1">
                {planAt ? <span className="text-[10px] text-muted-foreground tabular-nums">{clockLabel(new Date(planAt).toISOString())}</span> : null}
                <button
                  type="button"
                  onClick={() => { loadContext(); loadPlan(true); }}
                  disabled={planLoading}
                  title={t("به‌روزرسانی سهمیه")}
                  aria-label={t("به‌روزرسانی سهمیه")}
                  className="press inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCw className={`size-3.5 ${planLoading ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>
            {planLoading && !usage ? (
              <div className="space-y-2.5" aria-busy="true">
                {[0, 1].map((i) => (
                  <div key={i} className="space-y-1.5 rounded-xl bg-muted/40 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-3 w-24 animate-pulse rounded bg-muted" />
                      <div className="h-3 w-10 animate-pulse rounded bg-muted" />
                    </div>
                    <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
                  </div>
                ))}
              </div>
            ) : planError && !usage ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-bad/30 bg-bad/5 px-2.5 py-2 text-xs text-bad">
                <span className="flex items-center gap-1.5 truncate"><AlertCircle className="size-3.5 shrink-0" /> {planError}</span>
                <button type="button" onClick={() => loadPlan(true)} title={t("تلاش دوباره")} aria-label={t("تلاش دوباره")} className="press inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-bad/10">
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
            ) : windows.length || troubleProviders.length ? (
              <div className={`space-y-2.5 transition-opacity ${planLoading ? "opacity-65" : ""}`}>
                {engineGroups.map((eng) => (
                  <div key={eng.id} className="kc-usage-engine rounded-xl bg-muted/30 p-2">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <EngineLogo id={eng.logo} iconSrc={eng.iconSrc} className="size-3.5 shrink-0" bare />
                        <span className="kc-note truncate font-medium text-foreground" dir="auto">{eng.label}</span>
                      </span>
                      {eng.providerName ? (
                        <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{eng.providerName}</span>
                      ) : null}
                    </div>
                    {windows
                      .filter((w) => w.provider === eng.id)
                      .map((w, i) => (
                        <div key={i} className="kc-usage-limit">
                          <div className="kc-usage-head">
                            <span>{tWindow(w.label)}</span>
                            <span className="ltr kc-usage-num">{w.pct == null ? "—" : t("{fa}٪", { fa: fa(w.pct) })}</span>
                          </div>
                          <Bar percent={w.pct} />
                          {resetIn(w.resetAt) ? <div className="kc-note">{t("تازه می‌شود تا {resetIn}", { resetIn: resetIn(w.resetAt) })}</div> : null}
                        </div>
                      ))}
                  </div>
                ))}
                {troubleProviders.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { setOpen(false); window.location.hash = "/settings/providers"; }}
                    className="press flex w-full items-center justify-between gap-2 rounded-xl border border-warn/30 bg-warn/5 px-2.5 py-1.5 text-start text-[11px] hover:bg-warn/10"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <EngineLogo id={engineLogoId(p) || p.logo || p.kind} iconSrc={engineIconSrc(p)} className="size-3.5 shrink-0" bare />
                      <span className="truncate font-medium text-foreground">{p.label || p.id}</span>
                    </span>
                    <span className="shrink-0 text-warn">
                      {p.blocked ? t("مسدود") : p.licenseRequired ? t("مجوز") : p.state === "auth" ? t("ورود دوباره") : p.state === "credit" ? t("اعتبار تمام") : t("سقف پر")}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="kc-note">{(usage?.providers || []).find((p) => p.error)?.error || t("موتور فعلی سهمیهٔ پلن گزارش نمی‌دهد.")}</div>
            )}
            <div className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2">
              <button
                type="button"
                onClick={() => { setOpen(false); window.location.hash = "/settings/tokens"; }}
                className="press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10"
              >
                {t("گزارش کامل مصرف")} <ArrowUpLeft className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => { setOpen(false); window.location.hash = "/settings/providers"; }}
                className="press rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t("موتورها")}
              </button>
            </div>
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
