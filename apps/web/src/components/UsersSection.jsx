import { useCallback, useEffect, useMemo, useState } from "react";
import { Dialog, DropdownMenu } from "radix-ui";
import { Ban, Check, ChevronDown, Copy, Cpu, FolderGit2, KeyRound, Link2, Loader2, LogOut, MoreHorizontal, Power, Search, ShieldAlert, ShieldCheck, ShieldOff, UserPlus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { askConfirm } from "../dialog.jsx";
import { copyText } from "../copy.js";
import { isRtl, num, t } from "../i18n.js";
import { Ago, Avatar, Empty, ROLE_LABEL, ROLE_NOTE, RoleChip, RowsSkeleton, UsageBar, compact, fieldClass, shortWhen } from "./TeamAdmin.jsx";
import { MemberSheet } from "./MemberSheet.jsx";

// «تیم → افراد»: everyone on this install as one list (search, filter by role), «دعوت» as the one
// primary action, a row's quick actions behind «⋯», and the rest in the member's sheet (MemberSheet.jsx).

/** A dialog that is a centred card on a computer and a bottom sheet on a phone. */
export function Modal({ open, onClose, title, description, children, wide = false }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          dir={isRtl ? "rtl" : "ltr"}
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={(e) => {
            const first = e.currentTarget.querySelector("[data-autofocus]");
            if (first) {
              e.preventDefault();
              first.focus();
            }
          }}
          className={`g-team-modal fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col rounded-t-3xl border bg-card shadow-2xl outline-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl ${wide ? "sm:max-w-xl" : "sm:max-w-md"}`}
        >
          <header className="flex items-start gap-3 px-5 pb-2 pt-5">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-1 text-xs leading-5 text-muted-foreground">{description}</Dialog.Description> : null}
            </div>
            <Dialog.Close className="press -me-2 -mt-1 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(env(safe-area-inset-bottom),1.25rem)] pt-2">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A link or token to hand over once, with copy. */
export function SecretBox({ text }) {
  const [copied, setCopied] = useState(false);
  // Said only when it really copied (plain HTTP has no clipboard API: copyText falls back).
  const copy = async () => {
    if (!(await copyText(text))) return toast.error(t("کپی نشد؛ متن را دستی انتخاب کنید."));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="flex items-center gap-2 rounded-xl border bg-muted/40 p-1.5 ps-3">
      <code className="min-w-0 flex-1 select-all truncate font-mono text-xs" dir="ltr">{text}</code>
      <button type="button" onClick={copy} data-autofocus className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground">
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        {copied ? t("کپی شد") : t("کپی")}
      </button>
    </div>
  );
}

/** After an invite or a token reset: what to send, once. */
function LinkDialog({ entry, onClose, onAnother }) {
  const text = entry?.url || entry?.token;
  return (
    <Modal
      open={Boolean(text)}
      onClose={onClose}
      title={entry?.url ? t("لینک دعوت برای {name}", { name: entry?.displayName }) : t("توکن ورود برای {name}", { name: entry?.displayName })}
      description={entry?.url ? t("این لینک را برای همکار بفرستید؛ یک بار کار می‌کند و تا {when} معتبر است. با آن وارد می‌شود و توکن شخصی‌اش را می‌گیرد.", { when: shortWhen(entry?.expiresAt) }) : t("این توکن فقط همین یک بار نشان داده می‌شود؛ آن را به همکار بدهید تا وارد شود.")}
    >
      {text ? <SecretBox text={text} /> : null}
      <div className="mt-5 flex justify-end gap-2">
        {onAnother && entry?.url ? <button type="button" onClick={onAnother} className="press h-10 rounded-xl px-3.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">{t("دعوت نفر بعدی")}</button> : null}
        <button type="button" onClick={onClose} className="press h-10 rounded-xl border px-4 text-sm font-medium hover:bg-muted">{t("انجام شد")}</button>
      </div>
    </Modal>
  );
}

// The repos of this install a member may work in (centralized mode): one toggle chip per repo.
export function RepoSelect({ all, value, onChange }) {
  if (!all) return <div className="h-9 animate-pulse rounded-xl bg-muted/60" />;
  if (!all.length) return <p className="text-xs text-muted-foreground">{t("هنوز ریپویی روی این نصب نیست.")}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((repo) => {
        const on = value.includes(repo);
        return (
          <button key={repo} type="button" onClick={() => onChange(on ? value.filter((r) => r !== repo) : [...value, repo])} aria-pressed={on} className={`press inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 font-mono text-xs ${on ? "border-primary/50 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted"}`} dir="ltr">
            {on ? <Check className="size-3.5 text-primary" /> : <FolderGit2 className="size-3.5" />}
            {repo}
          </button>
        );
      })}
    </div>
  );
}

// The engines a member may run on: one toggle chip per engine account; none chosen = every engine.
export function EngineSelect({ all, value, onChange }) {
  if (!all) return <div className="h-9 animate-pulse rounded-xl bg-muted/60" />;
  if (!all.length) return <p className="text-xs text-muted-foreground">{t("هنوز موتوری وصل نیست.")}</p>;
  const every = !value.length; // nothing picked = every engine of the install, so none looks switched off
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => onChange([])} aria-pressed={every} className={`press inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs ${every ? "border-primary/50 bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted"}`}>
          {every ? <Check className="size-3.5 text-primary" /> : null}
          {t("همهٔ موتورها")}
        </button>
        {all.map((engine) => {
          const on = value.includes(engine.id);
          return (
            <button key={engine.id} type="button" onClick={() => onChange(on ? value.filter((e) => e !== engine.id) : [...value, engine.id])} aria-pressed={on} className={`press inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs ${on ? "border-primary/50 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted"}`}>
              {on ? <Check className="size-3.5 text-primary" /> : <Cpu className="size-3.5" />}
              <span dir="auto">{engine.label || engine.id}</span>
            </button>
          );
        })}
      </div>
      <p className="text-[11px] leading-5 text-muted-foreground">{value.length ? t("فقط روی این موتورها کار می‌کند؛ جابه‌جایی خودکار هم از این فهرست بیرون نمی‌رود.") : t("هیچ‌کدام انتخاب نشده: همهٔ موتورهای نصب.")}</p>
    </div>
  );
}

/** Role as three cards, each saying what it may do; `compact`: a segmented choice and the chosen one's note. */
export function RolePicker({ value, onChange, canOwn, disabled = false, name = "role", compact = false }) {
  const roles = ["member", "viewer", ...(canOwn ? ["admin"] : [])];
  if (compact) {
    return (
      <div>
        <div role="radiogroup" aria-label={t("نقش")} className="grid rounded-xl border bg-muted/40 p-1" style={{ gridTemplateColumns: `repeat(${roles.length}, minmax(0, 1fr))` }}>
          {roles.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={value === r} disabled={disabled} onClick={() => onChange(r)} className={`press h-9 rounded-lg text-sm transition-colors disabled:opacity-60 ${value === r ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:text-foreground"}`}>
              {ROLE_LABEL[r]()}
            </button>
          ))}
        </div>
        {ROLE_NOTE[value] ? <p className="mt-2 text-xs leading-5 text-muted-foreground">{ROLE_NOTE[value]()}</p> : null}
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label={t("نقش")} className="grid gap-2">
      {roles.map((r) => {
        const on = value === r;
        return (
          <label key={r} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${on ? "border-primary/60 bg-primary/5" : "hover:bg-muted/50"} ${disabled ? "pointer-events-none opacity-60" : ""}`}>
            <input type="radio" name={name} value={r} checked={on} onChange={() => onChange(r)} className="peer sr-only" />
            <span aria-hidden className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40 ${on ? "border-primary" : "border-muted-foreground/40"}`}>{on ? <span className="size-2 rounded-full bg-primary" /> : null}</span>
            <span className="min-w-0">
              <span className="block text-sm font-medium">{ROLE_LABEL[r]()}</span>
              <span className="block text-xs leading-5 text-muted-foreground">{ROLE_NOTE[r]()}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function InviteDialog({ open, onClose, canOwn, allRepos, allEngines, onCreated }) {
  const blank = { displayName: "", username: "", role: "member", assistantName: "", assistantLatin: "", repos: [], engines: [] };
  const [f, setF] = useState(blank);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (event) => {
    event.preventDefault();
    const name = f.displayName.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      const body = { displayName: name, repos: f.repos, allowedEngines: f.engines, role: f.role };
      if (f.username.trim()) body.username = f.username.trim();
      if (f.assistantName.trim()) body.assistantName = f.assistantName.trim();
      if (f.assistantLatin.trim()) body.assistantLatin = f.assistantLatin.trim();
      const res = await api("/api/users", { method: "POST", body });
      onCreated(res.user, { displayName: res.user.displayName, ...res.invite });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} wide title={t("دعوت هم‌تیمی")} description={t("هر نفر دستیار، یادداشت‌ها، جاب‌ها و گفتگوهای خودش را دارد و از موتورهای مشترک استفاده می‌کند. بعد از ساخت، یک لینک دعوت یک‌بارمصرف می‌گیرید.")}>
      <form onSubmit={submit} className="space-y-5">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("نام نمایشی")}</span>
          <input value={f.displayName} onChange={set("displayName")} maxLength={60} dir="auto" data-autofocus placeholder={t("مثلاً علی رضایی")} className={fieldClass} />
        </label>
        <div>
          <span className="mb-2 block text-xs font-medium text-muted-foreground">{t("نقش")}</span>
          <RolePicker value={f.role} onChange={(role) => setF({ ...f, role })} canOwn={canOwn} name="invite-role" />
        </div>
        <div className="rounded-xl border">
          <button type="button" onClick={() => setMore(!more)} aria-expanded={more} className="press flex min-h-11 w-full items-center gap-2 px-3 text-sm">
            <span className="flex-1 text-start">{t("گزینه‌های بیشتر")}</span>
            <span className="text-xs text-muted-foreground">{t("نام کاربری، دستیار، ریپو و موتور")}</span>
            <ChevronDown className={`size-4 text-muted-foreground transition-transform motion-reduce:transition-none ${more ? "rotate-180" : ""}`} />
          </button>
          {more ? (
            <div className="space-y-4 border-t p-3">
              <label className="block">
                <span className="mb-1 block text-xs text-muted-foreground">{t("نام کاربری (اختیاری)")}</span>
                <input value={f.username} onChange={set("username")} maxLength={32} dir="ltr" placeholder="ali" className={`${fieldClass} font-mono`} />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs text-muted-foreground">{t("نام دستیارش (اختیاری)")}</span>
                  <input value={f.assistantName} onChange={set("assistantName")} maxLength={32} dir="auto" placeholder={t("مثلاً نیلو")} className={fieldClass} />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-muted-foreground">{t("نام لاتین دستیار (اختیاری)")}</span>
                  <input value={f.assistantLatin} onChange={set("assistantLatin")} maxLength={40} dir="ltr" placeholder="Nilo" className={fieldClass} />
                </label>
              </div>
              <div>
                <span className="mb-1.5 block text-xs text-muted-foreground">{t("ریپوهایی که در آن‌ها کار می‌کند")}</span>
                <RepoSelect all={allRepos} value={f.repos} onChange={(repos) => setF({ ...f, repos })} />
              </div>
              <div>
                <span className="mb-1.5 block text-xs text-muted-foreground">{t("موتورهایی که می‌تواند استفاده کند")}</span>
                <EngineSelect all={allEngines} value={f.engines} onChange={(engines) => setF({ ...f, engines })} />
              </div>
            </div>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="press h-11 rounded-xl px-4 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">{t("انصراف")}</button>
          <button type="submit" disabled={!f.displayName.trim() || busy} className="press inline-flex h-11 items-center gap-1.5 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground shadow-sm disabled:opacity-45">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />}
            {t("ساخت لینک دعوت")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const itemClass = "flex min-h-10 w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-start text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-50";
/** «⋯» on a row: the quick actions; the sheet has them all. */
function RowMenu({ user, actions }) {
  const twoStep = user.security?.twoStep || user.security?.passkeys;
  return (
    <DropdownMenu.Root dir={isRtl ? "rtl" : "ltr"}>
      <DropdownMenu.Trigger asChild>
        <button type="button" onClick={(e) => e.stopPropagation()} aria-label={t("کارهای {name}", { name: user.displayName })} className="press flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground">
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={10} onClick={(e) => e.stopPropagation()} className="g-menu pop z-50 w-60 overflow-hidden rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl">
          <DropdownMenu.Item onSelect={() => actions.reinvite(user)} className={itemClass}><Link2 className="size-4 text-muted-foreground" />{t("لینک دعوت تازه")}</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => actions.resetToken(user)} className={itemClass}><KeyRound className="size-4 text-muted-foreground" />{t("ریست توکن")}</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => actions.signOut(user)} className={itemClass}><LogOut className="size-4 text-muted-foreground" />{t("خروج از همهٔ دستگاه‌ها")}</DropdownMenu.Item>
          {twoStep ? <DropdownMenu.Item onSelect={() => actions.resetTwoStep(user)} className={itemClass}><ShieldOff className="size-4 text-muted-foreground" />{t("ریست ورود دومرحله‌ای (گوشی گم‌شده)")}</DropdownMenu.Item> : null}
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item onSelect={() => actions.setEnabled(user, !user.enabled)} className={`${itemClass} ${user.enabled ? "text-bad" : ""}`}>
            {user.enabled ? <Ban className="size-4" /> : <Power className="size-4 text-muted-foreground" />}
            {user.enabled ? t("غیرفعال کردن", { ctx: "action" }) : t("فعال کردن", { ctx: "action" })}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** The second line of a row: who, and where they stand. */
function StatusLine({ user }) {
  if (!user.enabled) return <span className="inline-flex items-center gap-1 text-muted-foreground"><Ban className="size-3" />{t("غیرفعال")}</span>;
  if (user.invitePending) return <span className="inline-flex items-center gap-1 text-warn"><span className="size-1.5 rounded-full bg-warn" />{t("دعوت هنوز پذیرفته نشده")}</span>;
  if (!user.lastLoginAt) return <span className="text-muted-foreground">{t("هنوز وارد نشده")}</span>;
  return <span className="text-muted-foreground">{t("آخرین ورود")} <Ago at={user.lastLoginAt} /></span>;
}

function MemberRow({ user, usage, manageable, onOpen, actions }) {
  const secure = user.security?.twoStep || user.security?.passkeys;
  const Row = manageable ? "button" : "div";
  return (
    <li className="group relative flex items-center gap-1 pe-2 transition-colors hover:bg-muted/40">
      <Row {...(manageable ? { type: "button", onClick: onOpen } : { title: t("فقط مالک نصب مدیرها را تغییر می‌دهد") })} className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-3 ps-4 text-start outline-none focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50">
        <Avatar name={user.displayName} dim={!user.enabled} live={usage?.active > 0} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium" dir="auto">{user.displayName}</span>
            <RoleChip role={user.role} />
            {secure ? <ShieldCheck className="size-3.5 shrink-0 text-ok" aria-label={t("دومرحله‌ای")} /> : user.security?.setupRequired ? <ShieldAlert className="size-3.5 shrink-0 text-warn" aria-label={t("باید دومرحله‌ای را راه بیندازد")} /> : null}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-xs">
            <bdi dir="ltr" className="text-muted-foreground">@{user.username}</bdi>
            <span className="text-muted-foreground/50">·</span>
            <StatusLine user={user} />
          </span>
        </span>
        <span className="hidden w-36 shrink-0 sm:block">
          {usage ? <UsageBar used={usage.week.tokens} cap={user.policy?.weeklyTokens} label={t("۷ روز")} /> : null}
        </span>
      </Row>
      {manageable ? <RowMenu user={user} actions={actions} /> : <span className="size-10 shrink-0" />}
    </li>
  );
}

const FILTERS = [
  { id: "all", label: () => t("همه"), test: () => true },
  { id: "admin", label: () => t("مدیرها"), test: (u) => u.role === "admin" },
  { id: "member", label: () => t("عضوها"), test: (u) => u.role === "member" },
  { id: "viewer", label: () => t("بیننده‌ها"), test: (u) => u.role === "viewer" },
  { id: "pending", label: () => t("دعوت باز"), test: (u) => u.enabled && Boolean(u.invitePending) },
  { id: "disabled", label: () => t("غیرفعال"), test: (u) => !u.enabled },
];
const fold = (s) => String(s || "").toLowerCase();

export function UsersSection() {
  const [users, setUsers] = useState(null);
  const [you, setYou] = useState(null); // "owner" or "admin": an admin manages members and viewers only
  const [usage, setUsage] = useState({});
  const [owner, setOwner] = useState(null);
  const [people, setPeople] = useState([]);
  const [allRepos, setAllRepos] = useState(null);
  const [allEngines, setAllEngines] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");

  const load = useCallback(() => {
    api("/api/team/usage").then((d) => {
      setUsage(Object.fromEntries((d.people || []).filter((p) => p.id).map((p) => [p.id, p])));
      setOwner((d.people || []).find((p) => !p.id) || null);
    }, () => {});
    api("/api/team/people").then((d) => setPeople(d.people || []), () => {});
    api("/api/users").then((d) => {
      setUsers(d.users || []);
      setYou(d.you || "owner");
    }, (e) => {
      toast.error(e.message);
      setUsers([]);
    });
  }, []);
  useEffect(() => {
    load();
    api("/api/providers").then((d) => setAllEngines((d.providers || []).map((p) => ({ id: p.id, label: p.label }))), () => setAllEngines([]));
    api("/api/repos").then((d) => setAllRepos((d.repos || []).map((r) => (typeof r === "string" ? r : r?.name)).filter(Boolean)), () => setAllRepos([]));
  }, [load]);

  const replace = (next) => setUsers((prev) => (prev || []).map((u) => (u.id === next.id ? next : u)));
  // Every action asks first where it cannot be undone, then says what happened.
  const run = async (fn) => {
    try {
      await fn();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const actions = {
    reinvite: (user) => run(async () => {
      const res = await api(`/api/users/${user.id}/invite`, { method: "POST" });
      setLink({ displayName: user.displayName, ...res.invite });
      load();
    }),
    resetToken: (user) => run(async () => {
      if (!(await askConfirm(t("برای «{name}» توکن تازه ساخته شود؟ توکن قبلی و نشست‌هایش از کار می‌افتند.", { name: user.displayName })))) return;
      const res = await api(`/api/users/${user.id}/reset-token`, { method: "POST" });
      setLink({ displayName: user.displayName, token: res.token });
      toast.success(t("توکن تازه ساخته شد"));
    }),
    signOut: (user) => run(async () => {
      if (!(await askConfirm(t("«{name}» از همهٔ دستگاه‌هایش خارج شود؟", { name: user.displayName })))) return;
      await api(`/api/users/${user.id}/sign-out`, { method: "POST" });
      toast.success(t("از همهٔ دستگاه‌ها خارج شد"));
    }),
    // A lost phone: their code, recovery codes and passkeys go; the next sign-in sets it up again.
    resetTwoStep: (user) => run(async () => {
      if (!(await askConfirm(t("ورود دومرحله‌ای و پس‌کی‌های «{name}» پاک شود؟ از همهٔ دستگاه‌ها خارج می‌شود و بار بعد دوباره راه‌اندازی می‌کند.", { name: user.displayName }), { danger: true, yes: t("ریست") }))) return;
      await api(`/api/users/${user.id}/2fa/reset`, { method: "POST" });
      load();
      toast.success(t("ورود دومرحله‌ای ریست شد"));
    }),
    setEnabled: (user, enabled) => run(async () => {
      if (!enabled && !(await askConfirm(t("«{name}» غیرفعال شود؟ تا وقتی دوباره فعالش کنید نمی‌تواند وارد شود.", { name: user.displayName }), { danger: true, yes: t("غیرفعال کردن", { ctx: "action" }) }))) return;
      replace((await api(`/api/users/${user.id}`, { method: "PATCH", body: { enabled } })).user);
    }),
  };

  const isOwner = you === "owner";
  const manageable = (u) => isOwner || u.role !== "admin";
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, (users || []).filter(f.test).length])), [users]);
  const shown = useMemo(() => {
    const q = fold(query.trim());
    const test = FILTERS.find((f) => f.id === filter)?.test || (() => true);
    return (users || []).filter((u) => test(u) && (!q || fold(u.displayName).includes(q) || fold(u.username).includes(q)));
  }, [users, query, filter]);
  const open = (users || []).find((u) => u.id === openId) || null;
  const inviteButton = (
    <button type="button" onClick={() => setInviting(true)} className="press inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm">
      <UserPlus className="size-4" />
      {t("دعوت")}
    </button>
  );

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("جستجوی نام یا نام کاربری")} aria-label={t("جستجوی نام یا نام کاربری")} className={`${fieldClass} ps-9`} />
        </label>
        {inviteButton}
      </div>
      {users?.length ? (
        <div role="radiogroup" aria-label={t("فیلتر نقش")} className="g-team-scroll scrollbar-none -mx-1 flex gap-1.5 overflow-x-auto px-1">
          {FILTERS.filter((f) => f.id === "all" || counts[f.id] > 0).map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} onClick={() => setFilter(f.id)} className={`press inline-flex h-8 sm:h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${filter === f.id ? "border-primary/50 bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}>
              {f.label()}
              <span className="tabular-nums text-muted-foreground">{num(counts[f.id] + (f.id === "all" && owner ? 1 : 0))}</span>
            </button>
          ))}
        </div>
      ) : null}

      <section className="g-group overflow-hidden rounded-2xl border bg-card">
        {!users ? (
          <RowsSkeleton rows={5} />
        ) : !users.length ? (
          <Empty icon={Users} title={t("هنوز کسی را دعوت نکرده‌اید")} text={t("هم‌تیمی‌ها با یک لینک یک‌بارمصرف وارد می‌شوند و هر کدام دستیار و گفتگوهای خودشان را دارند.")} action={inviteButton} />
        ) : (
          <ul className="divide-y">
            {owner && filter === "all" && !query.trim() ? (
              <li className="flex items-center gap-1 pe-2">
                <div className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-3 ps-4">
                  <Avatar name={t("مالک نصب")} live={owner.active > 0} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5"><span className="truncate text-sm font-medium">{t("مالک نصب")}</span><RoleChip role="owner" /></span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">{t("همه‌چیز این نصب، از جمله سکرت‌ها")}</span>
                  </span>
                  <span className="hidden w-36 shrink-0 sm:block"><UsageBar used={owner.week.tokens} label={t("۷ روز")} /></span>
                </div>
                <span className="size-10 shrink-0" />
              </li>
            ) : null}
            {shown.map((u) => <MemberRow key={u.id} user={u} usage={usage[u.id]} manageable={manageable(u)} onOpen={() => setOpenId(u.id)} actions={actions} />)}
            {!shown.length ? <li><Empty icon={Search} title={t("کسی با این مشخصات پیدا نشد")} action={<button type="button" onClick={() => { setQuery(""); setFilter("all"); }} className="press h-10 rounded-xl border px-4 text-sm hover:bg-muted">{t("پاک کردن فیلترها")}</button>} /></li> : null}
          </ul>
        )}
      </section>
      {users?.length ? <p className="px-1 text-xs text-muted-foreground">{t("{count} نفر · {tokens} توکن در ۷ روز", { count: num(users.length + (owner ? 1 : 0)), tokens: compact(Object.values(usage).reduce((s, p) => s + p.week.tokens, 0) + (owner?.week.tokens || 0)) })}</p> : null}

      {inviting ? <InviteDialog
        open
        onClose={() => setInviting(false)}
        canOwn={isOwner}
        allRepos={allRepos}
        allEngines={allEngines}
        onCreated={(user, entry) => {
          setUsers((prev) => [...(prev || []), user]);
          setInviting(false);
          setLink(entry);
          toast.success(t("کاربر ساخته شد"));
          load();
        }}
      /> : null}
      <LinkDialog entry={link} onClose={() => setLink(null)} onAnother={() => { setLink(null); setInviting(true); }} />
      {open ? (
        <MemberSheet
          user={open}
          usage={usage[open.id]}
          people={people}
          canOwn={isOwner}
          allRepos={allRepos}
          allEngines={allEngines}
          actions={actions}
          onClose={() => setOpenId(null)}
          onChanged={replace}
          onRemoved={(id) => {
            setOpenId(null);
            setUsers((prev) => (prev || []).filter((x) => x.id !== id));
          }}
        />
      ) : null}
    </div>
  );
}
