import { useCallback, useEffect, useState } from "react";
import { Switch as UiSwitch } from "./Switch.jsx";
import { Bot, Check, Copy, Cpu, FolderGit2, KeyRound, Link2, Loader2, LogOut, Pencil, Plus, ShieldAlert, ShieldCheck, ShieldOff, SlidersHorizontal, UserRound, X } from "lucide-react";
import { api } from "../api.js";
import { exactTime } from "../elapsed.js";
import { num, t } from "../i18n.js";
import { toast } from "sonner";
import { askConfirm } from "../dialog.jsx";
import { copyText } from "../copy.js";
import { ROLE_LABEL, RoleChip, UsageBar, UserDrawer } from "./TeamAdmin.jsx";

function CopyTokenBanner({ entry, onClose }) {
  const [copied, setCopied] = useState(false);
  const text = entry?.url || entry?.token;
  if (!text) return null;
  // Said only when it really copied (plain HTTP has no clipboard API: copyText falls back).
  const copy = async () => {
    if (!(await copyText(text))) return toast.error(t("کپی نشد؛ متن را دستی انتخاب کنید."));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="rounded-2xl border border-primary/40 bg-primary/8 p-4 shadow-sm">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {entry.url ? t("لینک دعوت برای {name}", { name: entry.displayName }) : t("توکن ورود برای {name}", { name: entry.displayName })}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {entry.url ? t("این لینک را برای همکار بفرستید؛ یک بار کار می‌کند و تا {when} معتبر است. با آن وارد می‌شود و توکن شخصی‌اش را می‌گیرد.", { when: exactTime(entry.expiresAt) }) : t("این توکن فقط همین یک بار نشان داده می‌شود؛ آن را به همکار بدهید تا وارد شود.")}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label={t("بستن")} className="press rounded-lg p-1 text-muted-foreground hover:bg-muted">
          <X className="size-4" />
        </button>
      </div>
      <div className="flex items-center gap-2 rounded-xl border bg-background px-3 py-2">
        <code className="min-w-0 flex-1 select-all truncate font-mono text-xs" dir="ltr">{text}</code>
        <button type="button" onClick={copy} className="press inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? t("کپی شد") : t("کپی")}
        </button>
      </div>
    </div>
  );
}

// The repos of this install a member may work in (centralized mode): one toggle chip per repo.
function RepoSelect({ all, value, onChange }) {
  if (!all) return <div className="h-8 animate-pulse rounded-xl bg-muted/60" />;
  if (!all.length) return <p className="text-xs text-muted-foreground">{t("هنوز ریپویی روی این نصب نیست.")}</p>;
  const toggle = (repo) => onChange(value.includes(repo) ? value.filter((r) => r !== repo) : [...value, repo]);
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((repo) => {
        const on = value.includes(repo);
        return (
          <button key={repo} type="button" onClick={() => toggle(repo)} aria-pressed={on} className={`press inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"}`} dir="ltr">
            {on ? <Check className="size-3" /> : <FolderGit2 className="size-3" />}
            {repo}
          </button>
        );
      })}
    </div>
  );
}

// The engines a member may run on: one toggle chip per engine account; none chosen = every engine.
function EngineSelect({ all, value, onChange }) {
  if (!all) return <div className="h-8 animate-pulse rounded-xl bg-muted/60" />;
  if (!all.length) return <p className="text-xs text-muted-foreground">{t("هنوز موتوری وصل نیست.")}</p>;
  const toggle = (id) => onChange(value.includes(id) ? value.filter((e) => e !== id) : [...value, id]);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1.5">
        {all.map((engine) => {
          const on = value.includes(engine.id);
          return (
            <button key={engine.id} type="button" onClick={() => toggle(engine.id)} aria-pressed={on} className={`press inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${on ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted"}`}>
              {on ? <Check className="size-3" /> : <Cpu className="size-3" />}
              <span dir="auto">{engine.label || engine.id}</span>
            </button>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground">{value.length ? t("فقط روی این موتورها کار می‌کند؛ جابه‌جایی خودکار هم از این فهرست بیرون نمی‌رود.") : t("هیچ‌کدام انتخاب نشده: همهٔ موتورهای نصب.")}</p>
    </div>
  );
}

const inputClass = "w-full rounded-xl border bg-background px-3 py-2 text-sm outline-none focus:border-primary";

export function UsersSection() {
  const [users, setUsers] = useState(null);
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [creating, setCreating] = useState(false);
  const [freshToken, setFreshToken] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");
  const [editAssistant, setEditAssistant] = useState("");
  const [editLatin, setEditLatin] = useState("");
  const [editRepos, setEditRepos] = useState([]);
  const [assistantName, setAssistantName] = useState("");
  const [assistantLatin, setAssistantLatin] = useState("");
  const [repos, setRepos] = useState([]);
  const [allRepos, setAllRepos] = useState(null);
  const [allEngines, setAllEngines] = useState(null);
  const [engines, setEngines] = useState([]);
  const [editEngines, setEditEngines] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [role, setRole] = useState("member");
  const [you, setYou] = useState(null); // "owner" or "admin": an admin manages members and viewers only
  const [usage, setUsage] = useState({});
  const [people, setPeople] = useState([]);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(() => {
    api("/api/team/usage").then((d) => setUsage(Object.fromEntries((d.people || []).filter((p) => p.id).map((p) => [p.id, p]))), () => {});
    api("/api/team/people").then((d) => setPeople(d.people || []), () => {});
    api("/api/users")
      .then((d) => {
        setUsers(d.users || []);
        setYou(d.you || "owner");
      })
      .catch((e) => {
        toast.error(e.message);
        setUsers([]);
      });
  }, []);

  useEffect(() => {
    load();
    api("/api/providers").then((d) => setAllEngines((d.providers || []).map((p) => ({ id: p.id, label: p.label }))), () => setAllEngines([]));
    api("/api/repos").then((d) => setAllRepos((d.repos || []).map((r) => (typeof r === "string" ? r : r?.name)).filter(Boolean)), () => setAllRepos([]));
  }, [load]);

  const create = async (event) => {
    event.preventDefault();
    const name = displayName.trim();
    if (!name || creating) return;
    setCreating(true);
    try {
      const body = { displayName: name, repos, allowedEngines: engines, role };
      if (username.trim()) body.username = username.trim();
      if (assistantName.trim()) body.assistantName = assistantName.trim();
      if (assistantLatin.trim()) body.assistantLatin = assistantLatin.trim();
      const res = await api("/api/users", { method: "POST", body });
      setUsers((prev) => [...(prev || []), res.user]);
      setDisplayName("");
      setUsername("");
      setAssistantName("");
      setAssistantLatin("");
      setRepos([]);
      setEngines([]);
      setRole("member");
      setFreshToken({ displayName: res.user.displayName, ...res.invite });
      toast.success(t("کاربر ساخته شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setCreating(false);
    }
  };

  const toggleEnabled = async (user, enabled) => {
    setBusyId(user.id);
    try {
      const res = await api(`/api/users/${user.id}`, { method: "PATCH", body: { enabled } });
      setUsers((prev) => (prev || []).map((u) => (u.id === user.id ? res.user : u)));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = (user) => {
    setEditingId(user.id);
    setEditName(user.displayName);
    setEditAssistant(user.assistant?.custom ? user.assistant.name : "");
    setEditLatin(user.assistant?.custom ? user.assistant.latin : "");
    setEditRepos(user.repos || []);
    setEditEngines(user.allowedEngines || []);
  };

  const saveName = async (user) => {
    const next = editName.trim();
    if (!next) return;
    setBusyId(user.id);
    try {
      const body = { displayName: next, assistantName: editAssistant.trim(), assistantLatin: editLatin.trim(), repos: editRepos, allowedEngines: editEngines };
      const res = await api(`/api/users/${user.id}`, { method: "PATCH", body });
      setUsers((prev) => (prev || []).map((u) => (u.id === user.id ? res.user : u)));
      setEditingId(null);
      toast.success(t("ذخیره شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const resetToken = async (user) => {
    if (!(await askConfirm(t("برای «{name}» توکن تازه ساخته شود؟ توکن قبلی و نشست‌هایش از کار می‌افتند.", { name: user.displayName })))) return;
    setBusyId(user.id);
    try {
      const res = await api(`/api/users/${user.id}/reset-token`, { method: "POST" });
      setFreshToken({ displayName: user.displayName, token: res.token });
      toast.success(t("توکن تازه ساخته شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  // Every device of this member signed out (their sessions only).
  const signOut = async (user) => {
    if (!(await askConfirm(t("«{name}» از همهٔ دستگاه‌هایش خارج شود؟", { name: user.displayName })))) return;
    setBusyId(user.id);
    try {
      await api(`/api/users/${user.id}/sign-out`, { method: "POST" });
      toast.success(t("از همهٔ دستگاه‌ها خارج شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  // A lost phone: their code, recovery codes and passkeys go; the next sign-in sets it up again.
  const resetTwoStep = async (user) => {
    if (!(await askConfirm(t("ورود دومرحله‌ای و پس‌کی‌های «{name}» پاک شود؟ از همهٔ دستگاه‌ها خارج می‌شود و بار بعد دوباره راه‌اندازی می‌کند.", { name: user.displayName }), { danger: true, yes: t("ریست") }))) return;
    setBusyId(user.id);
    try {
      await api(`/api/users/${user.id}/2fa/reset`, { method: "POST" });
      load();
      toast.success(t("ورود دومرحله‌ای ریست شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  // A fresh single-use invite link (the older one stops working).
  const reinvite = async (user) => {
    setBusyId(user.id);
    try {
      const res = await api(`/api/users/${user.id}/invite`, { method: "POST" });
      setFreshToken({ displayName: user.displayName, ...res.invite });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };
  const owner = you === "owner";
  const manageable = (u) => owner || u.role !== "admin";
  const open = (users || []).find((u) => u.id === openId) || null;

  return (
    <div className="space-y-6">
      <CopyTokenBanner entry={freshToken} onClose={() => setFreshToken(null)} />
      {open ? (
        <UserDrawer
          user={open}
          usage={usage[open.id]}
          people={people}
          canOwn={owner}
          onClose={() => setOpenId(null)}
          onChanged={(next) => setUsers((prev) => (prev || []).map((x) => (x.id === next.id ? next : x)))}
          onRemoved={(id) => {
            setOpenId(null);
            setUsers((prev) => (prev || []).filter((x) => x.id !== id));
          }}
        />
      ) : null}

      <section>
        <h3 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{t("افزودن کاربر")}</h3>
        <form onSubmit={create} className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t("نام نمایشی")}</label>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={60}
                dir="auto"
                placeholder={t("مثلاً علی رضایی")}
                className="w-full rounded-xl border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t("نام کاربری (اختیاری)")}</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                maxLength={32}
                dir="ltr"
                placeholder="ali"
                className="w-full rounded-xl border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary"
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t("نام دستیارش (اختیاری)")}</label>
              <input value={assistantName} onChange={(e) => setAssistantName(e.target.value)} maxLength={32} dir="auto" placeholder={t("مثلاً نیلو")} className={inputClass} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">{t("نام لاتین دستیار (اختیاری)")}</label>
              <input value={assistantLatin} onChange={(e) => setAssistantLatin(e.target.value)} maxLength={40} dir="ltr" placeholder="Nilo" className={`${inputClass} font-mono`} />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="new-user-role">{t("نقش")}</label>
            <select id="new-user-role" value={role} onChange={(e) => setRole(e.target.value)} className={inputClass}>
              {["member", "viewer", ...(owner ? ["admin"] : [])].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]()}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t("ریپوهایی که در آن‌ها کار می‌کند")}</label>
            <RepoSelect all={allRepos} value={repos} onChange={setRepos} />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t("موتورهایی که می‌تواند استفاده کند")}</label>
            <EngineSelect all={allEngines} value={engines} onChange={setEngines} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {t("هر کاربر دستیار، یادداشت‌ها، جاب‌ها و گفتگوهای خودش را دارد، فقط در ریپوهای انتخاب‌شده کار می‌کند و از موتورهای مشترک استفاده می‌کند. بعد از ساخت، یک لینک دعوت یک‌بارمصرف می‌گیرید که برایش بفرستید.")}
            </p>
            <button
              type="submit"
              disabled={!displayName.trim() || creating}
              className="press inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm disabled:opacity-50"
            >
              {creating ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {t("ساخت کاربر")}
            </button>
          </div>
        </form>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between px-1">
          <h3 className="text-xs font-medium text-muted-foreground">{t("فهرست کاربران")}</h3>
          {users ? <span className="text-xs tabular-nums text-muted-foreground">{num(users.length)}</span> : null}
        </div>
        {!users ? (
          <div className="space-y-2 rounded-2xl border bg-card p-4 shadow-sm">
            <div className="h-12 animate-pulse rounded-xl bg-muted/60" />
            <div className="h-12 animate-pulse rounded-xl bg-muted/60" />
          </div>
        ) : !users.length ? (
          <div className="rounded-2xl border bg-card p-6 text-center text-sm text-muted-foreground shadow-sm">
            {t("هنوز کاربری اضافه نشده است.")}
          </div>
        ) : (
          <div className="divide-y overflow-hidden rounded-2xl border bg-card shadow-sm">
            {users.map((u) => {
              const busy = busyId === u.id;
              const editing = editingId === u.id;
              return (
                <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className={`flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl ${u.enabled ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground"}`}>
                      {u.assistant?.logo ? <img src={u.assistant.logo} alt="" className="size-full object-cover" /> : <UserRound className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      {editing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            saveName(u);
                          }}
                          className="space-y-2"
                        >
                          <input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={60} dir="auto" autoFocus aria-label={t("نام نمایشی")} className={inputClass} />
                          <div className="grid gap-2 sm:grid-cols-2">
                            <input value={editAssistant} onChange={(e) => setEditAssistant(e.target.value)} maxLength={32} dir="auto" placeholder={u.assistant?.custom ? t("نام دستیارش") : u.assistant?.name} aria-label={t("نام دستیارش")} className={inputClass} />
                            <input value={editLatin} onChange={(e) => setEditLatin(e.target.value)} maxLength={40} dir="ltr" placeholder="Latin" aria-label={t("نام لاتین دستیار")} className={`${inputClass} font-mono`} />
                          </div>
                          <RepoSelect all={allRepos} value={editRepos} onChange={setEditRepos} />
                          <EngineSelect all={allEngines} value={editEngines} onChange={setEditEngines} />
                          <div className="flex gap-1.5">
                            <button type="submit" disabled={busy || !editName.trim()} className="press rounded-lg bg-primary px-2.5 py-1 text-xs text-primary-foreground">
                              {t("ذخیره")}
                            </button>
                            <button type="button" onClick={() => setEditingId(null)} className="press rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
                              {t("انصراف")}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium">{u.displayName}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground" dir="ltr">@{u.username}</code>
                          <RoleChip role={u.role} />
                          {u.invitePending ? <span className="rounded-full bg-warn/12 px-2 py-0.5 text-[11px] text-warn">{t("دعوت هنوز پذیرفته نشده")}</span> : null}
                          {!u.enabled ? (
                            <span className="rounded-full bg-bad/12 px-2 py-0.5 text-[11px] text-bad">{t("غیرفعال")}</span>
                          ) : null}
                          {u.security ? (
                            u.security.twoStep || u.security.passkeys ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-ok/12 px-2 py-0.5 text-[11px] text-ok"><ShieldCheck className="size-3" />{u.security.twoStep ? t("دومرحله‌ای") : t("پس‌کی")}</span>
                            ) : u.security.setupRequired ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-warn/12 px-2 py-0.5 text-[11px] text-warn"><ShieldAlert className="size-3" />{t("باید دومرحله‌ای را راه بیندازد")}</span>
                            ) : null
                          ) : null}
                        </div>
                      )}
                      {!editing && u.assistant?.name ? (
                        <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                          <Bot className="size-3.5" /> <span dir="auto">{u.assistant.name}</span>
                          {" · "}
                          {(u.repos || []).length ? t("{count} ریپو", { count: num(u.repos.length) }) : t("بدون ریپو")}
                          {" · "}
                          {(u.allowedEngines || []).length ? t("{count} موتور", { count: num(u.allowedEngines.length) }) : t("همهٔ موتورها")}
                        </p>
                      ) : null}
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t("{count} گفتگو", { count: num(u.chatCount || 0) })}
                        {" · "}
                        {u.lastLoginAt ? t("آخرین ورود: {when}", { when: exactTime(u.lastLoginAt) }) : t("هنوز وارد نشده")}
                        {usage[u.id]?.lastRunAt ? ` · ${t("آخرین کار: {when}", { when: exactTime(usage[u.id].lastRunAt) })}` : ""}
                      </p>
                      {!editing && usage[u.id] ? (
                        <div className="mt-1.5 grid max-w-sm grid-cols-2 gap-3">
                          <UsageBar used={usage[u.id].day.tokens} cap={u.policy?.dailyTokens} label={t("۲۴ ساعت")} />
                          <UsageBar used={usage[u.id].week.tokens} cap={u.policy?.weeklyTokens} label={t("۷ روز")} />
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {manageable(u) ? <div className="flex shrink-0 items-center gap-1.5">
                    <UiSwitch
                      checked={Boolean(u.enabled)}
                      disabled={busy}
                      onCheckedChange={(v) => toggleEnabled(u, v)}
                      label={t("فعال‌بودن کاربر")}
                      size="md"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => startEdit(u)}
                      title={t("ویرایش کاربر و دستیارش")}
                      aria-label={t("ویرایش کاربر و دستیارش")}
                      className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <Pencil className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => resetToken(u)}
                      title={t("ریست توکن")}
                      aria-label={t("ریست توکن")}
                      className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <KeyRound className="size-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => reinvite(u)}
                      title={t("لینک دعوت تازه")}
                      aria-label={t("لینک دعوت تازه")}
                      className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <Link2 className="size-4" />
                    </button>
                    {manageable(u) ? <button
                      type="button"
                      disabled={busy}
                      onClick={() => signOut(u)}
                      title={t("خروج از همهٔ دستگاه‌ها")}
                      aria-label={t("خروج از همهٔ دستگاه‌ها")}
                      className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <LogOut className="size-4" />
                    </button> : null}
                    {manageable(u) && (u.security?.twoStep || u.security?.passkeys) ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => resetTwoStep(u)}
                        title={t("ریست ورود دومرحله‌ای (گوشی گم‌شده)")}
                        aria-label={t("ریست ورود دومرحله‌ای (گوشی گم‌شده)")}
                        className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        <ShieldOff className="size-4" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setOpenId(u.id)}
                      title={t("دسترسی، سقف‌ها و حذف")}
                      aria-label={t("دسترسی، سقف‌ها و حذف")}
                      className="press rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <SlidersHorizontal className="size-4" />
                    </button>
                  </div> : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
