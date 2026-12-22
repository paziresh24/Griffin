import { useEffect, useState, useSyncExternalStore } from "react";
import { Activity } from "lucide-react";
import { BRAND } from "../brand.js";
import { t } from "../i18n.js";
import { bannerState, getInstalling, onInstalling, statusHref } from "../status-banner.js";

// A calm line at the top of the page when an update has been installing for more than 2 minutes while
// the page still talks to the server; it links to the status page (status-banner.js). A server that
// does not answer at all is ServerDown's, which links to the same page after 20 s.
export function StatusBanner() {
  const installing = useSyncExternalStore(onInstalling, getInstalling, getInstalling);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (installing == null) return undefined;
    const every = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(every);
  }, [installing]);
  if (bannerState({ statusUrl: BRAND.statusUrl, installingSince: installing, now }) !== "updating") return null;
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-[max(env(safe-area-inset-top),0.5rem)] z-50 flex justify-center px-4">
      <a
        href={statusHref(BRAND.statusUrl)}
        className="press pointer-events-auto flex min-h-11 max-w-xl items-center gap-2 rounded-lg border border-warn/45 bg-card px-4 py-2 text-sm text-foreground shadow-lg hover:bg-muted"
      >
        <Activity className="size-4 shrink-0 text-warn" aria-hidden />
        <span className="min-w-0">{t("آپدیت بیشتر از معمول طول کشیده است.")}</span>
        <span className="shrink-0 font-medium text-primary">{t("صفحهٔ وضعیت")}</span>
      </a>
    </div>
  );
}
