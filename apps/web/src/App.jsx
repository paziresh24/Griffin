import { useAuthMe } from "./auth-me.js";
import { Suspense, lazy, memo, startTransition, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { Archive, ArrowUpLeft, ChevronDown, ChevronLeft, ChevronRight, Coins, GitCompare, Globe, ListChecks, Loader2, Menu, MessagesSquare, Network, PanelRightOpen, Pencil, Pin, PinOff, RotateCw, Share2, Square, SquareTerminal, Trash2, Wifi, WifiOff, Zap } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Dialog, Popover } from "radix-ui";
import { humanModelName } from "./model-names.js";
import { api, navigate, preloadPolls, usePolling, useBrowserRoute, useChats, usePageRoute, useRoute, useServerLink, useTelegramPerson, useTimelineSource, readSetup } from "./api.js";
import { connectionNotice } from "./timeline-memo.js";
import { lastRun } from "@griffin/timeline";
import { tabTitle } from "./tab-title.js";
import { linkedSection } from "./settings-map.js";
import { todoList } from "./todos.js";
import { BRAND, STORAGE, agentMeta, applyAgentTheme, readSetting, writeSetting } from "./brand.js";
import { textDir } from "./dir.js";
import { ModulePage, SectionOff } from "./components/ModulePage.jsx";
import { pageOff, parseModuleRoute } from "./modules.js";
import { useModuleList } from "./module-hooks.js";
import { peopleRoute } from "./inbox-people.js";
import { GlobalPanel, MotherPanel, TelegramRedirect, WatchPill } from "./components/Telegram.jsx";
import { TelegramChat } from "./components/TelegramChat.jsx";
import { LimitResetButton } from "./components/PlanLimits.jsx";
import { motherName } from "./telegram.js";
import { GriffinRuntime, createdHere, runtimeKey, unwrapResult } from "./runtime.jsx";
import { RouteBoundary } from "./components/RouteBoundary.jsx";
import { useAction } from "./action.js";
import { PageStage } from "./components/MotionPrimitives.jsx";
import { Sidebar } from "./components/Sidebar.jsx";
import { ServerDown } from "./components/ServerDown.jsx";
import { StatusBanner } from "./components/StatusBanner.jsx";
import { useNotices } from "./components/Notices.jsx";
import { PageSkeleton } from "./components/Skeleton.jsx";
import { AgentGlyph, ThemeToggle, familyOf } from "./components/Controls.jsx";
import { modelRunnable } from "./model-runnable.js";
import { ShareButton, SharePanel } from "./components/Share.jsx";
import { SharedBanner } from "./components/TeamShare.jsx";
import { ModuleChatActions } from "./components/ModuleChatActions.jsx";
import { Toaster, toast } from "sonner";
import { FeedbackButton, FeedbackDialogs } from "./components/Feedback.jsx";
import { UsageFoot } from "./components/ComposerStats.jsx";
import { DEFAULT_ENGINE_EVENT } from "./engine-events.js";
import { Thread } from "./components/Thread.jsx";
import { ChatRecord } from "./components/ComposerAssist.jsx";
import { ChatChildrenContext } from "./components/Tool.jsx";
import { useSideChats } from "./components/SideChat.jsx";
import { WorkFloat, WorkPill } from "./components/WorkFloat.jsx";
import { ChatPane, NovaBottomTerminal, PaneButton, PlanPaneView, paneViews, runNow, useChatPane, useChatPlan, useNovaWorkspaceLayout } from "./components/ChatPane.jsx";
import { statusPhrase } from "./chat-pane.js";
import { planLive } from "./chat-pane.js";
// The plan's strip, draft bar, float and phone sheet load with the first chat that has a plan.
const planBit = (name) => lazy(() => import("./components/PlanBits.jsx").then((m) => ({ default: m[name] })));
const PlanDraftBar = planBit("PlanDraftBar");
const PlanFloat = planBit("PlanFloat");
const PlanSheet = planBit("PlanSheet");
const PlanStrip = planBit("PlanStrip");
// The «کجاییم؟» card rides with the tracker's chunk: loaded only when he asks.
const PlanStatusCard = lazy(() => import("./components/PlanTracker.jsx").then((m) => ({ default: m.PlanStatusCard })));
import { useBackClose } from "./lib/back-stack.js";
import { planSummary } from "./chat-pane.js";
import { BrowserPanel, useChatBrowser } from "./components/BrowserPanel.jsx";
import { RepoChips } from "./components/RepoChips.jsx";
import { emptySide, sideQuoteKey, sideReducer } from "./side.js";
import { loadUiPrefs, useFlag, useLook } from "./ui-prefs.js";
import { arriveAt, lookAt, seedSeen, syncSeen } from "./seen.js";
import { SIDEBAR_WIDTH, clampSidebarWidth, isSidebarToggle, loadSidebarHidden, loadSidebarWidth, saveSidebarHidden, saveSidebarWidth } from "./sidebar-width.js";
import { badgeText } from "./chat-tools.js";
import { useSuggestions } from "./components/ChatTools.jsx";
import { newChatContextNote, quoteStore, withQuotes } from "./quotes.js";
import { formatTokens } from "./tokens-format.js";
import { useTouchPrimary } from "./touch.js";
import { startClicks } from "./clicks.js";
import { resumePhone } from "./phone.js";
import { useInbox } from "./inbox.js";
import { UpdateNotice } from "./components/UpdateNotice.jsx";
import { NavRail, SectionsPalette } from "./components/SectionNav.jsx";
import { NovaNewIcon, NovaSidebarIcon } from "./components/NovaIcons.jsx";
import { NovaArchiveIcon, NovaChevronDown, NovaListChecksIcon, NovaPencilIcon, NovaPinIcon, NovaPinOffIcon, NovaShareIcon, NovaTrashIcon } from "./components/NovaIcons.jsx";
import { locale, num, t, isRtl } from "./i18n.js";
import { isHeavyEffort, isHeavyModel } from "./model-policy.js";
import { DialogHost, askConfirm, askPrompt } from "./dialog.jsx";
import { ImageLightboxHost } from "./components/ImageLightbox.jsx";
import { endedRuns, flashDone, playDone } from "./done-sound.js";
import { NovaSheet, useIsMobile } from "./components/NovaSheet.jsx";

// The sidebar draws only when its own props change: the open chat streams its answer from App's
// state, and the whole list (hundreds of chats) used to redraw on every piece of it.
const MemoSidebar = memo(Sidebar);

// Pages away from the chat load when first opened: they were a large part of the 2.9 MB bundle every
// visit downloaded and parsed before the chat could show.
const PAGE_CHUNKS = {
  AgentsPage: () => import("./components/Agents.jsx"),
  JobsPage: () => import("./components/Jobs.jsx"),
  IncidentsPage: () => import("./components/Incidents.jsx"),
  PeersPage: () => import("./components/Peers.jsx"),
  InboxPeoplePage: () => import("./components/InboxPeople.jsx"),
  SettingsPage: () => import("./components/Settings.jsx"),
  WorkbenchPage: () => import("./components/Workbench.jsx"),
};
// Once its chunk is here a page draws straight away: React holds even an instant lazy() behind its
// fallback for ~300 ms, which was the blank moment on every first move to a section.
const fetchedPages = {};
const lazyPage = (name) => {
  const Lazy = lazy(() =>
    PAGE_CHUNKS[name]().then((m) => {
      if (!m || !m[name]) throw new Error(`chunk ${name} unavailable`);
      return { default: m[name] };
    }),
  );
  return function Page(props) {
    const Fetched = fetchedPages[name];
    return Fetched ? <Fetched {...props} /> : <Lazy {...props} />;
  };
};
const AgentsPage = lazyPage("AgentsPage");
const JobsPage = lazyPage("JobsPage");
const IncidentsPage = lazyPage("IncidentsPage");
const PeersPage = lazyPage("PeersPage");
const InboxPeoplePage = lazyPage("InboxPeoplePage");
const SettingsPage = lazyPage("SettingsPage");
const WorkbenchPage = lazyPage("WorkbenchPage");
// A page's chunk is fetched when the pointer or focus reaches a link to it (or a finger touches one):
// fetching every page at idle cost each visit ~600 KB (the settings pages share one chunk) that most
// visits never open. A link reached is opened a few hundred ms later, by when the chunk is usually here.
const PAGE_OF_ROUTE = { agents: "AgentsPage", jobs: "JobsPage", incidents: "IncidentsPage", peers: "PeersPage", inbox: "InboxPeoplePage", settings: "SettingsPage", workbench: "WorkbenchPage" };
function prefetchPages() {
  const onIntent = (event) => {
    const href = event.target?.closest?.('a[href^="#/"]')?.getAttribute("href") || "";
    const name = PAGE_OF_ROUTE[href.slice(2).split(/[/?]/)[0]];
    if (!name || fetchedPages[name]) return;
    PAGE_CHUNKS[name]().then((m) => { if (m?.[name]) fetchedPages[name] = m[name]; }, () => {});
  };
  for (const type of ["pointerover", "focusin", "touchstart"]) document.addEventListener(type, onIntent, { capture: true, passive: true });
}
const SetupPage = lazy(() =>
  import("./components/Setup.jsx").then((m) => ({
    default: (props) => <m.SetupPage key={m.setupFlowFromHash()} flow={m.setupFlowFromHash() || "first"} {...props} />,
  })),
);
function PageLoading() {
  return <PageSkeleton />;
}
const NO_CHILDREN = [];
const SETUP_KNOWN = "griffin.setup-known";

// Connection notice pill: opaque bg-card surface so text behind never bleeds through, + smooth entrance/exit.
function ConnectionNotice({ notice, onRetry, className = "flex", wrap = false, hideTextOnPhone = false }) {
  const [retrying, setRetrying] = useState(false);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const tone =
    notice.tone === "warn"
      ? "border-warn/45 bg-card text-warn shadow-sm"
      : notice.tone === "ok"
        ? "border-ok/45 bg-card text-ok shadow-sm"
        : "border-border bg-card text-muted-foreground shadow-sm";
  const label = notice.tone === "warn" && offline ? t("اینترنت قطع است؛ پیام‌ها محفوظ است") : notice.text;
  const retry = () => {
    setRetrying(true);
    try { onRetry?.(); } finally { setTimeout(() => setRetrying(false), 900); }
  };
  return (
    <span className={`min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${tone} ${className}`} title={label}>
      {notice.tone === "warn" ? <WifiOff className="size-3.5 shrink-0" aria-hidden /> : notice.tone === "ok" ? <Wifi className="size-3.5 shrink-0" aria-hidden /> : null}
      <span className={wrap ? "min-w-0 leading-5" : hideTextOnPhone ? "hidden max-w-44 truncate sm:inline" : "max-w-48 truncate"}>{label}</span>
      {notice.action ? (
        <>
          <button
            type="button"
            onClick={retry}
            title={notice.action}
            aria-label={notice.action}
            className="press inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-muted"
          >
            <RotateCw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => { window.location.hash = "/settings/health"; }}
            title={t("بررسی سلامت و وضعیت سرور")}
            aria-label={t("بررسی سلامت و وضعیت سرور")}
            className="press hidden shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-muted sm:inline-flex"
          >
            {t("سلامت")} <ArrowUpLeft className="size-3" />
          </button>
        </>
      ) : null}
    </span>
  );
}

// Pages without a chat stream (Settings, sections, modules, the new chat page): the page's own link to
// the server, said the same way as in a chat's header, floating at the foot; gone when live again.
function PageConnectionNotice({ show }) {
  const link = useServerLink();
  const notice = show ? connectionNotice(link.state === "restored" ? "restored" : link.state === "reconnecting" ? "reconnecting" : null) : null;
  return (
    <AnimatePresence>
      {notice ? (
        <motion.div
          key="page-link"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ duration: 0.18 }}
          className="pointer-events-none fixed inset-x-0 bottom-[max(env(safe-area-inset-bottom),1rem)] z-40 flex justify-center px-4"
          role="status"
        >
          <ConnectionNotice notice={notice} onRetry={link.retry} className="pointer-events-auto flex bg-card shadow-lg" />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

// Header total token pill: never flashes out on runStatus transitions, works across ALL skins,
// opens a crisp breakdown popover (fresh vs total, per-model humanized names, link to /settings/tokens).
// Only what the server really sends (GET /api/chats/:id): `usage` = input + output per model, `billed` =
// everything billed (cache reads/writes too). The difference is the cache part; nothing is guessed.
function HeaderTokenPill({ usage, billed, showBilled = false }) {
  const fresh = Number(usage?.total || 0);
  const total = Math.max(fresh, Number(billed?.total || 0));
  if (!fresh && !total) return null;
  const display = showBilled ? total : fresh || total;
  const models = ((showBilled ? billed : usage) || usage || billed)?.byModel || [];
  const cacheRead = billed?.total != null ? Math.max(0, total - fresh) : null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-muted/40 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={t("مصرف کل این گفتگو (برای تفکیک کلیک کنید)")}
          aria-label={t("مصرف توکن این گفتگو")}
        >
          <Coins className="size-3.5 shrink-0 opacity-80" aria-hidden />
          <bdi className="ltr font-medium tabular-nums text-foreground/90">{formatTokens(display)}</bdi>
          <span className="hidden text-[11px] sm:inline">{t("توکن")}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} dir={isRtl ? "rtl" : "ltr"} className="pop z-50 w-64 space-y-2.5 rounded-2xl border bg-card p-3 text-xs shadow-xl">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground">{t("مصرف این گفتگو")}</span>
            <bdi className="ltr font-semibold tabular-nums text-primary">{formatTokens(display)}</bdi>
          </div>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-muted/40 p-2 text-[11px]">
            <div>
              <span className="block text-muted-foreground">{t("ورودی و خروجی")}</span>
              <bdi className="ltr font-medium tabular-nums text-foreground">{formatTokens(fresh)}</bdi>
            </div>
            <div>
              <span className="block text-muted-foreground">{t("کش")}</span>
              <bdi className="ltr font-medium tabular-nums text-foreground">{cacheRead == null ? "—" : formatTokens(cacheRead)}</bdi>
            </div>
          </div>
          {models.length ? (
            <ul className="space-y-1 border-t border-border/60 pt-2">
              {models.map((m) => (
                <li key={m.model} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="min-w-0 truncate text-foreground/90" title={m.model} dir="auto">{humanModelName(m.model)}</span>
                  <bdi className="ltr shrink-0 tabular-nums text-muted-foreground">{formatTokens(m.tokens)}</bdi>
                </li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            onClick={() => { window.location.hash = "/settings/tokens"; }}
            className="press flex w-full items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5 text-[11px] font-medium text-primary hover:bg-muted"
          >
            <span>{t("نمودار و گزارش کامل مصرف")}</span>
            <ArrowUpLeft className="size-3.5" />
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default function App() {
  const me = useAuthMe();
  // Any app user (admin, member, viewer): their own chats and pages, never the owner's install.
  const member = Boolean(me?.role);
  const viewer = me?.role === "viewer";
  // A chat moved to or from this person, or shared with them (team.mjs): said once, on load.
  useEffect(() => {
    api("/api/team/notices").then((d) => (d.notices || []).forEach((n) => toast(n.text)), () => {});
  }, []);
  const chatId = useRoute();
  // Clicking an existing chat paints its selected sidebar row and header frame on frame 1 (< 8 ms),
  // then mounts GriffinRuntime + Thread on the next animation frame inside startTransition so heavy
  // markdown/tool trees never freeze the click itself inside onhashchange.
  const [mountedChatId, setMountedChatId] = useState(chatId);
  const switchingChat = Boolean(chatId && mountedChatId !== chatId && !createdHere.has(chatId));
  useEffect(() => {
    if (!switchingChat) {
      if (mountedChatId !== chatId) setMountedChatId(chatId);
      return undefined;
    }
    const raf = requestAnimationFrame(() => {
      startTransition(() => setMountedChatId(chatId));
    });
    return () => cancelAnimationFrame(raf);
  }, [chatId, mountedChatId, switchingChat]);
  const runtimeKeyRef = useRef({ key: chatId || "new", chatId });
  if (!switchingChat && runtimeKeyRef.current.chatId !== chatId) runtimeKeyRef.current = { key: runtimeKey(runtimeKeyRef.current.key, runtimeKeyRef.current.chatId, chatId), chatId };
  const page = usePageRoute();
  const browserRoute = useBrowserRoute();
  // The core sections are modules (modules/<id>): one switched off in this install shows a note, not its page.
  const moduleList = useModuleList();
  const telegramPerson = useTelegramPerson();
  // «نقشهٔ کلیک‌ها» (clicks.js): what is clicked here, counted — never what is written.
  // A phone this tab bridged before (Settings → «گوشی», phone.js) comes back by itself.
  useEffect(() => { resumePhone().catch(() => {}); }, []);
  useEffect(() => { preloadPolls(); prefetchPages(); }, []);
  useEffect(() => startClicks({ section: () => (window.location.hash.startsWith("#/settings") ? linkedSection(window.location.hash) || readSetting("griffin.settings.section", "") : "") }), []);
  const { chats, archived, groups, looseAt, sideChat, privateShare, loading: chatsLoading, failed: chatsFailed, retry: retryChats } = useChats();
  // The stream reaches the runtime through a source, not App's state: see useTimelineSource.
  const { source: timelineSource, connection, earlier, reconnect, loadOlder } = useTimelineSource(chatId);
  const notice = connectionNotice(connection);
  const listed = useMemo(() => [...chats, ...archived].find((c) => c.id === chatId) || null, [chats, archived, chatId]);
  const [fetchedChat, setFetchedChat] = useState(null);
  // What the owner just changed (mode, model, effort…) shows at once: the PATCH answer sits over the
  // record until the next list reload or fetch brings the same values.
  const [changed, setChanged] = useState(null);
  const record = listed || (fetchedChat?.id === chatId ? fetchedChat : null);
  useEffect(() => setChanged(null), [listed, fetchedChat]);
  const chat = record && changed?.id === record.id ? { ...record, ...changed.fields } : record;
  // Token use is only on the chat's own record (GET /api/chats/:id), not on the list: read it when
  // the chat opens and again when a run starts or ends.
  const [chatUsage, setChatUsage] = useState(null);
  const lastUsageChat = useRef(null);
  useEffect(() => {
    if (lastUsageChat.current !== chatId) {
      lastUsageChat.current = chatId;
      setChatUsage(null);
    }
    if (!chatId) return undefined;
    let alive = true;
    api(`/api/chats/${chatId}`)
      .then((data) => alive && setChatUsage(data?.chat ? { usage: data.chat.usage || null, billed: data.chat.usageBilled || null } : null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chatId, chat?.runStatus]);
  // «شمارش کامل در سرصفحهٔ گفتگو»: the header counts everything billed (usageBilled).
  const headerCounts = useFlag("headerCounts");
  const billedHeader = headerCounts;


  useEffect(() => {
    if (!chatId || listed) {
      setFetchedChat(null);
      return undefined;
    }
    let alive = true;
    api(`/api/chats/${chatId}`)
      .then((data) => {
        if (alive && data?.chat) setFetchedChat(data.chat);
      })
      .catch(() => {
        if (alive) setFetchedChat(null);
      });
    return () => {
      alive = false;
    };
    // A chat outside the list (a sub-agent, a thread) is fetched again on every list reload — every
    // run start/finish and «حل شد» — so its state (the error bar, the header's stop) follows its run.
  }, [chatId, listed, listed ? null : chats]);
  // While a chat is the open route and the tab is visible, its content counts as seen (seen.js): a
  // run that finishes in a hidden tab, or after the owner moved on, leaves it unread.
  useEffect(() => {
    if (!chats.length) return;
    // The read state lives on the server (seen.js); only when it cannot be reached does this
    // browser's own baseline stand in.
    const all = [...chats, ...archived];
    syncSeen(all).then((ok) => {
      if (!ok) seedSeen(all);
    });
  }, [chats, archived]);
  const seenTarget = chat?.updatedAt;
  const seenState = useRef({ chat: null, pending: false });
  useEffect(() => {
    // Opening the chat clears a hand-made «خوانده‌نشده» mark; coming back to the tab does not.
    arriveAt(seenState.current, chatId);
    if (!chatId || !seenTarget) return undefined;
    const see = () => lookAt(seenState.current, chatId, seenTarget, document.visibilityState === "visible");
    see();
    document.addEventListener("visibilitychange", see);
    return () => document.removeEventListener("visibilitychange", see);
  }, [chatId, seenTarget]);
  // The look (appearance only): the header's icon buttons and the drawer.
  const nova = useLook() === "nova";
  const SidebarView = MemoSidebar;
  // The owner's look and flags from the server; the first load after the update saves this browser's.
  useEffect(() => {
    loadUiPrefs();
    const onSettingsChanged = (ev) => {
      const kind = ev?.detail?.kind || "all";
      if (kind === "ui" || kind === "settings" || kind === "all") loadUiPrefs();
    };
    window.addEventListener("griffin:settings-changed", onSettingsChanged);
    return () => window.removeEventListener("griffin:settings-changed", onSettingsChanged);
  }, []);
  const openSuggestionCount = useSuggestions().open.length;
  // What waits for the owner (Board.jsx on the home page): counted on the phone's menu button.
  const inbox = useInbox();
  const telegramView = useFlag("telegramChat"); // «تلگرام مثل خود تلگرام»: #/telegram/<person> is the conversation
  // The phone's menu button: what waits for the owner and the bell's notices, the same numbers the drawer shows.
  const menuBadge = openSuggestionCount + inbox.count + useNotices().list.length;


  // A sub-agent's chat is not in the sidebar (its parent shows it above the composer): the parent's
  // row stands for it there.
  const sidebarActive = !listed && chat?.parentChatId ? chat.parentChatId : chatId;
  // The tab a chat belongs to; a sub-agent chat belongs to its parent's tab.
  const activeSource = useMemo(() => {
    if (!chat) return null;
    if (chat.global || chat.mother) return "telegram"; // the desk is an owner chat, but it lives under Telegram
    if (chat.source) return chat.source;
    const parent = chat.parentChatId ? [...chats, ...archived].find((c) => c.id === chat.parentChatId) : null;
    return parent?.source || null;
  }, [chat, chats, archived]);
  const [drawer, setDrawer] = useState(false);
  // The desktop list can be hidden for a wide chat (button or Ctrl/⌘+B); on a phone the
  // same keys open and close the drawer. Only in a chat: the other pages have no header to bring it back.
  const [sidebarHidden, setSidebarHidden] = useState(() => loadSidebarHidden(browserStorage()));
  useEffect(() => saveSidebarHidden(browserStorage(), sidebarHidden), [sidebarHidden]);
  const lastChatRef = useRef(null);
  useEffect(() => {
    if (page !== "settings") lastChatRef.current = chatId || null;
  }, [page, chatId]);
  const closeNovaSettings = useCallback(() => navigate(lastChatRef.current || null), []);
  const listHidden = sidebarHidden && (!page || (nova && page === "settings"));
  useEffect(() => {
    if (page) return undefined;
    const onKey = (event) => {
      if (!isSidebarToggle(event)) return;
      event.preventDefault();
      if (window.matchMedia("(min-width: 768px)").matches) setSidebarHidden((hidden) => !hidden);
      else setDrawer((open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page]);
  // The sidebar's filter for this visit: held here so it outlives the phone drawer (which unmounts)
  // and a visit to Settings; a reload clears it.
  const [sidebarFilter, setSidebarFilter] = useState("all");
  // A Telegram chat's side panel opens as a bottom sheet on a phone.
  const [panelSheet, setPanelSheet] = useState(false);
  useBackClose(drawer, () => setDrawer(false));
  useBackClose(panelSheet, () => setPanelSheet(false));
  useEffect(() => setPanelSheet(false), [chatId]);
  const telegramChat = Boolean(chat?.mother || chat?.global);
  const touch = useTouchPrimary();
  const [error, setError] = useState(null);
  const [theme, setTheme] = useState(() => readSetting(STORAGE.theme, "dark"));
  const [draft, setDraft] = useState(() => ({
    mode: "auto", // «خودکار» by default; plan and «بدون پرسیدن» are a choice for one chat, not kept between chats
    // A remembered stronger model or higher effort is not carried into a new chat: it is chosen and confirmed each time.
    model: isHeavyModel(readSetting(STORAGE.model, "")) ? "" : readSetting(STORAGE.model, ""),
    effort: isHeavyEffort(readSetting(STORAGE.effort, "")) ? "" : readSetting(STORAGE.effort, ""),
    agent: readSetting(STORAGE.agent, "griffin"),
    repo: null, // null = the server's default repo; "" = none
    groupId: "", // the owner's group a chat from a group's «+» goes into; that one new chat only
  }));

  // A new chat never opens pinned on a model no account can serve right now: the remembered pick is dropped
  // from the draft (not from storage — it comes back once an account serves it again, on the next load).
  const engineAccounts = usePolling(!chatId && draft.model ? "/api/providers" : null, 60_000)?.providers;
  useEffect(() => {
    if (chat || !draft.model) return;
    if (!modelRunnable(draft.model, engineAccounts, familyOf)) setDraft((d) => (d.model === draft.model ? { ...d, model: "" } : d));
  }, [draft.model, engineAccounts, Boolean(chat)]);

  // «پیش‌فرض کن» on an engine: new chats stop carrying the model last picked here (Providers.jsx).
  useEffect(() => {
    const onDefault = () => {
      writeSetting(STORAGE.model, "");
      setDraft((d) => ({ ...d, model: "" }));
    };
    window.addEventListener(DEFAULT_ENGINE_EVENT, onDefault);
    return () => window.removeEventListener(DEFAULT_ENGINE_EVENT, onDefault);
  }, []);

  // First run (no engine key, wizard never finished): open the setup wizard once. Until this browser
  // knows the answer the page waits, so a first visit does not draw the chat and then jump to the wizard.
  const [setupKnown, setSetupKnown] = useState(() => member || readSetting(SETUP_KNOWN, "") === "1");
  useEffect(() => {
    if (member) { setSetupKnown(true); return; }
    readSetup()
      .then((r) => {
        if (!r.done && r.needsEngine && !window.location.hash.startsWith("#/setup")) window.location.hash = "/setup/first";
        else writeSetting(SETUP_KNOWN, "1");
      })
      .catch(() => {})
      .finally(() => setSetupKnown(true));
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    writeSetting(STORAGE.theme, theme);
  }, [theme]);

  // One object while nothing in it changes: the runtime's context (runtime.jsx runtimeChat) and the
  // composer depend on it, and a fresh one each render redrew them on every streamed piece.
  const hasChat = Boolean(chat);
  const settings = useMemo(
    () =>
      hasChat
        ? {
            mode: chat.mode,
            // A chat with no pinned model runs on its agent's default: never show the browser's last pick (draft.model) for it.
            model: chat.model || "",
            effort: chat.effort || "",
            agent: chat.agent || draft.agent || "griffin",
            repo: chat.repo || "",
          }
        : { ...draft, groupId: groups.some((g) => g.id === draft.groupId) ? draft.groupId : "" },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasChat, chat?.mode, chat?.model, chat?.effort, chat?.agent, chat?.repo, draft, groups],
  );
  useEffect(() => {
    applyAgentTheme(settings.agent);
  }, [settings.agent]);

  // Composer model follows the active agent profile when chat has no override.
  useEffect(() => {
    let alive = true;
    api(`/api/agents/${settings.agent}`)
      .then((body) => {
        if (!alive || !body?.agent) return;
        const model = body.agent.model || "";
        if (!chat) {
          setDraft((d) => (d.model === model ? d : { ...d, model }));
          writeSetting(STORAGE.model, model);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [settings.agent, chat]);

  const running = chats.some((c) => c.runStatus === "running");
  // «نوا»: a chime when a chat's run ends (done-sound.js; flag «doneSound»).
  const doneSound = useFlag("doneSound");
  const runSeen = useRef(new Map());
  useEffect(() => {
    const ended = endedRuns(runSeen.current, chats);
    if (nova && doneSound && ended.length) playDone(ended.some((e) => e.status === "finished"));
    if (nova && ended.length) flashDone(ended.map((e) => e.id));
  }, [chats, nova, doneSound]);
  // The tab names the open chat or page (and settings section), brand last (tab-title.js).
  const [settingsSection, setSettingsSection] = useState("");
  const chatTitle = chat ? chat.title || "" : null; // null: the chat's record has not loaded yet
  useEffect(() => {
    document.title = tabTitle({ page, section: page === "settings" ? settingsSection : "", chatId, chat: chatTitle == null ? null : { title: chatTitle }, running, needs: inbox.count });
  }, [page, settingsSection, chatId, chatTitle, running, inbox.count]);
  // The login form replaces the app on a 401: the tab must not keep the last chat's name.
  useEffect(() => () => {
    document.title = BRAND.title;
  }, []);

  // The sidebar's «جدید» (no group) and a group heading's «+» (that group). The group is for the new
  // chat on screen: opening a chat or another page (jobs, settings…) lets it go.
  // A repository's «+» (sidebar grouped by repo) also picks the new chat's repository.
  const newChatIn = useCallback((groupId, { repo } = {}) => {
    setDraft((d) => ({ ...d, groupId: groupId || "", ...(repo ? { repo } : {}) }));
    navigate(null);
  }, []);
  useEffect(() => {
    if (chatId || page) setDraft((d) => (d.groupId || d.mode !== "auto" ? { ...d, groupId: "", mode: "auto" } : d));
  }, [chatId, page]);
  const draftGroup = chat ? null : groups.find((g) => g.id === settings.groupId) || null;

  // The composer shows a change at once (see `changed`): a chat outside the sidebar list (a Telegram
  // mother chat, a sub-agent's) is read only once, and the list reloads a moment after the PATCH.
  // The composer shows a new mode/model/effort/repo at once (the click answers at once), and goes back
  // with the reason if the server refuses (audit 12-17: nothing moved until the answer, failures silent).
  const patchChat = (body) => {
    const keys = ["mode", "model", "effort", "agent", "repo", "provider"];
    const id = chat.id;
    const before = changed?.id === id ? changed : null;
    const shown = Object.fromEntries(keys.filter((k) => k in body).map((k) => [k, body[k]]));
    if (Object.keys(shown).length) setChanged({ id, fields: { ...(before?.fields || {}), ...shown } });
    return api(`/api/chats/${id}`, { method: "PATCH", body })
      .then((data) => {
        if (!data?.chat) return false;
        setChanged({ id: data.chat.id, fields: Object.fromEntries(keys.filter((k) => k in data.chat).map((k) => [k, data.chat[k]])) });
        return true;
      })
      .catch((error) => {
        setChanged(before);
        if ("model" in body && error.body?.error === "busy") {
          toast.error(t("گفتگو در حال اجراست. بعد از پایان پاسخ، حساب را عوض کنید."));
        } else {
          setError(error);
        }
        return false;
      });
  };

  const updateSettings = async (patch) => {
    // The repo: on an open chat until its worktree exists (after that RepoChips moves it with /folder), else the next chat's.
    if (patch.repo != null) {
      if (chat) await patchChat({ repo: patch.repo });
      else setDraft((d) => ({ ...d, repo: patch.repo }));
      return;
    }
    // Model and effort are per chat (any provider: "claude:haiku"); the agent's default model and
    // effort live on the agents page. A fresh composer remembers them for the next chat.
    if (patch.model != null || patch.effort != null) {
      // Sonnet at «medium» is the default; a stronger model or higher effort needs a second confirmation.
      const heavy = [isHeavyModel(patch.model) ? t("مدل {model}", { model: humanModelName(patch.model) }) : "", isHeavyEffort(patch.effort) ? t("تلاش {effort}", { effort: patch.effort }) : ""].filter(Boolean);
      if (heavy.length && !(await askConfirm(t("{what} از سهمیهٔ پلن بیشتر مصرف می‌کند. مطمئنی که این گفتگو با آن اجرا شود؟ (سوییچ وسط گفتگو یک بار کل آن را بدون کش پردازش می‌کند.)", { what: heavy.join(" + ") }), { danger: true, yes: t("بله، اجرا شود") }))) return;
      // Switching the model inside a started chat re-reads the whole chat without cache once (owner's colleague, 2026-11-02).
      const switching = chat && patch.model != null && patch.model !== (chat.model || "");
      if (switching && !heavy.length && !(await askConfirm(t("عوض کردن مدل وسط گفتگو یک بار کل گفتگو را بدون کش پردازش می‌کند و هزینه دارد. ادامه می‌دهی؟")))) return;
      if (chat && !(await patchChat(heavy.length ? { ...patch, confirm: true } : patch))) return;
      setDraft((d) => ({ ...d, ...patch }));
      if (patch.model != null && !isHeavyModel(patch.model)) writeSetting(STORAGE.model, patch.model || "");
      if (patch.effort != null && !isHeavyEffort(patch.effort)) writeSetting(STORAGE.effort, patch.effort || "");
      return;
    }
    if (chat && (patch.mode != null || patch.agent != null)) {
      await patchChat(patch);
      if (patch.agent) {
        setDraft((d) => ({ ...d, agent: patch.agent }));
        writeSetting(STORAGE.agent, patch.agent);
      }
    } else if (!chat) {
      setDraft((d) => ({ ...d, ...patch }));
      for (const [key, value] of Object.entries(patch)) {
        if (key === "agent") writeSetting(STORAGE.agent, value);
        else if (key === "model") writeSetting(STORAGE.model, value);
      }
    }
  };

  // Open chat: PATCH persona in place. Fresh composer: remember default for next chat.
  // The sidebar's agent menu always opens a new chat with the agent picked, the one already shown
  // too (picking it inside a chat changed that chat, or nothing, and left him there).
  const selectAgent = useCallback((agent) => {
    setDraft((d) => ({ ...d, agent, groupId: "" }));
    writeSetting(STORAGE.agent, agent);
    navigate(null);
  }, []);
  const hideSidebar = useCallback(() => setSidebarHidden(true), []);
  const closeDrawer = useCallback(() => setDrawer(false), []);

  const onError = useCallback((e) => setError(e), []);

  // Side chat of the open chat: state per parent; a quote from «به چت کناری» opens it seeded.
  const [side, sideDispatch] = useReducer(sideReducer, emptySide());
  // This chat's own browser beside it (BrowserPanel.jsx): owner chats.
  const ownChat = Boolean(chatId) && (chat?.caller || "owner") === "owner";
  const chatBrowser = useChatBrowser(ownChat ? chatId : null);
  const [sideSeed, setSideSeed] = useState(null);
  // The pane beside the chat (ChatPane.jsx): his own chats; a Telegram chat keeps its own panel.
  const paneChat = ownChat && !chat?.global && !chat?.mother && !chat?.parentChatId;
  const [pane, paneDispatch] = useChatPane();
  const [novaTermOpen, setNovaTermOpen] = useState(false);
  const [novaLayout, setNovaLayout] = useNovaWorkspaceLayout();
  useEffect(() => {
    if (!nova || !chatId || !paneChat) return undefined;
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "`") {
        e.preventDefault();
        setNovaTermOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nova, chatId, paneChat]);
  const { plan: chatPlan, waiting: planWaiting, act: planAct, answer: planAnswer } = useChatPlan(paneChat ? chatId : null, chat?.runStatus === "running");
  // Everything the tracker needs (pane, phone sheet): the plan, its edits, the approval it waits on, sub-chats.
  const planProps = { plan: chatPlan, act: planAct, waiting: planWaiting, answer: planAnswer, children: chat?.children || [], onOpenChat: navigate };
  const planInfo = planSummary(chatPlan);
  // «کجاییم؟» while it runs: a card from the plan, nothing sent (runtime.jsx intercept).
  const [statusAsk, setStatusAsk] = useState(null);
  const runOn = chat?.runStatus === "running";
  useEffect(() => setStatusAsk(null), [chatId, runOn]);
  const interceptStatus = useCallback((text) => {
    if (!paneChat || !planLive(chatPlan) || planInfo.draft || !statusPhrase(text)) return false;
    setStatusAsk({ text: String(text).trim() });
    return true;
  }, [paneChat, chatPlan, planInfo.draft]);
  const askAgentInstead = useCallback(() => {
    const text = statusAsk?.text;
    setStatusAsk(null);
    if (text) api(`/api/chats/${chatId}/messages`, { method: "POST", body: { text, intent: "steer" } }).catch((e) => toast.error(e.message));
  }, [statusAsk, chatId]);
  // The chat's work floats beside the thread (WorkFloat.jsx): small while the pane is open or he minimized it.
  const runTodos = useRunTodos(timelineSource);
  const todoDone = (runTodos || []).filter(todoClosed).length;
  // One list (direction A): while a plan runs, the engine's own steps sit under its current step in the
  // tracker; only a draft (plan mode) waits above the chat box.
  const showPlan = paneChat && planLive(chatPlan) && !planInfo.draft;
  const showTodos = !(paneChat && planLive(chatPlan)) && Boolean(runTodos?.length) && todoDone < runTodos.length;
  const subagents = chat?.mother ? [] : chat?.children || [];
  const runningSubagents = subagents.some((c) => c.runStatus === "running");
  const showSubagents = subagents.length > 0 && (runningSubagents || chat?.runStatus === "running" || showPlan || showTodos);
  const hasWork = showPlan || showTodos || showSubagents;
  const [workMin, setWorkMin] = useState(false);
  // Only the running plan, already on the pinned plan button: a second pill in the header would repeat it.
  const planOnButton = showPlan && !showTodos && !showSubagents && pane.pinned === "plan";
  const minimizeWork = useCallback(() => setWorkMin(true), []);
  const restoreWork = useCallback(() => setWorkMin(false), []);
  const workCompact = pane.open || workMin;
  const workPill = [
    showPlan ? `${t("پلن")} ${num(planInfo.stepsDone)}/${num(planInfo.steps)}` : null,
    showTodos ? t("{done}/{total} مرحله", { done: num(todoDone), total: num(runTodos.length) }) : null,
    showSubagents ? t("{n} زیرایجنت", { n: num(chat.childCount || subagents.length) }) : null,
  ].filter(Boolean).join(" · ");
  const workShort = showPlan ? `${num(planInfo.stepsDone)}/${num(planInfo.steps)}` : showTodos ? `${num(todoDone)}/${num(runTodos.length)}` : num(chat?.childCount || subagents.length);
  // The sub-agent count beside a plan/steps short (WorkFloat.jsx), instead of hidden behind it.
  const workAgents = showSubagents && (showPlan || showTodos) ? num(chat.childCount || subagents.length) : null;
  // Off with the SIDE_CHAT switch (config.mjs; it rides on the chat list).
  const sideParent = sideChat && chatId && chat && !chat.parentChatId && !chat.sideOf && (chat.caller || "owner") === "owner" ? chatId : null;
  useEffect(() => {
    sideDispatch({ type: "parent", id: sideParent });
    setSideSeed(null);
  }, [sideParent]);
  useEffect(() => {
    const onInsert = (event) => {
      if (!sideParent || !event.detail?.quote) return;
      quoteStore.add(sideQuoteKey(sideParent), { text: event.detail.quote });
      setSideSeed(Date.now());
      paneDispatch({ type: "tab", id: "side" });
    };
    window.addEventListener("griffin:side-insert", onInsert);
    return () => window.removeEventListener("griffin:side-insert", onInsert);
  }, [sideParent]);
  const clearSideSeed = useCallback(() => setSideSeed(null), []);
  useSideChats(sideParent, sideDispatch, pane.tab);
  const paneAvailable = paneViews(Boolean(sideParent)).filter((id) => !member || (id !== "terminal" && id !== "changes"));
  const sendToChat = useCallback((text) => api(`/api/chats/${chatId}/messages`, { method: "POST", body: { text, intent: chat?.runStatus === "running" ? "queue" : "send" } }).catch((e) => toast.error(e.message)), [chatId, chat?.runStatus]);
  // The tracker: the pane's «پلن» view on a wide screen, a bottom sheet on a phone (the strip, the
  // thread's «پلن ساخته شد» line and the floating list all open it).
  const [planSheet, setPlanSheet] = useState(false);
  // A phone shows the plan in its strip under the header; the header's pane button then names no count.
  const phone = useIsMobile(639);
  const openPlan = useCallback(() => {
    if (phone) setPlanSheet(true);
    else paneDispatch({ type: "tab", id: "plan" });
  }, [paneDispatch, phone]);
  useEffect(() => {
    window.addEventListener("griffin:open-plan", openPlan);
    return () => window.removeEventListener("griffin:open-plan", openPlan);
  }, [openPlan]);
  useEffect(() => setPlanSheet(false), [chatId]);
  useEffect(() => {
    if (!error) return;
    // A message that did not reach the server is back in the box (runtime.jsx sets keptText); say so.
    const kept = error.keptText ? t(" پیام فرستاده نشد و در کادر پیام ماند.") : "";
    if (error.status === 409) toast.error(t("ایجنت هنوز روی پیام قبلی کار می‌کند.{kept}", { kept }));
    else if (!error.status && (error instanceof TypeError || error.keptText)) toast.error(t("ارتباط با سرور {name} قطع است.{v}", { name: BRAND.name, v: kept || t(" دوباره امتحان کنید.") }));
    else toast.error(t("خطا: {message}.{kept}", { message: error.message, kept }));
  }, [error]);

  // «به چت جدید» in the selection toolbar (SelectionActions): a plain new chat starts at once with the
  // selection, the owner's request and a line naming this chat, in this chat's repo. If it cannot be
  // made, nothing is lost: all of it waits in a new chat's box.
  useEffect(() => {
    const onNewChat = async (event) => {
      const { text, chatId: from, request } = event.detail || {};
      if (!String(text || "").trim()) return;
      const title = from && from === chatId ? chatTitle : "";
      const context = from ? newChatContextNote(from, title) : "";
      const ask = String(request || "").trim();
      try {
        if (!ask) throw new Error(t("درخواستی نوشته نشد"));
        const { chat: created } = await api("/api/chats", {
          method: "POST",
          body: {
            text: withQuotes([{ text, note: ask }], context),
            mode: draft.mode,
            ...(chat?.model ? { model: chat.model } : {}),
            effort: draft.effort || undefined,
            confirm: true,
            agent: settings.agent || "griffin",
            ...(chat?.repo ? { repo: chat.repo } : {}),
          },
        });
        if (created?.id) navigate(created.id);
      } catch (e) {
        quoteStore.add(null, { text, note: [ask, context].filter(Boolean).join("\n\n") });
        setDraft((d) => ({ ...d, repo: chat ? chat.repo || "" : null, groupId: "" }));
        navigate(null);
        toast.error(t("گفتگوی تازه شروع نشد؛ متن در کادر گفتگوی تازه ماند: {message}", { message: e.message }));
      }
    };
    window.addEventListener("griffin:new-chat-insert", onNewChat);
    return () => window.removeEventListener("griffin:new-chat-insert", onNewChat);
  }, [chatId, chatTitle, chat, draft.mode, draft.effort, settings.agent]);

  const quickSend = async (prompt) => {
    try {
      const { chat: created } = await api("/api/chats", {
        method: "POST",
        body: {
          text: prompt,
          mode: draft.mode,
          model: draft.model,
          effort: draft.effort || undefined,
          confirm: true,
          agent: draft.agent || "griffin",
          ...(settings.groupId ? { groupId: settings.groupId } : {}),
        },
      });
      navigate(created.id);
    } catch (e) {
      setError(e);
    }
  };

  const recentTitles = useMemo(() => chats.filter((c) => (c.source || "manual") === "manual").slice(0, 8).map((c) => c.title).filter(Boolean), [chats]);

  if (!setupKnown) return <div className="flex h-dvh overflow-hidden"><PageLoading /></div>;

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
      {browserRoute ? (
        <BrowserPanel key={browserRoute} chatId={browserRoute} exists standalone onClose={() => navigate(browserRoute)} />
      ) : page === "setup" ? (
        <RouteBoundary resetKey="setup"><Suspense fallback={window.location.hash.startsWith("#/setup/first") ? <div className="g-stage h-dvh flex-1" aria-busy="true" /> : <PageLoading />}><SetupPage onClose={() => navigate(null)} theme={theme} onTheme={setTheme} /></Suspense></RouteBoundary>
      ) : page === "settings" && !nova ? (
        <RouteBoundary resetKey="settings"><Suspense fallback={<PageLoading />}><SettingsPage onBack={() => navigate(null)} onSection={setSettingsSection} theme={theme} onTheme={setTheme} /></Suspense></RouteBoundary>
      ) : (
        <>
          <ResizableSidebar initial={SIDEBAR_WIDTH.initial} hidden={listHidden}>
            <SidebarView
              chats={chats}
              archived={archived}
              groups={groups} looseAt={looseAt} loading={chatsLoading} failed={chatsFailed} onRetry={retryChats}
              filter={sidebarFilter}
              onFilter={setSidebarFilter}
              onNewChat={newChatIn}
              activeId={sidebarActive}
              activeSource={activeSource}
              activePersonId={telegramPerson || chat?.personId || null}
              page={page}
              agent={settings.agent}
              onAgentChange={selectAgent}
              onHide={page ? undefined : hideSidebar}
              theme={theme}
              onTheme={setTheme}
            />
          </ResizableSidebar>
          <AnimatePresence>
          {drawer ? (
            <motion.div key="drawer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} className="fixed inset-0 z-40 md:hidden">
              <div className="absolute inset-0 bg-black/50 backdrop-blur-[1px]" onClick={() => setDrawer(false)} />
              <motion.div
                initial={{ x: isRtl ? "100%" : "-100%" }}
                animate={{ x: 0 }}
                exit={{ x: isRtl ? "100%" : "-100%" }}
                transition={{ type: "spring", stiffness: 420, damping: 38, mass: 0.85 }}
                className={`g-nova-drawer-wrap absolute inset-y-0 start-0 ${nova ? "w-[min(86vw,320px)] max-w-[320px] shadow-2xl" : "w-[90%] max-w-96 shadow-xl"}`}
              >
                <SidebarView
                  chats={chats}
                  archived={archived}
                  groups={groups} looseAt={looseAt} loading={chatsLoading} failed={chatsFailed} onRetry={retryChats}
                  filter={sidebarFilter}
                  onFilter={setSidebarFilter}
                  onNewChat={newChatIn}
                  activeId={sidebarActive}
                  activeSource={activeSource}
                  activePersonId={telegramPerson || chat?.personId || null}
                  page={page}
                  agent={settings.agent}
                  onAgentChange={selectAgent}
                  onClose={closeDrawer}
                  theme={theme}
                  onTheme={setTheme}
                />
              </motion.div>
            </motion.div>
          ) : null}
          </AnimatePresence>

          <main className="g-work-host flex min-w-0 flex-1 flex-col">
            {!page && chatId && hasWork ? (
              <WorkFloat key={chatId} compact={workCompact} pill={workPill} short={workShort} agents={workAgents} onMinimize={minimizeWork} onRestore={restoreWork}>
                {showSubagents ? <SubagentsBar chat={chat} /> : null}
                {showTodos ? <TodoProgress todos={runTodos} /> : null}
                {showPlan ? <Suspense fallback={null}><PlanFloat plan={chatPlan} onOpen={openPlan} /></Suspense> : null}
              </WorkFloat>
            ) : null}
            <RouteBoundary resetKey={`${page || "chat"}:${page === "m" ? window.location.hash : chatId || ""}`}>
            <Suspense fallback={<PageLoading />}>
            <PageStage className="flex min-h-0 flex-1 flex-col" routeKey={page === "m" ? `m:${window.location.hash.split("?")[0]}` : page || `chat:${runtimeKeyRef.current.key}`}>
            {page === "m" && parseModuleRoute(window.location.hash) ? <div className="scrollbar-thin h-full overflow-y-auto"><ModulePage route={parseModuleRoute(window.location.hash)} onBack={() => navigate(null)} onMenu={() => setDrawer(true)} /></div> : pageOff(moduleList, page) ? <SectionOff onBack={() => navigate(null)} /> : page === "jobs" ? <JobsPage onBack={() => navigate(null)} onMenu={() => setDrawer(true)} /> : page === "incidents" ? <IncidentsPage onBack={() => navigate(null)} onMenu={() => setDrawer(true)} /> : page === "peers" ? <PeersPage onBack={() => navigate(null)} onMenu={() => setDrawer(true)} /> : page === "inbox" ? <InboxPeoplePage peerId={peopleRoute(window.location.hash)?.peerId || null} onBack={() => navigate(null)} /> : page === "telegram" ? (telegramView && telegramPerson ? <TelegramChat key={telegramPerson} personId={telegramPerson} onMenu={() => setDrawer(true)} /> : <TelegramRedirect personId={telegramPerson} />) : page === "agents" ? <AgentsPage onBack={() => navigate(null)} /> : page === "workbench" ? <WorkbenchPage onBack={() => navigate(null)} /> : switchingChat ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <header className="g-thread-head border-b px-2 pb-2 pt-[max(env(safe-area-inset-top),0.5rem)] sm:px-4">
                  <div className="flex min-h-9 items-center gap-2">
                    <h1 className="min-w-0 flex-1 truncate text-sm font-medium" dir={textDir(chat?.title || t("در حال بارگذاری…"))}>{chat?.title || t("در حال بارگذاری…")}</h1>
                  </div>
                </header>
                <PageLoading />
              </div>
            ) : <GriffinRuntime key={runtimeKeyRef.current.key} chatId={chatId} source={timelineSource} settings={settings} kept={chat?.kept || []} onError={onError} intercept={interceptStatus}>
              <ChatChildrenContext.Provider value={chat?.children || NO_CHILDREN}>
              <ChatRecord.Provider value={chat}>
              <Thread
                header={
                  <>
                  <header className="g-thread-head border-b px-2 pb-2 pt-[max(env(safe-area-inset-top),0.5rem)] sm:px-4" data-fresh={!chatId ? "true" : undefined}>
                    <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setDrawer(true)} className={nova ? "g-nova-mob-btn relative inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-foreground hover:bg-muted md:hidden" : "relative rounded-lg p-2 hover:bg-muted md:hidden"} aria-label={t("منو")}>
                      {nova ? <NovaSidebarIcon className="size-5" /> : <Menu className="size-5" />}
                      {badgeText(menuBadge) ? (
                        <span className="g-badge absolute end-0.5 top-0.5 rounded-full bg-signal px-1 text-[10px] leading-4 text-signal-foreground" aria-label={t("{menuBadge} مورد منتظر شما", { menuBadge: num(menuBadge) })}>{badgeText(menuBadge)}</span>
                      ) : null}
                    </button>
                    {listHidden ? (
                      <>
                        <button type="button" onClick={() => setSidebarHidden(false)} className="hidden shrink-0 rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground md:inline-flex" aria-label={t("نمایش فهرست گفتگوها")} title={t("نمایش فهرست گفتگوها (Ctrl+B یا ⌘B)")}>
                        <PanelRightOpen className="rtl-mirror size-4" />
                      </button>
                        {/* The list hidden: its foot's usage ring waits beside the button that brings it back. */}
                        <span className="hidden md:inline-flex">
                          <UsageFoot side="bottom" align="start" className="" />
                        </span>
                        {nova && chatId ? (
                          <button type="button" onClick={() => newChatIn()} className="g-nova-icon hidden shrink-0 md:inline-flex" aria-label={t("گفتگوی جدید")} title={t("گفتگوی جدید")}>
                            <NovaNewIcon />
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    {chat?.personId && chat.caller === "team" && !chat.parentChatId && !chat.mother ? (
                      <button
                        type="button"
                        onClick={() => { window.location.hash = `/telegram/${chat.personId}`; }}
                        className="shrink-0 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        dir="auto"
                      >
                        ← {chat.ownerLabel || t("چت مادر")}
                      </button>
                    ) : null}
                    {chat?.parentChatId ? (
                      <button
                        type="button"
                        onClick={() => navigate(chat.parentChatId)}
                        className="rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        {t("← بازگشت")}
                      </button>
                    ) : null}
                    {nova && chatId && chat ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                        <NovaTitleMenu chat={chat} privateShare={privateShare} onDeleted={() => navigate(null)} paneViews={paneChat ? paneAvailable : []} onOpenPane={paneChat ? (id) => paneDispatch({ type: "togglePanel", id }) : null} />
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                        <h1 className="min-w-0 truncate text-sm font-medium" dir={textDir(chat?.title || t("گفتگوی جدید"))}>{chat?.title || t("گفتگوی جدید")}</h1>
                      </div>
                    )}
                    {chat?.mother && chat.personId && telegramView ? (
                      <button type="button" onClick={() => { window.location.hash = `/telegram/${chat.personId}`; }} className="press inline-flex h-7 shrink-0 items-center rounded-lg border px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
                        {t("گفتگوی تلگرام")}
                      </button>
                    ) : null}
                    {chat?.mother && chat.personId ? <WatchPill personId={chat.personId} /> : null}
                    {telegramChat ? (
                      <button type="button" onClick={() => setPanelSheet(true)} className="press inline-flex h-7 shrink-0 items-center rounded-lg border px-2 text-[11px] text-muted-foreground hover:bg-muted md:hidden">
                        {chat.mother ? t("ترد‌ها ({toLocaleString})", { toLocaleString: (chat.children || []).filter((c) => c.runStatus === "running").length.toLocaleString(locale) }) : t("پنل")}
                      </button>
                    ) : null}
                    {/* Two groups (588 §1.6: up to 11 items of four heights in one row): what the chat is
                        doing (connection, tokens, caller, limit, work) and, after a hairline, the tools. */}
                    <div className="g-head-status flex min-w-0 shrink items-center gap-1.5">
                    <AnimatePresence initial={false}>
                      {chatId && notice ? (
                        <motion.span
                          key={`conn-${notice.tone}-${notice.action ? "act" : "info"}`}
                          initial={{ opacity: 0, y: -4, scale: 0.97 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.97 }}
                          transition={{ duration: 0.16 }}
                          className={headerCounts && notice.action ? "hidden sm:inline-flex" : "inline-flex"}
                        >
                          <ConnectionNotice notice={notice} onRetry={reconnect} hideTextOnPhone={Boolean(notice.action) && headerCounts} />
                        </motion.span>
                      ) : null}
                    </AnimatePresence>
                    <HeaderTokenPill usage={chatUsage?.usage || chat?.usage} billed={chatUsage?.billed || chat?.usageBilled} showBilled={billedHeader} />
                    {/* A Telegram chat says whose it is in its title; «به درخواست team» meant nothing. */}
                    {chat?.caller && chat.caller !== "owner" && chat.caller !== "team" && !chat.caller.startsWith("user:") ? (
                      <span className="inline-flex h-7 items-center rounded-lg border border-border/70 bg-muted/40 px-2 text-[11px] text-muted-foreground" dir="auto">
                        {t("به درخواست {v}", { v: ({ scheduler: t("زمان‌بند"), griffin: BRAND.name, "arvan-ban": t("آروان‌بان"), "nsin-ban": t("انسین‌بان"), "platform": t("پلتفرم‌بان"), task: t("زیرایجنت") })[chat.caller] || chat.caller })}
                      </span>
                    ) : null}
                    {headerCounts && chat?.limitResumeAt ? <LimitResumeChip chat={chat} className="hidden sm:flex" /> : null}
                    {chatId && hasWork && !planOnButton ? <WorkPill pill={workPill} short={workShort} agents={workAgents} /> : null}
                    </div>
                    <span className="g-head-divider mx-0.5 hidden h-5 w-px shrink-0 bg-border sm:block" aria-hidden />
                    <div className="g-head-tools flex shrink-0 items-center gap-1">
                    {paneChat ? <span className={nova ? "hidden sm:inline-flex" : "inline-flex"}><PaneButton pane={pane} dispatch={paneDispatch} summary={planInfo} available={paneAvailable} counts={{ plan: showPlan && !phone ? `${num(planInfo.stepsDone)}/${num(planInfo.steps)}` : "", side: side.sides.length ? num(side.sides.length) : "" }} layout={novaLayout} setLayout={setNovaLayout} terminalOpen={novaTermOpen} onToggleTerminal={nova ? () => setNovaTermOpen((v) => !v) : null} /></span> : null}
                    {chat?.parentChatId && chat.runStatus === "running" ? <StopChatButton id={chat.id} /> : null}
                    {chatId ? <ModuleChatActions modules={moduleList} chat={chat ? { ...chat, id: chatId } : { id: chatId }} messages={() => timelineSource.get().messages} /> : null}
                    <span className={nova ? "hidden sm:inline-flex" : "inline-flex"}><ShareButton chatId={chatId} privateShare={privateShare} /></span>
                    {nova && chatId ? (
                      <button type="button" onClick={() => newChatIn()} className="g-nova-mob-btn inline-flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground md:hidden" aria-label={t("گفتگوی جدید")} title={t("گفتگوی جدید")}>
                        <NovaNewIcon className="size-5" />
                      </button>
                    ) : null}
                    {nova ? null : <ThemeToggle theme={theme} onChange={setTheme} />}
                    <UpdateNotice place="top" />
                    </div>
                    </div>
                    {/* One live region that stays in the page, so a screen reader hears each change once. */}
                    <span className="sr-only" role="status" aria-live="polite">{chatId && notice && notice.tone !== "muted" ? notice.text || "" : ""}</span>
                  </header>
                  {paneChat && planLive(chatPlan) ? <Suspense fallback={null}><PlanStrip plan={chatPlan} waiting={planWaiting} running={chat?.runStatus === "running"} onOpen={openPlan} /></Suspense> : null}
                  {chat?.shared ? <SharedBanner chat={chat} canRun={!viewer} /> : null}
                  {nova ? (
                    <div className="g-nova-notice-dock" role="region" aria-label={t("وضعیت گفتگو")}>
                      <div className="g-nova-banners">
                        {headerCounts && chat?.limitResumeAt ? <LimitResumeChip chat={chat} className="sm:hidden" /> : null}
                        <AnimatePresence initial={false}>
                          {headerCounts && chatId && notice?.action ? (
                            <motion.div key="mob-nova-conn" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.16 }} className="sm:hidden">
                              <ConnectionNotice notice={notice} onRetry={reconnect} wrap />
                            </motion.div>
                          ) : null}
                        </AnimatePresence>
                      </div>
                    </div>
                  ) : (
                    <>
                      {headerCounts && chat?.limitResumeAt ? <LimitResumeChip chat={chat} className="mx-3 mt-2 flex w-fit sm:hidden" /> : null}
                      <AnimatePresence initial={false}>
                        {headerCounts && chatId && notice?.action ? (
                          <motion.div key="mob-conn" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.16 }} className="mx-3 mt-2 flex sm:hidden">
                            <ConnectionNotice notice={notice} onRetry={reconnect} wrap />
                          </motion.div>
                        ) : null}
                      </AnimatePresence>
                    </>
                  )}
                  </>
                }
                runInfo={paneChat ? (
                  <>
                    {statusAsk ? (
                      <Suspense fallback={null}>
                        <LiveMessages source={timelineSource}>{(messages) => <PlanStatusCard plan={chatPlan} waiting={planWaiting} asked={statusAsk.text} live={runNow(messages).live} onAsk={askAgentInstead} onClose={() => setStatusAsk(null)} onOpen={openPlan} />}</LiveMessages>
                      </Suspense>
                    ) : null}
                    {planInfo.draft ? <Suspense fallback={null}><PlanDraftBar plan={chatPlan} act={planAct} onOpen={openPlan} /></Suspense> : null}
                  </>
                ) : null}
                readOnly={chat?.caller === "task" || Boolean(chat?.parentChatId) || Boolean(chat?.shared) || viewer}
                canSide={Boolean(sideParent)}
                agentLabel={agentMeta(settings.agent).label}
                agent={settings.agent}
                fresh={!chatId}
                loading={Boolean(chatId) && connection === "loading"}
                earlier={earlier}
                onLoadEarlier={loadOlder}
                recentTitles={recentTitles}
                chats={chats}
                placeholder={
                  // A phone's box is a few words wide: the short form there (the panel says the rest).
                  chat?.mother
                    ? touch ? t("فقط به {name} می‌رسد", { name: BRAND.name }) : t("به {name} بگویید — برای {motherName} فرستاده نمی‌شود", { name: BRAND.name, motherName: motherName(chat) })
                    : chat?.global
                      ? touch ? t("به {name} بگویید…", { name: BRAND.name }) : t("به {name} بگویید… (مثلاً: جواب خانم رضایی را بده)", { name: BRAND.name })
                      : ""
                }
                onSuggestion={quickSend}
                mode={settings.mode}
                model={settings.model}
                effort={settings.effort}
                chatId={chatId}
                onModeChange={(mode) => updateSettings({ mode })}
                onModelChange={(model) => updateSettings({ model })}
                onEffortChange={(effort) => updateSettings({ effort })}
                composerTop={
                  // A member picks among the repos the owner gave them (RepoChips draws nothing when there are none).
                  chat && (chat.global || (!member && (chat.caller || "owner") !== "owner")) ? null : (
                    <RepoChips
                      chatId={chat?.id || null}
                      repo={settings.repo}
                      locked={Boolean(chat?.worktreePath)}
                      branch={chat?.branch || null}
                      worktreePath={chat?.worktreePath || null}
                      onRepoChange={(repo) => updateSettings({ repo })}
                      group={draftGroup ? { name: draftGroup.name, onClear: () => setDraft((d) => ({ ...d, groupId: "" })) } : null}
                    />
                  )
                }
              />
              </ChatRecord.Provider>
              </ChatChildrenContext.Provider>
            </GriffinRuntime>}
            </PageStage>
          </Suspense>
          </RouteBoundary>
          {nova && !page && paneChat && chatId ? <NovaBottomTerminal key={`term-${chatId}`} chatId={chatId} open={novaTermOpen} onClose={() => setNovaTermOpen(false)} onMoveToWorkspace={() => { setNovaTermOpen(false); paneDispatch({ type: "togglePanel", id: "terminal" }); }} /> : null}
          </main>
          {!page && paneChat && chatId && planSheet ? (
            <Suspense fallback={null}>
              <PlanSheet open onOpenChange={setPlanSheet}>
                <LiveMessages source={timelineSource}>{(messages) => <PlanPaneView {...planProps} sheet messages={messages} todos={runTodos} />}</LiveMessages>
              </PlanSheet>
            </Suspense>
          ) : null}
          {!page && chat?.mother ? <MotherPanel key={chat.id} chat={chat} sheet={panelSheet} onCloseSheet={() => setPanelSheet(false)} /> : null}
          {!page && chat?.global ? <GlobalPanel key={chat.id} chat={chat} sheet={panelSheet} onCloseSheet={() => setPanelSheet(false)} /> : null}
          {!page && paneChat && chatId && pane.open ? (
            <LiveMessages source={timelineSource}>{(messages) => <ChatPane
              chatId={chatId}
              chat={chat}
              messages={messages}
              pane={pane}
              dispatch={paneDispatch}
              available={paneAvailable}
              plan={chatPlan}
              planProps={planProps}
              todos={runTodos}
              onSend={sendToChat}
              browserExists={chatBrowser.exists}
              sideProps={{ parentId: sideParent, state: side, dispatch: sideDispatch, settings, agentLabel: agentMeta(settings.agent).label, onError, seed: sideSeed, onSeedConsumed: clearSideSeed }}
              layout={novaLayout}
              setLayout={setNovaLayout}
              terminalOpen={novaTermOpen}
              onToggleTerminal={() => setNovaTermOpen((v) => !v)}
              onDockTerminal={() => { paneDispatch({ type: "removeTab", id: "terminal" }); setNovaTermOpen(true); }}
            />}</LiveMessages>
          ) : null}
          {/* «جای بخش‌ها: نوار کناری» (SectionNav.jsx): the far edge of the screen; nothing otherwise. */}
          <NavRail />
        </>
      )}
      </div>

      {nova && page === "settings" ? (
        <Dialog.Root open onOpenChange={(o) => { if (!o) closeNovaSettings(); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="g-nova-settings-overlay fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px]" />
            <Dialog.Content
              dir={isRtl ? "rtl" : "ltr"}
              aria-describedby={undefined}
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="g-nova-settings-modal fixed inset-0 z-50 flex h-dvh w-screen flex-col overflow-hidden outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[min(88dvh,48.5rem)] sm:w-[min(94vw,64rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:shadow-2xl"
            >
              <Dialog.Title className="sr-only">{t("تنظیمات")}</Dialog.Title>
              <Suspense fallback={<PageLoading />}>
                <SettingsPage modal onBack={closeNovaSettings} onSection={setSettingsSection} theme={theme} onTheme={setTheme} />
              </Suspense>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
      <SectionsPalette chats={chats} onNewChat={() => newChatIn(null)} theme={theme} onTheme={setTheme} />
      <DialogHost />
      <ImageLightboxHost />
      <Toaster position="top-center" theme={theme} dir={isRtl ? "rtl" : "ltr"} containerAriaLabel={t("اعلان‌ها")} closeButton toastOptions={{ className: "font-sans" }} />
      <PageConnectionNotice show={Boolean(page) || !chatId} />
      <ServerDown />
      <StatusBanner />
      <FeedbackDialogs />
      {/* The sidebar foot has «ارسال بازخورد»; this corner one only while the list is hidden. */}
      {chatId && !page && listHidden ? <FeedbackButton /> : null}
    </div>
  );
}

// «نوا»: Claude desktop's clickable header title menu — inline rename, pin, archive or delete the open chat.
const MOB_PANE_META = {
  plan: { Icon: ListChecks, label: () => t("پلن") },
  changes: { Icon: GitCompare, label: () => t("تغییرات") },
  terminal: { Icon: SquareTerminal, label: () => t("ترمینال") },
  browser: { Icon: Globe, label: () => t("مرورگر") },
  side: { Icon: MessagesSquare, label: () => t("چت کناری") },
};

function NovaTitleMenu({ chat, privateShare = false, onDeleted, paneViews = [], onOpenPane = null }) {
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef(null);
  useEffect(() => { setEditing(false); }, [chat.id]);
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);
  const patch = async (body, okMsg) => {
    setOpen(false);
    try {
      await api(`/api/chats/${chat.id}`, { method: "PATCH", body });
      if (okMsg) toast.success(okMsg);
    } catch {
      toast.error(t("تغییر انجام نشد؛ دوباره امتحان کنید."));
    }
  };
  const startRename = () => {
    setOpen(false);
    setDraft(chat.title || "");
    setEditing(true);
  };
  const commitRename = () => {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== chat.title) patch({ title: next });
  };
  const remove = async () => {
    setOpen(false);
    const ok = await askConfirm(t("این گفتگو حذف شود؟"), { yes: t("حذف"), danger: true });
    if (!ok) return;
    try {
      await api(`/api/chats/${chat.id}`, { method: "DELETE" });
      onDeleted?.();
    } catch {
      toast.error(t("حذف انجام نشد؛ دوباره امتحان کنید."));
    }
  };
  if (editing) {
    return (
      <div className="min-w-0 flex-1">
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commitRename(); }
            if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
          }}
          aria-label={t("عنوان جدید")}
          dir={textDir(draft || chat.title || t("گفتگو"))}
          className="g-nova-title-input w-full max-w-md rounded-lg border bg-card px-2.5 py-1 text-sm font-medium text-foreground outline-none"
        />
      </div>
    );
  }
  if (mobile) {
    return (
      <div className="flex min-w-0 justify-center">
        <button type="button" onClick={() => setOpen(true)} className="g-nova-title-btn inline-flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 text-start">
          <h1 className="min-w-0 truncate text-sm font-medium" dir={textDir(chat.title || t("گفتگو"))}>{chat.title || t("گفتگو")}</h1>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <NovaSheet open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSharing(false); }} title={sharing ? t("اشتراک‌گذاری") : (chat.title || t("گفتگو"))} onBack={sharing ? () => setSharing(false) : null}>
          {sharing ? (
            <div className="px-2 py-2">
              <SharePanel chatId={chat.id} privateShare={privateShare} />
            </div>
          ) : (
            <div className="space-y-0.5">
              <button type="button" onClick={startRename} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[15px] active:bg-muted">
                <Pencil className="size-4 text-muted-foreground" /><span>{t("تغییر نام")}</span>
              </button>
              <button type="button" onClick={() => patch({ pinned: !chat.pinned })} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[15px] active:bg-muted">
                {chat.pinned ? <PinOff className="size-4 text-muted-foreground" /> : <Pin className="size-4 text-muted-foreground" />}
                <span>{chat.pinned ? t("برداشتن سنجاق") : t("سنجاق کردن")}</span>
              </button>
              {onOpenPane && paneViews.length ? (
                <div className="px-2 pb-2 pt-1">
                  <div className="mb-1.5 px-1.5 text-xs font-medium text-muted-foreground">{t("فضای کار")}</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {paneViews.map((id) => {
                      const m = MOB_PANE_META[id];
                      if (!m) return null;
                      const PIcon = m.Icon;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => { setOpen(false); onOpenPane(id); }}
                          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-border/60 bg-muted/35 px-3 py-2 text-start text-[13.5px] font-medium active:bg-muted"
                        >
                          <PIcon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate">{m.label()}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              <button type="button" onClick={() => setSharing(true)} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[15px] active:bg-muted">
                <Share2 className="size-4 text-muted-foreground" />
                <span className="flex-1">{t("اشتراک‌گذاری")}</span>
                {isRtl ? <ChevronLeft className="size-4 text-muted-foreground/70" /> : <ChevronRight className="size-4 text-muted-foreground/70" />}
              </button>
              <button type="button" onClick={() => patch({ archived: !chat.archived }, chat.archived ? t("از آرشیو برگشت") : t("آرشیو شد"))} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[15px] active:bg-muted">
                <Archive className="size-4 text-muted-foreground" />
                <span>{chat.archived ? t("خروج از آرشیو") : t("آرشیو کردن")}</span>
              </button>
              <div className="my-1.5 border-t border-border/60" />
              <button type="button" onClick={remove} className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[15px] text-bad active:bg-muted">
                <Trash2 className="size-4" /><span>{t("حذف گفتگو")}</span>
              </button>
            </div>
          )}
        </NovaSheet>
      </div>
    );
  }
  return (
    // A flex row, not max-w-full: a percentage max-width in a shrink-to-fit box sized the button to the
    // title's longest word, «M Er…» with the whole header free (QA 2026-12-21).
    <div className="flex min-w-0">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className="g-nova-title-btn inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-start">
            <h1 className="min-w-0 truncate text-sm font-medium" dir={textDir(chat.title || t("گفتگو"))}>{chat.title || t("گفتگو")}</h1>
            <NovaChevronDown size={14} className="text-muted-foreground" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="bottom" align="start" sideOffset={6} dir={isRtl ? "rtl" : "ltr"} className="g-menu z-50 w-48 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg">
            <button type="button" onClick={startRename} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-muted">
              <NovaPencilIcon size={15} className="text-muted-foreground" />
              <span>{t("تغییر نام")}</span>
            </button>
            <button type="button" onClick={() => patch({ pinned: !chat.pinned })} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-muted">
              {chat.pinned ? <NovaPinOffIcon size={15} className="text-muted-foreground" /> : <NovaPinIcon size={15} className="text-muted-foreground" />}
              <span>{chat.pinned ? t("برداشتن سنجاق") : t("سنجاق کردن")}</span>
            </button>
            <button type="button" onClick={() => patch({ archived: !chat.archived }, chat.archived ? t("از آرشیو برگشت") : t("آرشیو شد"))} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-muted">
              <NovaArchiveIcon size={15} className="text-muted-foreground" />
              <span>{chat.archived ? t("خروج از آرشیو") : t("آرشیو کردن")}</span>
            </button>
            <div className="my-1 border-t" />
            <button type="button" onClick={remove} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm text-bad hover:bg-muted">
              <NovaTrashIcon size={15} />
              <span>{t("حذف گفتگو")}</span>
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

const todoClosed = (todo) => /complete|done|cancel/i.test(todo.status);

// What reads the open chat's messages as they stream (the pane, a module's chat action): only it redraws.
function LiveMessages({ source, children }) {
  return children(useSyncExternalStore(source.subscribe, source.get, source.get).messages);
}

// The engine's own steps of the run in progress (TodoWrite, updateTodos, todo_write), or null. App
// redraws when the list itself changes, not with every streamed piece of the run.
function useRunTodos(source) {
  const last = useRef({ timeline: null, todos: null, key: "null" });
  const read = () => {
    const timeline = source.get();
    const held = last.current;
    if (held.timeline === timeline) return held.todos;
    const todos = runTodosOf(timeline);
    const key = JSON.stringify(todos);
    last.current = { timeline, todos: key === held.key ? held.todos : todos, key };
    return last.current.todos;
  };
  return useSyncExternalStore(source.subscribe, read, read);
}

function runTodosOf(timeline) {
  // The whole run: a steered message splits it, and the list may sit in an earlier piece.
  const message = lastRun(timeline.messages);
  if (!message || message.status !== "running") return null;
  for (let j = message.parts.length - 1; j >= 0; j -= 1) {
    const part = message.parts[j];
    // Cursor's updateTodos, Claude's TodoWrite, the openai engine's todo_write.
    if (part.type === "tool" && /^(updateTodos|TodoWrite|todo_write)$/.test(part.name)) {
      const { result, isError } = unwrapResult(part);
      // A call the engine refused set no steps; an earlier one may have.
      if (isError) continue;
      const list = todoList(result?.todos);
      return list.length ? list : todoList(part.args?.todos);
    }
  }
  return null;
}

function TodoProgress({ todos }) {
  const [open, setOpen] = useState(false);
  const closed = todoClosed;
  const done = todos.filter(closed).length;
  const current = todos.find((t) => /progress/i.test(t.status)) || todos.find((t) => !closed(t));
  return (
    <div className="g-box mb-2 rounded-xl border bg-card text-sm">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2">
        <ListChecks className="size-4 text-primary" />
        <span className="ltr text-xs text-muted-foreground">{done}/{todos.length}</span>
        <span className="truncate" dir="auto">{current?.content}</span>
        <ChevronDown className={`ms-auto size-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <ul className="space-y-1 border-t px-3 py-2">
          {todos.map((t, i) => (
            <li key={i} className={closed(t) ? "text-muted-foreground line-through" : ""} dir="auto">{t.content}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// Sub-agents this chat started, as a count above the composer; the list opens on demand.
// Stops one sub-agent chat (and whatever it delegated further); the parent keeps going.
function stopChat(id) {
  return api(`/api/chats/${id}/cancel`, { method: "POST" }).then(() => toast.success(t("متوقف شد")), (e) => toast.error(e.message));
}

// A sub-agent's «توقف» in the header: an icon the size of its neighbours, busy until the server answers.
function StopChatButton({ id }) {
  const [stop, stopping] = useAction(() => api(`/api/chats/${id}/cancel`, { method: "POST" }), { failText: t("متوقف نشد"), okText: t("متوقف شد") });
  return (
    <button type="button" onClick={() => stop()} disabled={stopping} title={t("توقف این زیرایجنت")} aria-label={t("توقف")} className="press inline-flex size-8 shrink-0 items-center justify-center rounded-lg border text-bad hover:bg-bad/10 disabled:opacity-60">
      {stopping ? <Loader2 className="size-4 animate-spin" /> : <Square className="size-4" />}
    </button>
  );
}

function SubagentsBar({ chat }) {
  const [open, setOpen] = useState(false);
  const children = chat?.children || [];
  if (!children.length) return null;
  const running = children.filter((c) => c.runStatus === "running").length;
  const count = chat.childCount || children.length;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="g-box press mb-2 flex items-center gap-2 rounded-xl border bg-card px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground data-[state=open]:text-foreground">
          <Network className="size-3.5 text-primary" />
          <span>{t("{count} زیرایجنت", { count })}</span>
          {running ? <span className="flex items-center gap-1 text-signal"><span className="agent-dots" aria-hidden><i /><i /><i /></span>{t("{running} در حال کار", { running })}</span> : null}
          <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={6} className="pop z-50 max-h-80 w-80 overflow-y-auto rounded-xl border bg-card p-1 text-sm shadow-xl">
          {running > 1 ? (
            <button type="button" onClick={() => Promise.all(children.filter((c) => c.runStatus === "running").map((c) => stopChat(c.id)))} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-bad hover:bg-bad/10">
              <Square className="size-3.5" /> {t("توقف همهٔ زیرایجنت‌ها")}
            </button>
          ) : null}
          {children.map((child) => (
            <div key={child.id} className="flex items-center rounded-lg hover:bg-muted">
              <button
                type="button"
                onClick={() => { setOpen(false); navigate(child.id); }}
                className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-start"
              >
                <AgentGlyph id={child.agent} className="size-4 shrink-0" />
                <span className={`min-w-0 flex-1 truncate ${child.runStatus === "running" ? "title-shimmer" : ""}`} dir={textDir(child.title)}>{child.title}</span>
                {child.runStatus === "running" ? null : child.runStatus === "error" || child.runStatus === "cancelled" ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-bad" title={t("خطا")} />
                ) : null}
              </button>
              {child.runStatus === "running" ? (
                <button type="button" onClick={() => stopChat(child.id)} className="press me-1 rounded-md p-1.5 text-muted-foreground hover:bg-bad/10 hover:text-bad" title={t("توقف این زیرایجنت")} aria-label={t("توقف این زیرایجنت")}>
                  <Square className="size-3.5" />
                </button>
              ) : null}
            </div>
          ))}
          {count > children.length ? <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{t("و {v} مورد قدیمی‌تر", { v: count - children.length })}</p> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function LimitResumeChip({ chat, className = "" }) {
  const at = new Date(chat.limitResumeAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <span className={`${className} inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-2 text-xs text-muted-foreground`} title={t("این گفتگو به سقف مصرف خورد و بعد از بازشدن سقف خودش ادامه می‌دهد")}>
      {t("ادامهٔ خودکار ساعت {at}", { at })}
      <LimitResetButton chat={chat} />
      <button
        type="button"
        className="rounded-full px-1 hover:bg-background hover:text-foreground"
        title={t("لغو ادامهٔ خودکار")}
        aria-label={t("لغو ادامهٔ خودکار")}
        onClick={() => api(`/api/chats/${chat.id}/limit-resume`, { method: "DELETE" }).catch((e) => toast.error(e.message))}
      >
        ×
      </button>
    </span>
  );
}

// The desktop sidebar with a draggable edge. The width is written straight to the
// element while dragging (the app does not re-render per pixel) and kept in the browser on release.
// The sidebar sits at the start of the RTL row, so its free edge is the inline end.
function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function ResizableSidebar({ initial, hidden = false, children }) {
  const box = useRef(null);
  const [width, setWidth] = useState(() => loadSidebarWidth(browserStorage(), window.innerWidth, initial));
  const [dragging, setDragging] = useState(false);
  const rtl = () => getComputedStyle(box.current).direction === "rtl";
  const commit = (next) => {
    setWidth(next);
    saveSidebarWidth(browserStorage(), next);
  };
  const onPointerDown = (event) => {
    if (event.button) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = box.current.getBoundingClientRect();
    const fromRight = rtl();
    let latest = width;
    setDragging(true);
    document.body.style.userSelect = "none";
    const move = (e) => {
      latest = clampSidebarWidth(fromRight ? rect.right - e.clientX : e.clientX - rect.left, window.innerWidth);
      box.current.style.width = `${latest}px`;
    };
    const done = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      handle.removeEventListener("lostpointercapture", done);
      document.body.style.userSelect = "";
      setDragging(false);
      commit(latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
    handle.addEventListener("lostpointercapture", done);
  };
  const onKeyDown = (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const outward = (event.key === "ArrowLeft") === rtl(); // towards the chat: wider
    commit(clampSidebarWidth(width + (outward ? 16 : -16), window.innerWidth));
  };
  return (
    <div ref={box} className="relative hidden shrink-0 border-e md:block" style={{ width, display: hidden ? "none" : undefined }}>
      {children}
      <div
        className="absolute inset-y-0 -end-1 z-10 w-2 cursor-col-resize touch-none outline-none hover:bg-primary/25 focus-visible:bg-primary/40 data-[dragging=true]:bg-primary/40"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("تغییر پهنای فهرست گفتگوها")}
        aria-valuemin={SIDEBAR_WIDTH.min}
        aria-valuemax={SIDEBAR_WIDTH.max}
        aria-valuenow={width}
        tabIndex={0}
        title={t("بکشید تا پهنا عوض شود؛ دو بار کلیک: پهنای معمول")}
        data-dragging={dragging ? "true" : undefined}
        onPointerDown={onPointerDown}
        onDoubleClick={() => commit(initial)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
