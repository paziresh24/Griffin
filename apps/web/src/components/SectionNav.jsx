import { NovaMascot } from "./NovaMascot.jsx";
import { useBackClose } from "../lib/back-stack.js";
// Where the sections (تلگرام، جاب، حادثه‌ها، …) sit, one choice in Settings → «ظاهر» (ui-prefs.js navStyle;
// owner 2026-10-24 after a colleague's «اینا اینجا جاش نیست»: «همه حالات رو اضافه کن… برای بقیه به شکل فعلی بمونه»):
//   list     — rows under «جدید» (or one row of icons, flag navIcons): as before, the default.
//   launcher — one grid button in the sidebar's header; a section pinned there also gets its row.
//   rail     — a thin column of icons on the far edge of the screen, kept open or folded to a handle
//              that opens while the pointer is on it (a colleague's choice). On a phone the rows stay.
//   menu     — inside the user menu, and Ctrl/⌘+K finds one by name.
// The items, their order (dragged, drag.js) and the active one are the same in all of them.
import { useEffect, useRef, useState } from "react";
import { Dialog, Popover } from "radix-ui";
import { Command } from "cmdk";
import { AlarmClock, ChevronUp, Command as CommandIcon, Grip, Loader2, MessageCircle, MessageSquare, Moon, PanelLeftClose, Pin, PinOff, Plus, Radar, Search, Settings2, Sparkles, Store, Sun, TerminalSquare, Users } from "lucide-react";
import { orderNav } from "../drag.js";
import { moduleNavItems, sectionOn } from "../modules.js";
import { isMember } from "../auth-me.js";
import { useModuleBadges, useModuleList, useModuleRoute } from "../module-hooks.js";
import { badgeText } from "../chat-tools.js";
import { NAV_ITEMS, setUiPrefs, useLook, useUiPrefs } from "../ui-prefs.js";
import { isPlainClick } from "../sidebar-width.js";
import { navigate } from "../api.js";
import { foldText } from "../chat-list.js";
import { focusText } from "../focus.js";
import { useChatSearch } from "./ChatSearch.jsx";
import { MODULE_ICONS } from "./ModulePage.jsx";
import { useNavDrag } from "./SidebarDrag.jsx";
import { locale, num, t, isRtl } from "../i18n.js";

export const NAV_TARGETS = {
  telegram: { section: "telegram", icon: MessageCircle, path: "/telegram" },
  jobs: { section: "job", icon: AlarmClock, path: "/jobs" },
  incidents: { section: "ops", icon: Radar, path: "/incidents" },
  peers: { section: "peer", icon: Users, path: "/peers" },
  workbench: { section: "workbench", icon: TerminalSquare, path: "/workbench" },
};

/** The number beside a section's name (servers that need a look…): nothing for zero. */
export function NavCount({ count, className = "" }) {
  if (!badgeText(count)) return null;
  return <span className={`g-badge ms-auto shrink-0 rounded-full bg-warn px-1.5 text-[10px] leading-4 text-background ${className}`} aria-label={t("{badge} مورد نیاز به توجه", { badge: num(count) })}>{badgeText(count)}</span>;
}

/** The chosen place; anything unknown (an older or newer page's value) is the default list. */
export const navStyleOf = (flags) => (["launcher", "rail", "menu"].includes(flags?.navStyle) ? flags.navStyle : "list");

/** Every section that is on, in the dragged order, with what the owner hid and how to reorder. */
export function useSections() {
  const member = isMember();
  const { flags } = useUiPrefs();
  const moduleRoute = useModuleRoute();
  const moduleList = useModuleList();
  // The pages modules add (modules/, docs/modules.md), after the core sections.
  const hasBadge = (moduleList || []).some((m) => (m.pages || []).some((p) => p.badge));
  const badges = useModuleBadges(hasBadge);
  const moduleItems = moduleNavItems(moduleList).map((i) => ({ ...i, icon: MODULE_ICONS[i.icon] || MODULE_ICONS.puzzle, section: `m:${i.module}:${i.page}`, badge: badges[`${i.module}:${i.page}`] || 0 }));
  // The core sections are modules too (modules/telegram, …): one that is off here is not offered.
  // A member (centralized install) has their own jobs and nothing else of the owner's sections.
  const items = member ? NAV_ITEMS.filter((item) => item.id === "jobs" && (moduleList || []).some((m) => m.id === "jobs")).map((item) => ({ ...item, ...NAV_TARGETS[item.id] })) : orderNav([...NAV_ITEMS.filter((item) => sectionOn(moduleList, item.id)).map((item) => ({ ...item, ...NAV_TARGETS[item.id] })), ...moduleItems], flags.navOrder);
  return {
    flags,
    items,
    ids: items.map((item) => item.id),
    // A member's few sections are never tucked behind «بیشتر» by the owner's preset.
    hidden: member ? [] : flags.navHidden || [],
    moduleSection: moduleRoute ? `m:${moduleRoute.module}:${moduleRoute.page}` : null,
    reorder: (navOrder) => setUiPrefs({ flags: { navOrder } }),
  };
}

/** The section on screen, from the address, for the parts outside the sidebar (rail, menu). */
function useHashSection() {
  const read = () => {
    const hash = window.location.hash.replace(/^#/, "");
    return Object.values(NAV_TARGETS).find((t) => hash === t.path || hash.startsWith(`${t.path}/`))?.section || null;
  };
  const [section, setSection] = useState(read);
  useEffect(() => {
    const on = () => setSection(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return section;
}

const goTo = (path) => {
  window.location.hash = path;
};
export const openMarket = () => {
  goTo("/settings/market");
};

// A section as a drag handle and drop place: dropped on another, it takes that place (drag.js).
export function NavSlot({ id, ids, onOrder, horizontal = false, className = "", children }) {
  const drag = useNavDrag({ id, ids, onOrder, horizontal });
  return <div className={`g-drop rounded-lg ${horizontal ? "inline-flex" : ""} ${className}`} {...drag}>{children}</div>;
}

// A plain click stays in this tab; middle-click and Ctrl+click open another (a real link).
const linkClick = (path, onGo) => (event) => {
  if (!isPlainClick(event)) return;
  event.preventDefault();
  onGo(path);
};

/** A pinned section's row under «جدید» in the launcher layout: compact, with its own unpin on hover. */
export function PinnedRow({ item, active, onGo, onUnpin }) {
  const Icon = item.icon;
  return (
    <a
      href={`#${item.path}`}
      onClick={linkClick(item.path, onGo)}
      aria-current={active ? "page" : undefined}
      className={`g-sn-pinned g-nav-row flex w-full items-center gap-2.5 rounded-lg px-3 py-[5px] text-[13px] ${active ? "bg-primary/12 text-primary" : "text-foreground/80 hover:bg-muted/70 hover:text-foreground"}`}
    >
      <Icon className="size-[15px] shrink-0" />
      <span>{item.label}</span>
      <NavCount count={item.badge} />
      <button
        type="button"
        className="g-sn-row-unpin"
        data-no-drag=""
        title={t("برداشتن سنجاق")}
        aria-label={t("برداشتن سنجاق {label}", { label: item.label })}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onUnpin(item.id);
        }}
      >
        <PinOff className="size-[13px]" />
      </button>
    </a>
  );
}

/** «لانچر»: a grid button beside the agent picker; every section in it, each with a pin for its row under «جدید». */
export function NavLauncher({ go, activeSection }) {
  const [open, setOpen] = useState(false);
  const { items, ids, hidden, moduleSection, reorder } = useSections();
  const active = moduleSection || activeSection;
  const pick = (path) => {
    setOpen(false);
    go(path);
  };
  const pinnedCount = items.filter((i) => !hidden.includes(i.id)).length;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="press flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground" aria-label={t("بخش‌ها")} title={t("بخش‌ها")}>
          <Grip className="size-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} collisionPadding={12} dir={isRtl ? "rtl" : "ltr"} className="g-sn-launcher pop z-50 rounded-xl border bg-card shadow-xl" aria-label={t("بخش‌ها")}>
          <div className="g-sn-pop-title">
            {t("بخش‌ها")}
            <span className="hint"><Pin className="size-[11px]" /> {t("= همیشه زیر «جدید»")}</span>
          </div>
          <div className="g-sn-grid">
            {items.map((item) => {
              const Icon = item.icon;
              const pinned = !hidden.includes(item.id);
              return (
                <NavSlot key={item.id} id={item.id} ids={ids} onOrder={reorder} horizontal className="!flex">
                  <div className="g-sn-tile w-full" data-active={active === item.section ? "" : undefined}>
                    <a href={`#${item.path}`} onClick={linkClick(item.path, pick)} className="g-sn-tile-main" aria-current={active === item.section ? "page" : undefined}>
                      <span className="g-sn-tile-ic relative"><Icon className="size-5" /><NavCount count={item.badge} className="!absolute -end-2 -top-2 !ms-0" /></span>
                      <span className="g-sn-tile-label">{item.label}</span>
                    </a>
                    <button
                      type="button"
                      className="g-sn-tile-pin"
                      data-no-drag=""
                      aria-pressed={pinned}
                      title={pinned ? t("برداشتن از زیر «جدید»") : t("سنجاق زیر «جدید»")}
                      aria-label={pinned ? t("برداشتن {label} از زیر «جدید»", { label: item.label }) : t("سنجاق {label} زیر «جدید»", { label: item.label })}
                      onClick={() => setUiPrefs({ flags: { navHidden: pinned ? [...hidden, item.id] : hidden.filter((x) => x !== item.id) } })}
                    >
                      <Pin className="size-3" />
                    </button>
                  </div>
                </NavSlot>
              );
            })}
            <div className="g-sn-tile g-sn-tile-store">
              <button type="button" className="g-sn-tile-main" onClick={() => { setOpen(false); openMarket(); }}>
                <span className="g-sn-tile-ic"><Store className="size-5" /></span>
                <span className="g-sn-tile-label">{t("بازارچه")}<br />{t("بخش‌های بیشتر")}</span>
              </button>
            </div>
          </div>
          <div className="g-sn-pop-foot">{pinnedCount ? t("{toLocaleString} بخش سنجاق شده", { toLocaleString: pinnedCount.toLocaleString(locale) }) : t("هیچ بخشی سنجاق نشده؛ بالای فهرست فقط «جدید» است.")}</div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * «نوار کناری»: on a computer, a column of section icons on the far edge (the left, in Persian). Kept
 * open (railPinned) it takes 48px; folded it is a small tab in the middle of the edge that opens the
 * rail over the page while the pointer rests on it (or on a click) and folds when the pointer leaves.
 */
export function NavRail() {
  const { flags, items, ids, moduleSection, reorder } = useSections();
  const hashSection = useHashSection();
  const active = moduleSection || hashSection;
  const pinned = Boolean(flags.railPinned);
  const [peek, setPeek] = useState(false);
  const openTimer = useRef(null);
  const closeTimer = useRef(null);
  useEffect(() => () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  }, []);
  // A rail opened over the page folds a moment after the pointer leaves it. Watched on the document:
  // it appears under a pointer that has not moved yet, so its own mouseleave may never fire.
  useEffect(() => {
    if (!peek) return undefined;
    const onMove = (event) => {
      const box = document.querySelector(".g-sn-rail[data-floating]")?.getBoundingClientRect();
      if (!box) return;
      const inside = event.clientX >= box.left - 4 && event.clientX <= box.right + 4 && event.clientY >= box.top && event.clientY <= box.bottom;
      if (inside) clearTimeout(closeTimer.current);
      else if (!closeTimer.current) closeTimer.current = setTimeout(() => {
        closeTimer.current = null;
        setPeek(false);
      }, 400);
    };
    document.addEventListener("mousemove", onMove);
    return () => {
      document.removeEventListener("mousemove", onMove);
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    };
  }, [peek]);
  if (navStyleOf(flags) !== "rail") return null;
  const go = (path) => {
    goTo(path);
    setPeek(false);
  };
  const rail = (floating) => (
    <nav aria-label={t("بخش‌ها")} className="g-sn-rail hidden md:flex" data-floating={floating ? "" : undefined}>
      <div className="g-sn-rail-group">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <NavSlot key={item.id} id={item.id} ids={ids} onOrder={reorder}>
              <a href={`#${item.path}`} onClick={linkClick(item.path, go)} aria-current={active === item.section ? "page" : undefined} aria-label={item.label} data-tip={item.label} className="g-sn-rail-btn g-sn-tip g-sn-tip-side">
                <Icon className="size-[18px]" />
                {item.badge > 0 ? <span className="absolute end-0.5 top-0.5 size-2 rounded-full bg-warn" aria-hidden /> : null}
              </a>
            </NavSlot>
          );
        })}
      </div>
      <div className="g-sn-rail-group g-sn-rail-foot">
        <button type="button" onClick={() => { setPeek(false); openMarket(); }} data-faint="" data-tip={t("بازارچه · بخش‌های بیشتر")} aria-label={t("بازارچه: بخش‌های بیشتر")} className="g-sn-rail-btn g-sn-tip g-sn-tip-side">
          <Store className="size-[18px]" />
        </button>
        <div className="g-sn-rail-sep" />
        <button
          type="button"
          onClick={() => {
            setUiPrefs({ flags: { railPinned: !pinned } });
            setPeek(false);
          }}
          data-tip={pinned ? t("جمع کردن نوار (با موس روی لبه باز می‌شود)") : t("ثابت نگه داشتن نوار")}
          aria-label={pinned ? t("جمع کردن نوار بخش‌ها") : t("ثابت نگه داشتن نوار بخش‌ها")}
          className={`g-sn-rail-btn g-sn-tip g-sn-tip-side ${pinned ? "" : "!text-primary"}`}
        >
          {pinned ? <PanelLeftClose className="size-[17px] rtl:-scale-x-100" /> : <Pin className="size-[17px]" />}
        </button>
      </div>
    </nav>
  );
  if (pinned) return rail(false);
  return (
    <>
      {peek ? null : (
        <button
          type="button"
          className="g-sn-rail-handle hidden md:grid"
          title={t("بخش‌ها (موس را نگه دارید یا کلیک کنید)")}
          aria-label={t("باز کردن نوار بخش‌ها")}
          onClick={() => setPeek(true)}
          onMouseEnter={() => {
            clearTimeout(openTimer.current);
            openTimer.current = setTimeout(() => setPeek(true), 150);
          }}
          onMouseLeave={() => clearTimeout(openTimer.current)}
        >
          <ChevronUp className="size-3 -rotate-90 rtl:rotate-90" />
        </button>
      )}
      {peek ? rail(true) : null}
    </>
  );
}

/** «داخل منوی کاربر»: the sections as menu rows under «بخش‌ها»; `onPick` closes the menu that holds them. */
export function SectionMenuItems({ onPick, rowClass, iconClass = "size-4 text-muted-foreground" }) {
  const { flags, items, moduleSection } = useSections();
  const hashSection = useHashSection();
  if (navStyleOf(flags) !== "menu") return null;
  const active = moduleSection || hashSection;
  return (
    <>
      <div className="g-sn-menu-label">{t("بخش‌ها")}</div>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button key={item.id} type="button" className={`g-sn-menu-row ${rowClass}`} aria-current={active === item.section ? "page" : undefined} onClick={() => { onPick?.(); goTo(item.path); }}>
            <Icon className={iconClass} />
            <span>{item.label}</span>
            <NavCount count={item.badge} />
          </button>
        );
      })}
      <button type="button" className={`${rowClass} !text-xs text-muted-foreground`} onClick={() => { onPick?.(); openMarket(); }}>
        <Store className="size-3.5 text-muted-foreground" />
        <span>{t("بازارچه · بخش‌های بیشتر")}</span>
      </button>
      <div className="my-1 border-t" />
    </>
  );
}

/** The last line of the user menu while the sections live there: Ctrl+K reaches them from anywhere. */
export function SectionMenuFoot() {
  const { flags } = useSections();
  if (navStyleOf(flags) !== "menu") return null;
  return (
    <div className="g-sn-menu-foot">
      <CommandIcon className="size-3" /> {t("از هر جا:")} <kbd className="g-sn-kbd">Ctrl K</kbd>
    </div>
  );
}

const PALETTE_EVENT = "griffin:sections-palette";
export const openSearchPalette = () => window.dispatchEvent(new Event(PALETTE_EVENT));
/** «Ctrl K» in the search box while the sections live in the user menu: opens the palette. */
export function PaletteKey() {
  const { flags } = useSections();
  if (navStyleOf(flags) !== "menu") return null;
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(PALETTE_EVENT))} title={t("رفتن به هر بخش یا گفتگو")} aria-label={t("رفتن به هر بخش یا گفتگو")} className="flex shrink-0 items-center rounded-md px-1 py-0.5 hover:[&>kbd]:text-foreground">
      <kbd className="g-sn-kbd">Ctrl K</kbd>
    </button>
  );
}

/** Ctrl/⌘+K while the sections live in the user menu: a section, a chat (by title) or a command, by name. */
export function SectionsPalette({ chats = [], onNewChat = null, theme = "dark", onTheme = null }) {
  const { flags, items } = useSections();
  const nova = useLook() === "nova";
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  useBackClose(open, () => setOpen(false));
  // The sidebar's own search (ChatSearch.jsx): words in messages (with their snippet) and the descriptive one.
  const search = useChatSearch(open ? query : "", { delay: 180 });
  const on = true; // Ctrl/⌘+K works across ALL skins & nav styles!
  useEffect(() => {
    if (!on) return undefined;
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.code !== "KeyK" && event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setOpen((v) => !v);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, onOpen);
    };
  }, [on]);
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const describing = search.describing;
  const runDescribe = () => search.describe();
  const describedHits = search.described ? search.hits || [] : [];
  const remoteHits = !search.described ? search.hits || [] : [];
  if (!on) return null;
  const close = () => setOpen(false);
  const q = query.trim();
  // cmdk's own filter is off (shouldFilter={false}): it filtered the server's hits a second time by
  // their visible label, so a chat found by its messages vanished. Titles, sections and commands are
  // matched here instead, folded like the sidebar's (yeh/kaf, the half-space left out).
  const fold = (s) => foldText(String(s || "").replace(/‌/g, ""));
  const qFold = fold(q);
  const matches = (...texts) => !q || texts.some((s) => fold(s).includes(qFold));
  const found = q
    ? chats.filter((c) => !c.sideOf && matches(c.title)).slice(0, 10)
    : chats.filter((c) => !c.sideOf && !c.archived).slice(0, 10);
  const seen = new Set(found.map((c) => c.id));
  const extraHits = remoteHits.filter((h) => !seen.has(h.chatId || h.id)).slice(0, 8);
  const chatTitleOf = (id, fallback) => chats.find((c) => c.id === id)?.title || fallback || t("گفتگو");
  const plain = (snippet) => String(snippet || "").replace(/[\u0002\u0003]/g, "");
  // A chat found by its words opens where they are (older pages fetched when needed, focus.js).
  const openHit = (id) => {
    navigate(id);
    focusText(q);
  };
  const item = (key, value, Icon, label, kind, onSelect) => (
    <Command.Item key={key} value={value} onSelect={() => { close(); onSelect(); }} className="g-sn-palette-item">
      <Icon className="size-4" />
      <span className="min-w-0 truncate" dir="auto">{label}</span>
      <span className="kind">{kind}</span>
    </Command.Item>
  );
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay fixed inset-0 z-[68] bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content dir={isRtl ? "rtl" : "ltr"} className={`g-sn-palette pop fixed z-[69] overflow-hidden border bg-card shadow-2xl ${nova ? "g-nova-palette inset-0 flex h-dvh w-screen flex-col rounded-none border-0 sm:inset-auto sm:left-1/2 sm:top-[10vh] sm:block sm:h-auto sm:w-[min(35rem,calc(100vw-2rem))] sm:-translate-x-1/2 sm:rounded-[14px] sm:border" : "left-1/2 top-[10vh] w-[min(35rem,calc(100vw-2rem))] -translate-x-1/2 rounded-[14px]"}`}>
          <Dialog.Title className="sr-only">{t("جستجو")}</Dialog.Title>
          <Command loop shouldFilter={false}>
            <div className="g-sn-palette-input">
              <Search className="size-[18px] shrink-0 text-muted-foreground" />
              <Command.Input autoFocus value={query} onValueChange={setQuery} placeholder={nova ? t("جستجو در گفتگوها و بخش‌ها…") : t("برو به بخش، گفتگو یا کار…")} />
              <kbd className="g-sn-kbd hidden sm:inline-flex">Esc</kbd>
              <button type="button" onClick={() => setOpen(false)} className="inline-flex h-8 items-center rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground sm:hidden">{t("بستن")}</button>
            </div>
            <Command.List className="scrollbar-thin max-h-[calc(100dvh-76px)] overflow-y-auto p-1.5 sm:max-h-[380px]">
              <Command.Empty className="px-3 py-8 text-center text-sm text-muted-foreground">
                <div className="flex flex-col items-center gap-2.5">
                  {nova ? <NovaMascot size={42} mood="curious" /> : null}
                  <span>{t("چیزی پیدا نشد")}</span>
                  {q.length >= 3 ? (
                    <button type="button" onClick={runDescribe} disabled={describing} className="press inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/15 disabled:opacity-60">
                      {describing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                      {t("جستجوی توصیفی با هوش مصنوعی")}
                    </button>
                  ) : null}
                </div>
              </Command.Empty>
              {q.length >= 3 ? (
                <div className="mb-1 flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-xs">
                  <span className="truncate text-muted-foreground">{t("یادَت نیست اسمش چی بود؟ توصیفی بگرد")}</span>
                  <button type="button" onClick={runDescribe} disabled={describing} className="press inline-flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 py-1 font-medium text-primary hover:bg-primary/15 disabled:opacity-60">
                    {describing ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
                    {t("جستجوی توصیفی")}
                  </button>
                </div>
              ) : null}
              {describedHits.length > 0 ? (
                <Command.Group heading={t("نتایج جستجوی توصیفی")}>
                  {describedHits.map((h) => {
                    const id = h.chatId || h.id;
                    const title = chatTitleOf(id, h.title);
                    const why = h.why || h.snippet || "";
                    return item(`desc:${id}`, `desc:${id}`, Sparkles, title, why ? why.slice(0, 36) : t("توصیفی"), () => navigate(id));
                  })}
                </Command.Group>
              ) : null}
              {(found.length > 0 || extraHits.length > 0) ? (
                <Command.Group heading={q ? t("نتایج گفتگوها") : t("گفتگوهای اخیر")}>
                  {found.map((c) => item(`c:${c.id}`, `c:${c.id}`, MessageSquare, c.title, t("گفتگو"), () => navigate(c.id)))}
                  {extraHits.map((h) => {
                    const id = h.chatId || h.id;
                    const title = chatTitleOf(id, h.title);
                    return item(`hit:${id}`, `hit:${id}`, MessageSquare, title, h.snippet ? plain(h.snippet).slice(0, 32) : t("متن", { ctx: "match" }), () => openHit(id));
                  })}
                </Command.Group>
              ) : null}
              <Command.Group heading={t("کارها")}>
                {matches(t("گفتگوی جدید"), "new chat") ? item("new", "new", Plus, t("گفتگوی جدید"), t("کار", { ctx: "action" }), () => (onNewChat ? onNewChat() : navigate(null))) : null}
                {onTheme && matches(t("تم روشن"), t("تم تیره"), "theme dark light") ? item("theme", "theme", theme === "dark" ? Sun : Moon, theme === "dark" ? t("تغییر به تم روشن") : t("تغییر به تم تیره"), t("ظاهر"), () => onTheme(theme === "dark" ? "light" : "dark")) : null}
                {matches(t("تنظیمات"), "settings") ? item("settings", "settings", Settings2, t("تنظیمات"), t("کار", { ctx: "action" }), () => goTo("/settings")) : null}
              </Command.Group>
              <Command.Group heading={t("بخش‌ها")}>
                {items.filter((s) => matches(s.label, s.id)).map((s) => item(s.id, `section:${s.id}`, s.icon, s.label, t("بخش"), () => goTo(s.path)))}
                {!isMember() && matches(t("بازارچه"), "market") ? item("market", "market", Store, t("بازارچه"), t("بخش"), openMarket) : null}
              </Command.Group>
            </Command.List>
            <div className="g-sn-palette-foot hidden sm:flex">
              <span><kbd className="g-sn-kbd">↑</kbd><kbd className="g-sn-kbd">↓</kbd> {t("انتخاب")}</span>
              <span><kbd className="g-sn-kbd">Enter</kbd> {t("باز کردن")}</span>
              <span><kbd className="g-sn-kbd">Esc</kbd> {t("بستن")}</span>
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
