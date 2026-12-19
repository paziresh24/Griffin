import { useState } from "react";
import { Popover } from "radix-ui";
import { GitMerge, MessageSquare } from "lucide-react";
import { navigate, usePolling } from "../api.js";
import { t, isRtl } from "../i18n.js";
import { workCaseView } from "../work-case.js";

// Shared multi-chat Work Case chip (Board task linking & «+ تسک» moved to the header & Backlog sidebar pane).
const chip = "g-chip inline-flex h-7 max-w-64 shrink-0 items-center gap-1.5 rounded-lg border border-signal/30 bg-signal/10 px-2.5 text-[11px] text-signal transition-colors hover:bg-signal/15 [&_svg]:size-3.5";

export function RefChips({ chatId }) {
  const [caseOpen, setCaseOpen] = useState(false);
  const caseData = usePolling(chatId ? `/api/chats/${encodeURIComponent(chatId)}/case` : null, 30_000);
  const { workCase, links: caseLinks, entries: caseEntries } = workCaseView(caseData, chatId);
  if (!workCase || !caseLinks.length) return null;
  return (
    <Popover.Root open={caseOpen} onOpenChange={setCaseOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={chip} title={t("پروندهٔ کاری مشترک بین چند گفتگو")}>
          <GitMerge />
          <span className="max-w-40 truncate" dir="auto">{workCase.title || t("کار مشترک")}</span>
          <span className="rounded bg-signal/15 px-1.5 text-[10px] tabular-nums">{caseLinks.length + 1}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} dir={isRtl ? "rtl" : "ltr"} className="pop z-50 w-80 space-y-2.5 rounded-2xl border bg-card p-3.5 text-xs shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-foreground" dir="auto">{workCase.title || t("پروندهٔ کاری مشترک")}</span>
            <span className="rounded-md bg-signal/12 px-2 py-0.5 text-[10px] font-medium text-signal">{workCase.status || "open"}</span>
          </div>
          {workCase.summary ? <p className="leading-5 text-muted-foreground" dir="auto">{workCase.summary}</p> : null}
          <div className="space-y-1 border-t border-border/60 pt-2">
            <span className="block text-[11px] font-medium text-muted-foreground">{t("گفتگوهای مرتبط با همین کار")}</span>
            {caseLinks.map((l) => (
              <button
                key={l.chatId}
                type="button"
                onClick={() => { setCaseOpen(false); navigate(l.chatId); }}
                className="press flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start hover:bg-muted"
              >
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-foreground" dir="auto">{l.title || l.chatId}</span>
                {l.role ? <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{l.role}</span> : null}
              </button>
            ))}
          </div>
          {caseEntries.length ? (
            <div className="space-y-1 border-t border-border/60 pt-2">
              <span className="block text-[11px] font-medium text-muted-foreground">{t("آخرین یادداشت‌های پرونده")}</span>
              {caseEntries.map((e, i) => (
                <p key={e.id || i} className="line-clamp-2 rounded-md bg-muted/40 px-2 py-1 text-[11px] leading-5 text-muted-foreground" dir="auto">
                  {e.text}
                </p>
              ))}
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
