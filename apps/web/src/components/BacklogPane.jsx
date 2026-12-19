import { Suspense, useMemo, useState } from "react";
import { Check, ExternalLink, ListPlus, ListTodo, Loader2, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { api, refreshPolled, usePolling } from "../api.js";
import { useModuleRows, useModules } from "../module-hooks.js";
import { moduleView } from "../module-views.js";
import { chatDigest, refHref } from "../modules.js";
import { t } from "../i18n.js";

function shortTaskCode(ref) {
  const s = String(ref || "").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) return `#${s}`;
  const ticket = s.match(/^([A-Za-z]{2,8}-\d+)$/);
  if (ticket) return `#${ticket[1]}`;
  const parts = s.split("-").filter(Boolean);
  if (parts.length >= 3) return `#${parts[parts.length - 1].slice(0, 8)}`;
  return `#${s.slice(-6)}`;
}

/**
 * Compact header badge right beside the chat title:
 * - When a Fanoos task is linked: shows `#<taskRef>` (and truncated title on desktop), opens the Backlog sidebar.
 * - When no task is linked: shows a clean `+` (with «بک‌لاگ» on sm+ when room allows) button that opens the Backlog sidebar.
 */
export function HeaderFanoosChip({ chatId, onOpenBacklog, compact = false }) {
  const modules = useModules();
  const hasFanoos = Array.isArray(modules) && modules.some((m) => m.id === "fanoos");
  const refsPath = chatId && hasFanoos ? `/api/chats/${encodeURIComponent(chatId)}/refs` : null;
  const data = usePolling(refsPath, 30_000);
  if (!chatId || !hasFanoos || !onOpenBacklog) return null;

  const tasks = (data?.refs || []).filter((r) => r.kind === "fanoos-task");
  if (tasks.length > 0) {
    const first = tasks[0];
    const code = shortTaskCode(first.ref);
    return (
      <button
        type="button"
        onClick={onOpenBacklog}
        title={t("تسک فانوس: {title} (کلیک برای باز کردن بک‌لاگ)", { title: first.title || first.ref })}
        className="press inline-flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
      >
        <ListTodo className="size-3.5 shrink-0" aria-hidden />
        <bdi className="ltr shrink-0 font-mono text-[11px]">{code}</bdi>
        {!compact && first.title ? <span className="hidden truncate lg:inline" dir="auto">{first.title}</span> : null}
        {tasks.length > 1 ? <span className="rounded bg-primary/15 px-1 text-[10px] tabular-nums">+{tasks.length - 1}</span> : null}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpenBacklog}
      title={t("اتصال تسک یا افزودن به بک‌لاگ فانوس")}
      aria-label={t("بک‌لاگ فانوس")}
      className="press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Plus className="size-3.5 shrink-0" aria-hidden />
      {compact ? null : <span className="hidden md:inline">{t("بک‌لاگ")}</span>}
    </button>
  );
}

/**
 * Full Fanoos Backlog & Task Linker sidebar view inside `ChatPane` (tab === "backlog").
 */
export function BacklogView({ chatId, chat, messages }) {
  const modules = useModules();
  const fanoosMod = Array.isArray(modules) ? modules.find((m) => m.id === "fanoos") || null : null;
  const refsPath = chatId ? `/api/chats/${encodeURIComponent(chatId)}/refs` : null;
  const refsData = usePolling(refsPath, 30_000);
  const state = useModuleRows("fanoos", "sprint", { sprint: "all" });
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyRef, setBusyRef] = useState(null);

  const refs = (refsData?.refs || []).filter((r) => r.kind === "fanoos-task");
  const linkedSet = useMemo(() => new Set(refs.map((r) => String(r.ref))), [refs]);
  const ToBacklogView = fanoosMod ? moduleView("fanoos", "new-task") : null;

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (state.rows || [])
      .filter((r) => words.every((w) => [r.title, r.product, r.owner, r.status, String(r.id)].join(" ").toLowerCase().includes(w)))
      .slice(0, 60);
  }, [state.rows, search]);

  const linkTask = async (task) => {
    if (!chatId || busyRef) return;
    setBusyRef(task.id);
    try {
      await api(`/api/chats/${encodeURIComponent(chatId)}/refs`, {
        method: "POST",
        body: { refs: [{ kind: "fanoos-task", ref: String(task.id), title: task.title }] },
      });
      if (refsPath) refreshPolled(refsPath);
      toast.success(t("تسک به این گفتگو متصل شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyRef(null);
    }
  };

  const unlinkTask = async (ref) => {
    if (!chatId || busyRef) return;
    setBusyRef(ref);
    try {
      await api(`/api/chats/${encodeURIComponent(chatId)}/refs?kind=fanoos-task&ref=${encodeURIComponent(ref)}`, {
        method: "DELETE",
      });
      if (refsPath) refreshPolled(refsPath);
      toast.success(t("اتصال تسک برداشته شد"));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyRef(null);
    }
  };

  if (modules === null) {
    return (
      <div className="space-y-2 p-3">
        {[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl border bg-muted/40" />)}
      </div>
    );
  }

  if (!fanoosMod) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t("ماژول فانوس روی این نصب روشن نیست.")}
      </div>
    );
  }

  return (
    <div className="scrollbar-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {/* Linked tasks of this chat + 1-click "Create new backlog task from this chat" */}
      <div className="space-y-2 rounded-xl border bg-card p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">{t("تسک‌های متصل به این گفتگو")}</span>
          {ToBacklogView ? (
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className={`press inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors ${creating ? "bg-muted text-foreground" : "bg-primary text-primary-foreground"}`}
            >
              {creating ? <X className="size-3.5" /> : <ListPlus className="size-3.5" />}
              {creating ? t("بستن فرم") : t("ساخت کار از این گفتگو")}
            </button>
          ) : null}
        </div>

        {refs.length > 0 ? (
          <ul className="space-y-1.5">
            {refs.map((r) => {
              const href = refHref(r.kind, r.ref);
              return (
                <li key={r.ref} className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-xs">
                  <bdi className="ltr shrink-0 font-mono text-[11px] font-semibold text-primary">{shortTaskCode(r.ref)}</bdi>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground" dir="auto">{r.title || r.ref}</span>
                  {href ? (
                    <a href={href} className="press inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" title={t("باز کردن در فانوس")}>
                      <ExternalLink className="size-3.5" />
                    </a>
                  ) : null}
                  <button
                    type="button"
                    disabled={busyRef === r.ref}
                    onClick={() => unlinkTask(r.ref)}
                    title={t("جدا کردن این تسک از گفتگو")}
                    aria-label={t("جدا کردن این تسک از گفتگو")}
                    className="press inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-bad/10 hover:text-bad disabled:opacity-50"
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{t("هنوز تسکی به این گفتگو وصل نشده است. از فهرست پایین یکی را وصل کنید یا کار تازه بسازید.")}</p>
        )}

        {creating && ToBacklogView ? (
          <div className="mt-2 border-t pt-3">
            <Suspense fallback={<p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{t("در حال آماده‌سازی فرم…")}</p>}>
              <ToBacklogView
                mod={fanoosMod}
                chat={{ id: chatId, title: chat?.title || "", messages: chatDigest(messages) }}
                onClose={() => {
                  setCreating(false);
                  if (refsPath) refreshPolled(refsPath);
                }}
              />
            </Suspense>
          </div>
        ) : null}
      </div>

      {/* Live searchable Fanoos backlog & sprint list */}
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-xs font-semibold text-muted-foreground">{t("کارهای فانوس (اسپرینت و بک‌لاگ)")}</span>
          <a href="#/m/fanoos/sprint" className="text-[11px] font-medium text-primary hover:underline">{t("صفحهٔ کامل فانوس")}</a>
        </div>
        <label className="flex h-9 items-center gap-2 rounded-lg border bg-card px-2.5 text-sm focus-within:border-primary/50">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("جستجو در کارهای فانوس…")}
            className="w-full min-w-0 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          {search ? (
            <button type="button" onClick={() => setSearch("")} className="rounded p-0.5 text-muted-foreground hover:bg-muted" aria-label={t("پاک کردن جستجو")}>
              <X className="size-3.5" />
            </button>
          ) : null}
        </label>

        {state.loading && !state.rows ? (
          <div className="space-y-2 py-2">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl border bg-muted/40" />)}
          </div>
        ) : state.error ? (
          <p className="rounded-xl border border-bad/30 bg-bad/5 px-3 py-2 text-xs text-bad">{state.error}</p>
        ) : !filtered.length ? (
          <p className="py-6 text-center text-xs text-muted-foreground">{t("کاری پیدا نشد.")}</p>
        ) : (
          <ul className="space-y-1.5 pb-2">
            {filtered.map((task) => {
              const isLinked = linkedSet.has(String(task.id));
              const href = refHref("fanoos-task", task.id);
              return (
                <li key={task.id} className={`flex items-start gap-2 rounded-xl border bg-card p-2.5 text-xs transition-colors ${isLinked ? "border-primary/40 bg-primary/5" : "hover:bg-muted/40"}`}>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <bdi className="ltr shrink-0 font-mono text-[10px] text-muted-foreground">{shortTaskCode(task.id)}</bdi>
                      <p className="min-w-0 flex-1 truncate font-medium text-foreground" dir="auto">{task.title}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      {task.product ? <span className="rounded-md bg-muted px-1.5 py-0.5">{task.product}</span> : null}
                      {task.status ? <span className="rounded-md bg-muted/70 px-1.5 py-0.5">{task.status}</span> : null}
                      {task.owner ? <span className="truncate">{task.owner}</span> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {href ? (
                      <a href={href} className="press inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" title={t("باز کردن در فانوس")}>
                        <ExternalLink className="size-3.5" />
                      </a>
                    ) : null}
                    <button
                      type="button"
                      disabled={busyRef === task.id}
                      onClick={() => (isLinked ? unlinkTask(String(task.id)) : linkTask(task))}
                      title={isLinked ? t("متصل به این گفتگو (کلیک برای جدا کردن)") : t("اتصال این تسک به گفتگو")}
                      className={`press inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        isLinked ? "border-primary/40 bg-primary/15 text-primary" : "bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      {isLinked ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                      <span>{isLinked ? t("متصل") : t("اتصال")}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
