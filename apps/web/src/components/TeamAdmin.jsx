import { useEffect, useMemo, useState } from "react";
import { Activity, Ban, Gauge, History, KeyRound, Loader2, LogOut, Power, Send, Settings2, Share2, ShieldCheck, SlidersHorizontal, Trash2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { exactTime, parseStamp } from "../elapsed.js";
import { agoPhrase } from "../shell-parts.js";
import { isRtl, locale, num, t, tWindow } from "../i18n.js";
import { Switch } from "./Switch.jsx";
import { UsersSection } from "./UsersSection.jsx";

// Team management (server team.mjs): people, everyone's usage, the audit log and the defaults for new
// people. The owner and admins see it; an admin manages members and viewers, the owner everyone.
// The pieces here (avatar, role pill, meters, the access and limit fields) are shared with the member
// sheet (MemberSheet.jsx), the people list (UsersSection.jsx) and «defaults for new people».

export const ROLE_LABEL = { owner: () => t("مالک"), admin: () => t("مدیر"), member: () => t("عضو"), viewer: () => t("بیننده") };
export const ROLE_NOTE = {
  admin: () => t("افراد، نقش‌ها، سقف‌ها و مصرف همه را مدیریت می‌کند؛ گفتگوی کسی را نمی‌خواند و به سکرت‌ها دسترسی ندارد."),
  member: () => t("دستیار، گفتگوها و یادداشت‌های خودش را دارد و از موتورهای مشترک استفاده می‌کند."),
  viewer: () => t("فقط گفتگوهایی را می‌خواند که با او به اشتراک گذاشته شده."),
};
const ROLE_TONE = {
  owner: "bg-brand/12 text-brand ring-brand/25",
  admin: "bg-primary/10 text-primary ring-primary/25",
  member: "bg-muted text-muted-foreground ring-border",
  viewer: "bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300",
};
export function RoleChip({ role }) {
  return <span className={`inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium ring-1 ring-inset ${ROLE_TONE[role] || ROLE_TONE.member}`}>{ROLE_LABEL[role]?.() || role}</span>;
}

export { Avatar } from "./TeamShare.jsx";
import { Avatar } from "./TeamShare.jsx";

const whenFormatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
/** A date and time without seconds or weekday («۳ دی ۱۴۰۵، ۰۸:۴۳»), for «valid until». */
export const shortWhen = (stamp) => (parseStamp(stamp) ? whenFormatter.format(parseStamp(stamp)) : "");
export const compact = (n) => num(n || 0, { notation: "compact", maximumFractionDigits: 1 });
/** «۲ ساعت پیش», with the exact time on hover. */
export function Ago({ at, className = "" }) {
  if (!at) return null;
  return <time dateTime={parseStamp(at)?.toISOString()} title={exactTime(at)} className={className}>{agoPhrase(at)}</time>;
}

export const SECTION_LABEL = { jobs: () => t("جاب‌ها"), notes: () => t("یادداشت‌های «بعداً»"), messengers: () => t("ربات‌های پیام‌رسان خودش"), knowledge: () => t("دانش دستیارش"), share: () => t("اشتراک‌گذاری گفتگو") };
export const TOOL_LABEL = { web: () => t("جستجو و خواندن وب"), browser: () => t("مرورگر"), team: () => t("پرسیدن از دستیار همکاران"), delegate: () => t("زیرایجنت و واگذاری"), knowledge: () => t("نوشتن و خواندن دانش"), docs: () => t("اسناد کسب‌وکار") };
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const levelOf = (pct) => (pct >= 100 ? "bg-bad" : pct >= 80 ? "bg-warn" : "bg-primary");
/** Tokens of a window against its cap; with no cap, the number alone. `size` "lg" for a sheet. */
export function UsageBar({ used = 0, cap = null, label, size = "sm", labelClass = "" }) {
  const pct = cap ? Math.min(100, Math.round((used / Math.max(1, cap)) * 100)) : null;
  return (
    <div className="min-w-0">
      <div className={`flex items-baseline justify-between gap-2 ${size === "lg" ? "text-xs" : "text-[11px]"}`}>
        <span className={`shrink-0 text-muted-foreground ${labelClass}`}>{label}</span>
        <span className="min-w-0 truncate tabular-nums" title={cap ? `${compact(used)} / ${compact(cap)}` : compact(used)}>
          <bdi className={`font-medium ${size === "lg" ? "text-sm" : ""}`}>{compact(used)}</bdi>
          {cap ? <span className="text-muted-foreground"> / <bdi>{compact(cap)}</bdi></span> : null}
        </span>
      </div>
      {cap ? (
        <div className={`mt-1 overflow-hidden rounded-full bg-muted ${size === "lg" ? "h-2" : "h-1.5"}`} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
          <div className={`h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${levelOf(pct)}`} style={{ width: `${Math.max(pct, used ? 2 : 0)}%` }} />
        </div>
      ) : size === "lg" ? <p className="mt-0.5 text-[11px] text-muted-foreground">{t("بی‌سقف")}</p> : null}
    </div>
  );
}

/** A quiet card: a titled block of the team screens. */
export function Panel({ title, note, action, children, className = "", tone = "" }) {
  return (
    <section className={`g-group rounded-2xl border bg-card ${tone} ${className}`}>
      {title || action ? (
        <header className="flex items-start gap-3 px-4 pt-4">
          <div className="min-w-0 flex-1">
            {title ? <h3 className="text-sm font-semibold">{title}</h3> : null}
            {note ? <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{note}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      <div className="p-4">{children}</div>
    </section>
  );
}

/** Nothing here yet: an icon, a sentence, and the one thing to do about it. */
export function Empty({ icon: Icon, title, text, action }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground"><Icon className="size-5" /></span>
      <p className="text-sm font-medium">{title}</p>
      {text ? <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{text}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Rows on their way, in the shape of a person row. */
export function RowsSkeleton({ rows = 5 }) {
  return (
    <div role="status" aria-label={t("در حال بارگذاری…")} className="divide-y">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3.5" aria-hidden>
          <span className="size-10 shrink-0 animate-pulse rounded-full bg-muted motion-reduce:animate-none" style={{ animationDelay: `${i * 90}ms` }} />
          <span className="flex-1 space-y-2">
            <span className="block h-3 w-36 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <span className="block h-2.5 w-24 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
          </span>
          <span className="hidden h-2 w-28 animate-pulse rounded bg-muted sm:block motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  );
}

/** Tabs drawn as a line with an underline, a level below the page's own segmented tabs. */
export function LineTabs({ label, tabs, value, onChange, className = "" }) {
  return (
    <div role="tablist" aria-label={label} className={`g-team-scroll scrollbar-none flex gap-1 overflow-x-auto border-b ${className}`}>
      {tabs.map(({ id, icon: Icon, label: name, count }) => {
        const on = value === id;
        return (
          <button key={id} type="button" role="tab" aria-selected={on} onClick={() => onChange(id)} className={`press relative -mb-px inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm sm:px-3 transition-colors ${on ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {Icon ? <Icon className="hidden size-4 sm:block" /> : null}
            {name()}
            {count != null ? <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{num(count)}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

const TABS = [
  { id: "people", icon: Users, label: () => t("افراد") },
  { id: "usage", icon: Activity, label: () => t("مصرف") },
  { id: "audit", icon: History, label: () => t("گزارش تغییرات") },
  { id: "defaults", icon: SlidersHorizontal, label: () => t("پیش‌فرض افراد تازه") },
];

export function TeamSection() {
  const [tab, setTab] = useState("people");
  return (
    <div className="space-y-5">
      <LineTabs label={t("تیم")} tabs={TABS} value={tab} onChange={setTab} />
      <div key={tab} className="g-page-in">
        {tab === "people" ? <UsersSection /> : tab === "usage" ? <UsageDashboard /> : tab === "audit" ? <AuditLog /> : <div className="space-y-5"><DefaultsEditor /><TelegramAppCard /></div>}
      </div>
    </div>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="g-group min-w-0 rounded-2xl border bg-card px-3 py-3 sm:px-4 sm:py-3.5">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-lg font-semibold tracking-tight tabular-nums sm:text-2xl">{value}</p>
      {sub ? <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

const nameOf = (p) => (p.role === "owner" ? t("مالک نصب") : p.displayName);

export function UsageDashboard() {
  const [data, setData] = useState(null);
  useEffect(() => {
    api("/api/team/usage").then(setData, (e) => toast.error(e.message));
  }, []);
  if (!data) return <div className="space-y-3"><div className="grid grid-cols-3 gap-3">{[0, 1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted/60 motion-reduce:animate-none" />)}</div><div className="g-group rounded-2xl border bg-card"><RowsSkeleton rows={4} /></div></div>;
  const week = data.install.week || 0;
  const people = [...data.people].sort((a, b) => b.week.tokens - a.week.tokens);
  const top = Math.max(1, ...people.map((p) => p.week.tokens));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label={t("۲۴ ساعت گذشته")} value={compact(data.install.day)} sub={t("توکن کل نصب")} />
        <Stat label={t("۷ روز گذشته")} value={compact(data.install.week)} sub={t("توکن کل نصب")} />
        <Stat label={t("۳۰ روز گذشته")} value={compact(data.install.month)} sub={t("توکن کل نصب")} />
      </div>
      <section className="g-group overflow-hidden rounded-2xl border bg-card">
        <header className="grid grid-cols-[1fr] items-end gap-x-3 border-b px-4 py-3 sm:grid-cols-[2.5rem_minmax(0,9rem)_1fr_15rem]">
          <h3 className="text-sm font-semibold sm:col-span-2">{t("مصرف هر نفر در ۷ روز")}</h3>
          <span className="hidden text-xs text-muted-foreground sm:block">{t("سهم از کل نصب")}</span>
          <span className="hidden grid-cols-2 gap-3 text-xs text-muted-foreground sm:grid"><span>{t("۲۴ ساعت")}</span><span>{t("۷ روز")}</span></span>
        </header>
        <ul className="divide-y">
          {people.map((p) => {
            const share = week ? p.week.tokens / week : 0;
            return (
              <li key={p.id || "owner"} className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[2.5rem_minmax(0,9rem)_1fr_15rem]">
                <Avatar name={nameOf(p)} live={p.active > 0} dim={!p.enabled} />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5"><span className="truncate text-sm font-medium" dir="auto">{nameOf(p)}</span><RoleChip role={p.role} /></div>
                  <p className="truncate text-xs text-muted-foreground">{p.active > 0 ? t("{count} کار در حال اجرا", { count: num(p.active) }) : p.lastRunAt ? <>{t("آخرین کار")} <Ago at={p.lastRunAt} /></> : t("هنوز کاری نکرده")}</p>
                </div>
                <div className="col-span-2 min-w-0 sm:col-span-1">
                  <div className="flex items-center gap-2">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.round((p.week.tokens / top) * 100)}%` }} /></div>
                    <span className="w-10 shrink-0 text-end text-xs font-medium tabular-nums">{num(share, { style: "percent" })}</span>
                  </div>
                  <p className="mt-1 truncate text-[11px] text-muted-foreground" dir="ltr" style={{ textAlign: isRtl ? "right" : "left" }}>
                    {p.topModels.slice(0, 2).map((m) => `${m.model || "auto"} ${compact(m.tokens)}`).join(" · ") || "—"}
                  </p>
                  <WindowShares windows={p.windows} />
                </div>
                <div className="col-span-2 grid grid-cols-2 gap-3 sm:col-span-1">
                  <UsageBar used={p.day.tokens} cap={p.policy?.dailyTokens} label={t("۲۴ ساعت")} labelClass="sm:sr-only" />
                  <UsageBar used={p.week.tokens} cap={p.policy?.weeklyTokens} label={t("۷ روز")} labelClass="sm:sr-only" />
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      <p className="px-1 text-[11px] leading-5 text-muted-foreground">{t("توکن‌ها از اجراهای خود گریفین شمرده می‌شوند. اشتراک Claude قیمت دلاری ندارد؛ «سهم هفته» نشان می‌دهد هر نفر چه بخشی از مصرف همین نصب در ۷ روز گذشته بوده است.")}</p>
    </div>
  );
}

const ACTION_LABEL = {
  "user.create": () => t("ساخت کاربر"),
  "user.update": () => t("ویرایش کاربر"),
  "user.role": () => t("تغییر نقش"),
  "user.policy": () => t("تغییر دسترسی و سقف"),
  "user.enable": () => t("فعال کردن"),
  "user.disable": () => t("غیرفعال کردن"),
  "user.delete": () => t("حذف کاربر"),
  "user.invite": () => t("لینک دعوت تازه"),
  "user.reset-token": () => t("ریست توکن"),
  "invite.accepted": () => t("پذیرفتن دعوت"),
  "defaults.update": () => t("تغییر پیش‌فرض‌ها"),
  "chat.transfer": () => t("انتقال گفتگو"),
  "chats.transfer-all": () => t("انتقال همهٔ گفتگوها"),
  "chat.share": () => t("اشتراک گفتگو"),
  "chat.unshare": () => t("برداشتن اشتراک"),
  "chat.continue": () => t("ادامهٔ گفتگوی اشتراکی"),
  "user.signout": () => t("خروج از همهٔ دستگاه‌ها"),
  "user.2fa_reset": () => t("ریست ورود دومرحله‌ای"),
};
const ACTION_ICON = (a) =>
  a === "user.create" || a === "invite.accepted" || a === "user.invite" ? UserPlus
  : a === "user.delete" ? Trash2
  : a === "user.disable" ? Ban
  : a === "user.enable" ? Power
  : a === "user.reset-token" || a === "user.2fa_reset" ? KeyRound
  : a === "user.signout" ? LogOut
  : a.startsWith("chat") ? Share2
  : a === "defaults.update" ? Settings2
  : ShieldCheck;
const dayKey = (at) => parseStamp(at)?.toDateString() || "";
const dayFormatter = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
const clockFormatter = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
function dayLabel(at) {
  const d = parseStamp(at);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  return d.toDateString() === today.toDateString() ? t("امروز") : d.toDateString() === yesterday.toDateString() ? t("دیروز") : dayFormatter.format(d);
}
const actorName = (e) => (e.detail.actorName === "owner" ? t("مالک نصب") : e.detail.actorName || "—");

/** The change log as a timeline grouped by day. `personId`: only what was done by or to that person. */
export function AuditLog({ personId = null }) {
  const [entries, setEntries] = useState(null);
  useEffect(() => {
    api("/api/team/audit").then((d) => setEntries(d.entries || []), (e) => toast.error(e.message));
  }, []);
  const days = useMemo(() => {
    const list = (entries || []).filter((e) => !personId || e.target === personId || e.actor === personId);
    const out = [];
    for (const e of list) {
      const key = dayKey(e.at);
      if (out.at(-1)?.key !== key) out.push({ key, label: dayLabel(e.at), items: [] });
      // The same change again and again (a link re-sent five times) reads as one line with «×5».
      const last = out.at(-1).items.at(-1);
      if (last && last.action === e.action && last.actor === e.actor && last.target === e.target && !e.detail.title && e.action !== "user.role") last.times = (last.times || 1) + 1;
      else out.at(-1).items.push({ ...e });
    }
    return out;
  }, [entries, personId]);
  const frame = personId ? "" : "g-group rounded-2xl border bg-card";
  if (!entries) return <div className={frame}><RowsSkeleton rows={4} /></div>;
  if (!days.length) return <div className={frame}><Empty icon={History} title={t("هنوز تغییری ثبت نشده است.")} text={personId ? null : t("ساختن، دعوت، تغییر نقش و سقف و اشتراک گفتگوها این‌جا با نام کسی که انجامش داده ثبت می‌شود.")} /></div>;
  return (
    <div className={`space-y-4 ${personId ? "" : "g-group rounded-2xl border bg-card px-3 py-3 sm:px-4"}`}>
      {days.map((day) => (
        <section key={day.key}>
          <h4 className="mb-1 px-1 py-1 text-xs font-medium text-muted-foreground">{day.label}</h4>
          <ol>
            {day.items.map((e, i) => {
              const Icon = ACTION_ICON(e.action);
              return (
                <li key={e.id} className="relative flex gap-3 py-1.5">
                  {i < day.items.length - 1 ? <span aria-hidden className="absolute start-4 top-10 -bottom-1.5 w-px bg-border" /> : null}
                  <span className={`relative flex size-8 shrink-0 items-center justify-center rounded-full border bg-background ${e.action === "user.delete" || e.action === "user.disable" ? "text-bad" : "text-muted-foreground"}`}><Icon className="size-3.5" /></span>
                  <div className="min-w-0 flex-1 pt-1">
                    <p className="text-sm leading-6">
                      <span className="font-medium" dir="auto">{actorName(e)}</span>{" "}
                      <span className="text-muted-foreground">{ACTION_LABEL[e.action]?.() || e.action}</span>
                      {e.detail.targetName && e.target !== e.actor ? <>{" "}<span className="font-medium" dir="auto">{e.detail.targetName}</span></> : null}
                      {e.times ? <span className="ms-1.5 rounded-md bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">×{num(e.times)}</span> : null}
                    </p>
                    {e.action === "user.role" ? <p className="text-xs text-muted-foreground">{ROLE_LABEL[e.detail.from]?.()} {isRtl ? "←" : "→"} {ROLE_LABEL[e.detail.to]?.()}</p> : null}
                    {e.detail.title ? <p className="truncate text-xs text-muted-foreground" dir="auto">«{e.detail.title}»</p> : null}
                  </div>
                  <time title={exactTime(e.at)} className="shrink-0 pt-1.5 text-xs tabular-nums text-muted-foreground">{clockFormatter.format(parseStamp(e.at))}</time>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

// --- What a person may use: section and tool switches, the thinking ceiling, and token caps. ---

/** One switch per entry of `labels`; `off` lists those turned off. */
export function SwitchList({ labels, off, onToggle, disabled = false }) {
  return (
    <ul className="divide-y rounded-xl border">
      {Object.entries(labels).map(([id, label]) => {
        const on = !off.includes(id);
        return (
          <li key={id} className="flex min-h-11 items-center gap-3 px-3 text-sm">
            <span className={`min-w-0 flex-1 ${on ? "" : "text-muted-foreground"}`}>{label()}</span>
            <Switch checked={on} disabled={disabled} onCheckedChange={() => onToggle(id)} label={label()} size="sm" />
          </li>
        );
      })}
    </ul>
  );
}

export function EffortChoice({ value, onChange }) {
  const options = [{ id: "", label: t("بی‌سقف") }, ...EFFORTS.map((e) => ({ id: e, label: e }))];
  return (
    <div role="radiogroup" aria-label={t("بیشترین سطح فکر کردن")} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o.id || "none"} type="button" role="radio" aria-checked={(value || "") === o.id} onClick={() => onChange(o.id || null)} className={`press min-h-9 rounded-full border px-3 text-xs transition-colors ${(value || "") === o.id ? "border-primary/50 bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const numberOrNull = (v) => (v === "" || v == null ? null : Math.max(0, Math.floor(Number(v))));
export const fieldClass = "h-11 w-full rounded-xl border bg-background px-3 text-sm outline-none transition-colors focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/20";
export function CapFields({ value, onChange }) {
  const caps = [["dailyTokens", t("سقف توکن ۲۴ ساعت")], ["weeklyTokens", t("سقف توکن ۷ روز")], ["maxConcurrent", t("حداکثر کار هم‌زمان")]];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {caps.map(([key, label]) => (
        <label key={key} className="block min-w-0">
          <span className="mb-1 block truncate text-xs text-muted-foreground">{label}</span>
          <input type="number" min={0} inputMode="numeric" dir="ltr" value={value[key] ?? ""} placeholder={t("بی‌سقف")} onChange={(e) => onChange({ ...value, [key]: numberOrNull(e.target.value) })} className={`${fieldClass} tabular-nums`} />
          <span className="mt-1 block h-4 text-[11px] text-muted-foreground">{value[key] && key !== "maxConcurrent" ? compact(value[key]) : ""}</span>
        </label>
      ))}
    </div>
  );
}

const POLICY_KEYS = ["sectionsOff", "toolsOff", "maxEffort", "dailyTokens", "weeklyTokens", "maxConcurrent"];
export const pickPolicy = (p = {}) => Object.fromEntries(POLICY_KEYS.map((k) => [k, p[k] ?? (k.endsWith("Off") ? [] : null)]));
export const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const toggleIn = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** The save bar under a form: quiet until something changed. */
export function SaveBar({ dirty, busy, onSave, onReset, label }) {
  return (
    <div className="flex items-center justify-end gap-2 pt-4">
      {dirty ? <span className="me-auto text-xs text-muted-foreground">{t("تغییرات ذخیره نشده")}</span> : null}
      {dirty && onReset ? <button type="button" onClick={onReset} className="press h-10 rounded-xl px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">{t("انصراف")}</button> : null}
      <button type="button" disabled={busy || !dirty} onClick={onSave} className="press inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm disabled:opacity-45">
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        {label || t("ذخیره")}
      </button>
    </div>
  );
}

function DefaultsEditor() {
  const [policy, setPolicy] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/team/defaults").then((d) => {
      setPolicy(pickPolicy(d.policy));
      setDraft(pickPolicy(d.policy));
    }, (e) => toast.error(e.message));
  }, []);
  if (!draft) return <div className="h-64 animate-pulse rounded-2xl bg-muted/60 motion-reduce:animate-none" />;
  const save = async () => {
    setBusy(true);
    try {
      const next = pickPolicy((await api("/api/team/defaults", { method: "PUT", body: draft })).policy);
      setPolicy(next);
      setDraft(next);
      toast.success(t("ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={t("پیش‌فرض افراد تازه")} note={t("هر کسی که از این به بعد ساخته شود با همین دسترسی‌ها و سقف‌ها شروع می‌کند؛ افراد فعلی تغییری نمی‌کنند.")}>
      <PolicyFields value={draft} onChange={setDraft} />
      <SaveBar dirty={!sameJson(draft, policy)} busy={busy} onSave={save} onReset={() => setDraft(policy)} />
    </Panel>
  );
}

/** Sections, tools, the thinking ceiling and caps (defaults show all; the member sheet splits them). */
export function PolicyFields({ value, onChange, parts = ["access", "limits"] }) {
  return (
    <div className="space-y-5">
      {parts.includes("access") ? (
        <>
          <Field label={t("بخش‌هایی که دارد")}><SwitchList labels={SECTION_LABEL} off={value.sectionsOff} onToggle={(id) => onChange({ ...value, sectionsOff: toggleIn(value.sectionsOff, id) })} /></Field>
          <Field label={t("ابزارهای دستیارش")} note={t("شل، SSH، سکرت‌ها، دیتابیس و دیپلوی هیچ‌وقت به دستیار اعضا نمی‌رسند؛ این‌ها فقط مال مالک نصب‌اند.")}>
            <SwitchList labels={TOOL_LABEL} off={value.toolsOff} onToggle={(id) => onChange({ ...value, toolsOff: toggleIn(value.toolsOff, id) })} />
          </Field>
          <Field label={t("بیشترین سطح فکر کردن")}><EffortChoice value={value.maxEffort} onChange={(maxEffort) => onChange({ ...value, maxEffort })} /></Field>
        </>
      ) : null}
      {parts.includes("limits") ? <Field label={t("سقف‌ها")}><CapFields value={value} onChange={onChange} /></Field> : null}
    </div>
  );
}

export function Field({ label, note, children }) {
  return (
    <div>
      <p className="mb-2 text-xs font-medium text-muted-foreground">{label}</p>
      {children}
      {note ? <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">{note}</p> : null}
    </div>
  );
}

// A person's own usage and limits (Settings → «حساب و نشست‌ها»).
export function MyUsage() {
  const [me, setMe] = useState(null);
  useEffect(() => {
    api("/api/team/me").then(setMe, () => {});
  }, []);
  if (!me?.policy) return null;
  const { usage, policy } = me;
  return (
    <section>
      <h3 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{t("مصرف من")}</h3>
      <div className="g-group space-y-4 rounded-2xl border bg-card p-4">
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Gauge className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{t("توکن‌های شما")}</p>
            <p className="text-xs text-muted-foreground">
              {policy.maxConcurrent != null ? t("حداکثر {count} کار هم‌زمان", { count: num(policy.maxConcurrent) }) : t("کار هم‌زمان بی‌سقف")}
              {policy.maxEffort ? ` · ${t("سطح فکر تا {effort}", { effort: policy.maxEffort })}` : ""}
            </p>
          </div>
          <RoleChip role={me.role} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <UsageBar size="lg" used={usage.day.tokens} cap={policy.dailyTokens} label={t("۲۴ ساعت گذشته")} />
          <UsageBar size="lg" used={usage.week.tokens} cap={policy.weeklyTokens} label={t("۷ روز گذشته")} />
        </div>
        {me.windows?.length ? <div className="border-t pt-3 text-xs text-muted-foreground">{t("سهم شما از پنجره‌های اشتراک")}<WindowShares windows={me.windows} /></div> : null}
      </div>
    </section>
  );
}

// A person's part of each Claude subscription window (server team.mjs windowShares): «۵ ساعته 12% of 40%».
export function WindowShares({ windows }) {
  if (!windows?.length) return null;
  return (
    <ul className="mt-1.5 flex flex-wrap gap-1.5">
      {windows.map((w) => (
        <li key={`${w.account}:${w.window}`} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
          {t("{account} {window}: {share} از {total}", { account: w.label, window: tWindow(w.window), share: num(w.share / 100, { style: "percent", maximumFractionDigits: 1 }), total: num(w.percentage / 100, { style: "percent" }) })}
        </li>
      ))}
    </ul>
  );
}

// The install's Telegram app (api_id/api_hash from my.telegram.org), set once so everyone's own
// Telegram account logs in with a phone only. Write-only: the server never sends the ids back.
function TelegramAppCard() {
  const [preset, setPreset] = useState(null);
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/integrations/telegram-account/app").then((d) => setPreset(Boolean(d.preset)), () => setPreset(false));
  }, []);
  const save = async () => {
    setBusy(true);
    try {
      await api("/api/integrations/telegram-account/app", { method: "PUT", body: { apiId: apiId.trim(), apiHash: apiHash.trim() } });
      setPreset(true);
      setApiId("");
      setApiHash("");
      toast.success(t("ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel
      title={t("اپ تلگرام برای اکانت‌های افراد")}
      note={preset ? t("تنظیم شده است؛ هر کس اکانت تلگرام خودش را فقط با شماره وصل می‌کند. برای عوض کردن، مقدار تازه بنویسید.") : t("هنوز تنظیم نشده. api_id و api_hash را یک بار از my.telegram.org بگیرید و این‌جا بنویسید تا هر کس اکانت تلگرام خودش را فقط با شماره وصل کند.")}
      action={<span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium ${preset ? "bg-ok/12 text-ok" : "bg-muted text-muted-foreground"}`}><span className={`size-1.5 rounded-full ${preset ? "bg-ok" : "bg-muted-foreground/60"}`} />{preset ? t("تنظیم شده") : t("تنظیم نشده")}</span>}
    >
      <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
        <input value={apiId} onChange={(e) => setApiId(e.target.value)} placeholder="api_id" aria-label="api_id" dir="ltr" inputMode="numeric" className={`${fieldClass} font-mono`} />
        <input value={apiHash} onChange={(e) => setApiHash(e.target.value)} placeholder="api_hash" aria-label="api_hash" dir="ltr" autoComplete="off" className={`${fieldClass} font-mono`} />
        <button type="button" disabled={busy || !apiId || !apiHash} onClick={save} className="press inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-45">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          {t("ذخیره")}
        </button>
      </div>
    </Panel>
  );
}
