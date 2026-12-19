// Search inside the open chat (Ctrl+F / ⌘F, like a browser's find, but it also reaches messages older
// than the page the chat opened with): the words are painted where they are on the page (focus.js),
// Enter walks to the next older place, Shift+Enter back; at the oldest one the older pages are fetched
// until another place shows up. With the message search on (CHAT_SEARCH_MESSAGES) the server also says
// how many messages of the whole chat hold them. A second Ctrl+F inside the box is the browser's own.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Search, X } from "lucide-react";
import { api } from "../api.js";
import { SEARCH_PAGES, clearHighlights, findText, showRanges, stepIndex } from "../focus.js";
import { locale, t } from "../i18n.js";

const threadRoot = () => document.querySelector("[data-griffin-chat] [data-griffin-thread]");
const earlier = () => document.querySelector("[data-griffin-chat] [data-load-earlier]:not([disabled])");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function ChatFind({ chatId }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [at, setAt] = useState(-1);
  const [total, setTotal] = useState(null); // messages of the whole chat that hold it (server), or null
  const [paging, setPaging] = useState(false);
  const input = useRef(null);
  const ranges = useRef([]);

  // Ctrl+F / ⌘F opens it; pressed again while its box has the focus, the browser's own find opens.
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.code !== "KeyF") return;
      if (document.activeElement === input.current) return;
      if (!threadRoot()) return;
      e.preventDefault();
      setOpen(true);
      setTimeout(() => input.current?.select(), 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setCount(0);
    setAt(-1);
    setTotal(null);
    ranges.current = [];
    clearHighlights();
  }, []);
  useEffect(() => close, [chatId, close]); // another chat: start over

  const scan = useCallback((q, pick = null) => {
    const found = q.trim() ? findText(threadRoot(), q) : [];
    ranges.current = found;
    setCount(found.length);
    const index = found.length ? (pick == null ? found.length - 1 : Math.min(pick, found.length - 1)) : -1;
    setAt(index);
    if (found.length) showRanges(found, index);
    else clearHighlights();
    return found.length;
  }, []);

  // The places on the page as typed (a fifth of a second after the last key), and the server's count.
  useEffect(() => {
    if (!open) return undefined;
    const q = query.trim();
    const timer = setTimeout(() => {
      scan(q);
      setTotal(null);
      if ([...q].length < 2 || !chatId) return;
      api(`/api/chats/${chatId}/search?q=${encodeURIComponent(q)}`)
        .then((out) => setTotal(out?.on ? (out.hits || []).length : null))
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [query, open, chatId, scan]);

  // Older: the previous place; at the oldest one on the page, older pages until a new place shows.
  const older = async () => {
    if (at > 0) {
      const next = stepIndex(at, count, -1);
      setAt(next);
      showRanges(ranges.current, next);
      return;
    }
    setPaging(true);
    try {
      const before = count;
      for (let page = 0; page < SEARCH_PAGES; page += 1) {
        const button = earlier();
        if (!button) break;
        button.click();
        await wait(400);
        while (earlier() === null && document.querySelector("[data-griffin-chat] [data-load-earlier][disabled]")) await wait(150);
        const now = findText(threadRoot(), query).length;
        if (now > before) {
          // The new places are above the old ones: the newest of them is just before the old first.
          scan(query, now - before - 1);
          return;
        }
      }
    } finally {
      setPaging(false);
    }
  };
  const newer = () => {
    const next = stepIndex(at, count, +1);
    setAt(next);
    showRanges(ranges.current, next);
  };

  if (!open) return null;
  const label = count ? t("{at} از {count}", { at: (count - at).toLocaleString(locale), count: count.toLocaleString(locale) }) : query.trim() ? t("روی صفحه نیست") : "";
  return (
    <div className="g-chat-find absolute end-3 top-2 z-30 flex items-center gap-1 rounded-xl border bg-card px-2 py-1 text-xs shadow-lg" role="search">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        ref={input}
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) newer();
            else older();
          }
        }}
        placeholder={t("جستجو در این گفتگو")}
        aria-label={t("جستجو در این گفتگو")}
        className="w-40 min-w-0 bg-transparent py-0.5 outline-none placeholder:text-muted-foreground sm:w-56"
      />
      <span className="shrink-0 tabular-nums text-muted-foreground" aria-live="polite">
        {label}
        {total != null && total > 0 ? <span title={t("پیام‌هایی از کل گفتگو که این کلمه‌ها را دارند")}> · {t("{n} پیام", { n: total.toLocaleString(locale) })}</span> : null}
      </span>
      {paging ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
      <button type="button" onClick={older} disabled={paging || !query.trim()} className="press rounded p-0.5 hover:bg-muted disabled:opacity-40" title={t("قدیمی‌تر (Enter)")} aria-label={t("قدیمی‌تر")}>
        <ChevronUp className="size-3.5" />
      </button>
      <button type="button" onClick={newer} disabled={paging || at >= count - 1} className="press rounded p-0.5 hover:bg-muted disabled:opacity-40" title={t("تازه‌تر (Shift+Enter)")} aria-label={t("تازه‌تر")}>
        <ChevronDown className="size-3.5" />
      </button>
      <button type="button" onClick={close} className="press rounded p-0.5 hover:bg-muted" title={t("بستن (Esc)")} aria-label={t("بستن")}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}
