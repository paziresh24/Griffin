import { useState } from "react";
import { AppWindow, ChevronDown, FileCode, FileText, Layers, PenTool } from "lucide-react";
import { usePolling } from "../api.js";
import { num, t } from "../i18n.js";
import { textDir } from "../dir.js";
import { ArtifactCard } from "./Artifact.jsx";
import { PreviewCard } from "./Preview.jsx";

// The chat's pages in one place (owner 2026-12-28: a preview card 45 minutes up a long chat could not be
// found): its live app previews (preview_start) and its artifacts at their latest version, each opening
// the same card the chat shows, here beside the conversation.
const ARTIFACT_ICON = { html: AppWindow, markdown: FileText, svg: PenTool };
const ARTIFACT_KIND = { html: () => t("صفحه"), markdown: () => t("سند"), svg: () => t("طرح") };
const PREVIEW_STATE = {
  starting: () => t("در حال راه‌اندازی"),
  running: () => t("در حال اجرا"),
  stopped: () => t("متوقف"),
  failed: () => t("خطا"),
};

function Row({ icon: Icon, title, detail, open, onToggle, live = false }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="press flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border bg-card">
        <Icon className="size-4 text-muted-foreground" aria-hidden />
        {live ? <span className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-ok ring-2 ring-background" aria-hidden /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground" dir={textDir(title)}>{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
    </button>
  );
}

function Section({ title, count, children }) {
  return (
    <section className="space-y-1">
      <h3 className="flex items-center gap-1.5 px-2.5 text-xs font-medium text-muted-foreground">
        {title}
        <span className="rounded bg-muted px-1.5 text-[11px] tabular-nums">{num(count)}</span>
      </h3>
      {children}
    </section>
  );
}

export function ArtifactsPanel({ chatId }) {
  const previewsData = usePolling(chatId ? `/api/previews?chat=${encodeURIComponent(chatId)}` : null, 15_000);
  const artifactsData = usePolling(chatId ? `/api/chats/${encodeURIComponent(chatId)}/artifacts` : null, 15_000);
  const [open, setOpen] = useState(null); // "p:<id>" | "a:<id>"
  const loading = previewsData == null && artifactsData == null;
  const previews = [...(previewsData?.previews || [])].sort((a, b) => Number(b.status === "running") - Number(a.status === "running"));
  const artifacts = artifactsData?.artifacts || [];
  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));

  if (loading) {
    return (
      <div className="space-y-2 p-3" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-2.5 px-2.5 py-2">
            <div className="size-8 animate-pulse rounded-lg bg-muted" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
              <div className="h-2.5 w-1/3 animate-pulse rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (!previews.length && !artifacts.length) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <Layers className="size-8 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium text-foreground">{t("هنوز صفحه‌ای در این گفتگو نیست")}</p>
        <p className="max-w-64 text-xs leading-5 text-muted-foreground">{t("وقتی ایجنت یک آرتیفکت بسازد یا اپی را برای پیش‌نمایش بالا بیاورد، اینجا فهرست می‌شود تا لازم نباشد در گفتگو دنبالش بگردید.")}</p>
      </div>
    );
  }
  return (
    <div className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-2">
      {previews.length ? (
        <Section title={t("پیش‌نمایش‌ها")} count={previews.length}>
          {previews.map((p) => {
            const key = `p:${p.id}`;
            return (
              <div key={key}>
                <Row
                  icon={AppWindow}
                  title={p.title || t("پیش‌نمایش")}
                  detail={(PREVIEW_STATE[p.status] || (() => p.status || ""))()}
                  live={p.status === "running"}
                  open={open === key}
                  onToggle={() => toggle(key)}
                />
                {open === key ? <div className="px-1 pb-2"><PreviewCard args={{ title: p.title }} result={{ id: p.id }} /></div> : null}
              </div>
            );
          })}
        </Section>
      ) : null}
      {artifacts.length ? (
        <Section title={t("آرتیفکت‌ها")} count={artifacts.length}>
          {artifacts.map((a) => {
            const key = `a:${a.id}`;
            return (
              <div key={key}>
                <Row
                  icon={ARTIFACT_ICON[a.type] || FileCode}
                  title={a.title}
                  detail={`${(ARTIFACT_KIND[a.type] || (() => a.type))()} · ${t("نسخهٔ {n}", { n: num(a.version) })}`}
                  open={open === key}
                  onToggle={() => toggle(key)}
                />
                {open === key ? <div className="px-1 pb-2"><ArtifactCard args={{ title: a.title }} result={{ artifact: a }} /></div> : null}
              </div>
            );
          })}
        </Section>
      ) : null}
    </div>
  );
}
