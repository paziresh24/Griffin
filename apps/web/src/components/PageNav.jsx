// The phone's way out of a full page (sections, modules): the sidebar's menu when the page was given
// one (onMenu), else a back arrow. Hidden from md up, where the sidebar is always there. One component
// so every page (core and module) has the same 40px target in the same place (audit 12-17: ModulePage
// passed onMenu and no module drew it, so a phone could not reach the sidebar from a module).
import { ArrowRight, Menu } from "lucide-react";
import { t } from "../i18n.js";

export function PageNavButton({ onBack = null, onMenu = null, className = "" }) {
  if (!onMenu && !onBack) return null;
  const menu = Boolean(onMenu);
  return (
    <button
      type="button"
      onClick={menu ? onMenu : onBack}
      className={`press -ms-1 grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden ${className}`}
      aria-label={menu ? t("منو") : t("بازگشت")}
      title={menu ? t("منو") : t("بازگشت")}
    >
      {menu ? <Menu className="size-5" aria-hidden /> : <ArrowRight className="rtl-mirror size-4" aria-hidden />}
    </button>
  );
}
