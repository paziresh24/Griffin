// Around each page (chat, settings, a section, a module): a render error or a page whose code could not
// be loaded shows a card in that page only, with «دوباره» and «بارگذاری صفحه», instead of the whole app
// falling to the root error screen (audit 12-17: lazyPage threw into a blank app, no boundary per route).
// A new route (resetKey) clears it.
import { Component } from "react";
import { AlertTriangle, RefreshCw, RotateCw } from "lucide-react";
import { t } from "../i18n.js";
import { isStaleChunk } from "../stale-chunks.js";
import { reloadNow } from "../new-version.js";
import { watchClientErrors } from "../error-report.js";

export class RouteBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, key: props.resetKey };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey };
    return null;
  }

  componentDidCatch(error) {
    try {
      watchClientErrors()?.(error);
    } catch {
      /* reporting must never break the fallback */
    }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isStaleChunk(error?.message);
    return (
      <div className="flex h-full min-h-[50dvh] items-center justify-center p-6" role="alert">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border bg-card p-5 text-center shadow-sm">
          <span className="mx-auto flex size-10 items-center justify-center rounded-xl bg-bad/10 text-bad">
            <AlertTriangle className="size-5" aria-hidden />
          </span>
          <p className="text-sm font-medium">{stale ? t("نسخهٔ تازه‌ای آمده؛ این بخش با صفحهٔ تازه باز می‌شود.") : t("این بخش باز نشد.")}</p>
          {!stale ? <p dir="auto" className="line-clamp-3 text-xs leading-6 text-muted-foreground">{String(error?.message || error)}</p> : null}
          <div className="flex items-center justify-center gap-2">
            {!stale ? (
              <button type="button" onClick={() => this.setState({ error: null })} className="press inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm hover:bg-muted">
                <RotateCw className="size-4" aria-hidden /> {t("دوباره")}
              </button>
            ) : null}
            <button type="button" onClick={reloadNow} className="press inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">
              <RefreshCw className="size-4" aria-hidden /> {t("بارگذاری صفحه")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
