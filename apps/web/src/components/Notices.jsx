// The one notice system (notices.js): a store fed once for the whole page by the endpoints that already
// existed, the bell in the sidebar that lists every notice, and the one line the home page shows.
// Nothing else in the app draws a banner of its own.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Popover } from "radix-ui";
import { Bell, Download, Link2Off, Loader2, Megaphone, Plug, Server, ShieldCheck, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { api, refreshPolled } from "../api.js";
import { isMember } from "../auth-me.js";
import { enablePush, pushSupportIssue } from "../push.js";
import { CPU_SUSTAIN } from "../host-health.js";
import { TWO_STEP_EVENT, buildNotices, closeEntry, transientChanges, visibleNotices } from "../notices.js";
import { uiFlag, useFlag } from "../ui-prefs.js";
import { isRtl, num, t } from "../i18n.js";

// --- The store: one fetch per source for the whole page, whoever draws it. ---
const state = { s: {}, dismissed: null, cpuStreak: 0, view: null };
const listeners = new Set();
let started = false;
const changed = () => {
  state.view = null;
  for (const fn of listeners) fn();
};
const put = (key, value) => {
  state.s = { ...state.s, [key]: value };
  changed();
};
const get = (key, path) => api(path).then((v) => put(key, v), () => {});

function every60() {
  if (typeof document !== "undefined" && document.hidden) return;
  refreshPolled("/api/setup").then((v) => put("setup", v), () => {});
  if (isMember()) return;
  get("engines", "/api/engines/alerts");
  api("/api/announcement").then((d) => put("announcement", d?.announcement || null), () => {});
  api("/api/integrations").then((d) => put("integrations", d?.integrations || []), () => {});
  api("/api/host").then((host) => {
    // A short CPU spike is not worth a line: only CPU_SUSTAIN readings in a row at 90٪ or more.
    state.cpuStreak = Number(host?.cpu?.percent) >= 90 ? state.cpuStreak + 1 : 0;
    put("host", host);
  }, () => {});
}
function everyTen() {
  if (isMember() || (typeof document !== "undefined" && document.hidden)) return;
  get("update", "/api/update");
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  api("/api/notices").then((d) => {
    state.dismissed = d?.dismissed || {};
    changed();
  }, () => {
    state.dismissed = {};
    changed();
  });
  every60();
  everyTen();
  setInterval(every60, 60_000);
  setInterval(everyTen, 10 * 60_000);
  document.addEventListener("visibilitychange", () => !document.hidden && every60());
  if (!isMember()) api("/api/settings/nudge").then((d) => put("nudge", d?.nudge || null), () => {});
  // No sign-in on this install (AUTH=off) answers 404: nothing to offer.
  api("/api/auth/2fa").then((v) => put("twoStep", v), () => {});
  window.addEventListener(TWO_STEP_EVENT, (e) => put("twoStep", e.detail || null));
  // Push: only where it can work, this device is not subscribed and the browser did not refuse.
  if (!pushSupportIssue() && window.Notification.permission !== "denied") {
    navigator.serviceWorker.ready
      .then((r) => r.pushManager.getSubscription())
      .then((sub) => put("push", !sub), () => {});
  }
}

function view() {
  if (state.view) return state.view;
  const all = buildNotices({ ...state.s, member: isMember(), cpuStreak: state.cpuStreak >= CPU_SUSTAIN ? state.cpuStreak : 0, update: uiFlag("updateTopButton") || uiFlag("updateInSettings") ? null : state.s.update });
  state.view = { ready: state.dismissed !== null, all, list: state.dismissed ? visibleNotices(all, state.dismissed) : all.filter((n) => n.severity === "blocking") };
  return state.view;
}

function subscribe(fn) {
  start();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function store(id, entry) {
  state.dismissed = { ...state.dismissed };
  if (entry.forget) delete state.dismissed[id];
  else state.dismissed[id] = entry;
  changed();
  return api("/api/notices", { method: "PUT", body: { id, ...entry } }).catch(() => {});
}

/** ✕: closed for this version (a transient one: while its condition lasts). */
export function closeNotice(n) {
  if (n.tipRule) api("/api/settings/nudge/close", { method: "POST", body: { rule: n.tipRule, outcome: "later" } }).catch(() => {});
  return store(n.id, closeEntry(n));
}
/** «بعداً»: put off for the notice's own time. */
export const laterNotice = (n) => store(n.id, { until: Date.now() + n.later });

export function useNotices() {
  const v = useSyncExternalStore(subscribe, view, view);
  // «خبر نسخهٔ تازه کجا بیاید» changed: the update notice joins or leaves the list.
  const top = useFlag("updateTopButton");
  const inSettings = useFlag("updateInSettings");
  useEffect(() => {
    if (state.view) changed();
  }, [top, inSettings]);
  // A transient notice closed earlier and now over is forgotten, so its next occurrence shows.
  useEffect(() => {
    const sources = state.s;
    if (!v.ready || isMember() || !("engines" in sources && "host" in sources && "integrations" in sources)) return;
    for (const change of transientChanges(v.all, state.dismissed)) store(change.id, change);
  }, [v]);
  return v;
}

// --- Drawing. ---
const ICONS = { engine: Plug, host: Server, link: Link2Off, megaphone: Megaphone, update: Download, tip: Sparkles, shield: ShieldCheck, bell: Bell };
// Trouble is tinted (red / orange); news stays neutral, so a limit never looks like a tip.
const TONE = { danger: "bg-bad/10 text-bad", warn: "bg-warn/12 text-warn", info: "bg-muted text-muted-foreground" };
const toneOf = (n) => (n.severity === "info" ? TONE.info : TONE[n.tone] || TONE.warn);

function NoticeAction({ n, onDone }) {
  const [busy, setBusy] = useState(false);
  const cls = "g-notice-act press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-3 text-xs font-medium hover:bg-muted pointer-coarse:h-10";
  if (!n.action) return null;
  if (n.action.href) return <a href={n.action.href} onClick={onDone} className={cls}>{n.action.label}</a>;
  const run = async () => {
    if (n.action.run !== "push") return;
    setBusy(true);
    try {
      if ((await enablePush({ api })) === "granted") {
        toast.success(t("اعلان‌ها روشن شد"));
        put("push", false);
      } else {
        toast.error(t("اجازهٔ اعلان داده نشد"));
        closeNotice(n);
      }
    } catch (error) {
      toast.error(error.message || t("روشن کردن اعلان نشد"));
    } finally {
      setBusy(false);
      onDone?.();
    }
  };
  return (
    <button type="button" onClick={run} disabled={busy} className={cls}>
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {n.action.label}
    </button>
  );
}

/** One notice, the same everywhere: icon, title, one line, one action, «بعداً» where it fits, ✕. In the
 *  bell's list the action sits under the text, so a title never gets squeezed. */
export function NoticeRow({ n, inList = false, onDone = null }) {
  const Icon = ICONS[n.icon] || Bell;
  const actions = (
    <>
      <NoticeAction n={n} onDone={onDone} />
      {n.later && n.severity !== "blocking" ? (
        <button type="button" onClick={() => laterNotice(n)} className={`press h-8 shrink-0 items-center rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground ${inList ? "inline-flex" : "hidden sm:inline-flex"}`} title={t("بعداً دوباره یادآوری می‌شود")}>
          {t("بعداً")}
        </button>
      ) : null}
    </>
  );
  return (
    <div className={`g-notice flex gap-3 ${inList ? "items-start px-3 py-3" : "items-center rounded-xl border bg-card px-3 py-2.5 shadow-xs"}`} data-severity={n.severity} dir={isRtl ? "rtl" : "ltr"}>
      <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${toneOf(n)}`} aria-hidden>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-medium ${inList ? "" : "line-clamp-2 sm:truncate"}`} dir="auto">{n.title}</p>
        {n.body ? <p className={`text-xs text-muted-foreground ${inList ? "mt-0.5 line-clamp-2" : "hidden truncate sm:block"}`} dir="auto" title={n.body}>{n.body}</p> : null}
        {inList && (n.action || n.later) ? <div className="mt-2 flex items-center gap-1.5">{actions}</div> : null}
      </div>
      {inList ? null : actions}
      {n.severity === "blocking" ? null : (
        <button type="button" onClick={() => closeNotice(n)} className="press inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-10" aria-label={t("بستن این اعلان")} title={n.transient ? t("تا وقتی همین مشکل هست دوباره نشان داده نمی‌شود") : t("دیگر نشان داده نمی‌شود")}>
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

/**
 * The home page's one line: the most important notice when the page opened. Closing it or «بعداً»
 * leaves the place empty for this visit — the next one waits in the bell, it does not pop up instead.
 */
export function HomeNotice() {
  const { list } = useNotices();
  const [pinned, setPinned] = useState(null);
  const first = list.find((n) => n.severity !== "blocking") || null;
  useEffect(() => {
    if (!pinned && first) setPinned(first.id);
  }, [first, pinned]);
  const n = pinned ? list.find((x) => x.id === pinned) : null;
  return n ? <NoticeRow n={n} /> : null;
}

/** The sidebar's bell: every notice in one list, the count on it, nothing in the list of chats. */
export function NoticeBell({ className = "" }) {
  const { list } = useNotices();
  const [open, setOpen] = useState(false);
  const urgent = list.some((n) => n.severity !== "info");
  const count = list.length;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`g-bell press relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground ${className}`}
          aria-label={count ? t("اعلان‌ها ({n})", { n: num(count) }) : t("اعلان‌ها")}
          title={t("اعلان‌ها")}
        >
          <Bell className="size-4" />
          {count ? (
            <span className={`g-badge absolute -top-1 -end-1 min-w-4 rounded-full px-1 text-center text-[10px] font-medium leading-4 ${urgent ? "bg-warn text-background" : "bg-primary text-primary-foreground"}`} aria-hidden>
              {count > 9 ? "9+" : num(count)}
            </span>
          ) : null}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12} className="g-menu pop z-50 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border bg-card shadow-xl" dir={isRtl ? "rtl" : "ltr"}>
          <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{t("اعلان‌ها")}</p>
          {count ? (
            <div className="scrollbar-thin max-h-[min(70vh,28rem)] divide-y overflow-y-auto">
              {list.map((n) => <NoticeRow key={n.id} n={n} inList onDone={() => setOpen(false)} />)}
            </div>
          ) : (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t("خبر تازه‌ای نیست")}</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
