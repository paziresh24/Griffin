import { useEffect, useMemo, useState } from "react";
import { ClipboardCopy, Loader2 } from "lucide-react";
import { api, navigate } from "../api.js";
import { textDir } from "../dir.js";
import { toast } from "sonner";
import { chartBars, dayFresh, dayReportText, formatDayCalendar, formatTokens, formatUsd, labelledDays, modelOrder, quickDays } from "../tokens-format.js";
import { locale, t } from "../i18n.js";
import { humanModelName } from "../model-names.js";
import { copyText } from "../copy.js";

// Settings → «مصرف توکن»: daily chart (effective vs total vs turns) with Y-axis,
// gridlines, interactive hover/tap inspection, model shares, and top chats.

const RANGES = [7, 30, 90];
const METRICS = [
  { id: "fresh", label: () => t("مصرف مؤثر (بدون کش)") },
  { id: "total", label: () => t("کل توکن (با کش)") },
  { id: "turns", label: () => t("تعداد نوبت") },
];
const SERIES = 6;
const colour = (index) => `var(--series-${Math.min(Math.max(index, 0), SERIES - 1)})`;
const fmtNum = (n) => Number(n || 0).toLocaleString(locale);
const share = (part, whole) => `${whole ? Math.round((part / whole) * 100) : 0}%`;
const usd = formatUsd;

function Stat({ label, value, sub, className = "" }) {
  return (
    <div className={`g-tok-stat rounded-xl border bg-card px-3.5 py-2.5 ${className}`}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">
        <bdi className="ltr">{value}</bdi>
      </div>
      {sub && <div className="mt-1 truncate text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

function DailyChart({ days, order, metric, onMetric, onPickDay }) {
  const { axisMax, ticks, bars } = useMemo(() => chartBars(days, order, metric), [days, order, metric]);
  const labelled = useMemo(() => labelledDays(bars.length), [bars.length]);
  const [hovered, setHovered] = useState(null);

  const activeIndex = useMemo(() => {
    if (hovered != null && bars[hovered]) return hovered;
    for (let i = bars.length - 1; i >= 0; i--) if (bars[i].value > 0) return i;
    return bars.length - 1;
  }, [hovered, bars]);
  const active = bars[activeIndex] || null;
  const formatVal = (v) => (metric === "turns" ? fmtNum(v) : formatTokens(v));

  return (
    <div className="rounded-2xl border bg-card p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div>
          <div className="text-sm font-medium">{t("روند مصرف روزانه")}</div>
          <div className="text-[11px] text-muted-foreground">
            {metric === "fresh"
              ? t("ورودی تازه، خروجی و ساخت کش (بدون خواندن از کش تا روزهای پرکش مقیاس را خراب نکنند)")
              : metric === "total"
                ? t("جمع کل توکن‌های پردازش‌شده شامل خواندن از کش")
                : t("تعداد پیام‌ها و نوبت‌های پاسخ‌دهی در هر روز")}
          </div>
        </div>
        <div className="g-tok-ranges flex flex-wrap gap-1 rounded-xl border bg-muted/40 p-1" role="group" aria-label={t("نوع نمودار")}>
          {METRICS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={metric === m.id}
              onClick={() => onMetric(m.id)}
              className={`press rounded-lg px-2.5 py-1 text-[11px] transition-colors ${metric === m.id ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
            >
              {m.label()}
            </button>
          ))}
        </div>
      </div>

      {/* Inspected day strip (updates on hover or tap without covering bars) */}
      {active && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{formatDayCalendar(active.date, "full")}</span>
            <span className="text-muted-foreground">·</span>
            <span className="font-medium">
              <bdi className="ltr">{formatVal(active.value)}</bdi>{" "}
              <span className="font-normal text-muted-foreground">{metric === "turns" ? t("نوبت") : t("توکن")}</span>
            </span>
            {metric !== "turns" && (
              <span className="text-[11px] text-muted-foreground">({t("{n} نوبت", { n: fmtNum(active.turns) })})</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>{t("ورودی {n}", { n: formatTokens(active.input) })}</span>
            <span>{t("خروجی {n}", { n: formatTokens(active.output) })}</span>
            <span>{t("کش {n}", { n: formatTokens(active.cacheRead) })}</span>
            {active.segments.slice(0, 3).map((s) => (
              <span key={s.model} className="inline-flex items-center gap-1 text-foreground">
                <span className="size-2 rounded-full" style={{ background: colour(s.index) }} />
                <bdi className="ltr font-mono text-[10px]" title={s.model}>{humanModelName(s.model)}</bdi>
                <bdi className="ltr text-[10px] text-muted-foreground">{formatVal(s.tokens)}</bdi>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Chart area with left Y-axis, horizontal gridlines, and stacked bars */}
      <div className="flex gap-2.5" dir="ltr">
        <div className="flex h-48 w-10 shrink-0 flex-col justify-between pb-6 text-right font-mono text-[10px] text-muted-foreground tabular-nums">
          {ticks.map((tick, idx) => (
            <span key={idx} className="leading-none">
              {axisMax > 0 ? formatVal(tick) : idx === ticks.length - 1 ? "0" : ""}
            </span>
          ))}
        </div>
        <div className="relative flex min-w-0 flex-1 flex-col">
          <div className="relative flex h-48 items-end gap-[2px] border-b border-border/80" role="img" aria-label={t("مصرف روزانهٔ توکن به تفکیک مدل")}>
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
              {ticks.map((_, idx) => (
                <div
                  key={idx}
                  className={`w-full ${idx === ticks.length - 1 ? "border-b border-transparent" : "border-t border-dashed border-border/50"}`}
                />
              ))}
            </div>

            {bars.map((bar, i) => {
              const isSelected = activeIndex === i;
              return (
                <button
                  key={bar.date}
                  type="button"
                  onMouseEnter={() => setHovered(i)}
                  onFocus={() => setHovered(i)}
                  onClick={() => {
                    setHovered(i);
                    onPickDay?.(bar.date);
                  }}
                  aria-label={`${formatDayCalendar(bar.date, "full")}: ${formatVal(bar.value)}`}
                  className={`group relative z-10 flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t px-px transition-colors focus:outline-none ${isSelected ? "bg-accent/35" : "hover:bg-accent/20"}`}
                >
                  <div
                    className={`flex w-full max-w-6 flex-col-reverse overflow-hidden rounded-t transition-opacity ${bar.value > 0 ? (isSelected ? "opacity-100 ring-1 ring-primary/40" : "opacity-85 group-hover:opacity-100") : "opacity-0"}`}
                    style={{ height: `${bar.heightPct}%` }}
                  >
                    {bar.segments.map((s) => (
                      <div
                        key={s.model}
                        style={{
                          height: `${s.share * 100}%`,
                          background: colour(s.index),
                          minHeight: s.tokens > 0 ? "1.5px" : 0,
                        }}
                      />
                    ))}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex h-6 items-center gap-[2px] pt-1 text-[10px] text-muted-foreground tabular-nums">
            {bars.map((bar, i) => (
              <div key={bar.date} className="relative min-w-0 flex-1 text-center">
                {labelled(i) && (
                  <span className="absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap" dir="auto">
                    {formatDayCalendar(bar.date, "short")}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {order.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
          {order.map((model, i) => (
            <span key={model} className="inline-flex items-center gap-1.5">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: colour(i) }} />
              <bdi className="ltr font-mono text-foreground" title={model}>{humanModelName(model)}</bdi>
            </span>
          ))}
          {days.some((d) => Object.keys(d.byModel || {}).length > order.length) && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: colour(order.length) }} />
              <span>{t("سایر مدل‌ها")}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function DayBreakdown({ timeZone, date, onDate }) {
  const quick = quickDays(new Date(), timeZone);
  const picked = date || quick.today;
  const [day, setDay] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    const load = () => api(`/api/usage/tokens?date=${picked}`).then((body) => alive && setDay(body.day), () => alive && setFailed(true));
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [picked]);

  const copy = async () => {
    if (await copyText(dayReportText(day))) toast.success(t("کپی شد"));
    else toast.error(t("کپی نشد"));
  };
  const chats = day?.chats || [];
  const totals = day?.totals || {};
  const stale = day && day.date !== picked;
  const quickButtons = [
    [quick.today, t("امروز")],
    [quick.yesterday, t("دیروز")],
    [quick.dayBefore, t("پریروز")],
  ];

  return (
    <div className="g-tok-table space-y-3 rounded-2xl border bg-card p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{t("تفکیک روزانهٔ گفتگوها")}</div>
          <div className="text-[11px] text-muted-foreground">{t("مصرف هر گفتگو در یک روز مشخص، بر اساس زمان هر نوبت")}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("انتخاب روز")}>
          {quickButtons.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={picked === key}
              onClick={() => onDate(key)}
              className={`press rounded-full px-3 py-1 text-xs ${picked === key ? "bg-accent font-medium text-primary" : "border text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
          <input
            type="date"
            value={picked}
            max={quick.today}
            onChange={(e) => e.target.value && onDate(e.target.value)}
            aria-label={t("انتخاب تاریخ")}
            className="rounded-full border bg-background px-2.5 py-1 text-xs"
          />
          <button
            type="button"
            onClick={copy}
            disabled={!day}
            className="press inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <ClipboardCopy className="size-3.5" />
            {t("کپی گزارش")}
          </button>
        </div>
      </div>

      <div className="min-h-24">
        {failed && !day ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("خوانده نشد. کمی بعد دوباره امتحان کنید.")}</p>
        ) : !day ? (
          // The shape of what is coming (the five numbers, then rows), not a lone spinner.
          <div className="space-y-3" aria-busy="true" aria-label={t("در حال بارگذاری")}>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className={`h-[3.75rem] animate-pulse rounded-xl border bg-muted/40 ${i === 0 ? "col-span-2 lg:col-span-1" : ""}`} style={{ animationDelay: `${i * 80}ms` }} />
              ))}
            </div>
            {[0, 1, 2].map((i) => <div key={i} className="h-11 animate-pulse rounded-xl bg-muted/40" style={{ animationDelay: `${i * 120}ms` }} />)}
          </div>
        ) : (
          <div className={`space-y-3 ${stale ? "opacity-60" : ""}`}>
            {/* Five numbers: the total takes the whole first row below lg, so no card is left alone on
                the last row (588 §5: 2+2+1). */}
            <div className="g-tok-stats grid grid-cols-2 gap-2.5 lg:grid-cols-5">
              <Stat className="col-span-2 lg:col-span-1" label={t("کل توکن (با کش)")} value={formatTokens(totals.total)} />
              <Stat label={t("مصرف مؤثر (بدون کش)")} value={formatTokens(totals.fresh)} />
              <Stat label={t("خواندن از کش")} value={formatTokens(totals.cacheRead)} />
              <Stat label={t("هزینهٔ تخمینی")} value={usd(totals.cost)} />
              <Stat label={t("گفتگوی فعال")} value={fmtNum(chats.length)} />
            </div>
            {!chats.length ? (
              <p className="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">{t("در این روز مصرفی ثبت نشده است.")}</p>
            ) : (
              <div className="space-y-2">
                {chats.map((c) => (
                  <div key={c.chatId} className="rounded-xl border border-border/50 bg-background/40 px-2.5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => navigate(c.chatId)}
                        dir={textDir(c.title || t("گفتگو"))}
                        className="min-w-0 flex-1 truncate text-start font-medium hover:text-primary hover:underline"
                      >
                        {c.title || String(c.chatId).slice(0, 8)}
                      </button>
                      <span className="shrink-0 text-[11px] tabular-nums">
                        <bdi className="ltr font-semibold">{formatTokens(c.fresh)}</bdi>{" "}
                        <span className="text-muted-foreground">
                          / <bdi className="ltr">{formatTokens(c.total)}</bdi> · {t("کش {n}", { n: formatTokens(c.cacheRead) })} · <bdi className="ltr">{usd(c.cost)}</bdi>
                        </span>
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(c.sharePct > 0 ? 2 : 0, Math.round(c.sharePct))}%` }} />
                      </div>
                      <span className="min-w-0 max-w-[60%] truncate text-[10px] text-muted-foreground">
                        <bdi className="ltr">{(c.models || []).join(", ")}</bdi> · {t("{n} نوبت", { n: fmtNum(c.turns) })} · {c.sharePct > 0 && c.sharePct < 1 ? "<1" : Math.round(c.sharePct)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function TokensSection() {
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState("fresh");
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [pickedDate, setPickedDate] = useState(null);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    const load = () => api(`/api/usage/tokens?days=${days}`).then((body) => alive && setData(body), () => alive && setFailed(true));
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [days]);

  const order = useMemo(() => (data?.days ? modelOrder(data.days) : []), [data]);
  const colorOf = useMemo(() => new Map(order.map((m, i) => [m, colour(i)])), [order]);

  const totals = data?.totals || {};
  const byModel = data?.byModel || [];
  const byChat = data?.byChat || [];
  const freshTotal = dayFresh(totals);
  const allTotal = Number(totals.total) || 0;
  const cachePct = allTotal > 0 ? Math.round(((Number(totals.cacheRead) || 0) / allTotal) * 100) : 0;
  const totalTurns = useMemo(() => byModel.reduce((s, m) => s + (m.turns || 0), 0), [byModel]);
  const activeDays = useMemo(() => (data?.days || []).filter((d) => (d.total || 0) > 0).length, [data]);
  const topModel = byModel[0] || null;
  const maxChatFresh = useMemo(() => Math.max(1, ...byChat.map((c) => dayFresh(c))), [byChat]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("مصرف توکن")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("تفکیک مصرف مؤثر، کش و مدل‌ها در گفتگوهای همین نصب")}
            {data?.timeZone ? (
              <>
                {" "}
                · <bdi className="ltr">{data.timeZone}</bdi>
              </>
            ) : null}
          </p>
        </div>
        <div className="g-tok-ranges flex gap-1.5" role="group" aria-label={t("بازهٔ زمانی")}>
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => setDays(d)}
              className={`press rounded-full px-3 py-1 text-xs ${days === d ? "bg-accent font-medium text-primary" : "border text-muted-foreground hover:text-foreground"}`}
            >
              {t("{n} روز", { n: fmtNum(d) })}
            </button>
          ))}
        </div>
      </div>

      {failed && !data ? (
        <p className="py-12 text-center text-sm text-muted-foreground">{t("خوانده نشد. کمی بعد دوباره امتحان کنید.")}</p>
      ) : !data ? (
        <div className="flex justify-center py-12">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : !allTotal ? (
        <p className="rounded-2xl border border-dashed py-12 text-center text-sm text-muted-foreground">{t("در این بازه مصرفی ثبت نشده است.")}</p>
      ) : (
        <div className={`space-y-4 ${data.range !== days ? "opacity-60" : ""}`}>
          <div className="g-tok-stats grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Stat
              label={t("مصرف مؤثر (بدون کش)")}
              value={formatTokens(freshTotal)}
              sub={t("ورودی {i} · خروجی {o}", { i: formatTokens(totals.input), o: formatTokens(totals.output) })}
            />
            <Stat
              label={t("خواندن از کش")}
              value={`${cachePct}%`}
              sub={t("{c} از {tot} کل توکن", { c: formatTokens(totals.cacheRead), tot: formatTokens(allTotal) })}
            />
            <Stat
              label={t("نوبت‌های گفتگو")}
              value={fmtNum(totalTurns)}
              sub={t("در {d} روز فعال · میانگین {a} توکن", {
                d: fmtNum(activeDays),
                a: formatTokens(totalTurns ? freshTotal / totalTurns : 0),
              })}
            />
            <Stat
              label={totals.cost > 0 ? t("معادل تعرفهٔ API") : t("مدل پرمصرف")}
              value={totals.cost > 0 ? usd(totals.cost) : topModel?.model || "—"}
              sub={topModel ? t("{m} ({p} کل مصرف)", { m: topModel.model, p: share(dayFresh(topModel), freshTotal || 1) }) : undefined}
            />
          </div>

          <DailyChart days={data.days} order={order} metric={metric} onMetric={setMetric} onPickDay={setPickedDate} />

          {data.dayBreakdown && <DayBreakdown timeZone={data.timeZone} date={pickedDate} onDate={setPickedDate} />}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Models breakdown */}
            <div className="g-tok-table rounded-2xl border bg-card p-3.5">
              <div className="mb-2.5 flex items-center justify-between text-xs font-medium">
                <span>{t("سهم مدل‌ها")}</span>
                <span className="text-[11px] font-normal text-muted-foreground">{t("بر اساس مصرف مؤثر")}</span>
              </div>
              <div className="space-y-2.5">
                {byModel.map((m) => {
                  const mFresh = dayFresh(m);
                  const pctBar = freshTotal > 0 ? Math.round((mFresh / freshTotal) * 100) : 0;
                  const c = colorOf.get(m.model) || colour(SERIES - 1);
                  return (
                    <div key={m.model} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="size-2.5 shrink-0 rounded-full" style={{ background: c }} />
                          <bdi className="ltr truncate font-mono text-[11px] font-medium" title={m.model}>{humanModelName(m.model)}</bdi>
                        </span>
                        <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums">
                          <span className="text-muted-foreground">{t("{n} نوبت", { n: fmtNum(m.turns) })}</span>
                          <bdi className="ltr font-semibold">{formatTokens(mFresh)}</bdi>
                          <span className="w-8 text-left text-muted-foreground">{pctBar}%</span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full" style={{ width: `${Math.max(pctBar, mFresh > 0 ? 2 : 0)}%`, background: c }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Top chats breakdown */}
            {byChat.length > 0 && (
              <div className="g-tok-table rounded-2xl border bg-card p-3.5">
                <div className="mb-2.5 flex items-center justify-between text-xs font-medium">
                  <span>{t("پرمصرف‌ترین گفتگوها")}</span>
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {data.chatCount > byChat.length
                      ? t("{shown} از {total}", { shown: fmtNum(byChat.length), total: fmtNum(data.chatCount) })
                      : t("مصرف مؤثر / کل")}
                  </span>
                </div>
                <div className="space-y-2">
                  {byChat.slice(0, 8).map((c) => {
                    const cFresh = dayFresh(c);
                    const barPct = Math.max(3, Math.round((cFresh / maxChatFresh) * 100));
                    return (
                      <div key={c.chatId} className="rounded-xl border border-border/50 bg-background/40 px-2.5 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => navigate(c.chatId)}
                            dir={textDir(c.title || t("گفتگو"))}
                            className="min-w-0 flex-1 truncate text-start font-medium hover:text-primary hover:underline"
                          >
                            {c.title || t("چت بدون نام")}
                          </button>
                          <span className="shrink-0 text-[11px] tabular-nums">
                            <bdi className="ltr font-semibold">{formatTokens(cFresh)}</bdi>{" "}
                            <span className="text-muted-foreground">
                              / <bdi className="ltr">{formatTokens(c.total)}</bdi>
                            </span>
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary/70" style={{ width: `${barPct}%` }} />
                          </div>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {t("{n} نوبت", { n: fmtNum(c.turns) })}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
