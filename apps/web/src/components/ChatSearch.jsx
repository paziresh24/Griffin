// The chat search shared by the sidebar (Sidebar.jsx), the one-list skin (SidebarOneList.jsx) and the
// Ctrl+K palette (SectionNav.jsx): the server's word search inside messages (debounced), the
// «جستجوی توصیفی» (a cheap model picks the chat from a description) and the offer to switch the
// message search on when it is off on purpose but an index is already here.
import { useEffect, useRef, useState } from "react";
import { Loader2, Search, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { t } from "../i18n.js";

/**
 * { hits, off, ready, described, describing, describe(), enable() } for `query`.
 * hits: the server's message hits for the current query (null until they come); described: true when
 * they are the model's picks for exactly this text. off: the message search is switched off here;
 * ready: an index exists, so switching it on answers at once.
 */
export function useChatSearch(query, { archived = false, delay = 300 } = {}) {
  const [state, setState] = useState({ q: "", hits: null, described: false });
  const [off, setOff] = useState(null); // null = not asked yet; { ready } when off
  const [describing, setDescribing] = useState(false);
  const offUntil = useRef(0);
  const q = String(query || "").trim();

  useEffect(() => {
    if ([...q].length < 2 || Date.now() < offUntil.current) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      api(`/api/chats/search?q=${encodeURIComponent(q)}`)
        .then((out) => {
          if (!alive) return;
          if (out?.on === false) {
            offUntil.current = Date.now() + 60_000; // an install that keeps it off sends nothing per key
            setOff({ ready: Boolean(out.ready) });
          } else setOff(false);
          setState((s) => (s.described && s.q === q ? s : { q, hits: out?.hits || (out?.ids || []).map((id) => ({ id })), described: false }));
        })
        .catch(() => {});
    }, delay);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q, delay]);

  const describe = async () => {
    if ([...q].length < 3 || describing) return;
    setDescribing(true);
    try {
      const out = await api("/api/chats/describe-search", { method: "POST", body: { q, archived } });
      if (out?.on === false) return void toast.error(t("جستجوی توصیفی روی این سرور فعال نیست"));
      const hits = out?.hits || [];
      setState({ q, hits, described: true });
      if (out?.degraded) toast(t("مدل جواب نداد؛ نتیجه فقط از روی کلمه‌های مشترک است"), { description: String(out.degraded).slice(0, 120) });
      else if (!hits.length) toast(t("چتی با این توصیف پیدا نشد"));
    } catch (error) {
      const fallback = await api(`/api/chats/search?q=${encodeURIComponent(q)}`).catch(() => null);
      const fbHits = fallback?.hits || (fallback?.ids || []).map((id) => ({ id }));
      if (fbHits.length) {
        setState({ q, hits: fbHits, described: true });
        toast(t("مدل جواب نداد؛ نتیجه فقط از روی کلمه‌های مشترک است"));
      } else {
        toast.error(t("جستجوی توصیفی انجام نشد"), { description: String(error?.message || error) });
      }
    } finally {
      setDescribing(false);
    }
  };

  // The owner's explicit choice, from the offer under the search box (Settings → گفتگو has the same row).
  const enable = async () => {
    try {
      await api("/api/config", { method: "PATCH", body: { CHAT_SEARCH_MESSAGES: "on" } });
      offUntil.current = 0;
      setOff(false);
      setState({ q: "", hits: null, described: false }); // asks again for the text in the box
      toast.success(t("جستجو در متن پیام‌ها روشن شد"));
    } catch (error) {
      toast.error(t("روشن نشد"), { description: String(error?.message || error) });
    }
  };

  const current = state.q === q;
  return {
    hits: current ? state.hits : null,
    described: current && state.described,
    describing,
    describe,
    canDescribe: [...q].length >= 3,
    off,
    enable,
  };
}

// «توصیفی»: the button next to or right below the search box (Enter does the same in the sidebars).
export function DescribeButton({ search, compact = false, fullWidth = false }) {
  if (!search.canDescribe) return null;
  if (fullWidth) {
    return (
      <button
        type="button"
        onClick={search.describe}
        disabled={search.describing}
        aria-label={t("جستجوی توصیفی")}
        title={t("جستجوی توصیفی: چت را با توضیح بگویید تا یک مدل ارزان پیدایش کند (Enter)")}
        className={`g-banner-in press mt-1.5 flex h-8 w-full items-center justify-between gap-2 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-60 ${
          search.described ? "border-primary/40 bg-primary/12 text-primary" : "border-border/70 bg-muted/45 text-foreground/85 hover:bg-muted"
        }`}
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {search.describing ? <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" /> : <Sparkles className="size-3.5 shrink-0 text-primary" />}
          <span className="truncate">{search.described ? t("نتایج جستجوی توصیفی") : t("جستجوی توصیفی با هوش مصنوعی")}</span>
        </span>
        <kbd className="rounded border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground" dir="ltr">Enter</kbd>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={search.describe}
      disabled={search.describing}
      aria-label={t("جستجوی توصیفی")}
      title={t("جستجوی توصیفی: چت را با توضیح بگویید تا یک مدل ارزان پیدایش کند (Enter)")}
      className={`press flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium disabled:opacity-60 ${search.described ? "bg-primary/15 text-primary" : "bg-background text-muted-foreground hover:text-foreground"}`}
    >
      {search.describing ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
      {compact ? null : <span>{t("توصیفی")}</span>}
    </button>
  );
}

// Under the box while a query is typed and the message search is off: say so, and (when an index is
// already built here) switch it on in one click — never on by itself.
export function SearchOffer({ search, query }) {
  if (!search.off || [...String(query || "").trim()].length < 2) return null;
  return (
    <div className="mx-2 mt-1 flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground">
      <Search className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{t("فقط عنوان‌ها گشته شد؛ جستجو در متن پیام‌ها خاموش است.")}</span>
      {search.off.ready ? (
        <button type="button" onClick={search.enable} className="shrink-0 rounded px-1.5 py-0.5 font-medium text-primary hover:bg-primary/10">
          {t("روشن کن")}
        </button>
      ) : (
        <a href="#/settings/chat" className="shrink-0 rounded px-1.5 py-0.5 font-medium text-primary hover:bg-primary/10">
          {t("تنظیمات")}
        </a>
      )}
    </div>
  );
}
