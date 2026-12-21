import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { ArrowLeftRight, Gauge, History, KeyRound, Link2, LogOut, ShieldCheck, ShieldOff, SlidersHorizontal, Trash2, Unlock, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { isRtl, num, t } from "../i18n.js";
import { Switch } from "./Switch.jsx";
import { Ago, AuditLog, Avatar, CapFields, Field, LineTabs, PolicyFields, RoleChip, SaveBar, UsageBar, shortWhen, WindowShares, compact, fieldClass, pickPolicy, sameJson } from "./TeamAdmin.jsx";
import { EngineSelect, RepoSelect, RolePicker } from "./UsersSection.jsx";

// One person's sheet (from «تیم → افراد»): who they are and their role, their usage and caps, what
// they may use, and what was done by or to them. Actions that cannot be undone sit together at the end.
const TABS = [
  { id: "overview", icon: UserRound, label: () => t("نمای کلی") },
  { id: "usage", icon: Gauge, label: () => t("مصرف و سقف‌ها") },
  { id: "access", icon: SlidersHorizontal, label: () => t("دسترسی") },
  { id: "activity", icon: History, label: () => t("فعالیت") },
];

/** A row of a settings list: what it is, a line about it, and its control. */
function Row({ icon: Icon, title, note, control, tone = "" }) {
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-3">
      {Icon ? <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted ${tone || "text-muted-foreground"}`}><Icon className="size-4" /></span> : null}
      <div className="min-w-0 flex-1">
        <p className={`text-sm ${tone && tone.includes("bad") ? "text-bad" : ""}`}>{title}</p>
        {note ? <p className="text-xs leading-5 text-muted-foreground">{note}</p> : null}
      </div>
      {control}
    </div>
  );
}
const quiet = "press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-sm hover:bg-muted disabled:opacity-50";
const danger = "press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-bad/30 px-3.5 text-sm text-bad hover:bg-bad/10 disabled:opacity-50";

export function MemberSheet({ user, usage, people, canOwn, allRepos, allEngines, actions, onClose, onChanged, onRemoved }) {
  const [tab, setTab] = useState("overview");
  const [busy, setBusy] = useState(false);
  const call = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const patch = (body, quietly = false) => call(async () => {
    const res = await api(`/api/users/${user.id}`, { method: "PATCH", body });
    onChanged(res.user);
    if (!quietly) toast.success(t("ذخیره شد"));
  });
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <Dialog.Content
          dir={isRtl ? "rtl" : "ltr"}
          aria-describedby={undefined}
          className="g-team-sheet fixed inset-x-0 bottom-0 top-[5dvh] z-50 flex flex-col overflow-hidden rounded-t-3xl border bg-background shadow-2xl outline-none sm:inset-y-0 sm:end-0 sm:start-auto sm:top-0 sm:w-[34rem] sm:max-w-full sm:rounded-none sm:border-y-0 sm:border-e-0"
        >
          <header className="shrink-0 border-b bg-card px-5 pt-5">
            <div className="flex items-start gap-3.5">
              <Avatar name={user.displayName} size="size-14" text="text-lg" dim={!user.enabled} live={usage?.active > 0} />
              <div className="min-w-0 flex-1 pt-1">
                <div className="flex min-w-0 items-center gap-2">
                  <Dialog.Title className="truncate text-lg font-semibold" dir="auto">{user.displayName}</Dialog.Title>
                  <RoleChip role={user.role} />
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  <bdi dir="ltr">@{user.username}</bdi>
                  {" · "}
                  {!user.enabled ? t("غیرفعال") : user.invitePending ? t("دعوت هنوز پذیرفته نشده") : user.lastLoginAt ? <>{t("آخرین ورود")} <Ago at={user.lastLoginAt} /></> : t("هنوز وارد نشده")}
                </p>
              </div>
              <Dialog.Close className="press -me-2 -mt-1 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
            </div>
            <LineTabs label={user.displayName} tabs={TABS} value={tab} onChange={setTab} className="-mx-2 mt-4 border-b-0 px-2" />
          </header>
          <div key={tab} className="g-page-in min-h-0 flex-1 overflow-y-auto px-5 py-5 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
            {tab === "overview" ? (
              <Overview user={user} usage={usage} people={people} canOwn={canOwn} busy={busy} call={call} patch={patch} actions={actions} onRemoved={onRemoved} />
            ) : tab === "usage" ? (
              <UsageTab user={user} usage={usage} busy={busy} patch={patch} />
            ) : tab === "access" ? (
              <AccessTab user={user} allRepos={allRepos} allEngines={allEngines} busy={busy} patch={patch} />
            ) : (
              <AuditLog personId={user.id} />
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Overview({ user, usage, people, canOwn, busy, call, patch, actions, onRemoved }) {
  const initial = { displayName: user.displayName, assistantName: user.assistant?.custom ? user.assistant.name : "", assistantLatin: user.assistant?.custom ? user.assistant.latin : "" };
  const [profile, setProfile] = useState(initial);
  const [moveTo, setMoveTo] = useState("");
  useEffect(() => setProfile(initial), [user.displayName, user.assistant?.name, user.assistant?.latin]); // eslint-disable-line react-hooks/exhaustive-deps
  const twoStep = user.security?.twoStep || user.security?.passkeys;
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
  const facts = [
    [t("آخرین ورود"), user.lastLoginAt ? <Ago at={user.lastLoginAt} /> : "—"],
    [t("گفتگوها"), num(user.chatCount || 0)],
    [t("۷ روز"), usage ? <bdi>{compact(usage.week.tokens)}</bdi> : "—"],
  ];
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-3 gap-2">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-2xl border bg-card px-3 py-3">
            <dt className="truncate text-[11px] text-muted-foreground">{k}</dt>
            <dd className="mt-0.5 truncate text-sm font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>

      <Field label={t("مشخصات")}>
        <div className="space-y-3 rounded-2xl border bg-card p-4">
          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">{t("نام نمایشی")}</span>
            <input value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} maxLength={60} dir="auto" className={fieldClass} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">{t("نام دستیارش")}</span>
              <input value={profile.assistantName} onChange={(e) => setProfile({ ...profile, assistantName: e.target.value })} maxLength={32} dir="auto" placeholder={user.assistant?.custom ? "" : user.assistant?.name} className={fieldClass} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">{t("نام لاتین دستیار")}</span>
              <input value={profile.assistantLatin} onChange={(e) => setProfile({ ...profile, assistantLatin: e.target.value })} maxLength={40} dir="ltr" placeholder="Latin" className={fieldClass} />
            </label>
          </div>
          <SaveBar dirty={!sameJson(profile, initial) && Boolean(profile.displayName.trim())} busy={busy} onReset={() => setProfile(initial)} onSave={() => patch({ displayName: profile.displayName.trim(), assistantName: profile.assistantName.trim(), assistantLatin: profile.assistantLatin.trim() })} />
        </div>
      </Field>

      <Field label={t("نقش")}>
        <RolePicker value={user.role} onChange={(role) => role !== user.role && patch({ role })} canOwn={canOwn} disabled={busy} compact />
      </Field>

      <Field label={t("ورود")}>
        <div className="divide-y rounded-2xl border bg-card">
          <Row icon={UserRound} title={t("می‌تواند وارد شود")} note={user.enabled ? t("فعال است؛ خاموش کنید تا دسترسی‌اش قطع شود.") : t("غیرفعال است و نمی‌تواند وارد شود.")} control={<Switch checked={Boolean(user.enabled)} disabled={busy} onCheckedChange={(v) => actions.setEnabled(user, v)} label={t("فعال‌بودن کاربر")} />} />
          <Row icon={Link2} title={t("لینک دعوت")} note={user.invitePending ? t("هنوز پذیرفته نشده · تا {when} معتبر", { when: shortWhen(user.invitePending) }) : t("یک لینک تازه می‌سازد؛ لینک قبلی دیگر کار نمی‌کند.")} control={<button type="button" disabled={busy} onClick={() => actions.reinvite(user)} className={quiet}>{t("لینک تازه")}</button>} />
          <Row icon={KeyRound} title={t("توکن ورود")} note={t("توکن تازه؛ توکن قبلی و نشست‌هایش از کار می‌افتند.")} control={<button type="button" disabled={busy} onClick={() => actions.resetToken(user)} className={quiet}>{t("ریست")}</button>} />
          <Row icon={ShieldCheck} tone={twoStep ? "text-ok" : ""} title={t("ورود دومرحله‌ای")} note={twoStep ? (user.security.twoStep ? t("روشن است") : t("با پس‌کی")) : user.security?.setupRequired ? t("باید دومرحله‌ای را راه بیندازد") : t("خاموش")} />
        </div>
      </Field>

      <Field label={t("کارهای برگشت‌ناپذیر")}>
        <div className="divide-y rounded-2xl border border-bad/25 bg-card">
          <Row icon={LogOut} title={t("خروج از همهٔ دستگاه‌ها")} note={t("نشست‌های فعلی‌اش بسته می‌شود؛ با توکنش دوباره وارد می‌شود.")} control={<button type="button" disabled={busy} onClick={() => actions.signOut(user)} className={quiet}>{t("خروج")}</button>} />
          {twoStep ? <Row icon={ShieldOff} title={t("ریست ورود دومرحله‌ای (گوشی گم‌شده)")} note={t("کد، کدهای بازیابی و پس‌کی‌هایش پاک می‌شود.")} control={<button type="button" disabled={busy} onClick={() => actions.resetTwoStep(user)} className={danger}>{t("ریست")}</button>} /> : null}
          <div className="space-y-3 px-4 py-3">
            <div className="flex items-start gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><ArrowLeftRight className="size-4" /></span>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t("انتقال گفتگوها")}</p>
                <p className="text-xs leading-5 text-muted-foreground">{t("همهٔ گفتگوهایش به فهرست کس دیگری می‌رود؛ پیش از حذف هم به کار می‌آید.")}</p>
              </div>
            </div>
            <div className="flex gap-2 ps-11">
              <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label={t("گفتگوهایش به")} className={`${fieldClass} min-w-0 flex-1`}>
                <option value="">{t("گفتگوهایش را به کسی ندهید")}</option>
                {targets.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
              </select>
              <button type="button" disabled={busy || !moveTo} onClick={moveAll} className={quiet}>{t("انتقال")}</button>
            </div>
          </div>
          <Row icon={Trash2} tone="bg-bad/10 text-bad" title={t("حذف کاربر")} note={t("دسترسی‌اش فوراً قطع می‌شود؛ این کار برنمی‌گردد.")} control={<button type="button" disabled={busy} onClick={remove} className="press inline-flex h-10 shrink-0 items-center rounded-xl bg-bad px-3.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">{t("حذف")}</button>} />
        </div>
      </Field>
    </div>
  );
}

function UsageTab({ user, usage, busy, patch }) {
  const base = pickPolicy(user.policy);
  const [caps, setCaps] = useState(base);
  useEffect(() => setCaps(pickPolicy(user.policy)), [user.policy]);
  const lifted = user.policy?.liftedUntil && Date.parse(user.policy.liftedUntil) > Date.now();
  const top = Math.max(1, ...(usage?.topModels || []).map((m) => m.tokens));
  const capKeys = (p) => ({ dailyTokens: p.dailyTokens, weeklyTokens: p.weeklyTokens, maxConcurrent: p.maxConcurrent });
  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-2xl border bg-card p-4">
        {usage ? (
          <>
            <UsageBar size="lg" used={usage.day.tokens} cap={user.policy?.dailyTokens} label={t("۲۴ ساعت گذشته")} />
            <UsageBar size="lg" used={usage.week.tokens} cap={user.policy?.weeklyTokens} label={t("۷ روز گذشته")} />
            <p className="text-xs text-muted-foreground">
              {t("{runs} اجرا در ۷ روز · {month} توکن در ۳۰ روز", { runs: num(usage.week.runs), month: compact(usage.month.tokens) })}
              {usage.lastRunAt ? <> · {t("آخرین کار")} <Ago at={usage.lastRunAt} /></> : null}
            </p>
            <WindowShares windows={usage.windows} />
          </>
        ) : <p className="text-sm text-muted-foreground">{t("هنوز کاری نکرده")}</p>}
      </div>

      {usage?.topModels?.length ? (
        <Field label={t("مدل‌های پرمصرف در ۳۰ روز")}>
          <ul className="space-y-2.5 rounded-2xl border bg-card p-4">
            {usage.topModels.map((m) => (
              <li key={`${m.provider}:${m.model}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
                <span className="truncate font-mono text-xs" dir="ltr" style={{ textAlign: isRtl ? "right" : "left" }}>{m.model || "auto"}</span>
                <span className="text-xs tabular-nums text-muted-foreground"><bdi>{compact(m.tokens)}</bdi></span>
                <span className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-foreground/35" style={{ width: `${Math.round((m.tokens / top) * 100)}%` }} /></span>
              </li>
            ))}
          </ul>
        </Field>
      ) : null}

      <div className="flex items-center gap-3 rounded-2xl border bg-card px-4 py-3">
        <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${lifted ? "bg-warn/15 text-warn" : "bg-muted text-muted-foreground"}`}><Unlock className="size-4" /></span>
        <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{lifted ? t("سقف‌ها تا {when} برداشته شده‌اند.", { when: shortWhen(user.policy.liftedUntil) }) : t("به سقف رسید؟ برای امروز برشان دارید.")}</p>
        <button type="button" disabled={busy} onClick={() => patch({ policy: { liftedUntil: lifted ? null : new Date(Date.now() + 24 * 3600_000).toISOString() } })} className={quiet}>
          {lifted ? t("برگرداندن سقف‌ها") : t("برداشتن سقف تا ۲۴ ساعت")}
        </button>
      </div>

      <Field label={t("سقف‌ها")}>
        <div className="rounded-2xl border bg-card p-4">
          <CapFields value={caps} onChange={setCaps} />
          <SaveBar dirty={!sameJson(capKeys(caps), capKeys(base))} busy={busy} onReset={() => setCaps(base)} onSave={() => patch({ policy: capKeys(caps) })} />
        </div>
      </Field>
    </div>
  );
}

function AccessTab({ user, allRepos, allEngines, busy, patch }) {
  const pick = (u) => ({ policy: (({ sectionsOff, toolsOff, maxEffort }) => ({ sectionsOff, toolsOff, maxEffort }))(pickPolicy(u.policy)), repos: u.repos || [], allowedEngines: u.allowedEngines || [] });
  const base = pick(user);
  const [draft, setDraft] = useState(base);
  useEffect(() => setDraft(pick(user)), [user]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-6">
      <PolicyFields parts={["access"]} value={draft.policy} onChange={(policy) => setDraft({ ...draft, policy })} />
      <Field label={t("موتورهایی که می‌تواند استفاده کند")}><EngineSelect all={allEngines} value={draft.allowedEngines} onChange={(allowedEngines) => setDraft({ ...draft, allowedEngines })} /></Field>
      <Field label={t("ریپوهایی که در آن‌ها کار می‌کند")}><RepoSelect all={allRepos} value={draft.repos} onChange={(repos) => setDraft({ ...draft, repos })} /></Field>
      <div className="sticky bottom-0 z-10 -mx-5 -mb-6 border-t bg-background px-5 pb-4">
        <SaveBar dirty={!sameJson(draft, base)} busy={busy} onReset={() => setDraft(base)} onSave={() => patch(draft)} />
      </div>
    </div>
  );
}
