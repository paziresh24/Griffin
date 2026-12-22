// The one notice system, drawn: the bell in the sidebar that lists every notice and the one line the
// home page shows. The list itself is the server's (notices.mjs): fetched once for the whole page, again
// when /api/stream says it changed (another tab or device closed one, a limit came or went), when
// another tab of this browser changed it (BroadcastChannel, at once) and when the page comes back.
// Nothing else in the app draws a banner of its own; a new release has its own line (UpdateNotice.jsx).
import { useEffect, useState, useSyncExternalStore } from "react";
import { Popover } from "radix-ui";
import { Bell, Link2Off, Loader2, Megaphone, Plug, Server, ShieldCheck, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { enablePush, pushSupportIssue } from "../push.js";
import { LEGACY_ANNOUNCEMENT_KEY, NOTICES_EVENT, TWO_STEP_EVENT, noticeText } from "../notices.js";
import { badgeText, isRtl, num, t } from "../i18n.js";

// --- The store: the server's answer, shared by whoever draws it. ---
let state = { ready: false, list: [], update: null };
const listeners = new Set();
let started = false;
let devicePush = false; // this browser could take push and has none (only the browser knows)
const tab = Math.random().toString(36).slice(2, 10);
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("griffin-notices") : null;

let wake = null;
function apply(d) {
  if (!d || !Array.isArray(d.items)) return;
  state = { ready: true, list: d.items, update: d.update || null };
  for (const fn of listeners) fn();
  carryLegacy(d.items);
  // Something put off («بعداً», the release's two hours) comes back on its own in an open tab, too.
  clearTimeout(wake);
  const next = Math.min(...Object.values(d.dismissed || {}).map((e) => e?.until || Infinity).filter((u) => u > Date.now()));
  if (next < Infinity) wake = setTimeout(load, Math.min(next - Date.now() + 1000, 2 ** 31 - 1));
}

// The old announcement bar's ✕ lived in this browser: said to the server once.
function carryLegacy(items) {
  try {
    const closed = localStorage.getItem(LEGACY_ANNOUNCEMENT_KEY);
    if (!closed) return;
    localStorage.removeItem(LEGACY_ANNOUNCEMENT_KEY);
    const a = items.find((n) => n.id === "announcement" && n.v === closed);
    if (a) closeNotice(a);
  } catch {
    /* private mode: nothing kept here */
  }
}

let soon = null;
function load() {
  clearTimeout(soon);
  soon = setTimeout(() => api(`/api/notices${devicePush ? "?push=1" : ""}`).then(apply, () => {}), 150);
}

function presence() {
  api("/api/notices/presence", { method: "POST", body: { tab, visible: !document.hidden } }).catch(() => {});
}

async function readDevicePush() {
  if (pushSupportIssue() || window.Notification.permission === "denied") return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    return !(await reg.pushManager.getSubscription());
  } catch {
    return false;
  }
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  load();
  readDevicePush().then((v) => {
    devicePush = v;
    if (v) load();
  });
  window.addEventListener(NOTICES_EVENT, load); // /api/stream «notices» (api.js)
  window.addEventListener(TWO_STEP_EVENT, load); // Settings → حساب turned 2FA on or off
  if (channel) channel.onmessage = load;
  window.addEventListener("focus", load);
  document.addEventListener("visibilitychange", () => {
    presence();
    if (!document.hidden) load();
  });
  presence();
  setInterval(() => !document.hidden && presence(), 5 * 60_000);
}

function subscribe(fn) {
  start();
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const view = () => state;

/** Tell the server; this tab shows it at once, the others hear it (here at once, elsewhere by the stream). */
function act(n, how) {
  state = { ...state, list: state.list.filter((x) => x.id !== n.id), update: n.id === "update" ? null : state.update };
  for (const fn of listeners) fn();
  return api(`/api/notices/${encodeURIComponent(n.id)}/${how}`, { method: "POST" })
    .then(apply, () => load())
    .finally(() => channel?.postMessage("changed"));
}

/** ✕: closed for this version (a transient one: while its condition lasts). */
export const closeNotice = (n) => act(n, "dismiss");
/** «بعداً»: put off for the notice's own time. */
export const laterNotice = (n) => act(n, "later");

/** { ready, list, update }: the visible notices, and the release waiting (null: none, or put off). */
export function useNotices() {
  return useSyncExternalStore(subscribe, view, view);
}

// --- Drawing. ---
const ICONS = { engine: Plug, host: Server, link: Link2Off, megaphone: Megaphone, tip: Sparkles, shield: ShieldCheck, bell: Bell };
// Trouble is tinted (red / orange); news stays neutral, so a limit never looks like a tip.
const TONE = { danger: "bg-bad/10 text-bad", warn: "bg-warn/12 text-warn", info: "bg-muted text-muted-foreground" };
const toneOf = (n) => (n.severity === "info" ? TONE.info : TONE[n.tone] || TONE.warn);

function NoticeAction({ n, label, onDone }) {
  const [busy, setBusy] = useState(false);
  const cls = "g-notice-act press inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-3 text-xs font-medium hover:bg-muted pointer-coarse:h-10";
  if (!label || !(n.href || n.run)) return null;
  if (n.href) return <a href={n.href} onClick={onDone} className={cls}>{label}</a>;
  const run = async () => {
    if (n.run !== "push") return;
    setBusy(true);
    try {
      if ((await enablePush({ api })) === "granted") {
        toast.success(t("اعلان‌ها روشن شد"));
        devicePush = false;
        load();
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
      {label}
    </button>
  );
}

/** One notice, the same everywhere: icon, title, one line, one action, «بعداً» where it fits, ✕. In the
 *  bell's list the action sits under the text, so a title never gets squeezed. */
export function NoticeRow({ n, inList = false, onDone = null }) {
  const Icon = ICONS[n.icon] || Bell;
  const words = noticeText(n);
  if (!words) return null;
  const actions = (
    <>
      <NoticeAction n={n} label={words.label} onDone={onDone} />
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
        <p className={`text-sm font-medium ${inList ? "" : "line-clamp-2 sm:truncate"}`} dir="auto">{words.title}</p>
        {words.body ? <p className={`text-xs text-muted-foreground ${inList ? "mt-0.5 line-clamp-2" : "hidden truncate sm:block"}`} dir="auto" title={words.body}>{words.body}</p> : null}
        {inList && ((words.label && (n.href || n.run)) || n.later) ? <div className="mt-2 flex items-center gap-1.5">{actions}</div> : null}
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
              {badgeText(count)}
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
