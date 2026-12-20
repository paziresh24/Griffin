import { useCallback, useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { Activity, Gauge, History, Loader2, ShieldCheck, SlidersHorizontal, Unlock, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { exactTime } from "../elapsed.js";
import { isRtl, num, t, tWindow } from "../i18n.js";
import { UsersSection } from "./UsersSection.jsx";

// Team management (server team.mjs): people, everyone's usage, the audit log and the defaults for new
// people. The owner and admins see it; an admin manages members and viewers, the owner everyone.

export const ROLE_LABEL = { owner: () => t("مالک"), admin: () => t("مدیر"), member: () => t("عضو"), viewer: () => t("بیننده") };
const ROLE_TONE = { owner: "bg-brand/15 text-brand", admin: "bg-primary/12 text-primary", member: "bg-muted text-foreground", viewer: "bg-warn/12 text-warn" };
export function RoleChip({ role }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] ${ROLE_TONE[role] || ROLE_TONE.member}`}>{ROLE_LABEL[role]?.() || role}</span>;
}

export const SECTION_LABEL = { jobs: () => t("جاب‌ها"), notes: () => t("یادداشت‌های «بعداً»"), messengers: () => t("ربات‌های پیام‌رسان خودش"), knowledge: () => t("دانش دستیارش"), share: () => t("اشتراک‌گذاری گفتگو") };
export const TOOL_LABEL = { web: () => t("جستجو و خواندن وب"), browser: () => t("مرورگر"), team: () => t("پرسیدن از دستیار همکاران"), delegate: () => t("زیرایجنت و واگذاری"), knowledge: () => t("نوشتن و خواندن دانش"), docs: () => t("اسناد کسب‌وکار") };
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const compact = (n) => num(n || 0, { notation: "compact", maximumFractionDigits: 1 });

// Tokens of a window against its cap (none: a plain number).
export function UsageBar({ used = 0, cap = null, label }) {
  const pct = cap ? Math.min(100, Math.round((used / Math.max(1, cap)) * 100)) : null;
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums" dir="ltr">{compact(used)}{cap ? ` / ${compact(cap)}` : ""}</span>
      </div>
      {cap ? (
        <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
          <div className={`h-full rounded-full ${pct >= 100 ? "bg-bad" : pct >= 80 ? "bg-warn" : "bg-primary"}`} style={{ width: `${pct}%` }} />
        </div>
      ) : null}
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
    <div className="space-y-4">
      <div role="tablist" className="flex flex-wrap gap-1 rounded-xl border bg-card p-1">
        {TABS.map(({ id, icon: Icon, label }) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`press inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs ${tab === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
            <Icon className="size-3.5" />
            {label()}
          </button>
        ))}
      </div>
      {tab === "people" ? <UsersSection /> : tab === "usage" ? <UsageDashboard /> : tab === "audit" ? <AuditLog /> : <div className="space-y-4"><DefaultsEditor /><TelegramAppCard /></div>}
    </div>
  );
}

export function UsageDashboard() {
  const [data, setData] = useState(null);
  useEffect(() => {
    api("/api/team/usage").then(setData, (e) => toast.error(e.message));
  }, []);
  if (!data) return <div className="h-32 animate-pulse rounded-2xl bg-muted/60" />;
  const share = (n) => (data.install.week ? Math.round((n / data.install.week) * 100) : 0);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        {[["day", t("۲۴ ساعت گذشته")], ["week", t("۷ روز گذشته")], ["month", t("۳۰ روز گذشته")]].map(([k, label]) => (
          <div key={k} className="rounded-2xl border bg-card p-3 shadow-sm">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums" dir="ltr">{compact(data.install[k])}</p>
            <p className="text-[11px] text-muted-foreground">{t("توکن کل نصب")}</p>
          </div>
        ))}
      </div>
      <div className="overflow-x-auto rounded-2xl border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 text-start font-medium">{t("نفر")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("۲۴ ساعت")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("۷ روز")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("۳۰ روز")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("سهم هفته")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("مدل‌های پرمصرف")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("در حال کار")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {data.people.map((p) => (
              <tr key={p.id || "owner"}>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5"><span className="truncate">{p.role === "owner" ? t("مالک نصب") : p.displayName}</span><RoleChip role={p.role} /></div>
                  <p className="text-[11px] text-muted-foreground">{p.lastRunAt ? t("آخرین کار: {when}", { when: exactTime(p.lastRunAt) }) : t("هنوز کاری نکرده")}</p>
                </td>
                <td className="w-32 px-3 py-2"><UsageBar used={p.day.tokens} cap={p.policy?.dailyTokens} label={t("{count} اجرا", { count: num(p.day.runs) })} /></td>
                <td className="w-32 px-3 py-2"><UsageBar used={p.week.tokens} cap={p.policy?.weeklyTokens} label={t("{count} اجرا", { count: num(p.week.runs) })} /></td>
                <td className="px-3 py-2 tabular-nums" dir="ltr">{compact(p.month.tokens)}</td>
                <td className="px-3 py-2 tabular-nums">{num(share(p.week.tokens) / 100, { style: "percent" })}<WindowShares windows={p.windows} /></td>
                <td className="px-3 py-2 text-xs text-muted-foreground" dir="ltr">{p.topModels.slice(0, 3).map((m) => `${m.model || "auto"} ${compact(m.tokens)}`).join(" · ") || "—"}</td>
                <td className="px-3 py-2 tabular-nums">{p.active == null ? "—" : num(p.active)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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

export function AuditLog() {
  const [entries, setEntries] = useState(null);
  useEffect(() => {
    api("/api/team/audit").then((d) => setEntries(d.entries || []), (e) => toast.error(e.message));
  }, []);
  if (!entries) return <div className="h-32 animate-pulse rounded-2xl bg-muted/60" />;
  if (!entries.length) return <p className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground">{t("هنوز تغییری ثبت نشده است.")}</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card text-sm shadow-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-4 py-2">
          <span className="font-medium">{e.detail.actorName === "owner" ? ROLE_LABEL.owner() : e.detail.actorName}</span>
          <span>{ACTION_LABEL[e.action]?.() || e.action}</span>
          {e.detail.targetName && e.target !== e.actor ? <span className="text-muted-foreground">{isRtl ? "←" : "→"} {e.detail.targetName}</span> : null}
          {e.action === "user.role" ? <span className="text-xs text-muted-foreground">{ROLE_LABEL[e.detail.from]?.()} → {ROLE_LABEL[e.detail.to]?.()}</span> : null}
          {e.detail.title ? <span className="truncate text-xs text-muted-foreground" dir="auto">«{e.detail.title}»</span> : null}
          <span className="ms-auto text-xs text-muted-foreground">{exactTime(e.at)}</span>
        </li>
      ))}
    </ul>
  );
}

const numberOrNull = (v) => (v === "" || v == null ? null : Math.max(0, Math.floor(Number(v))));

// Sections, tool classes, effort ceiling and caps: one person's (PATCH /api/users/:id) or the defaults.
export function PolicyEditor({ value, onSave, busy = false, saveLabel }) {
  const [p, setP] = useState(value);
  useEffect(() => setP(value), [value]);
  const toggle = (key, id) => setP((cur) => ({ ...cur, [key]: cur[key].includes(id) ? cur[key].filter((x) => x !== id) : [...cur[key], id] }));
  const field = "w-full rounded-xl border bg-background px-3 py-2 text-sm outline-none focus:border-primary";
  const caps = [["dailyTokens", t("سقف توکن ۲۴ ساعت")], ["weeklyTokens", t("سقف توکن ۷ روز")], ["maxConcurrent", t("حداکثر کار هم‌زمان")]];
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1.5 text-xs text-muted-foreground">{t("بخش‌هایی که دارد")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(SECTION_LABEL).map(([id, label]) => {
            const on = !p.sectionsOff.includes(id);
            return <button key={id} type="button" aria-pressed={on} onClick={() => toggle("sectionsOff", id)} className={`press rounded-full border px-2.5 py-1 text-[11px] ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground line-through"}`}>{label()}</button>;
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 text-xs text-muted-foreground">{t("ابزارهای دستیارش")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(TOOL_LABEL).map(([id, label]) => {
            const on = !p.toolsOff.includes(id);
            return <button key={id} type="button" aria-pressed={on} onClick={() => toggle("toolsOff", id)} className={`press rounded-full border px-2.5 py-1 text-[11px] ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground line-through"}`}>{label()}</button>;
          })}
        </div>
        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{t("شل، SSH، سکرت‌ها، دیتابیس و دیپلوی هیچ‌وقت به دستیار اعضا نمی‌رسند؛ این‌ها فقط مال مالک نصب‌اند.")}</p>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        {caps.map(([key, label]) => (
          <label key={key} className="block">
            <span className="mb-1 block text-xs text-muted-foreground">{label}</span>
            <input type="number" min={0} inputMode="numeric" dir="ltr" value={p[key] ?? ""} placeholder={t("بی‌سقف")} onChange={(e) => setP({ ...p, [key]: numberOrNull(e.target.value) })} className={field} />
          </label>
        ))}
        <label className="block">
          <span className="mb-1 block text-xs text-muted-foreground">{t("بیشترین سطح فکر کردن")}</span>
          <select value={p.maxEffort || ""} onChange={(e) => setP({ ...p, maxEffort: e.target.value || null })} className={field}>
            <option value="">{t("بی‌سقف")}</option>
            {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
        </label>
      </div>
      <div className="flex justify-end">
        <button type="button" disabled={busy} onClick={() => onSave({ sectionsOff: p.sectionsOff, toolsOff: p.toolsOff, maxEffort: p.maxEffort, dailyTokens: p.dailyTokens, weeklyTokens: p.weeklyTokens, maxConcurrent: p.maxConcurrent })} className="press inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
          {saveLabel || t("ذخیره")}
        </button>
      </div>
    </div>
  );
}

function DefaultsEditor() {
  const [policy, setPolicy] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/team/defaults").then((d) => setPolicy(d.policy), (e) => toast.error(e.message));
  }, []);
  if (!policy) return <div className="h-32 animate-pulse rounded-2xl bg-muted/60" />;
  const save = async (next) => {
    setBusy(true);
    try {
      setPolicy((await api("/api/team/defaults", { method: "PUT", body: next })).policy);
      toast.success(t("ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-2xl border bg-card p-4 shadow-sm">
      <p className="mb-3 text-xs leading-5 text-muted-foreground">{t("هر کسی که از این به بعد ساخته شود با همین دسترسی‌ها و سقف‌ها شروع می‌کند؛ افراد فعلی تغییری نمی‌کنند.")}</p>
      <PolicyEditor value={policy} onSave={save} busy={busy} />
    </div>
  );
}

// One person's side sheet: their usage, what they may use, their limits, and leaving the team.
export function UserDrawer({ user, usage, people, canOwn, onClose, onChanged, onRemoved }) {
  const [busy, setBusy] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const call = useCallback(async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }, []);
  if (!user) return null;
  const patch = (body) => call(async () => {
    const res = await api(`/api/users/${user.id}`, { method: "PATCH", body });
    onChanged(res.user);
    toast.success(t("ذخیره شد"));
  });
  const lifted = user.policy?.liftedUntil && Date.parse(user.policy.liftedUntil) > Date.now();
  const targets = people.filter((p) => p.id !== user.id && p.role !== "viewer" && (p.id !== "owner" || canOwn));
  const moveAll = () => call(async () => {
    if (!moveTo) return;
    const { moved } = await api(`/api/users/${user.id}/transfer-chats`, { method: "POST", body: { to: moveTo } });
    toast.success(t("{count} گفتگو منتقل شد", { count: num(moved) }));
  });
  const remove = () => call(async () => {
    const how = moveTo ? t("گفتگوهایش اول منتقل می‌شوند.") : t("گفتگوهایش نگه داشته می‌شوند ولی در فهرست کسی نیستند.");
    if (!(await askConfirm(t("«{name}» حذف شود؟ دسترسی‌اش فوراً قطع می‌شود. {how}", { name: user.displayName, how }), { danger: true, yes: t("حذف") }))) return;
    await api(`/api/users/${user.id}${moveTo ? `?transferTo=${encodeURIComponent(moveTo)}` : ""}`, { method: "DELETE" });
    onRemoved(user.id);
    toast.success(t("کاربر حذف شد"));
  });
  const select = "min-w-0 flex-1 rounded-xl border bg-background px-3 py-2 text-sm";
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 end-0 z-50 w-full max-w-md overflow-y-auto border-s bg-background p-5 shadow-2xl">
          <div className="mb-4 flex items-center gap-2">
            <Dialog.Title className="min-w-0 flex-1 truncate font-semibold">{user.displayName}</Dialog.Title>
            <RoleChip role={user.role} />
            <Dialog.Close className="press rounded-full p-1.5 hover:bg-muted" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
          </div>
          <section className="space-y-2 rounded-2xl border bg-card p-4">
            <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Gauge className="size-3.5" />{t("مصرف")}</h4>
            {usage ? (
              <>
                <UsageBar used={usage.day.tokens} cap={user.policy?.dailyTokens} label={t("۲۴ ساعت گذشته")} />
                <UsageBar used={usage.week.tokens} cap={user.policy?.weeklyTokens} label={t("۷ روز گذشته")} />
                <p className="text-[11px] text-muted-foreground" dir="ltr">{usage.topModels.map((m) => `${m.model || "auto"} · ${compact(m.tokens)}`).join("   ") || "—"}</p>
              </>
            ) : <p className="text-xs text-muted-foreground">—</p>}
            <div className="flex items-center gap-2 pt-1">
              <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">{lifted ? t("سقف‌ها تا {when} برداشته شده‌اند.", { when: exactTime(user.policy.liftedUntil) }) : t("به سقف رسید؟ برای امروز برشان دارید.")}</p>
              <button type="button" disabled={busy} onClick={() => patch({ policy: { liftedUntil: lifted ? null : new Date(Date.now() + 24 * 3600_000).toISOString() } })} className="press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs hover:bg-muted">
                <Unlock className="size-3.5" />
                {lifted ? t("برگرداندن سقف‌ها") : t("برداشتن سقف تا ۲۴ ساعت")}
              </button>
            </div>
          </section>
          <section className="mt-4 space-y-3 rounded-2xl border bg-card p-4">
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">{t("نقش")}</span>
              <select value={user.role} disabled={busy} onChange={(e) => patch({ role: e.target.value })} className={`${select} w-full`}>
                {["member", "viewer", ...(canOwn ? ["admin"] : [])].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]()}</option>)}
              </select>
            </label>
            <p className="text-[11px] leading-5 text-muted-foreground">{t("مدیر افراد، نقش‌ها، سقف‌ها و مصرف همه را می‌بیند ولی گفتگوی کسی را نمی‌خواند و به سکرت‌ها دسترسی ندارد. بیننده فقط گفتگوهایی را می‌خواند که با او به اشتراک گذاشته شده.")}</p>
            <PolicyEditor value={user.policy} busy={busy} onSave={(policy) => patch({ policy })} />
          </section>
          <section className="mt-4 space-y-2 rounded-2xl border border-bad/30 bg-card p-4">
            <h4 className="text-xs font-medium text-muted-foreground">{t("رفتن از تیم")}</h4>
            <div className="flex gap-2">
              <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label={t("گفتگوهایش به")} className={select}>
                <option value="">{t("گفتگوهایش را به کسی ندهید")}</option>
                {targets.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
              </select>
              <button type="button" disabled={busy || !moveTo} onClick={moveAll} className="press rounded-xl border px-3 text-sm hover:bg-muted disabled:opacity-50">{t("انتقال")}</button>
            </div>
            <button type="button" disabled={busy} onClick={remove} className="press w-full rounded-xl bg-bad/10 py-2 text-sm font-medium text-bad hover:bg-bad/15">{t("حذف کاربر")}</button>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
    <section className="space-y-2 rounded-2xl border bg-card p-4 shadow-sm">
      <h3 className="flex items-center gap-1.5 text-sm font-medium"><Gauge className="size-4 text-muted-foreground" />{t("مصرف من")} <RoleChip role={me.role} /></h3>
      <UsageBar used={usage.day.tokens} cap={policy.dailyTokens} label={t("۲۴ ساعت گذشته")} />
      <UsageBar used={usage.week.tokens} cap={policy.weeklyTokens} label={t("۷ روز گذشته")} />
      {me.windows?.length ? <div className="text-[11px] text-muted-foreground">{t("سهم شما از پنجره‌های اشتراک")}<WindowShares windows={me.windows} /></div> : null}
      <p className="text-[11px] text-muted-foreground">
        {policy.maxConcurrent != null ? t("حداکثر {count} کار هم‌زمان", { count: num(policy.maxConcurrent) }) : t("کار هم‌زمان بی‌سقف")}
        {policy.maxEffort ? ` · ${t("سطح فکر تا {effort}", { effort: policy.maxEffort })}` : ""}
      </p>
    </section>
  );
}

// A person's part of each Claude subscription window (server team.mjs windowShares): «۵ ساعته 12% of 40%».
function WindowShares({ windows }) {
  if (!windows?.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
      {windows.map((w) => (
        <li key={`${w.account}:${w.window}`} className="tabular-nums">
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
    <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
      <h3 className="text-sm font-medium">{t("اپ تلگرام برای اکانت‌های افراد")}</h3>
      <p className="text-xs leading-5 text-muted-foreground">
        {preset ? t("تنظیم شده است؛ هر کس اکانت تلگرام خودش را فقط با شماره وصل می‌کند. برای عوض کردن، مقدار تازه بنویسید.") : t("هنوز تنظیم نشده. api_id و api_hash را یک بار از my.telegram.org بگیرید و این‌جا بنویسید تا هر کس اکانت تلگرام خودش را فقط با شماره وصل کند.")}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <input value={apiId} onChange={(e) => setApiId(e.target.value)} placeholder="api_id" dir="ltr" inputMode="numeric" className="rounded-lg border bg-background px-3 py-2 text-sm" />
        <input value={apiHash} onChange={(e) => setApiHash(e.target.value)} placeholder="api_hash" dir="ltr" autoComplete="off" className="rounded-lg border bg-background px-3 py-2 font-mono text-sm" />
      </div>
      <button type="button" disabled={busy || !apiId || !apiHash} onClick={save} className="press rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 className="size-4 animate-spin" /> : t("ذخیره")}
      </button>
    </div>
  );
}
