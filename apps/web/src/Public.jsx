import { useEffect, useRef, useState } from "react";
import { Download, Globe, Moon, RotateCw, Sun } from "lucide-react";
import { ApiBase } from "./base.js";
import { GriffinRuntime } from "./runtime.jsx";
import { Thread } from "./components/Thread.jsx";
import { downloadChatMarkdown } from "./chat-export.js";
import { t } from "./i18n.js";
import { BRAND, iconUrl } from "./brand.js";

export function shareToken(hash = window.location.hash) {
  return hash.match(/^#\/s\/([A-Za-z0-9_-]{32})$/)?.[1] || null;
}

const noop = () => {};

// Read-only page for a shared chat; no login. Refreshes while a run is still going.
export function PublicChat({ token }) {
  const [state, setState] = useState({ loading: true });
  const [theme, setTheme] = useState(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const retryRef = useRef(null);
  useEffect(() => {
    let alive = true;
    let timer;
    const load = async () => {
      if (document.hidden) {
        timer = setTimeout(load, 15_000);
        return;
      }
      try {
        const response = await fetch(`/api/public/${token}`, { credentials: "omit" });
        if (!response.ok) throw Object.assign(new Error(response.status === 404 ? t("این لینک وجود ندارد یا غیرفعال شده است.") : t("خطا {status}", { status: response.status })), { status: response.status });
        const body = await response.json();
        if (!alive) return;
        setState({ chat: body.chat, timeline: body.timeline });
        document.title = `${body.chat.title} · ${BRAND.title}`;
        const running = body.timeline.messages.some((m) => m.role === "assistant" && m.status === "running");
        if (running) timer = setTimeout(load, 4000);
      } catch (error) {
        if (!alive) return;
        // A passing failure (a deploy, a 502, the network) keeps what is on screen and tries again;
        // only a link that is gone ends the page (audit 12-17: one failed poll wiped a live chat).
        if (error.status === 404) return setState({ error: error.message, gone: true });
        setState((s) => (s.chat ? s : { error: error.message }));
        timer = setTimeout(load, 15_000);
      }
    };
    retryRef.current = () => {
      clearTimeout(timer);
      setState({ loading: true });
      load();
    };
    const onVisible = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      load();
    };
    document.addEventListener("visibilitychange", onVisible);
    load();
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(timer);
    };
  }, [token]);

  if (state.error || state.loading) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
        <img src={iconUrl()} alt="" className="size-12 opacity-80" />
        <p className={state.error ? "text-bad" : "text-muted-foreground"} role={state.error ? "alert" : "status"}>{state.error || t("در حال بارگذاری…")}</p>
        {state.error && !state.gone ? (
          <button type="button" onClick={() => retryRef.current?.()} title={t("تلاش دوباره")} aria-label={t("تلاش دوباره")} className="press inline-flex size-8 items-center justify-center rounded-lg border text-muted-foreground hover:bg-muted hover:text-foreground">
            <RotateCw className="size-4" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <ApiBase.Provider value={`/api/public/${token}`}>
      <div className="flex h-dvh flex-col">
        <GriffinRuntime chatId={null} timeline={state.timeline || { messages: [], lastEventId: 0 }} settings={{ mode: "agent", model: "" }} onError={noop}>
          <Thread
            readOnly
            header={
              <header className="flex items-center gap-2 border-b px-3 pb-2 pt-[max(env(safe-area-inset-top),0.5rem)] sm:px-4">
                <img src={iconUrl()} alt="" className="size-6" />
                <h1 className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">{state.chat.title}</h1>
                <span className="flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
                  <Globe className="size-3.5" /> {t("فقط خواندنی")}
                </span>
                <button type="button" onClick={() => downloadChatMarkdown(state.chat.title, state.timeline?.messages || [])} aria-label={t("دانلود Markdown")} title={t("دانلود Markdown")} className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
                  <Download className="size-4" />
                </button>
                <button type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted" aria-label={t("تم")}>
                  {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                </button>
              </header>
            }
          />
        </GriffinRuntime>
      </div>
    </ApiBase.Provider>
  );
}

