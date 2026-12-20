import { Component, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { AuthGate } from "./components/Login.jsx";
import { PublicChat, shareToken } from "./Public.jsx";
import { PeerStatus, peerStatusToken } from "./PeerStatus.jsx";
import { GuestChat } from "./Guest.jsx";
import { guestToken } from "./guest.js";
import { InviteAccept, inviteCode } from "./components/Invite.jsx";
import "./styles.css";
import "./compact.css";
import { BRAND, applyCachedBrand, loadBrand } from "./brand.js";
import { startVersionWatch } from "./new-version.js";
import { watchErrors } from "./feedback.js";
import { watchClientErrors } from "./error-report.js";
import { timeFetches, watchVitals } from "./perf-report.js";
import { watchStaleChunks } from "./stale-chunks.js";
import { applyDocumentLang, isRtl, t } from "./i18n.js";
import { ASK_EVENT, catchAskLink } from "./ask-link.js";
import { installClipboardFallback } from "./copy.js";
import { watchFullscreenTables } from "./dir.js";
import { preloadMarkdown } from "./components/Markdown.jsx";

installClipboardFallback();
watchFullscreenTables();

// A chat (or a shared one) needs its markdown chunk at once: it starts loading beside the page. The
// home page and the sections fetch it when the browser is idle, before the first chat is opened.
if (/^(#\/?)?$|^#\/(settings|jobs|agents|incidents|peers|workbench|inbox|setup|m)\b/.test(window.location.hash)) {
  if (window.requestIdleCallback) window.requestIdleCallback(() => preloadMarkdown(), { timeout: 5000 });
  else setTimeout(preloadMarkdown, 3000);
} else preloadMarkdown();

watchStaleChunks();
applyDocumentLang();

try {
  document.documentElement.classList.toggle("dark", (localStorage.getItem("griffin.theme") || "dark") === "dark");
} catch {
  // storage unavailable: keep the default dark theme
}

// A shared link (#/s/<token>) and a private one (#/p/<token>) are separate, login-free pages;
// switching between them and the app reloads.
const token = shareToken();
const statusToken = peerStatusToken();
const guest = guestToken();
const invite = inviteCode();
window.addEventListener("hashchange", () => {
  if (shareToken() !== token || peerStatusToken() !== statusToken || guestToken() !== guest || inviteCode() !== invite) window.location.reload();
});

// The ticketing page was #/support before it became a module (#/m/tickets/tickets): old links and
// bookmarks still land on it.
const movedPage = () => {
  if (window.location.hash === "#/support") window.location.replace("#/m/tickets/tickets");
};
movedPage();
window.addEventListener("hashchange", movedPage);

// «#/new?ask=<text>» (ask-link.js): the text waits in this tab for the new chat's box and the address
// becomes «#/» before the app reads it (this listener is older than the router's), so a reload does not
// fill the box again. Signed out, the text waits behind the sign-in form.
const askLink = () => {
  let storage = null;
  try {
    storage = window.sessionStorage;
  } catch {
    /* storage unavailable: the link still opens a new chat */
  }
  if (!catchAskLink(storage, window.location.hash)) return;
  window.history.replaceState(window.history.state, "", "#/");
  window.dispatchEvent(new Event(ASK_EVENT));
};
askLink();
window.addEventListener("hashchange", askLink);

// This page's errors, for «ارسال بازخورد» (feedback.js).
watchErrors();
const reportClientError = watchClientErrors();
timeFetches();
watchVitals();
// After an update an open tab finds out by itself and moves to the new version (new-version.js).
startVersionWatch();
// The service worker only shows Web Push notifications; registering it asks nothing — the permission
// prompt comes from the tap in Settings → اعلان‌ها. A notification tap navigates an open tab.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "griffin:navigate" && event.data.url) window.location.hash = new URL(event.data.url, window.location.href).hash || "";
  });
}

// The assistant's name comes from the server: render with the last visit's at once, or on a first visit
// once it is known (defaults on failure).
class RootErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    reportClientError(error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const msg = String(this.state.error?.message || this.state.error || t("خطای غیرمنتظره"));
    return (
      <div dir={isRtl ? "rtl" : "ltr"} className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <div className="w-full max-w-md space-y-4 rounded-2xl border bg-card p-6 text-center shadow-lg">
          <img src="/icon.svg" alt="" className="mx-auto size-11 rounded-xl" />
          <h1 className="text-base font-semibold">{t("صفحه با خطا مواجه شد")}</h1>
          <p className="text-xs leading-6 text-muted-foreground">{t("گفتگوها و پیام‌هایتان روی سرور محفوظ است. با بارگذاری دوباره صفحه برمی‌گردد.")}</p>
          <pre dir="ltr" className="max-h-24 overflow-auto rounded-lg bg-muted/60 p-2.5 text-start font-mono text-[11px] text-bad">{msg}</pre>
          <div className="flex items-center justify-center gap-2">
            <button type="button" onClick={() => window.location.reload()} className="press h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground">
              {t("بارگذاری دوباره")}
            </button>
            <button type="button" onClick={() => { window.location.hash = "/"; window.location.reload(); }} className="press h-9 rounded-lg border px-3.5 text-sm text-muted-foreground hover:bg-muted">
              {t("صفحهٔ اصلی")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const start = () => {
  // Before sign-in the tab names the assistant.
  document.title = BRAND.title;
  createRoot(document.getElementById("root"), {
    onCaughtError(error) {
      reportClientError(error);
      console.error(error);
    },
  }).render(
    <StrictMode>
      <RootErrorBoundary>
        {token ? (
          <PublicChat token={token} />
        ) : guest ? (
          <GuestChat token={guest} />
        ) : statusToken ? (
          <PeerStatus token={statusToken} />
        ) : invite ? (
          <InviteAccept code={invite} />
        ) : (
          <AuthGate>
            <App />
          </AuthGate>
        )}
      </RootErrorBoundary>
    </StrictMode>,
  );
};
if (applyCachedBrand()) {
  start();
  loadBrand();
} else loadBrand().finally(start);
