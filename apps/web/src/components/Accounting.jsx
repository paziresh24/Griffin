import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, Loader2, Minus, Pencil, Plus, RefreshCw, Search, Send, X } from "lucide-react";
import { toast } from "sonner";
import { api, refreshPolled, usePolling } from "../api.js";
import { formatTokens } from "../tokens-format.js";
import { exactTime } from "../elapsed.js";
import { locale, t } from "../i18n.js";
import { humanModelName } from "../model-names.js";
import { copyText } from "../copy.js";

// Settings → «حسابداری مصرف», on the maintainer's install only (accounting.mjs; GET /api/accounting
// is 404 everywhere else): fleet Claude accounts, installs, models, coverage matrix, alerts & hub announcements.

const fresh = (p) => Number(p?.total || 0) - Number(p?.cacheRead || 0);
const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
const pct = (x) => t("{n}٪", { n: Math.round((x || 0) * 100).toLocaleString(locale) });
const num = (n) => Number(n || 0).toLocaleString(locale);
const WINDOW_LABELS = { five_hour: t("۵ ساعته"), seven_day: t("هفتگی"), seven_day_opus: t("هفتگی Opus"), seven_day_sonnet: t("هفتگی Sonnet") };
const LEVEL = { critical: "border-red-500/40 bg-red-500/8", warning: "border-amber-500/40 bg-amber-500/8", info: "border-border bg-muted/40" };

// What kind of login an account is (the hub names it: claude, antigravity, openai, zai…). Proper names, not translated.
const TYPE_LABEL = { claude: "Claude", antigravity: "Antigravity", openai: "OpenAI", zai: "ZCode (GLM)", codex: "Codex", qoder: "Qoder", synthetic: "Synthetic", openrouter: "OpenRouter", acp: "ACP", opencode: "OpenCode", custom: "Custom", cursor: "Cursor" };
const typeName = (type) => TYPE_LABEL[type] || type || "Claude";
const TYPE_TONE = { claude: "bg-orange-500/10 text-orange-500", antigravity: "bg-sky-500/10 text-sky-500", zai: "bg-violet-500/10 text-violet-500", qoder: "bg-teal-500/10 text-teal-500" };
const TYPE_ORDER = ["claude", "antigravity", "openai", "zai", "codex", "qoder", "synthetic", "openrouter"];
// A slot whose login was swapped within the reported window: its older usage may belong to the previous account.
const swappedRecently = (iso) => Boolean(iso) && Date.now() - Date.parse(iso) < 14 * 86_400_000;

function TypeBadge({ type }) {
  return <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${TYPE_TONE[type] || "bg-muted text-muted-foreground"}`}>{typeName(type)}</span>;
}

// A cost of $0 next to billions of tokens means «no price for this model», not «free» (only Claude is priced).
function CostText({ cost, tokens }) {
  if (!cost && tokens > 0) return <span className="text-[10px] text-muted-foreground">{t("بدون قیمت")}</span>;
  return <bdi className="ltr">{usd(cost)}</bdi>;
}

// The last 14 days of one account, filling the days it did not spend.
function dayRange(days) {
  const byDate = new Map((days || []).map((d) => [d.date, d]));
  const out = [];
  for (let i = 13; i >= 0; i -= 1) {
    const date = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    out.push(byDate.get(date) || { total: 0, cacheRead: 0 });
  }
  return out;
}

// One account's models on one install: what it spent on each, with the price when there is one.
function ModelList({ models, limit = 6 }) {
  const [all, setAll] = useState(false);
  const rows = all ? models : models.slice(0, limit);
  if (!models.length) return <div className="text-[11px] text-muted-foreground">{t("تفکیک مدل در گزارش این نصب نیست (نسخهٔ قدیمی‌تر؛ بعد از به‌روزرسانی می‌آید).")}</div>;
  return (
    <div className="space-y-0.5">
      {rows.map((m) => (
        <div key={m.model} className="flex items-center justify-between gap-2 text-[11px]">
          <bdi className="ltr min-w-0 truncate font-mono" title={m.model}>{humanModelName(m.model)}</bdi>
          <span className="flex shrink-0 items-center gap-3 tabular-nums text-muted-foreground">
            <span title={t("امروز")}>
              <bdi className="ltr">{formatTokens(fresh(m.today))}</bdi>
            </span>
            <span title={t("۲۴ ساعت")}>
              <bdi className="ltr">{formatTokens(fresh(m.last24h))}</bdi>
            </span>
            <span className="w-14 text-end text-foreground" title={t("۷ روز")}>
              <bdi className="ltr">{formatTokens(fresh(m.last7d))}</bdi>
            </span>
            <span className="w-12 text-end text-foreground">
              <CostText cost={m.cost?.last7d} tokens={fresh(m.last7d)} />
            </span>
          </span>
        </div>
      ))}
      {models.length > limit && (
        <button type="button" onClick={() => setAll((v) => !v)} className="text-[11px] text-primary hover:underline">
          {all ? t("کمتر") : t("{n} مدل دیگر", { n: num(models.length - limit) })}
        </button>
      )}
    </div>
  );
}

function WindowBar({ label, percent, resetsAt, hit }) {
  const p = Math.min(100, Math.max(0, Math.round(Number(percent ?? (hit ? 100 : 0)))));
  const tone = hit || p >= 95 ? "bg-red-500" : p >= 80 ? "bg-amber-500" : "bg-primary";
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="flex items-center gap-1 font-medium tabular-nums" title={resetsAt ? exactTime(resetsAt) : ""}>
          <bdi className="ltr">{p}%</bdi>
          {resetsAt && <span className="text-[10px] font-normal text-muted-foreground">· {exactTime(resetsAt)}</span>}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div className={`h-full rounded-full transition-all ${tone}`} style={{ width: `${Math.max(p, hit ? 100 : 2)}%` }} />
      </div>
    </div>
  );
}

function accountStatus(account) {
  const brokenCount = account.broken?.length || 0;
  const totalCount = account.installs?.length || 0;
  const brokenAll = account.brokenAll ?? (brokenCount > 0 && brokenCount === totalCount);
  const limited = account.limited?.length > 0;
  const five = account.windows?.five_hour?.percent ?? 0;
  const week = account.windows?.seven_day?.percent ?? 0;
  if (brokenAll) return { key: "broken", label: t("خراب / منقضی"), cls: "bg-red-500/15 text-red-500" };
  if (limited || five >= 100 || week >= 100) return { key: "limited", label: t("سقف پر"), cls: "bg-red-500/15 text-red-500" };
  if (brokenCount > 0) return { key: "partial", label: t("نقص جزئی"), cls: "bg-amber-500/15 text-amber-500" };
  if (five >= 80 || week >= 80) return { key: "high", label: t("نزدیک سقف"), cls: "bg-amber-500/15 text-amber-500" };
  if (account.isLegacy) return { key: "legacy", label: t("قدیمی"), cls: "bg-muted text-muted-foreground" };
  return { key: "ok", label: t("سالم"), cls: "bg-emerald-500/15 text-emerald-500" };
}

function AccountCard({ account, companyOrgs, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(account.name || "");
  const [saving, setSaving] = useState(false);
  const [togglingRoster, setTogglingRoster] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const windows = Object.entries(account.windows || {}).filter(([k]) => WINDOW_LABELS[k]);
  const inRoster = Boolean(account.org && companyOrgs.has(account.org));
  const status = accountStatus(account);
  const brokenSet = new Set((account.broken || []).map((b) => b.install));
  const limitedSet = new Set((account.limited || []).map((l) => l.install));

  const saveName = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api("/api/accounting/labels", {
        method: "PUT",
        body: account.org ? { org: account.org, name } : { fingerprints: account.fingerprints, name },
      });
      setEditing(false);
      toast.success(name.trim() ? t("نام ذخیره شد") : t("نام پاک شد"));
      onSaved();
    } catch (error) {
      toast.error(t("ذخیره نشد"), { description: String(error?.message || error) });
    } finally {
      setSaving(false);
    }
  };

  const toggleRoster = async () => {
    if (!account.org) return;
    setTogglingRoster(true);
    try {
      await api("/api/accounting/roster", { method: "PUT", body: { org: account.org, include: !inRoster } });
      toast.success(!inRoster ? t("به حساب‌های شرکت اضافه شد") : t("از حساب‌های شرکت برداشته شد"));
      onSaved();
    } catch (error) {
      toast.error(t("ذخیره نشد"), { description: String(error?.message || error) });
    } finally {
      setTogglingRoster(false);
    }
  };

  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-2xl border bg-card p-3.5 transition-colors hover:border-border">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {editing ? (
            <form onSubmit={saveName} className="flex items-center gap-1">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("مثلاً ایمیل اکانت")}
                autoFocus
                className="h-7 w-44 max-w-full rounded-lg border bg-background px-2 text-xs"
              />
              <button type="submit" disabled={saving} className="press flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground" aria-label={t("ذخیره")}>
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              </button>
              <button type="button" onClick={() => setEditing(false)} className="press flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
                <X className="size-3.5" />
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <TypeBadge type={account.type} />
              <span className="truncate text-sm font-semibold">{account.title}</span>
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${status.cls}`}>{status.label}</span>
              {account.orphan && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-500">{t("اسلات بدون هویت")}</span>}
              {account.staleOnly && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{t("بدون گزارش تازه")}</span>}
              {inRoster && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">{t("شرکت")}</span>}
              {account.inferred && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground" title={t("با حدس یکی شده (ریست هفتگی یا اسم یکسان)، نه با شناسهٔ اکانت")}>{t("ادغام با حدس")}</span>}
            </div>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
            {account.email && account.email !== account.title && <bdi className="ltr truncate">{account.email}</bdi>}
            <span>{t("{n} نصب", { n: num(account.installs?.length || 0) })}</span>
            {account.windowsAt && <span>· {exactTime(account.windowsAt)}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setName(account.name || "");
              setEditing(true);
            }}
            className="press flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("نام این اکانت")}
          >
            <Pencil className="size-3.5" />
          </button>
          {account.org && (
            <button
              type="button"
              onClick={toggleRoster}
              disabled={togglingRoster}
              className={`press inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors ${
                inRoster ? "border-primary/30 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              title={inRoster ? t("بیرون از اکانت‌های شرکت") : t("افزودن به حساب‌های شرکت")}
            >
              {togglingRoster ? <Loader2 className="size-3 animate-spin" /> : inRoster ? <Minus className="size-3" /> : <Plus className="size-3" />}
              <span>{t("شرکت")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Windows */}
      {windows.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 rounded-xl bg-muted/35 p-2.5 sm:grid-cols-2">
          {windows.map(([key, w]) => (
            <WindowBar
              key={key}
              label={WINDOW_LABELS[key]}
              percent={w.percent}
              resetsAt={w.resetsAt}
              hit={key === "five_hour" && account.limited?.length > 0}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-xl bg-muted/25 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          {account.brokenAll ? t("نشست یا اعتبار این اکانت قطع شده و پنجرهٔ فعال ندارد.") : t("پنجره‌های سقف هنوز دیده نشده (بعد از اولین اجرای Claude روی یکی از نصب‌ها می‌آید).")}
        </div>
      )}

      {/* Footer: connected installs + cost + details toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          {(account.installs || []).slice(0, 5).map((m) => (
            <span
              key={`${m.install}-${m.accountId}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                m.stale
                  ? "border-border/60 bg-muted/40 text-muted-foreground"
                  : brokenSet.has(m.install)
                  ? "border-red-500/30 bg-red-500/10 text-red-500"
                  : limitedSet.has(m.install)
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-500"
                    : "border-border/70 bg-background/60 text-foreground"
              }`}
              title={`${m.install} · ${usd(m.cost?.last7d)}`}
            >
              <span className={`size-1.5 rounded-full ${brokenSet.has(m.install) || limitedSet.has(m.install) ? "bg-current" : "bg-emerald-500"}`} />
              <span className="max-w-24 truncate">{m.owner || m.install}</span>
            </span>
          ))}
          {(account.installs?.length || 0) > 5 && <span className="text-[11px] text-muted-foreground">+{num(account.installs.length - 5)}</span>}
        </div>

        <div className="flex items-center gap-2.5 text-[11px] tabular-nums">
          <span>
            <span className="text-muted-foreground">{t("۲۴س")}: </span>
            <bdi className="ltr font-semibold">{usd(account.cost?.last24h)}</bdi>
          </span>
          <span>
            <span className="text-muted-foreground">{t("۷ر")}: </span>
            <bdi className="ltr font-semibold">{usd(account.cost?.last7d)}</bdi>
          </span>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="press inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <span>{t("جزئیات")}</span>
            {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          </button>
        </div>
      </div>

      {/* Collapsible details */}
      {expanded && (
        <div className="space-y-2 border-t border-border/60 pt-2.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span>
              {t("تازه", { ctx: "tokens" })}: <bdi className="ltr text-foreground">{formatTokens(fresh(account.last7d))}</bdi>
            </span>
            <span>
              {t("با کش")}: <bdi className="ltr text-foreground">{formatTokens(account.last7d?.total)}</bdi>
            </span>
            <span className="font-mono text-[10px]">
              {account.org ? (
                <>
                  org: <bdi className="ltr">{account.org}</bdi>
                </>
              ) : (
                <>
                  id: <bdi className="ltr">{(account.fingerprints || []).join(", ")}</bdi>
                </>
              )}
            </span>
          </div>

          {account.stale?.length > 0 && (
            <div className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-amber-600">
              {t("{names} چند روز است گزارش نداده؛ مصرف آخرین گزارششان (≈ {usd}) در جمع بالا نیست و پایین جدا آمده.", {
                names: account.stale.map((x) => x.owner || x.install).join(locale === "fa-IR" ? "\u060C " : ", "),
                usd: usd(account.staleUsage?.cost7d),
              })}
            </div>
          )}
          <div className="space-y-2">
            {(account.installs || []).map((m) => {
              const brk = (account.broken || []).find((b) => b.install === m.install);
              const lim = (account.limited || []).find((l) => l.install === m.install);
              return (
                <div key={`${m.install}-${m.accountId}`} className={`rounded-lg border border-border/60 p-2 ${m.stale ? "opacity-70" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-medium">{m.owner || m.install}</span>
                      <span className="ms-1.5 text-[10px] text-muted-foreground">
                        <bdi className="ltr">{m.install}</bdi> · <bdi className="ltr">{m.accountId}</bdi>
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px]">
                      {m.stale ? (
                        <span className="text-muted-foreground">{t("آخرین گزارش {when}", { when: exactTime(m.reportAt) })}</span>
                      ) : brk ? (
                        <span className="text-red-500">{brk.state === "credit" ? t("اعتبار تمام") : t("ورود خراب")}</span>
                      ) : lim ? (
                        <span className="text-amber-500">{t("{install} تا {until}", { install: "", until: exactTime(lim.until) }).trim()}</span>
                      ) : m.removed ? (
                        <span className="text-muted-foreground">{t("اسلات حذف‌شده")}</span>
                      ) : m.off ? (
                        <span className="text-muted-foreground">{t("خاموش")}</span>
                      ) : (
                        <span className="text-emerald-500">{t("وصل")}</span>
                      )}
                    </span>
                  </div>
                  {swappedRecently(m.reassignedAt) && (
                    <div className="mt-1 text-[10px] text-amber-600">{t("ورود این اسلات {when} عوض شده؛ مصرف قبل از آن ممکن است مال اکانت قبلی باشد.", { when: exactTime(m.reassignedAt) })}</div>
                  )}
                  <div className="mt-1 flex items-center gap-3 tabular-nums text-muted-foreground">
                    <span>
                      {t("۲۴ ساعت")}: <CostText cost={m.cost?.last24h} tokens={fresh(m.last24h)} />
                    </span>
                    <span>
                      {t("۷ روز")}: <CostText cost={m.cost?.last7d} tokens={fresh(m.last7d)} /> · <bdi className="ltr">{formatTokens(fresh(m.last7d))}</bdi>
                    </span>
                    <Spark days={dayRange(m.days)} />
                  </div>
                  <div className="mt-1.5 border-t border-border/40 pt-1.5">
                    <ModelList models={m.models || []} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const SHORT = (a) => a.email?.split("@")[0] || a.name;
const CELL = {
  ok: { icon: Check, tone: "text-ok", label: t("وصل") },
  broken: { icon: X, tone: "text-bad", label: t("ورود خراب") },
  missing: { icon: Minus, tone: "text-amber-600", label: t("وارد نشده") },
};
const EXTRA = { other: t("اکانت دیگر"), noid: t("اکانت نامعلوم"), off: t("خاموش"), empty: t("خالی") };

function Coverage({ roster, coverage, candidates, onSaved }) {
  if (!roster?.length) return null;
  const setRoster = async (org, include) => {
    try {
      await api("/api/accounting/roster", { method: "PUT", body: { org, include } });
      onSaved();
    } catch (error) {
      toast.error(t("ذخیره نشد"), { description: String(error?.message || error) });
    }
  };
  const full = coverage.filter((c) => c.have === c.total).length;
  return (
    <div className="space-y-3 rounded-2xl border bg-card p-3.5">
      <div>
        <h3 className="text-xs font-semibold">{t("اکانت‌های Claude شرکت روی هر نصب")}</h3>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {t("{full} از {all} نصب همهٔ {n} اکانت را دارند. اکانت شرکت = اکانتی با ایمیل که روی دست‌کم سه نصب وارد شده، یا اکانتی که این‌جا اضافه کرده‌اید. هر نصب همین را در «چک و تعمیر» خودش به صاحبش نشان می‌دهد.", {
            full: num(full),
            all: num(coverage.length),
            n: num(roster.length),
          })}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {roster.map((r) => (
          <span key={r.org} className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs" title={r.org}>
            <bdi className="ltr">{r.email || r.name}</bdi>
            <span className="text-muted-foreground">· {t("{n} نصب", { n: num(r.installs) })}</span>
            <button
              type="button"
              onClick={() => setRoster(r.org, r.pinned ? null : false)}
              className="press rounded-full p-0.5 hover:bg-muted"
              aria-label={t("بیرون از اکانت‌های شرکت")}
              title={t("بیرون از اکانت‌های شرکت")}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        {(candidates || []).map((c) => (
          <button
            key={c.org}
            type="button"
            onClick={() => setRoster(c.org, true)}
            className="press inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
            title={c.installs.join(t("، "))}
          >
            <Plus className="size-3" /> <bdi className="ltr">{c.email || c.org.slice(0, 8)}</bdi> · {t("{n} نصب", { n: num(c.installs.length) })}
          </button>
        ))}
      </div>
      <div className="scrollbar-thin overflow-x-auto rounded-xl border">
        <table className="w-full text-xs">
          <thead className="border-b bg-muted/25 text-[11px] text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t("نصب")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("دارد")}</th>
              {roster.map((r) => (
                <th key={r.org} className="px-2 py-2 text-center font-medium">
                  <bdi className="ltr">{SHORT(r)}</bdi>
                </th>
              ))}
              <th className="px-3 py-2 text-start font-medium">{t("بقیهٔ موتورهای Claude")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {coverage.map((c) => (
              <tr key={c.install}>
                <td className="px-3 py-2">
                  <div className="font-medium">{c.owner || c.install}</div>
                  <div className="text-[11px] text-muted-foreground">
                    <bdi className="ltr">{c.install}</bdi>
                  </div>
                </td>
                <td className={`px-3 py-2 font-semibold ${c.have === c.total ? "text-ok" : c.have <= c.total / 2 ? "text-bad" : "text-amber-600"}`}>
                  {t("{have} از {total}", { have: num(c.have), total: num(c.total) })}
                </td>
                {roster.map((r) => {
                  const a = c.accounts.find((x) => x.org === r.org);
                  const cell = CELL[a?.state || "missing"];
                  const Icon = cell.icon;
                  return (
                    <td
                      key={r.org}
                      className="px-2 py-2 text-center"
                      title={`${cell.label}${a?.ids?.length ? ` · ${a.ids.join(", ")}` : ""}${a?.slots > 1 ? t(" · {n} بار وارد شده", { n: a.slots }) : ""}`}
                    >
                      <Icon className={`mx-auto size-4 ${cell.tone}`} />
                    </td>
                  );
                })}
                <td className="px-3 py-2 text-muted-foreground">
                  {c.extras
                    .filter((e) => e.why !== "empty" && e.why !== "off")
                    .map((e) => (
                      <div key={e.id} className="whitespace-nowrap">
                        <bdi className="ltr">{e.id}</bdi>: {EXTRA[e.why]}
                        {e.email ? (
                          <>
                            {" "}
                            <bdi className="ltr">{e.email}</bdi>
                          </>
                        ) : null}
                        {e.broken ? t(" (خراب)") : ""}
                      </div>
                    ))}
                  {c.extras.some((e) => e.why === "empty" || e.why === "off") ? (
                    <div className="text-[11px]">{t("{n} جای خالی یا خاموش", { n: num(c.extras.filter((e) => e.why === "empty" || e.why === "off").length) })}</div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AnnouncementEditor() {
  const state = usePolling("/api/announcement", 60_000);
  const current = state?.announcement || null;
  const [text, setText] = useState("");
  const [level, setLevel] = useState("info");
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState(false);

  const effective = removed ? null : current;

  const publish = async (e) => {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    setBusy(true);
    try {
      const h = hours === "0" ? null : Number(hours);
      const r = await api("/api/announcement", { method: "PUT", body: { text: v, level, hours: h } });
      setText("");
      setRemoved(false);
      toast.success(r.members ? t("به {sent} از {members} گریفین فرستاده شد", { sent: num(r.sent), members: num(r.members) }) : t("ذخیره شد"));
    } catch (err) {
      toast.error(err?.message || t("نشد"));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await api("/api/announcement", { method: "DELETE" });
      setRemoved(true);
      toast.success(t("اعلان برداشته شد"));
    } catch (err) {
      toast.error(err?.message || t("نشد"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-2xl border bg-card p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">{t("اعلان برای همهٔ گریفین‌ها")}</div>
        {effective && (
          <button type="button" onClick={clear} disabled={busy} className="press rounded-lg border px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/10">
            {t("برداشتن اعلان فعلی")}
          </button>
        )}
      </div>
      {effective && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-xs">
          <span className="font-medium">{t("فعلی")}: </span>
          {effective.text}
          {effective.until && <span className="ms-2 text-[11px] text-muted-foreground">({exactTime(effective.until)})</span>}
        </div>
      )}
      <form onSubmit={publish} className="space-y-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          maxLength={600}
          placeholder={t("متن اعلان برای نمایش در بالای صفحهٔ همهٔ همکاران…")}
          className="w-full rounded-xl border bg-background px-3 py-2 text-xs leading-relaxed"
        />
        <div className="flex flex-wrap items-center gap-2">
          <select value={level} onChange={(e) => setLevel(e.target.value)} className="h-8 rounded-lg border bg-background px-2 text-xs">
            <option value="info">{t("اطلاع")}</option>
            <option value="warn">{t("هشدار")}</option>
            {/* The server takes info / warn / critical (accounting.mjs LEVELS): «alert» was refused. */}
            <option value="critical">{t("مهم")}</option>
          </select>
          <select value={hours} onChange={(e) => setHours(e.target.value)} className="h-8 rounded-lg border bg-background px-2 text-xs">
            <option value="6">{t("۶ ساعت")}</option>
            <option value="24">{t("۱ روز")}</option>
            <option value="72">{t("۳ روز")}</option>
            <option value="168">{t("۱ هفته")}</option>
            <option value="0">{t("بی‌پایان")}</option>
          </select>
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="press ms-auto inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {effective ? t("جایگزین و ارسال") : t("ارسال به همه")}
          </button>
        </div>
      </form>
    </div>
  );
}

function Spark({ days }) {
  const values = (days || []).map(fresh);
  const max = Math.max(1, ...values);
  return (
    <div className="flex h-5 w-20 items-end gap-px" dir="ltr" aria-hidden>
      {values.map((v, i) => (
        <span key={i} className="flex-1 rounded-t-[1px] bg-primary/70" style={{ height: `${Math.max(v ? 8 : 0, (v / max) * 100)}%` }} />
      ))}
    </div>
  );
}

function HourlyDigestCard({ hourly, onChanged }) {
  const [sending, setSending] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [copied, setCopied] = useState(false);
  const preview = hourly?.preview || "";
  const enabled = hourly?.enabled !== false;

  const sendNow = async () => {
    setSending(true);
    try {
      await api("/api/accounting/hourly", { method: "POST", body: { action: "send" } });
      toast.success(t("گزارش ساعتی به تلگرام فرستاده شد"));
      onChanged();
    } catch (err) {
      toast.error(t("ارسال نشد"), { description: String(err?.message || err) });
    } finally {
      setSending(false);
    }
  };

  const toggle = async () => {
    setToggling(true);
    try {
      await api("/api/accounting/hourly", { method: "POST", body: { enabled: !enabled } });
      toast.success(!enabled ? t("گزارش ساعتی روشن شد") : t("گزارش ساعتی خاموش شد"));
      onChanged();
    } catch (err) {
      toast.error(t("ذخیره نشد"), { description: String(err?.message || err) });
    } finally {
      setToggling(false);
    }
  };

  const copy = async () => {
    if (!preview) return;
    if (!(await copyText(preview))) return toast.error(t("کپی نشد"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-2.5 rounded-2xl border bg-card p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">{t("گزارش ساعتی تلگرام")}</div>
          <div className="text-[11px] text-muted-foreground">
            {t("هر ساعت سرِ ساعت، وضعیت اکانت‌های فعال و پرمصرف‌ترین افراد از اول صبح را می‌فرستد.")}
            {hourly?.lastAt ? ` · ${t("آخرین ارسال")}: ${exactTime(hourly.lastAt)}` : ""}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={toggle}
            disabled={toggling}
            className={`press rounded-lg border px-2.5 py-1 text-[11px] ${enabled ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500" : "text-muted-foreground hover:bg-muted"}`}
          >
            {enabled ? t("ارسال خودکار روشن") : t("ارسال خودکار خاموش")}
          </button>
          <button type="button" onClick={copy} className="press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] hover:bg-muted">
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            <span>{copied ? t("کپی شد") : t("کپی متن")}</span>
          </button>
          <button
            type="button"
            onClick={sendNow}
            disabled={sending}
            className="press inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground"
          >
            {sending ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
            <span>{t("ارسال الان")}</span>
          </button>
        </div>
      </div>
      {preview && (
        <pre className="whitespace-pre-wrap rounded-xl border border-border/60 bg-muted/35 p-3 font-sans text-xs leading-relaxed">
          {preview}
        </pre>
      )}
    </div>
  );
}

// One person (install): every account they spent on — listed or deleted — with models, and a check that the rows add up.
function PersonCard({ install, weekUsd }) {
  const [open, setOpen] = useState(false);
  const rows = install.accounts || [];
  const rowsTotal = rows.reduce((sum, a) => sum + Number(a.last7d?.total || 0), 0);
  const gap = Number(install.last7d?.total || 0) - rowsTotal;
  return (
    <div className={`rounded-2xl border bg-card ${install.stale ? "opacity-70" : ""}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="press flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-start">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold">{install.owner || install.install}</span>
            {install.stale && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{t("بدون گزارش تازه")}</span>}
          </div>
          <div className="text-[11px] text-muted-foreground">
            <bdi className="ltr">{install.install}</bdi> · {t("{n} اکانت", { n: num(rows.length) })} · {exactTime(install.reportAt)}
          </div>
        </div>
        <div className="flex items-center gap-4 text-[11px] tabular-nums">
          <span>
            <span className="text-muted-foreground">{t("امروز")}: </span>
            <bdi className="ltr font-semibold">{usd(install.cost?.today)}</bdi>
          </span>
          <span>
            <span className="text-muted-foreground">{t("۲۴س")}: </span>
            <bdi className="ltr font-semibold">{usd(install.cost?.last24h)}</bdi>
          </span>
          <span>
            <span className="text-muted-foreground">{t("۷ر")}: </span>
            <bdi className="ltr font-semibold">{usd(install.cost?.last7d)}</bdi>
          </span>
          <span className="w-9 text-end text-muted-foreground">{pct(weekUsd ? (install.cost?.last7d || 0) / weekUsd : 0)}</span>
          {open ? <ChevronUp className="size-3.5 text-muted-foreground" /> : <ChevronDown className="size-3.5 text-muted-foreground" />}
        </div>
      </button>
      {open && (
        <div className="space-y-2 border-t border-border/60 px-3.5 py-2.5 text-[11px]">
          {rows.length === 0 && <div className="text-muted-foreground">{t("در ۷ روز اخیر مصرفی از این نصب نرسیده.")}</div>}
          {rows.map((a) => (
            <div key={a.id} className="rounded-xl border border-border/60 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <TypeBadge type={a.type} />
                  <span className="truncate text-xs font-medium">{a.account || a.id}</span>
                  {a.email && a.email !== a.account && (
                    <bdi className="ltr truncate text-muted-foreground">{a.email}</bdi>
                  )}
                  <span className="font-mono text-[10px] text-muted-foreground">
                    <bdi className="ltr">{a.id}</bdi>
                  </span>
                  {a.orphan && <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-500">{t("اسلات بدون هویت")}</span>}
                  {!a.orphan && a.removed && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t("اسلات حذف‌شده")}</span>}
                  {!a.orphan && !a.removed && a.off && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t("خاموش")}</span>}
                  {swappedRecently(a.reassignedAt) && (
                    <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600" title={t("ورود این اسلات {when} عوض شده؛ مصرف قبل از آن ممکن است مال اکانت قبلی باشد.", { when: exactTime(a.reassignedAt) })}>
                      {t("ورود عوض شده")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 tabular-nums">
                  <Spark days={dayRange(a.days)} />
                  <span>
                    <span className="text-muted-foreground">{t("امروز")}: </span>
                    <bdi className="ltr">{formatTokens(fresh(a.today))}</bdi>
                  </span>
                  <span>
                    <span className="text-muted-foreground">{t("۲۴س")}: </span>
                    <bdi className="ltr">{formatTokens(fresh(a.last24h))}</bdi>
                  </span>
                  <span>
                    <span className="text-muted-foreground">{t("۷ر")}: </span>
                    <bdi className="ltr font-semibold">{formatTokens(fresh(a.last7d))}</bdi>
                  </span>
                  <span className="w-12 text-end font-semibold">
                    <CostText cost={a.cost?.last7d} tokens={fresh(a.last7d)} />
                  </span>
                </div>
              </div>
              <div className="mt-1.5 border-t border-border/40 pt-1.5">
                <ModelList models={a.models || []} limit={4} />
              </div>
            </div>
          ))}
          {gap !== 0 && Math.abs(gap) > Number(install.last7d?.total || 0) * 0.005 && (
            <div className="text-amber-600">{t("{n} توکن از جمع این نصب به هیچ ردیفی وصل نشد.", { n: formatTokens(Math.abs(gap)) })}</div>
          )}
        </div>
      )}
    </div>
  );
}

const TABS = [
  { id: "accounts", label: () => t("اکانت‌ها") },
  { id: "people", label: () => t("مصرف هر نفر") },
  { id: "installs", label: () => t("همکاران و مدل‌ها") },
  { id: "alerts", label: () => t("هشدارها و اعلان") },
  { id: "guide", label: () => t("پلن و راهنما") },
];

export function AccountingSection() {
  // The page is asked for at the app's start (api.js preloadPolls), so it opens with data already in hand.
  const polledData = usePolling("/api/accounting", 60_000);
  // «fresh» is the module-level helper that strips cache reads (line 12); the page state must not
  // shadow it — it did, and the whole section crashed with «fresh is not a function» on first paint.
  const [freshData, setFreshData] = useState(null);
  useEffect(() => setFreshData(null), [polledData]);
  const data = freshData || polledData;
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("accounts");
  const [filter, setFilter] = useState("active");
  const [query, setQuery] = useState("");

  const reload = () => refreshPolled("/api/accounting").then(setFreshData, () => {});
  const refresh = async () => {
    setBusy(true);
    try {
      // The hub reads every install itself now; the answer says how many answered and who did not.
      const res = await api("/api/accounting/refresh", { method: "POST" });
      if (res?.total != null) {
        const bad = res.failed || [];
        if (bad.length) {
          toast.warning(t("{n} از {m} نصب خوانده شد", { n: num(res.pulled), m: num(res.total) }), {
            description: bad.map((f) => `${f.owner || f.install}: ${f.old ? t("نسخهٔ قدیمی، خودش می‌فرستد") : f.error}`).join("\n"),
          });
        } else {
          toast.success(t("هر {m} نصب خوانده شد", { m: num(res.total) }));
        }
      }
      reload();
    } finally {
      setBusy(false);
    }
  };

  const accounts = data?.accounts || [];
  const roster = data?.roster || [];
  const coverage = data?.coverage || [];
  const candidates = data?.candidates || [];
  const installs = data?.installs || [];
  const models = data?.models || [];
  const alerts = data?.alerts || [];
  const history = data?.history || [];
  const totals = data?.totals;
  const plan = data?.plan;

  const companyOrgs = useMemo(() => new Set(roster.map((r) => r.org)), [roster]);

  // Which list an account belongs to: a slot with no identity and a stale-only one sit apart from the live accounts.
  const classOf = (a) => {
    const inR = Boolean(a.org && companyOrgs.has(a.org));
    const isBroken = (a.broken?.length || 0) > 0;
    const brokenAll = a.brokenAll ?? (isBroken && a.broken.length === (a.installs?.length || 0));
    return { inR, isBroken, kind: a.orphan ? "orphan" : a.staleOnly ? "stale" : a.isLegacy && !inR ? "legacy" : brokenAll && !inR ? "broken-only" : "active" };
  };

  const counts = useMemo(() => {
    const c = { active: 0, broken: 0, legacy: 0, stale: 0, orphan: 0, all: accounts.length, types: {} };
    for (const a of accounts) {
      const { isBroken, kind } = classOf(a);
      if (isBroken) c.broken++;
      if (kind === "legacy") c.legacy++;
      if (kind === "stale") c.stale++;
      if (kind === "orphan") c.orphan++;
      if (kind === "active") {
        c.active++;
        const tp = a.type || "claude";
        c.types[tp] = (c.types[tp] || 0) + 1;
      }
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, companyOrgs]);

  const [typeFilter, setTypeFilter] = useState("all");
  const byStatus = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.filter((a) => {
      const { isBroken, kind } = classOf(a);
      if (filter === "active" && kind !== "active") return false;
      if (filter === "broken" && !isBroken) return false;
      if (filter === "legacy" && kind !== "legacy") return false;
      if (filter === "stale" && kind !== "stale") return false;
      if (filter === "orphan" && kind !== "orphan") return false;
      if (!q) return true;
      const hay = [a.title, a.name, a.email, a.org, typeName(a.type), ...(a.installs || []).map((m) => `${m.owner || ""} ${m.install}`)].join(" ").toLowerCase();
      return hay.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, filter, query, companyOrgs]);
  const typeCounts = useMemo(() => {
    const m = new Map();
    for (const a of byStatus) m.set(a.type || "claude", (m.get(a.type || "claude") || 0) + 1);
    return [...m.entries()].sort((x, y) => (TYPE_ORDER.indexOf(x[0]) + 99) % 99 - (TYPE_ORDER.indexOf(y[0]) + 99) % 99 || y[1] - x[1]);
  }, [byStatus]);
  const filteredAccounts = useMemo(() => (typeFilter === "all" ? byStatus : byStatus.filter((a) => (a.type || "claude") === typeFilter)), [byStatus, typeFilter]);
  const activeBreakdown = Object.entries(counts.types)
    .sort((x, y) => (TYPE_ORDER.indexOf(x[0]) + 99) % 99 - (TYPE_ORDER.indexOf(y[0]) + 99) % 99 || y[1] - x[1])
    .map(([tp, n]) => `${typeName(tp)} ${num(n)}`)
    .join(" · ");

  const installClaudeMap = useMemo(() => {
    const map = new Map();
    for (const a of accounts) {
      if (a.orphan || (a.type && a.type !== "claude")) continue;
      const brokenSet = new Set((a.broken || []).map((b) => b.install));
      for (const m of a.installs || []) {
        if (m.stale || m.off || m.removed) continue;
        const prev = map.get(m.install) || [];
        prev.push({ title: a.title, broken: brokenSet.has(m.install) });
        map.set(m.install, prev);
      }
    }
    return map;
  }, [accounts]);

  if (!data) {
    return (
      <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t("در حال خواندن…")}
      </div>
    );
  }

  const weekUsd = totals?.cost?.last7d || 0;
  const maxInstallCost = Math.max(1, ...installs.map((i) => i.cost?.last7d || 0));
  const maxModelCost = Math.max(1, ...models.map((m) => m.cost?.last7d || 0));

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("حسابداری مصرف")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("مصرف و وضعیت اکانت‌های همهٔ موتورها (Claude، Antigravity و بقیه) در همهٔ نصب‌ها")} · {t("نصب‌هایی که گزارش داده‌اند")}: {num(installs.length)}
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={busy}
          className="press inline-flex items-center gap-1.5 rounded-xl border bg-card px-3 py-1.5 text-xs hover:bg-muted"
        >
          <RefreshCw className={`size-3.5 ${busy ? "animate-spin" : ""}`} />
          {t("تازه کردن")}
        </button>
      </div>

      {/* 4 compact summary cards */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-xl border bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">{t("همهٔ نصب‌ها، ۷ روز")}</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums">
            <bdi className="ltr">{usd(weekUsd)}</bdi>
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("۲۴ ساعت")}: <bdi className="ltr">{usd(totals?.cost?.last24h)}</bdi>
          </div>
        </div>

        <div className="rounded-xl border bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">{t("اکانت‌های فعال (همهٔ موتورها)")}</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums">
            <bdi className="ltr">{num(counts.active)}</bdi>
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {activeBreakdown}
            {counts.broken > 0 || counts.legacy > 0 ? ` · ${t("{b} خراب · {l} قدیمی", { b: num(counts.broken), l: num(counts.legacy) })}` : ""}
          </div>
        </div>

        <div className="rounded-xl border bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">{t("مصرف مؤثر ۷ روز")}</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums">
            <bdi className="ltr">{formatTokens(fresh(totals?.last7d))}</bdi>
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {t("با کش")}: <bdi className="ltr">{formatTokens(totals?.last7d?.total)}</bdi>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setTab("alerts")}
          className={`press rounded-xl border bg-card px-3.5 py-2.5 text-start transition-colors ${alerts.length ? "border-amber-500/40 bg-amber-500/5" : ""}`}
        >
          <div className="text-[11px] text-muted-foreground">{t("هشدارهای الان")}</div>
          <div className={`mt-0.5 text-lg font-semibold tabular-nums ${alerts.length ? "text-amber-500" : "text-emerald-500"}`}>
            <bdi className="ltr">{num(alerts.length)}</bdi>
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">{alerts.length ? t("نیاز به بررسی دارد") : t("همه‌چیز مرتب")}</div>
        </button>
      </div>

      {/* Tab bar */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border bg-muted/40 p-1" role="tablist">
        {TABS.map((item) => {
          const badge = item.id === "accounts" ? counts.active : item.id === "people" || item.id === "installs" ? installs.length : item.id === "alerts" ? alerts.length : 0;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`press inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-colors ${
                tab === item.id ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>{item.label()}</span>
              {badge > 0 && (
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${item.id === "alerts" && alerts.length ? "bg-amber-500/20 text-amber-500" : "bg-muted text-muted-foreground"}`}>
                  {num(badge)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Claude Accounts */}
      {tab === "accounts" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "active", label: t("فعال‌ها"), count: counts.active },
                { id: "broken", label: t("خراب / منقضی"), count: counts.broken },
                { id: "legacy", label: t("قدیمی و بی‌مصرف"), count: counts.legacy },
                { id: "stale", label: t("بدون گزارش تازه"), count: counts.stale },
                { id: "orphan", label: t("مصرف بدون اکانت مشخص"), count: counts.orphan },
                { id: "all", label: t("همه"), count: counts.all },
              ]
                .filter((f) => f.id === "active" || f.id === "all" || f.count > 0)
                .map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFilter(f.id);
                      setTypeFilter("all");
                    }}
                    className={`press inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs ${
                      filter === f.id ? "bg-accent font-medium text-primary" : "border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span>{f.label}</span>
                    <span className="text-[10px] opacity-80">({num(f.count)})</span>
                  </button>
                ))}
            </div>

            <div className="relative w-full sm:w-60">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("جستجو در اکانت یا همکار…")}
                className="h-8 w-full rounded-xl border bg-card pe-3 ps-8 text-xs"
              />
            </div>
          </div>

          {typeCounts.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {[["all", byStatus.length], ...typeCounts].map(([tp, n]) => (
                <button
                  key={tp}
                  type="button"
                  onClick={() => setTypeFilter(tp)}
                  className={`press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] ${typeFilter === tp ? "bg-accent font-medium text-primary" : "border bg-card text-muted-foreground hover:text-foreground"}`}
                >
                  <span>{tp === "all" ? t("همهٔ موتورها") : typeName(tp)}</span>
                  <span className="text-[10px] opacity-80">({num(n)})</span>
                </button>
              ))}
            </div>
          )}
          {filter === "orphan" && (
            <div className="rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] text-amber-600">
              {t("این مصرف‌ها روی اسلاتی ثبت شده که دیگر در فهرست نصب نیست (حذف شده) یا هرگز کلیدی نداشته؛ ایمیل یا اکانتش معلوم نیست، برای همین به هیچ اکانتی نچسبیده. جمع‌شان در «مصرف هر نفر» هم هست.")}
            </div>
          )}
          {filteredAccounts.length === 0 ? (
            <div className="rounded-2xl border border-dashed p-8 text-center text-xs text-muted-foreground">
              {accounts.length ? t("اکانتی با این فیلتر پیدا نشد.") : t("هنوز هیچ نصبی اکانتی گزارش نکرده.")}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {filteredAccounts.map((a) => (
                <AccountCard key={a.key} account={a} companyOrgs={companyOrgs} onSaved={reload} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: per person */}
      {tab === "people" && (
        <div className="space-y-2.5">
          <p className="text-[11px] text-muted-foreground">
            {t("هر ردیف یک همکار است؛ بازش کنید تا ببینید از کدام اکانت‌ها و کدام مدل‌ها چقدر خرج کرده. مصرف هر اسلات حذف‌شده هم همین‌جا هست تا جمع‌ها بخورد.")}
          </p>
          {installs.map((i) => (
            <PersonCard key={i.install} install={i} weekUsd={weekUsd} />
          ))}
        </div>
      )}

      {/* TAB 2: Installs & Models */}
      {tab === "installs" && (
        <div className="space-y-4">
          <div className="rounded-2xl border bg-card">
            <div className="flex items-center justify-between border-b px-4 py-2.5 text-xs font-medium">
              <span>{t("مصرف هر نصب")}</span>
              <span className="text-[11px] font-normal text-muted-foreground">{t("مرتب‌شده بر اساس ۷ روز اخیر")}</span>
            </div>
            <div className="scrollbar-thin overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b bg-muted/25 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">{t("نصب")}</th>
                    <th className="px-3 py-2 text-start font-medium">{t("اکانت کلاد فعلی")}</th>
                    <th className="px-3 py-2 text-end font-medium">{t("از صبح")}</th>
                    <th className="px-3 py-2 text-end font-medium">{t("۲۴ ساعت")}</th>
                    <th className="px-3 py-2 text-end font-medium">{t("۷ روز")}</th>
                    <th className="px-3 py-2 text-end font-medium">{t("سهم ۷ روز")}</th>
                    <th className="hidden px-3 py-2 text-start font-medium sm:table-cell">{t("۱۴ روز")}</th>
                    <th className="px-3 py-2 text-end font-medium">{t("آخرین گزارش")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {installs.map((i) => {
                    const claudes = installClaudeMap.get(i.install) || [];
                    const healthy = claudes.filter((c) => !c.broken);
                    const primary = healthy[0] || claudes[0];
                    const shareBar = Math.round(((i.cost?.last7d || 0) / maxInstallCost) * 100);
                    return (
                      <tr key={i.install} className={i.stale ? "opacity-60" : "hover:bg-muted/20"}>
                        <td className="px-3 py-2">
                          <div className="font-medium">{i.owner || i.install}</div>
                          <div className="text-[11px] text-muted-foreground">
                            <bdi className="ltr">{i.install}</bdi>
                            {i.assistant ? ` · ${i.assistant}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          {primary ? (
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${primary.broken ? "bg-red-500/10 text-red-500" : "bg-emerald-500/10 text-emerald-500"}`}>
                              {primary.title}
                              {claudes.length > 1 && <span className="opacity-70">+{num(claudes.length - 1)}</span>}
                            </span>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-end tabular-nums">
                          <bdi className="ltr font-medium">{usd(i.cost?.today)}</bdi>
                        </td>
                        <td className="px-3 py-2 text-end tabular-nums">
                          <bdi className="ltr">{usd(i.cost?.last24h)}</bdi>
                        </td>
                        <td className="px-3 py-2 text-end tabular-nums">
                          <div className="font-semibold">
                            <bdi className="ltr">{usd(i.cost?.last7d)}</bdi>
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            <bdi className="ltr">{formatTokens(fresh(i.last7d))}</bdi>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-end">
                          <div className="text-[11px] tabular-nums">{pct(weekUsd ? (i.cost?.last7d || 0) / weekUsd : 0)}</div>
                          <div className="ms-auto mt-1 h-1 w-14 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(shareBar, i.cost?.last7d > 0 ? 3 : 0)}%` }} />
                          </div>
                        </td>
                        <td className="hidden px-3 py-2 sm:table-cell">
                          <Spark days={i.days} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-end text-[11px] text-muted-foreground" title={exactTime(i.reportAt)}>
                          {exactTime(i.reportAt)}
                          {i.stale ? t(" (قطع)") : ""}
                          {i.pull && !i.pull.ok && (
                            <div className="text-[10px] text-amber-600" title={i.pull.error || ""}>
                              {i.pull.old ? t("نسخهٔ قدیمی؛ خودش می‌فرستد") : t("خواندنش ناموفق بود")}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <Coverage roster={roster} coverage={coverage} candidates={candidates} onSaved={reload} />

          {models.length > 0 && (
            <div className="rounded-2xl border bg-card p-3.5">
              <div className="mb-2.5 text-xs font-medium">{t("مصرف به تفکیک مدل")}</div>
              <div className="space-y-2">
                {models.map((m) => {
                  const pctBar = Math.round(((m.cost?.last7d || 0) / maxModelCost) * 100);
                  return (
                    <div key={m.model} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <bdi className="ltr truncate font-mono text-[11px] font-medium" title={m.model}>{humanModelName(m.model)}</bdi>
                          {m.weight ? (
                            <span className="text-[11px] text-muted-foreground">
                              ({t("ضریب")} {m.weight}x)
                            </span>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-3 text-[11px] tabular-nums">
                          <span className="text-muted-foreground">
                            <bdi className="ltr">{formatTokens(fresh(m.last7d))}</bdi>
                          </span>
                          <bdi className="ltr font-semibold">{m.cost?.last7d ? usd(m.cost?.last7d) : t("بدون قیمت")}</bdi>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(pctBar, m.cost?.last7d > 0 ? 2 : 0)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Alerts & Announcements */}
      {tab === "alerts" && (
        <div className="space-y-4">
          <HourlyDigestCard hourly={data?.hourly} onChanged={reload} />

          {alerts.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold">{t("هشدارهای الان")}</h3>
              {alerts.map((a) => (
                <div key={a.key} className={`rounded-xl border px-3 py-2 text-xs ${LEVEL[a.level] || LEVEL.info}`}>
                  {a.text}
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border bg-card p-3.5 text-xs text-emerald-500">{t("الان هیچ هشدار فعالی وجود ندارد.")}</div>
          )}

          <AnnouncementEditor />

          {history.length > 0 && (
            <div className="rounded-2xl border bg-card p-3.5">
              <div className="mb-2 text-xs font-medium">{t("هشدارهایی که فرستاده شد")}</div>
              <div className="max-h-72 divide-y overflow-y-auto scrollbar-thin text-xs">
                {history.map((a) => (
                  <div key={`${a.key}|${a.at}`} className="flex gap-3 py-2">
                    <span className="shrink-0 text-muted-foreground">{exactTime(a.at)}</span>
                    <span>{a.text}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Plan & Guide */}
      {tab === "guide" && (
        <div className="space-y-4">
          {plan?.weeklyUsd ? (
            <div className="rounded-2xl border bg-card p-4 text-xs">
              <div className="font-semibold">{t("هزینهٔ پلن‌ها در هفته")}</div>
              <div className="mt-1 text-base font-semibold tabular-nums">
                <bdi className="ltr">{usd(plan.weeklyUsd)}</bdi>
              </div>
              <div className="mt-1 text-muted-foreground">
                {t("{n} اکانت × {usd}؛ مصرف ≈ {x} برابر", {
                  n: num(plan.accounts),
                  usd: usd(plan.perAccountUsd),
                  x: (weekUsd / plan.weeklyUsd).toFixed(1),
                })}
              </div>
            </div>
          ) : null}

          <div className="space-y-2 rounded-2xl border bg-card p-4 text-xs leading-relaxed text-muted-foreground">
            <div className="font-semibold text-foreground">{t("راهنمای بخش حسابداری مصرف")}</div>
            <p>{t("اکانت‌ها با ایمیل یا شناسهٔ اکانتشان در Anthropic یکی می‌شوند؛ اکانتی که فقط با توکن وصل است ایمیل ندارد و می‌توانید با مداد اسمش را بگذارید. «تازه» توکن بدون خواندن از کش است؛ «با کش» همان چیزی است که API و ابزارهایی مثل ccusage می‌شمارند. هزینه با قیمت لیست API حساب می‌شود (خواندن از کش، نوشتن در کش، خروجی و ورودی هرکدام با نرخ خودشان؛ ضریب = قیمت خروجی نسبت به Sonnet). پلن‌ها ثابت‌اند، پس هزینه مقیاس مقایسه است، نه صورتحساب. این نصب هر ۱۵ دقیقه خودش گزارش هر نصب را از دیتابیس همان نصب می‌خواند و دکمهٔ «تازه کردن» همین را همین حالا برای همه انجام می‌دهد؛ نصبی که نسخهٔ قدیمی دارد و این مسیر را ندارد هنوز خودش می‌فرستد. گزارشِ قدیمی‌تر از یک روز در جمع‌های بالای صفحه نمی‌آید، ولی نصب روی اکانتش با برچسب «بدون گزارش تازه» دیده می‌شود. مصرفی که به اسلاتِ حذف‌شده یا بی‌کلید ثبت شده زیر «مصرف بدون اکانت مشخص» جدا می‌آید، نه گم می‌شود. دو اکانتی که فقط با حدس (ریست هفتگی یا اسم یکسان) یکی شده‌اند برچسب «ادغام با حدس» دارند.")}</p>
            <p>{t("اکانت‌های قدیمی یا خراب که روی نصب‌ها حذف نشده‌اند در فیلترهای «خراب / منقضی» و «قدیمی و بی‌مصرف» جدا شده‌اند تا لیست اصلی همیشه خلوت بماند.")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
