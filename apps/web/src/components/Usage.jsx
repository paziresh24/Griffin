import { Gauge, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { refreshPolled, usePolling } from "../api.js";
import { useAction } from "../action.js";
import { useFlag } from "../ui-prefs.js";
import { EngineLogo, engineLogoId, engineIconSrc } from "./EngineLogo.jsx";
import { formatTokens } from "../tokens-format.js";
import { exactTime } from "../elapsed.js";
import { locale, t, tWindow } from "../i18n.js";

// Settings → «مصرف و سهمیه» (when open={true}) & header/compact usage popover (when open={false}).
// Each active provider/account is shown independently by its unique id (never merged by label) with
// its vendor icon, clear service badge, live windows, and reset time in Tehran time.

const fmt = (n) => formatTokens(n);
const num = (n) => Number(n || 0).toLocaleString(locale);
const fresh = (p) => Math.max(0, Number(p?.total || 0) - Number(p?.cacheRead || 0));

const quotaWindows = (p) => (p.windows || []).filter((w) => w.percentage != null && Number.isFinite(Number(w.percentage)));

function statusBadge(p) {
  if (!p.enabled) return { label: t("خاموش"), cls: "bg-muted text-muted-foreground" };
  if (p.licenseRequired) return { label: t("مجوز آنتی‌گرویتی تأیید نشد"), cls: "bg-red-500/15 text-red-500" };
  if (p.blocked) return { label: t("دسترسی حساب مسدود است"), cls: "bg-red-500/15 text-red-500" };
  if (p.state === "no_key") return { label: t("نیاز به ورود"), cls: "bg-red-500/15 text-red-500" };
  if (p.state === "credit") return { label: t("اعتبار تمام"), cls: "bg-red-500/15 text-red-500" };
  if (p.state === "auth") return { label: t("نیاز به ورود"), cls: "bg-red-500/15 text-red-500" };
  if (p.limitedUntil) return { label: t("محدود تا {time}", { time: exactTime(p.limitedUntil) }), cls: "bg-amber-500/15 text-amber-500" };
  const maxPct = Math.max(0, ...quotaWindows(p).map((w) => Number(w.percentage)));
  if (maxPct >= 95) return { label: t("سقف پر"), cls: "bg-red-500/15 text-red-500" };
  if (maxPct >= 80) return { label: t("نزدیک سقف"), cls: "bg-amber-500/15 text-amber-500" };
  if (p.plan === "antigravity" && !p.checked) return { label: t("وارد شده، در انتظار تست"), cls: "bg-muted text-muted-foreground" };
  return { label: t("فعال", { ctx: "status" }), cls: "bg-emerald-500/15 text-emerald-500" };
}

function barTone(p) {
  if (p >= 95) return "bg-red-500";
  if (p >= 80) return "bg-amber-500";
  return "bg-primary";
}

function ProviderQuotaCard({ p, zaiExtra }) {
  const logo = engineLogoId(p);
  const st = statusBadge(p);
  const windows = quotaWindows(p);
  const showZaiCalls = logo === "zai" && zaiExtra?.ok && zaiExtra.remainingCalls != null;

  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-2xl border bg-card p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-xl border bg-muted/40">
            <EngineLogo id={logo} iconSrc={engineIconSrc(p)} name={p.label || p.id} className="size-4.5" bare />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-xs font-semibold">{p.label || p.id}</span>
              {p.providerName && (
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {p.providerName}
                </span>
              )}
            </div>
            {p.email && p.email !== p.label && (
              <div className="truncate text-[10px] text-muted-foreground">
                <bdi className="ltr">{p.email}</bdi>
              </div>
            )}
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${st.cls}`}>{st.label}</span>
      </div>

      {windows.length > 0 ? (
        <div className="space-y-2 rounded-xl bg-muted/35 p-2.5">
          {windows.map((w) => {
            const pctVal = Math.min(100, Math.max(0, Math.round(Number(w.percentage))));
            return (
              <div key={w.label} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate font-medium text-foreground/90">{tWindow(w.label)}</span>
                  <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                    <bdi className="ltr font-semibold">{pctVal}%</bdi>
                    {w.resetAt ? <span className="text-[10px] text-muted-foreground">· {exactTime(w.resetAt)}</span> : null}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className={`h-full rounded-full transition-all ${barTone(pctVal)}`} style={{ width: `${Math.max(pctVal, pctVal > 0 ? 2 : 0)}%` }} />
                </div>
              </div>
            );
          })}
          {showZaiCalls && (
            <div className="flex items-center justify-between border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground">
              <span>{t("سقف تماس ۵ ساعته Z.ai")}</span>
              <span className="tabular-nums text-foreground">
                <bdi className="ltr">
                  {num(zaiExtra.remainingCalls)} / {num(zaiExtra.limitCalls || 0)}
                </bdi>
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl bg-muted/25 px-2.5 py-2 text-[11px] text-muted-foreground">
          {p.error
            ? t("خطا در خواندن سهمیه: {err}", { err: p.error })
            : p.limitedUntil
              ? t("محدودیت موقت تا {time}", { time: exactTime(p.limitedUntil) })
              : p.quotaUnavailable
                ? t("درصد سهمیه در دسترس نیست.")
                : t("این سرویس پنجرهٔ درصدی ندارد؛ وضعیت اتصال فعال است.")}
        </div>
      )}
    </div>
  );
}

export function UsageBadge({ open: alwaysOpen = false } = {}) {
  const data = usePolling("/api/usage", 30_000);
  const zaiExtra = usePolling(alwaysOpen ? "/api/usage/zai" : null, 60_000);
  const [open, setOpen] = useState(false);

  const show = useFlag("usageMeters");

  const liveData = data;
  const providers = liveData?.providers || [];
  const hasWindows = providers.some((p) => quotaWindows(p).length > 0);
  const last5h = liveData?.local?.last5h || {};
  const last7d = liveData?.local?.last7d || {};

  // The answer reaches `data` through the shared poll (api.js listeners): no local copy that would freeze
  // the numbers after one manual refresh (audit 12-17 regression).
  const [refresh, refreshing] = useAction(() => refreshPolled("/api/usage"), { failText: t("سهمیه خوانده نشد") });

  if (alwaysOpen) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">{t("سهمیه و وضعیت موتورها")}</h2>
            <p className="text-xs text-muted-foreground">{t("پایش لحظه‌ای سقف ۵ ساعته، هفتگی و سلامت همهٔ موتورهای روشن همین نصب")}</p>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            title={t("به‌روزرسانی سهمیه")}
            aria-label={t("به‌روزرسانی سهمیه")}
            className="press inline-flex size-8 items-center justify-center rounded-lg border bg-card text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Local quick summary (5h & 7d) — skeletons while loading instead of lying with 0 */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {!liveData ? (
            [0, 1].map((i) => (
              <div key={i} className="space-y-2 rounded-xl border bg-card px-3.5 py-3">
                <div className="h-3 w-24 animate-pulse rounded bg-muted" />
                <div className="h-5 w-28 animate-pulse rounded bg-muted" />
                <div className="h-3 w-20 animate-pulse rounded bg-muted" />
              </div>
            ))
          ) : (
            <>
              <div className="rounded-xl border bg-card px-3.5 py-2.5">
                <div className="text-[11px] text-muted-foreground">{t("مصرف ۵ ساعت اخیر")}</div>
                <div className="mt-0.5 text-base font-semibold tabular-nums">
                  <bdi className="ltr">{fmt(fresh(last5h))}</bdi>{" "}
                  <span className="text-xs font-normal text-muted-foreground">{t("تازه", { ctx: "tokens" })}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {t("کل با کش")}: <bdi className="ltr">{fmt(last5h.total)}</bdi>
                </div>
              </div>
              <div className="rounded-xl border bg-card px-3.5 py-2.5">
                <div className="text-[11px] text-muted-foreground">{t("مصرف ۷ روز اخیر")}</div>
                <div className="mt-0.5 text-base font-semibold tabular-nums">
                  <bdi className="ltr">{fmt(fresh(last7d))}</bdi>{" "}
                  <span className="text-xs font-normal text-muted-foreground">{t("تازه", { ctx: "tokens" })}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {t("کل با کش")}: <bdi className="ltr">{fmt(last7d.total)}</bdi>
                </div>
              </div>
            </>
          )}
        </div>

        {!liveData ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-3 rounded-2xl border bg-card p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="size-8 animate-pulse rounded-xl bg-muted" />
                    <div className="space-y-1.5">
                      <div className="h-3.5 w-28 animate-pulse rounded bg-muted" />
                      <div className="h-2.5 w-20 animate-pulse rounded bg-muted" />
                    </div>
                  </div>
                  <div className="h-5 w-14 animate-pulse rounded-full bg-muted" />
                </div>
                <div className="space-y-2 rounded-xl bg-muted/35 p-2.5">
                  <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
                  <div className="h-2 w-3/4 animate-pulse rounded-full bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : providers.length === 0 ? (
          <div className="rounded-2xl border border-dashed p-6 text-center text-xs text-muted-foreground">
            {t("هیچ موتور فعالی روشن نیست.")}
          </div>
        ) : (
          <div className={`grid grid-cols-1 gap-3 transition-opacity md:grid-cols-2 ${refreshing ? "opacity-65" : ""}`}>
            {providers.map((p) => (
              <ProviderQuotaCard key={p.id} p={p} zaiExtra={zaiExtra} />
            ))}
          </div>
        )}
      </div>
    );
  }

  if (!show || !data) return null;
  if (!hasWindows && !last5h.total && !last7d.total) return null;

  const compactSummary = providers
    .filter((p) => quotaWindows(p).length)
    .slice(0, 2)
    .map((p) => `${p.label}: ${quotaWindows(p).map((w) => `${Math.round(w.percentage)}%`).join("/")}`)
    .join(" · ");

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="press flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs text-muted-foreground hover:text-foreground"
        title={t("سهمیه و مصرف")}
      >
        <Gauge className="size-3.5" />
        <span className="hidden max-w-44 truncate sm:inline">{compactSummary || `${fmt(last5h.total)} / ${t("۵س")}`}</span>
      </button>
      {open && (
        <div
          className="absolute left-0 top-9 z-40 w-80 space-y-2.5 rounded-2xl border bg-popover p-3 text-xs shadow-lg"
          onMouseLeave={() => setOpen(false)}
        >
          {providers.map((p) => (
            <div key={p.id} className="space-y-1.5 rounded-xl border border-border/60 bg-background/50 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <EngineLogo id={engineLogoId(p)} iconSrc={engineIconSrc(p)} name={p.label || p.id} className="size-3.5 shrink-0" bare />
                  <span className="truncate font-semibold">{p.label || p.id}</span>
                </span>
                {p.providerName && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{p.providerName}</span>}
              </div>
              {p.windows?.length ? (
                quotaWindows(p).map((w) => (
                  <div key={w.label}>
                    <div className="flex justify-between text-[11px] text-muted-foreground">
                      <span>{w.label}</span>
                      <span className="tabular-nums">{Math.round(w.percentage)}%</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className={`h-full ${barTone(w.percentage)}`} style={{ width: `${Math.min(100, w.percentage)}%` }} />
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-[11px] text-muted-foreground">{statusBadge(p).label}</div>
              )}
            </div>
          ))}
          <div className="flex justify-between border-t pt-2 text-[11px] text-muted-foreground">
            <span>{t("۵ ساعت")}</span>
            <span>{fmt(last5h.total)}</span>
          </div>
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span>{t("۷ روز")}</span>
            <span>{fmt(last7d.total)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
