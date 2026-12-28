import { Suspense, lazy, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { Check, ChevronDown, Columns2, GitCompare, Globe, Layers, LayoutGrid, ListChecks, Loader2, Maximize2, MessagesSquare, PanelBottom, PanelLeft, Pin, Plus, RefreshCw, Rows2, Square, SquareTerminal, X } from "lucide-react";
import { useBackClose } from "../lib/back-stack.js";
import { useIsMobile } from "./NovaSheet.jsx";
import { toast } from "sonner";
import { api } from "../api.js";
import { emptyPane, cleanPane, diffRows, missingViews, paneReducer, planSummary, PANE_VIEWS } from "../chat-pane.js";
import { isRtl, num, t } from "../i18n.js";
import { useLook } from "../ui-prefs.js";
import { NovaMascot } from "./NovaMascot.jsx";
import { BrowserPanel } from "./BrowserPanel.jsx";
import { SidePanel } from "./SideChat.jsx";
import { Terminal, useTermTabs } from "./Workbench.jsx";
import { lastRun } from "@griffin/timeline";
import { nowLine } from "./Work.jsx";

// The tracker loads with the pane or the phone's sheet, not with every chat (bundle-budget.mjs).
// The artifacts list loads when its tab opens.
const ArtifactsPanel = lazy(() => import("./ArtifactsPanel.jsx").then((m) => ({ default: m.ArtifactsPanel })));
const PlanTracker = lazy(() => import("./PlanTracker.jsx").then((m) => ({ default: m.PlanTracker })));

/** The tracker with what the run is doing right now, and the engine's own list under the current step. */
export function PlanPaneView({ messages = null, todos = null, ...props }) {
  const { running, live } = runNow(messages);
  return (
    <Suspense fallback={<div className="flex flex-1 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground motion-reduce:animate-none" /></div>}>
      <PlanTracker {...props} running={running} live={live} todos={running ? todos : null} />
    </Suspense>
  );
}

// The pane beside a chat (owner 2026-11-05, the «Claude دسکتاپ» design): the chat's plan, its git
// changes, its terminals, its browser and its side chats, as tabs it opens itself. The top button of
// the chat shows the pinned view and opens the pane on it; nothing shows while it is closed.

const VIEW = {
  plan: { label: () => t("پلن"), Icon: ListChecks },
  changes: { label: () => t("تغییرات"), Icon: GitCompare },
  terminal: { label: () => t("ترمینال"), Icon: SquareTerminal },
  browser: { label: () => t("مرورگر"), Icon: Globe },
  artifacts: { label: () => t("آرتیفکت‌ها"), Icon: Layers },
  side: { label: () => t("چت کناری"), Icon: MessagesSquare },
};

const STORE_KEY = "griffin.chatPane";
const WIDTH_KEY = "griffin.chatPane.width";
const NOVA_LAYOUT_KEY = "griffin.nova.wsLayout";
const NOVA_LAYOUTS = ["tabs", "columns", "rows", "grid"];

export function useNovaWorkspaceLayout() {
  const [layout, setLayout] = useState(() => {
    try {
      const saved = localStorage.getItem(NOVA_LAYOUT_KEY);
      return NOVA_LAYOUTS.includes(saved) ? saved : "grid";
    } catch { return "grid"; }
  });
  useEffect(() => {
    try { localStorage.setItem(NOVA_LAYOUT_KEY, layout); } catch {}
  }, [layout]);
  return [layout, setLayout];
}
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* this browser keeps nothing */ } };

export function useChatPane() {
  // On a phone the pane covers the chat, so a chat always opens with it closed.
  const [pane, dispatch] = useReducer(paneReducer, undefined, () => {
    if (typeof localStorage === "undefined") return emptyPane();
    const stored = cleanPane(read(STORE_KEY));
    return window.innerWidth < 768 ? { ...stored, open: false } : stored;
  });
  useEffect(() => write(STORE_KEY, pane), [pane]);
  return [pane, dispatch];
}

/** The chat's plan, kept fresh: agents change it through a tool, so it is read again while the chat runs.
 *  waiting: the approval the chain waits on now (shown on its step); answer settles it from the tracker. */
export function useChatPlan(chatId, running) {
  const [state, setState] = useState({ plan: null, waiting: null });
  const reload = useRef(null);
  useEffect(() => {
    setState({ plan: null, waiting: null });
    if (!chatId) return undefined;
    let alive = true;
    let timer = null;
    const load = async () => {
      clearTimeout(timer);
      if (!document.hidden) {
        try {
          const data = await api(`/api/chats/${chatId}/plan`);
          if (alive) setState({ plan: data?.plan || null, waiting: data?.waiting || null });
        } catch { /* the next round tries again */ }
      }
      if (alive) timer = setTimeout(load, running ? 2500 : 15000);
    };
    reload.current = load;
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [chatId, running]);
  const act = useCallback(async (path, body) => {
    try {
      const data = await api(`/api/chats/${chatId}/plan/${path}`, { method: "POST", body });
      setState((prev) => ({ ...prev, plan: data?.plan || null }));
      return true;
    } catch (error) {
      toast.error(error.message);
      return false;
    }
  }, [chatId]);
  const answer = useCallback(async (askId, label, stepGrant = false) => {
    try {
      await api(`/api/chats/${chatId}/answer`, { method: "POST", body: { askId, selected: [label], ...(stepGrant ? { stepGrant: true } : {}) } });
      setState((prev) => ({ ...prev, waiting: null }));
      setTimeout(() => reload.current?.(), 800);
      return true;
    } catch (error) {
      toast.error(error.message);
      return false;
    }
  }, [chatId]);
  return { plan: state.plan, waiting: state.waiting, act, answer };
}

/** Whether the last run is on and its newest step (unless that is the plan's own bookkeeping). */
export function runNow(messages) {
  const run = messages ? lastRun(messages) : null;
  const running = run?.status === "running";
  const parts = running ? run.parts || [] : [];
  const work = parts.filter((p) => !(p.type === "tool" && p.name === "chat_plan"));
  return { running, live: work.length && work.at(-1) === parts.at(-1) ? nowLine(work) : "" };
}

function useChanges(chatId, active) {
  const [changes, setChanges] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const data = await api(`/api/chats/${chatId}/changes`);
      setChanges(data?.changes || null);
    } catch { /* keeps what it showed */ }
    setLoaded(true);
  }, [chatId]);
  useEffect(() => {
    setChanges(null);
    setLoaded(false);
    if (!chatId || !active) return undefined;
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 8000);
    return () => clearInterval(timer);
  }, [chatId, active, load]);
  return { changes, loaded, load };
}

function PlanLabel({ summary }) {
  if (summary.proposed) return <><span className="size-1.5 rounded-full bg-warn" />{t("پلن")}<span className="hidden font-normal lg:inline">{t("· منتظر تأیید")}</span></>;
  if (summary.active && !summary.finished && !summary.stale) return <>{t("پلن")} <bdi className="ltr hidden tabular-nums sm:inline">{num(summary.stepsDone)}/{num(summary.steps)}</bdi></>;
  return t("پلن");
}

/** Top of the chat: its body opens and closes the pane, its arrow lists every view with a pin. */
const LAYOUT_META = [
  { id: "tabs", Icon: Square, label: () => t("تب") },
  { id: "columns", Icon: Columns2, label: () => t("ستونی") },
  { id: "rows", Icon: Rows2, label: () => t("عمودی") },
  { id: "grid", Icon: LayoutGrid, label: () => t("شبکه") },
];

function NovaWorkspacePopover({ pane, dispatch, available, summary, counts = {}, layout, setLayout, terminalOpen, onToggleTerminal, trigger }) {
  const [menu, setMenu] = useState(false);
  const openTabs = pane.open ? pane.tabs.filter((id) => available.includes(id)) : [];
  const totalOpen = openTabs.length + (terminalOpen && !openTabs.includes("terminal") ? 1 : 0);

  const isViewOpen = (id) => openTabs.includes(id) || (id === "terminal" && terminalOpen);
  const toggleView = (id) => {
    if (id === "terminal" && terminalOpen && !openTabs.includes("terminal")) {
      onToggleTerminal?.();
      return;
    }
    dispatch({ type: "togglePanel", id });
  };

  return (
    <Popover.Root open={menu} onOpenChange={setMenu}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="end" dir={isRtl ? "rtl" : "ltr"} className="g-nova-ws-menu pop z-50 w-[256px] rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t("پنل‌ها")}</span>
            {totalOpen > 0 ? (
              <button
                type="button"
                className="text-[11px] text-muted-foreground transition hover:text-foreground"
                onClick={() => {
                  dispatch({ type: "close" });
                  if (terminalOpen) onToggleTerminal?.();
                  setMenu(false);
                }}
              >
                {t("بستن همه")}
              </button>
            ) : null}
          </div>
          <div className="space-y-0.5">
            {available.map((id) => {
              const { label, Icon } = VIEW[id];
              const active = isViewOpen(id);
              const isPlan = id === "plan";
              const extra = isPlan
                ? (summary?.proposed ? t("· منتظر تأیید") : counts.plan || "")
                : counts[id] || (id === "terminal" ? "Ctrl+`" : "");
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleView(id)}
                  aria-pressed={active}
                  className={`g-nova-ws-row flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-[13px] transition ${active ? "is-active text-foreground" : "text-foreground/80 hover:bg-muted/70"}`}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{label()}</span>
                  {extra ? <span className={`ms-1 shrink-0 text-[11px] tabular-nums ${isPlan && summary?.proposed ? "text-warn" : "text-muted-foreground"} ${id === "terminal" ? "font-mono opacity-70" : ""}`} dir={id === "terminal" ? "ltr" : undefined}>{extra}</span> : null}
                  <span className={`ms-auto flex size-4 shrink-0 items-center justify-center rounded-md border transition ${active ? "border-foreground bg-foreground text-background" : "border-foreground/30 bg-transparent"}`}>
                    {active ? <Check className="size-3 stroke-[2.5]" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="my-1.5 border-t border-border/60" />
          <div className="px-2 pb-1 pt-0.5 text-[11px] font-medium text-muted-foreground">{t("چیدمان")}</div>
          <div className="g-nova-layout-seg grid grid-cols-4 gap-1 px-1 pb-1" role="radiogroup" aria-label={t("چیدمان")}>
            {LAYOUT_META.map(({ id, Icon, label }) => {
              const selected = layout === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setLayout(id)}
                  className={`g-nova-layout-opt flex flex-col items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] transition ${selected ? "is-selected font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"}`}
                >
                  <Icon className="size-3.5" />
                  <span>{label()}</span>
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function PaneButton({ pane, dispatch, summary, available, counts = {}, layout = "grid", setLayout = () => {}, terminalOpen = false, onToggleTerminal = null }) {
  const nova = useLook() === "nova";
  const [menu, setMenu] = useState(false);
  const pinned = pane.pinned && available.includes(pane.pinned) ? pane.pinned : null;
  const Icon = pinned ? VIEW[pinned].Icon : PanelLeft;
  const open = pane.open;

  if (nova) {
    const openTabs = pane.open ? pane.tabs.filter((id) => available.includes(id)) : [];
    const totalOpen = openTabs.length + (terminalOpen && !openTabs.includes("terminal") ? 1 : 0);
    const TriggerIcon = totalOpen > 1 && layout !== "tabs"
      ? (LAYOUT_META.find((m) => m.id === layout)?.Icon || LayoutGrid)
      : PanelLeft;
    return (
      <NovaWorkspacePopover
        pane={pane}
        dispatch={dispatch}
        available={available}
        summary={summary}
        counts={counts}
        layout={layout}
        setLayout={setLayout}
        terminalOpen={terminalOpen}
        onToggleTerminal={onToggleTerminal}
        trigger={
          <button
            type="button"
            title={t("فضای کار")}
            aria-label={t("فضای کار")}
            aria-pressed={totalOpen > 0}
            className={`g-nova-ws-trigger press relative inline-flex size-7 items-center justify-center rounded-lg transition ${totalOpen > 0 ? "is-active" : ""}`}
          >
            <TriggerIcon className={`size-4 shrink-0 ${TriggerIcon === PanelLeft ? "rtl-mirror" : ""}`} />
            {summary?.proposed && !openTabs.includes("plan") ? <span className="absolute end-1 top-1 size-1.5 rounded-full bg-warn" /> : null}
          </button>
        }
      />
    );
  }

  return (
    <div className={`g-chip flex h-7 shrink-0 items-stretch rounded-lg border border-border/70 bg-muted/40 text-xs ${open ? "border-primary/30 bg-accent text-primary" : "text-foreground"}`}>
      <button type="button" className="flex items-center gap-1.5 rounded-s-lg px-2 font-medium hover:bg-foreground/10" onClick={() => dispatch({ type: "toggle" })} aria-pressed={open} title={open ? t("بستن پنل") : t("باز کردن پنل")}>
        <Icon className="size-3.5" />
        {pinned === "plan" ? <span className="flex items-center gap-1"><PlanLabel summary={summary} /></span> : (
          <span className="hidden items-center gap-1 sm:flex">{pinned ? VIEW[pinned].label() : t("نماها")}{pinned && counts[pinned] ? <bdi className="tabular-nums opacity-70">{counts[pinned]}</bdi> : null}</span>
        )}
        {pinned !== "plan" && summary.proposed ? <span className="size-1.5 rounded-full bg-warn" title={t("پلن منتظر تأیید است")} /> : null}
      </button>
      <Popover.Root open={menu} onOpenChange={setMenu}>
        <Popover.Trigger asChild>
          <button type="button" className={`hidden w-6 items-center justify-center rounded-e-lg border-s border-border/70 hover:bg-foreground/10 sm:flex ${open ? "border-primary/30" : "text-muted-foreground"}`} title={t("همهٔ نماها")} aria-label={t("همهٔ نماها")}>
            <ChevronDown className="size-3.5" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} dir={isRtl ? "rtl" : "ltr"} className="pop z-50 w-60 rounded-xl border bg-card p-1 text-sm text-foreground shadow-xl">
            {available.map((id) => {
              const { Icon: ViewIcon, label } = VIEW[id];
              const isPin = pane.pinned === id;
              const showing = pane.open && pane.tabs.includes(id);
              return (
                <div key={id} className="flex items-center gap-0.5">
                  <button type="button" className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start hover:bg-muted" onClick={() => { dispatch({ type: "tab", id }); setMenu(false); }}>
                    <ViewIcon className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{label()}</span>
                    {counts[id] ? <bdi className="text-xs tabular-nums text-muted-foreground">{counts[id]}</bdi> : null}
                    <span className="flex size-4 shrink-0 items-center justify-center text-primary">{showing ? <Check className="size-3.5" /> : null}</span>
                  </button>
                  <button type="button" className={`flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-muted ${isPin ? "text-primary" : "text-muted-foreground"}`} onClick={() => dispatch({ type: "pin", id })} aria-pressed={isPin} title={isPin ? t("برداشتن پین") : t("پین کردن")} aria-label={`${isPin ? t("برداشتن پین") : t("پین کردن")} ${label()}`}>
                    <Pin className={`size-3.5 ${isPin ? "fill-current" : ""}`} />
                  </button>
                </div>
              );
            })}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

function ViewTab({ id, pane, dispatch, full, nova = false }) {
  const { Icon, label } = VIEW[id];
  const active = pane.tab === id;
  const isPin = pane.pinned === id;
  if (nova) {
    return (
      <div className={`g-nova-pane-tab group relative flex h-full shrink-0 items-center text-[12.5px] ${active ? "is-active font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
        <button type="button" className={`flex h-full items-center gap-1.5 ${full ? "px-2.5" : "px-2"}`} onClick={() => dispatch({ type: "tab", id })} aria-pressed={active} title={label()} aria-label={label()}>
          <Icon className="size-[14px] shrink-0 opacity-85" />
          {full ? <span>{label()}</span> : null}
        </button>
        {!isPin && full ? (
          <button type="button" className={`me-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground ${active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70"}`} onClick={() => dispatch({ type: "closeTab", id })} title={`${t("بستن")} ${label()}`} aria-label={`${t("بستن")} ${label()}`}>
            <X className="size-3" />
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div className={`group relative flex h-8 shrink-0 items-center rounded-lg text-xs ${active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}>
      <button type="button" className={`flex h-8 items-center gap-1.5 rounded-lg ${full ? "px-2.5" : "px-2"} ${active ? "pe-1" : ""}`} onClick={() => dispatch({ type: "tab", id })} aria-pressed={active} title={label()} aria-label={label()}>
        <Icon className="size-4 shrink-0" />
        {full ? <span>{label()}</span> : null}
        {isPin && !active ? <Pin className="size-2.5 fill-current text-primary" /> : null}
      </button>
      {active ? (
        <button type="button" className={`flex size-[1.375rem] items-center justify-center rounded-md hover:bg-border ${isPin ? "me-1 text-primary" : "text-muted-foreground"}`} onClick={() => dispatch({ type: "pin", id })} aria-pressed={isPin} title={isPin ? t("برداشتن پین") : t("پین کردن: این نما اول می‌ماند و پنل با آن باز می‌شود")} aria-label={`${isPin ? t("برداشتن پین") : t("پین کردن")} ${label()}`}>
          <Pin className={`size-3 ${isPin ? "fill-current" : ""}`} />
        </button>
      ) : null}
      {!isPin && full ? (
        // A view not on screen shows its close on hover, over its own end, so the row never shifts.
        <button type="button" className={`flex size-[1.375rem] items-center justify-center rounded-md text-muted-foreground hover:bg-border ${active ? "me-1" : "absolute end-1 top-[0.3125rem] bg-border opacity-0 focus-visible:opacity-100 group-hover:opacity-100"}`} onClick={() => dispatch({ type: "closeTab", id })} title={`${t("بستن")} ${label()}`} aria-label={`${t("بستن")} ${label()}`}>
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

export function ChatPane({ chatId, chat = null, messages = null, pane, dispatch, available, plan, planProps = {}, todos = null, onSend, browserExists, sideProps, layout = "grid", setLayout = () => {}, terminalOpen = false, onToggleTerminal = null, onDockTerminal = null }) {
  const nova = useLook() === "nova";
  const mobile = useIsMobile(767);
  const [width, setWidth] = useState(() => (typeof localStorage === "undefined" ? null : read(WIDTH_KEY)) || 470);
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [menu, setMenu] = useState(false);

  const tabs = pane.tabs.filter((id) => available.includes(id));
  const tab = tabs.includes(pane.tab) ? pane.tab : tabs[0];
  const isMulti = nova && tabs.length >= 2;
  const isTiled = isMulti && layout !== "tabs" && !mobile;
  const missing = missingViews(pane, available);
  const summary = planSummary(plan);
  const close = () => dispatch({ type: "close" });

  useBackClose(mobile, close);

  const [terminalSeen, setTerminalSeen] = useState(pane.tab === "terminal" || tabs.includes("terminal"));
  useEffect(() => { if (pane.tab === "terminal" || tabs.includes("terminal")) setTerminalSeen(true); }, [pane.tab, tabs.length]);
  useEffect(() => { setTerminalSeen(pane.tab === "terminal" || tabs.includes("terminal")); }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const maxDesktopW = Math.max(380, Math.min(1080, winW - 420));
  const autoMinMulti = isTiled && (layout === "grid" || layout === "columns") ? Math.min(maxDesktopW, Math.max(560, Math.round(winW * 0.45))) : 360;
  const effectiveWidth = nova && isTiled ? Math.min(maxDesktopW, Math.max(width, autoMinMulti)) : Math.min(maxDesktopW, width);

  useEffect(() => {
    if (!dragging) return undefined;
    const onMove = (event) => {
      const moved = (event.clientX - drag.current.x) * (isRtl ? 1 : -1);
      setWidth(Math.min(Math.max(360, drag.current.width + moved), Math.round(window.innerWidth * 0.72)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); };
  }, [dragging]);
  useEffect(() => { if (!dragging) write(WIDTH_KEY, width); }, [dragging, width]);

  const novaAddBtn = nova ? (
    <NovaWorkspacePopover
      pane={pane}
      dispatch={dispatch}
      available={available}
      summary={summary}
      counts={{ plan: summary.active && !summary.finished && !summary.stale ? `${num(summary.stepsDone)}/${num(summary.steps)}` : "" }}
      layout={layout}
      setLayout={setLayout}
      terminalOpen={terminalOpen}
      onToggleTerminal={onToggleTerminal}
      trigger={
        <button type="button" className="g-icon-btn flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title={t("افزودن پنل")} aria-label={t("افزودن پنل")}>
          <Plus className="size-3.5" />
        </button>
      }
    />
  ) : null;

  const renderTileBody = (id) => {
    if (id === "plan") return <PlanPaneView {...planProps} messages={messages} todos={todos} />;
    if (id === "changes") return <ChangesView chatId={chatId} onSend={onSend} tile />;
    if (id === "terminal") return <Terminals key={chatId} chatId={chatId} />;
    if (id === "browser") return <BrowserPanel key={chatId} chatId={chatId} exists={browserExists} embedded tile onClose={close} />;
    if (id === "artifacts") return <Suspense fallback={null}><ArtifactsPanel key={chatId} chatId={chatId} /></Suspense>;
    if (id === "side") return <SidePanel {...sideProps} embedded />;
    return null;
  };

  const full = (id) => id === tab || id === pane.pinned || tabs.length <= 3;
  const novaSelfHeader = nova && !isMulti && (tab === "browser" || tab === "changes");

  return (
    <aside className={`chat-pane ${nova ? "g-nova-pane" : ""} fixed inset-0 z-40 flex min-w-0 flex-col bg-background md:relative md:inset-auto md:z-auto md:shrink-0 md:border-s`} style={{ width: !mobile ? effectiveWidth : undefined }} aria-label={t("پنل گفتگو")} dir={isRtl ? "rtl" : "ltr"}>
      <div
        role="separator"
        aria-orientation="vertical"
        title={t("کشیدن برای تغییر پهنا")}
        className={`absolute inset-y-0 start-0 z-10 hidden w-1.5 cursor-col-resize md:block ${nova ? "g-nova-splitter" : "hover:bg-primary/30"}`}
        onPointerDown={(e) => { drag.current = { x: e.clientX, width: effectiveWidth }; setDragging(true); e.preventDefault(); }}
      />
      {novaSelfHeader ? null : (
        <div className={`${nova ? "g-nova-pane-head flex h-[44px] shrink-0 items-center gap-1.5 border-b px-2.5 pt-[env(safe-area-inset-top)]" : "flex h-[3.25rem] shrink-0 items-center gap-0.5 border-b px-2 pt-[env(safe-area-inset-top)]"}`}>
          {nova ? (
            isMulti ? (
              <>
                {layout === "tabs" || mobile ? (
                  <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
                    {tabs.map((id) => {
                      const { label, Icon } = VIEW[id];
                      const active = id === tab;
                      return (
                        <div key={id} className={`g-nova-pane-tab group flex h-7 shrink-0 items-center rounded-lg text-[12.5px] ${active ? "is-active font-medium text-foreground" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"}`}>
                          <button type="button" className="flex h-7 items-center gap-1.5 px-2" onClick={() => dispatch({ type: "tab", id })}>
                            <Icon className="size-3.5 shrink-0" />
                            <span>{label()}</span>
                          </button>
                          <button type="button" className="me-1 flex size-4 items-center justify-center rounded opacity-60 hover:bg-background/60 hover:opacity-100" onClick={() => dispatch({ type: "removeTab", id })} title={t("بستن این پنل")} aria-label={t("بستن تب {name}", { name: label() })}>
                            <X className="size-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1">
                    <span className="truncate text-[13px] font-medium text-foreground">{t("فضای کار")}</span>
                    <span className="rounded-md bg-muted/70 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">{t("{n} پنل", { n: num(tabs.length) })}</span>
                  </div>
                )}
                <div className="g-nova-layout-inline hidden items-center gap-0.5 rounded-lg p-0.5 md:inline-flex" role="radiogroup" aria-label={t("چیدمان")}>
                  {LAYOUT_META.map(({ id, Icon, label }) => {
                    const selected = layout === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        title={label()}
                        aria-label={label()}
                        onClick={() => setLayout(id)}
                        className={`flex size-6 items-center justify-center rounded-md transition ${selected ? "is-selected text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        <Icon className="size-3.5" />
                      </button>
                    );
                  })}
                </div>
                {novaAddBtn}
                <button type="button" className="g-icon-btn flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={close} title={t("بستن پنل")} aria-label={t("بستن پنل")}>
                  <X className="size-4" />
                </button>
              </>
            ) : (
              <>
                {(() => { const V = VIEW[tab]; return V ? <><V.Icon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate text-[13.5px] font-medium text-foreground">{V.label()}</span></> : null; })()}
                <span className="ms-auto flex items-center gap-0.5">
                  {tab === "terminal" && onDockTerminal && !mobile ? (
                    <button type="button" className="g-icon-btn flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onDockTerminal} title={t("انتقال به پایین چت")} aria-label={t("انتقال به پایین چت")}>
                      <PanelBottom className="size-3.5" />
                    </button>
                  ) : null}
                  {novaAddBtn}
                  <button type="button" className="g-icon-btn flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={close} title={t("بستن پنل")} aria-label={t("بستن پنل")}>
                    <X className="size-4" />
                  </button>
                </span>
              </>
            )
          ) : (
            <>
              {tabs.map((id) => <ViewTab key={id} id={id} pane={pane} dispatch={dispatch} full={full(id)} nova={nova} />)}
              {missing.length ? (
                <Popover.Root open={menu} onOpenChange={setMenu}>
                  <Popover.Trigger asChild>
                    <button type="button" className="g-icon-btn flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title={t("افزودن نما")} aria-label={t("افزودن نما")}>
                      <Plus className="size-4" />
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content align="start" sideOffset={6} dir={isRtl ? "rtl" : "ltr"} className="pop z-50 w-48 rounded-xl border bg-card p-1 text-sm shadow-xl">
                      {missing.map((id) => {
                        const { Icon, label } = VIEW[id];
                        return (
                          <button key={id} type="button" className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-start hover:bg-muted" onClick={() => { dispatch({ type: "tab", id }); setMenu(false); }}>
                            <Icon className="size-4 shrink-0" /><span>{label()}</span>
                          </button>
                        );
                      })}
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              ) : null}
              <button type="button" className="g-icon-btn ms-auto flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={close} title={t("بستن پنل")} aria-label={t("بستن پنل")}>
                <X className="size-4" />
              </button>
            </>
          )}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {isTiled ? (
          <div className={`g-nova-ws-grid is-${layout} min-h-0 flex-1`} data-count={tabs.length}>
            {tabs.map((id) => {
              const meta = VIEW[id];
              const TileIcon = meta.Icon;
              return (
                <section key={id} className="g-nova-ws-tile flex min-h-0 min-w-0 flex-col overflow-hidden" aria-label={meta.label()}>
                  <div className="g-nova-tile-head flex h-[32px] shrink-0 items-center gap-1.5 border-b px-2.5">
                    <TileIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-[12px] font-medium text-foreground/90">{meta.label()}</span>
                    <span className="ms-auto flex items-center gap-0.5">
                      {id === "terminal" && onDockTerminal ? (
                        <button type="button" className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onDockTerminal} title={t("انتقال به پایین چت")} aria-label={t("انتقال به پایین چت")}>
                          <PanelBottom className="size-3" />
                        </button>
                      ) : null}
                      <button type="button" className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => { dispatch({ type: "tab", id }); setLayout("tabs"); }} title={t("بزرگ‌نمایی", { ctx: "panel" })} aria-label={t("بزرگ‌نمایی", { ctx: "panel" })}>
                        <Maximize2 className="size-3" />
                      </button>
                      <button type="button" className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => dispatch({ type: "removeTab", id })} title={t("بستن این پنل")} aria-label={t("بستن تب {name}", { name: meta.label() })}>
                        <X className="size-3" />
                      </button>
                    </span>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    {renderTileBody(id)}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <>
            {tab === "plan" ? <PlanPaneView {...planProps} messages={messages} todos={todos} /> : null}
            {tab === "changes" ? <ChangesView chatId={chatId} onSend={onSend} onClose={nova ? close : null} extraAction={novaSelfHeader ? novaAddBtn : null} /> : null}
            {terminalSeen ? <div className={tab === "terminal" ? "flex min-h-0 flex-1 flex-col" : "hidden"}><Terminals key={chatId} chatId={chatId} /></div> : null}
            {tab === "browser" ? <BrowserPanel key={chatId} chatId={chatId} exists={browserExists} embedded onClose={close} extraAction={novaSelfHeader ? novaAddBtn : null} /> : null}
            {tab === "artifacts" ? <Suspense fallback={null}><ArtifactsPanel key={chatId} chatId={chatId} /></Suspense> : null}
            {tab === "side" ? <SidePanel {...sideProps} embedded /> : null}
          </>
        )}
        {dragging ? <div className="absolute inset-0 cursor-col-resize" /> : null}
      </div>
    </aside>
  );
}

function ChangesView({ chatId, onSend, onClose = null, tile = false, extraAction = null }) {
  const nova = useLook() === "nova";
  const { changes, loaded, load } = useChanges(chatId, true);
  const [picked, setPicked] = useState(null);
  const [diff, setDiff] = useState(null);
  const files = changes?.files || [];
  const current = files.some((f) => f.path === picked) ? picked : files[0]?.path || null;
  // Asked again when the file's numbers change: the agent may be editing it right now.
  const stamp = files.find((f) => f.path === current);
  const stampKey = stamp ? `${stamp.add}/${stamp.del}` : "";
  useEffect(() => {
    setDiff(null);
    if (!current) return undefined;
    let alive = true;
    api(`/api/chats/${chatId}/changes/file?path=${encodeURIComponent(current)}`).then((data) => alive && setDiff(data), () => alive && setDiff({ failed: true }));
    return () => { alive = false; };
  }, [chatId, current, stampKey]);
  if (!loaded) return <div className="flex flex-1 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;
  if (!changes) return (
    <>
      {onClose ? (
        <div className="g-nova-changes-bar flex h-[44px] shrink-0 items-center gap-1 border-b px-3">
          {(() => { const I = VIEW.changes.Icon; return <I className="size-4 text-muted-foreground" />; })()}
          <span className="ms-1 text-[13.5px] font-medium text-foreground">{t("تغییرات")}</span>
          <span className="ms-auto flex items-center gap-0.5">
            {extraAction}
            <button type="button" className="g-icon-btn flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClose} title={t("بستن پنل")} aria-label={t("بستن پنل")}><X className="size-4" /></button>
          </span>
        </div>
      ) : null}
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center text-sm text-muted-foreground">
        {nova ? <NovaMascot size={46} mood="curious" /> : null}
        <p className="max-w-xs leading-6">{t("این گفتگو پوشهٔ کد ندارد. وقتی ایجنت روی یک ریپو کار کند، تغییراتش همین‌جا می‌آید.")}</p>
      </div>
    </>
  );
  return (
    <>
      <div className={`g-nova-changes-bar flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1 text-xs ${tile ? "min-h-[36px]" : "min-h-[44px]"}`}>
        <bdi className="ltr max-w-40 truncate rounded-md bg-muted/60 px-2 py-0.5 font-mono text-[11px]">{changes.branch}</bdi>
        <span className="tabular-nums text-muted-foreground">{t("{n} فایل", { n: num(files.length) })}</span>
        <bdi className="ltr font-mono text-[11.5px] tabular-nums"><span className="text-ok">+{changes.add}</span> <span className="text-bad">−{changes.del}</span></bdi>
        <span className="ms-auto flex items-center gap-1">
          <button type="button" className="g-icon-btn rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={load} title={t("تازه کردن")} aria-label={t("تازه کردن")}><RefreshCw className="size-3.5" /></button>
          {files.length ? <button type="button" className="press rounded-lg border px-2 py-1 text-xs font-medium hover:bg-muted" onClick={() => onSend(t("تغییرات این گفتگو را کامیت کن."))}>{t("کامیت")}</button> : null}
          {files.length ? <button type="button" className="press rounded-lg bg-primary px-2 py-1 text-xs font-medium text-primary-foreground" onClick={() => onSend(t("برای تغییرات این گفتگو MR باز کن."))}>{t("باز کردن MR")}</button> : null}
          {extraAction}
          {onClose ? <button type="button" className="g-icon-btn flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClose} title={t("بستن پنل")} aria-label={t("بستن پنل")}><X className="size-4" /></button> : null}
        </span>
      </div>
      {files.length ? (
        <>
          <div className="g-nova-diff-files scrollbar-thin max-h-[34%] shrink-0 overflow-y-auto border-b" dir="ltr">
            {files.map((file) => {
              const slash = file.path.lastIndexOf("/");
              const dir = slash > -1 ? file.path.slice(0, slash + 1) : "";
              const base = slash > -1 ? file.path.slice(slash + 1) : file.path;
              const badge = file.status === "new" ? "A" : file.status === "deleted" ? "D" : "M";
              return (
                <button key={file.path} type="button" className={`g-nova-diff-file flex h-8 w-full items-center gap-2 border-b border-border/40 px-3 text-left font-mono text-[12px] last:border-b-0 ${file.path === current ? "is-active bg-accent" : "hover:bg-muted"}`} onClick={() => setPicked(file.path)}>
                  <span className={`flex size-4 shrink-0 items-center justify-center rounded text-[10px] font-semibold ${badge === "A" ? "bg-ok/15 text-ok" : badge === "D" ? "bg-bad/15 text-bad" : "bg-warn/15 text-warn"}`}>{badge}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {dir ? <span className="text-muted-foreground">{dir}</span> : null}
                    <span className="font-medium text-foreground">{base}</span>
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums">{file.status === "new" ? <span className="text-ok">+{file.add}</span> : <><span className="text-ok">+{file.add}</span> <span className="text-bad">−{file.del}</span></>}</span>
                </button>
              );
            })}
          </div>
          <div className="g-nova-diff-body scrollbar-thin min-h-0 flex-1 overflow-auto py-2 font-mono text-[12px] leading-[1.6]" dir="ltr">
            {diff?.failed ? <p className="px-3 text-muted-foreground" dir="auto">{t("این فایل خوانده نشد.")}</p> : null}
            {diff && !diff.failed && !diffRows(diff.diff).length ? <p className="px-3 text-muted-foreground" dir="auto">{t("فایل باینری است یا متنی برای نمایش ندارد.")}</p> : null}
            {diff && !diff.failed ? diffRows(diff.diff).map((row, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <div key={i} className={`whitespace-pre-wrap break-words px-3 ${row.kind === "add" ? "g-nova-diff-add bg-ok/15" : row.kind === "del" ? "g-nova-diff-del bg-bad/15" : row.kind === "hunk" ? "g-nova-diff-hunk my-1 py-1 text-muted-foreground" : ""}`}>{row.text || " "}</div>
            )) : null}
            {diff?.truncated ? <p className="px-3 pt-2 text-muted-foreground" dir="auto">{t("این فایل بلند است و فقط اولش نشان داده شد.")}</p> : null}
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center text-sm text-muted-foreground">
          {nova ? <NovaMascot size={46} mood="curious" /> : null}
          <p>{t("این گفتگو هنوز چیزی را تغییر نداده است.")}</p>
        </div>
      )}
    </>
  );
}

function Terminals({ chatId }) {
  const [{ tabs, current }, setTermTabs] = useTermTabs(chatId);
  const setCurrent = (id) => setTermTabs({ tabs, current: id });
  const add = () => { const id = Math.max(...tabs) + 1; setTermTabs({ tabs: [...tabs, id], current: id }); };
  const close = (id) => {
    const rest = tabs.filter((x) => x !== id);
    setTermTabs({ tabs: rest, current: current === id ? rest[rest.length - 1] : current });
  };
  return (
    <>
      <div className="g-nova-term-tabs flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2">
        {tabs.map((id) => (
          <div key={id} className={`flex h-7 shrink-0 items-center rounded-md text-xs ${id === current ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted"}`}>
            <button type="button" className="h-7 px-2.5" onClick={() => setCurrent(id)}>{t("ترمینال {n}", { n: num(id) })}</button>
            {tabs.length > 1 ? <button type="button" className="me-1 flex size-5 items-center justify-center rounded hover:bg-border" onClick={() => close(id)} aria-label={t("بستن ترمینال {n}", { n: num(id) })}><X className="size-3" /></button> : null}
          </div>
        ))}
        <button type="button" className="g-icon-btn flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={add} title={t("ترمینال تازه")} aria-label={t("ترمینال تازه")}><Plus className="size-4" /></button>
      </div>
      {tabs.map((id) => (
        <div key={id} className={id === current ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <Terminal session={`${chatId}:${id}`} path={`/api/chats/${chatId}/terminal`} startCwd="" intro={t("ترمینال این گفتگو، در پوشهٔ همین چت. هر دستور تا ۲ دقیقه اجرا می‌شود.")} />
        </div>
      ))}
    </>
  );
}

export function NovaBottomTerminal({ chatId, open, onClose, onMoveToWorkspace = null }) {
  const [height, setHeight] = useState(() => {
    try { return Number(localStorage.getItem("griffin.nova.termHeight")) || 250; } catch { return 250; }
  });
  const [{ tabs, current }, setTermTabs] = useTermTabs(chatId);
  const setCurrent = (id) => setTermTabs({ tabs, current: id });
  const [dragging, setDragging] = useState(false);
  const drag = useRef(null);

  useEffect(() => {
    if (!dragging) return undefined;
    const onMove = (e) => {
      const next = Math.min(Math.max(150, drag.current.h + (drag.current.y - e.clientY)), Math.round(window.innerHeight * 0.62));
      setHeight(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); };
  }, [dragging]);

  useEffect(() => {
    if (!dragging) { try { localStorage.setItem("griffin.nova.termHeight", String(height)); } catch {} }
  }, [dragging, height]);

  const add = () => { const id = Math.max(...tabs) + 1; setTermTabs({ tabs: [...tabs, id], current: id }); };
  const closeTab = (id) => {
    const rest = tabs.filter((x) => x !== id);
    if (!rest.length) { onClose(); return; }
    setTermTabs({ tabs: rest, current: current === id ? rest[rest.length - 1] : current });
  };

  if (!open || !chatId) return null;
  return (
    <section
      className="g-nova-bottom-term relative flex shrink-0 flex-col border-t"
      style={{ height }}
      aria-label={t("ترمینال")}
      dir={isRtl ? "rtl" : "ltr"}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        title={t("کشیدن برای تغییر ارتفاع")}
        className="g-nova-vsplitter absolute inset-x-0 top-0 z-10 h-1.5 cursor-row-resize"
        onPointerDown={(e) => { drag.current = { y: e.clientY, h: height }; setDragging(true); e.preventDefault(); }}
      />
      <div className="g-nova-term-tabs flex h-[34px] shrink-0 items-center gap-1 overflow-x-auto border-b px-2.5">
        {tabs.map((id) => (
          <div key={id} className={`flex h-6 shrink-0 items-center rounded-md text-[12px] ${id === current ? "bg-white/10 font-medium text-white" : "text-white/55 hover:bg-white/5 hover:text-white/85"}`}>
            <button type="button" className="h-6 px-2.5" onClick={() => setCurrent(id)}>{t("ترمینال {n}", { n: num(id) })}</button>
            {tabs.length > 1 ? <button type="button" className="me-1 flex size-4 items-center justify-center rounded hover:bg-white/15" onClick={() => closeTab(id)} aria-label={t("بستن ترمینال {n}", { n: num(id) })}><X className="size-3" /></button> : null}
          </div>
        ))}
        <button type="button" className="flex size-6 shrink-0 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white" onClick={add} title={t("ترمینال تازه")} aria-label={t("ترمینال تازه")}><Plus className="size-3.5" /></button>
        <span className="ms-auto flex items-center gap-0.5">
          {onMoveToWorkspace ? <button type="button" className="flex size-6 shrink-0 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white" onClick={onMoveToWorkspace} title={t("انتقال به فضای کار")} aria-label={t("انتقال به فضای کار")}><LayoutGrid className="size-3.5" /></button> : null}
          <button type="button" className="flex size-6 shrink-0 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white" onClick={onClose} title={t("بستن ترمینال")} aria-label={t("بستن ترمینال")}><X className="size-3.5" /></button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {tabs.map((id) => (
          <div key={id} className={id === current ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <Terminal session={`${chatId}:${id}`} path={`/api/chats/${chatId}/terminal`} startCwd="" intro={t("ترمینال این گفتگو، در پوشهٔ همین چت. هر دستور تا ۲ دقیقه اجرا می‌شود.")} />
          </div>
        ))}
        {dragging ? <div className="absolute inset-0 cursor-row-resize" /> : null}
      </div>
    </section>
  );
}

export const paneViews = (hasSide) => PANE_VIEWS.filter((id) => id !== "side" || hasSide);
