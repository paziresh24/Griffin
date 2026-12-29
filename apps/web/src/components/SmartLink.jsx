import { useContext, useEffect, useState } from "react";
import { LinkChat } from "../link-chat.js";
import { Popover } from "radix-ui";
import { CircleDot, Copy, ExternalLink, Globe, File, FileCode, FileText, FileX, Film, FolderGit2, GitCommitHorizontal, GitMerge, GitPullRequest, Image, MessagesSquare, Music, Workflow } from "lucide-react";
import { toast } from "sonner";
import { api, navigate } from "../api.js";
import { isRtl, num, t } from "../i18n.js";
import { linkKind, refLabel } from "../link-kind.js";

// The chat a message belongs to: a working-folder file is read through that chat's route.

// A link in a message drawn as what it points at (link-kind.js, owner 2026-12-28): a working-folder file,
// another chat, or a GitLab/GitHub merge request, pull request, issue, pipeline, commit or project. A chip
// opens a small card above itself (never a full-screen view) with a preview and «باز کردن».
// A link chip reads as a link in running text: the accent's tint, border and icon (the colour plain
// links already use, and each look's own accent), the label in the text colour so it stays readable
// in both themes. Owner 2026-12-29: the grey chips were lost in the text.
const CHIP = "g-chip inline-flex max-w-full items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-1.5 align-middle text-[0.86em] font-medium text-foreground no-underline transition-colors hover:border-primary/55 hover:bg-primary/20 dark:border-primary/40 dark:bg-primary/15 dark:hover:bg-primary/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-primary";
const PLAIN = "wrap-anywhere font-medium text-primary underline";

const STATES = {
  opened: ["ok", () => t("باز")],
  open: ["ok", () => t("باز")],
  draft: ["muted", () => t("پیش‌نویس")],
  merged: ["signal", () => t("ادغام‌شده")],
  closed: ["bad", () => t("بسته")],
  success: ["ok", () => t("موفق")],
  failed: ["bad", () => t("ناموفق")],
  running: ["signal", () => t("در حال اجرا")],
  pending: ["signal", () => t("در صف")],
  created: ["signal", () => t("در صف")],
  canceled: ["muted", () => t("لغوشده")],
  skipped: ["muted", () => t("ردشده")],
  manual: ["muted", () => t("دستی")],
};
const TONE = { ok: "bg-ok/15 text-ok", bad: "bg-bad/15 text-bad", signal: "bg-signal/15 text-signal", muted: "bg-muted text-muted-foreground" };

function StateBadge({ state }) {
  if (!state) return null;
  const [tone, label] = STATES[state] || ["muted", () => state];
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${TONE[tone]}`}>{label()}</span>;
}

const REF_ICON = { mr: GitMerge, pr: GitPullRequest, issue: CircleDot, pipeline: Workflow, commit: GitCommitHorizontal, project: FolderGit2 };
const FILE_ICON = { text: FileCode, image: Image, video: Film, audio: Music, pdf: FileText, binary: File };
const KIND_LABEL = {
  mr: () => t("درخواست ادغام"),
  pr: () => t("درخواست ادغام"),
  issue: () => t("ایشو"),
  pipeline: () => t("پایپ‌لاین"),
  commit: () => t("کامیت"),
  project: () => t("پروژه"),
};

function Card({ children, label }) {
  return (
    <Popover.Portal>
      <Popover.Content
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        aria-label={label}
        dir={isRtl ? "rtl" : "ltr"}
        className="pop z-50 flex w-96 max-w-[calc(100vw-1.5rem)] flex-col gap-2.5 rounded-2xl border bg-card p-3.5 text-xs shadow-xl"
        style={{ maxHeight: "min(30rem, var(--radix-popover-content-available-height))" }}
      >
        {children}
      </Popover.Content>
    </Popover.Portal>
  );
}

function OpenButton({ href, onClick }) {
  const cls = "press inline-flex h-8 items-center gap-1.5 self-start rounded-lg border px-2.5 text-xs font-medium text-foreground hover:bg-muted";
  if (onClick) return <button type="button" className={cls} onClick={onClick}>{t("باز کردن")}</button>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
      <ExternalLink className="size-3.5 rtl:-scale-x-100" aria-hidden />
      {t("باز کردن")}
    </a>
  );
}

function Loading() {
  return (
    <div className="space-y-1.5" aria-busy="true">
      <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
      <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
    </div>
  );
}

function useLoad(path, open) {
  const [state, setState] = useState({ loading: false, data: null, error: null });
  useEffect(() => {
    if (!open || !path || state.data || state.loading) return undefined;
    let alive = true;
    setState({ loading: true, data: null, error: null });
    api(path).then(
      (data) => alive && setState({ loading: false, data, error: null }),
      (error) => alive && setState({ loading: false, data: null, error: error?.message || "error" }),
    );
    return () => {
      alive = false;
    };
  }, [open, path]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

const fileUrl = (chatId, path, extra = "") => `/api/chats/${encodeURIComponent(chatId)}/workspace-file?path=${encodeURIComponent(path)}${extra}`;
const kb = (bytes) => (bytes >= 1024 * 1024 ? t("{n} مگابایت", { n: num(Math.round(bytes / 104857.6) / 10) }) : t("{n} کیلوبایت", { n: num(Math.max(1, Math.round(bytes / 1024))) }));

function FileChip({ link }) {
  const chatId = useContext(LinkChat);
  const [open, setOpen] = useState(false);
  const { loading, data, error } = useLoad(chatId ? fileUrl(chatId, link.path, link.line ? `&line=${link.line}` : "") : null, open);
  const file = data?.file;
  const Icon = FILE_ICON[file?.kind || link.kind] || File;
  const raw = chatId ? fileUrl(chatId, link.path, "&raw=1") : null;
  // file:line is code: Latin digits, as an editor writes it.
  const label = `${link.name}${link.line ? `:${link.line}` : ""}`;
  // The asked line in the middle of the code box (only the box scrolls, never the page).
  // A callback ref, so it runs on every open, not only when the file first loads.
  const hit = (el) => {
    const box = el?.closest("pre");
    if (!box) return;
    // The box grows while the popover opens and finds its side: recentre on each resize,
    // until the reader scrolls it themselves.
    const centre = () => (box.scrollTop = el.offsetTop - box.clientHeight / 2);
    const watch = new ResizeObserver(centre);
    watch.observe(box);
    const stop = () => watch.disconnect();
    for (const e of ["wheel", "touchstart", "pointerdown", "keydown"]) box.addEventListener(e, stop, { once: true, passive: true });
  };
  // Outside a chat (a settings page, a shared page) there is nothing to read the file through.
  if (!chatId) {
    return (
      <span className={CHIP} title={link.path}>
        <Icon aria-hidden />
        <bdi dir="ltr" className="truncate">{label}</bdi>
      </span>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={CHIP} title={link.path} aria-label={t("پیش‌نمایش فایل {name}", { name: link.name })}>
          <Icon aria-hidden />
          <bdi dir="ltr" className="truncate">{label}</bdi>
        </button>
      </Popover.Trigger>
      <Card label={t("پیش‌نمایش فایل {name}", { name: link.name })}>
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <bdi dir="ltr" className="min-w-0 flex-1 truncate font-semibold text-foreground">{link.name}</bdi>
          {file?.size ? <span className="shrink-0 text-[11px] text-muted-foreground">{kb(file.size)}</span> : null}
        </div>
        {/* The end of a long path (the folder the file is in) matters more than its start: cut at the start. */}
        <span dir="rtl" className="block truncate text-left text-[11px] text-muted-foreground" title={link.path}>
          <bdi dir="ltr">{link.path}</bdi>
        </span>
        {loading ? <Loading /> : null}
        {error ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <FileX className="size-3.5" aria-hidden />
            {t("این فایل در پوشهٔ کاری این گفتگو پیدا نشد.")}
          </p>
        ) : null}
        {file?.kind === "text" && file.lines ? (
          <pre dir="ltr" className="scrollbar-thin relative max-h-64 overflow-auto rounded-lg bg-muted/50 p-2 font-mono text-[11px] leading-5">
            {file.lines.map((text, i) => {
              const n = file.start + i;
              return (
                <div key={n} ref={n === file.line ? hit : undefined} className={n === file.line ? "-mx-2 bg-signal/15 px-2" : undefined}>
                  <span className="me-3 inline-block w-8 select-none text-end text-muted-foreground">{n}</span>
                  {text || " "}
                </div>
              );
            })}
          </pre>
        ) : null}
        {file?.kind === "text" && file.tooLarge ? <p className="text-muted-foreground">{t("فایل برای پیش‌نمایش بزرگ است.")}</p> : null}
        {file?.kind === "binary" ? <p className="text-muted-foreground">{t("فایل متنی نیست.")}</p> : null}
        {file?.kind === "image" ? <img src={raw} alt={link.name} className="max-h-64 w-full rounded-lg bg-muted/40 object-contain" /> : null}
        {file?.kind === "video" ? <video src={raw} controls preload="metadata" className="max-h-64 w-full rounded-lg bg-black" /> : null}
        {file?.kind === "audio" ? <audio src={raw} controls preload="metadata" className="w-full" /> : null}
        {file?.kind === "pdf" ? <p className="text-muted-foreground">{t("فایل PDF؛ با «باز کردن» در زبانهٔ تازه دیده می‌شود.")}</p> : null}
        {file ? <OpenButton href={raw} /> : null}
      </Card>
    </Popover.Root>
  );
}

const chatTitles = new Map(); // chatId -> Promise<title|null>
function useChatTitle(chatId) {
  const [title, setTitle] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!chatTitles.has(chatId)) chatTitles.set(chatId, api(`/api/chats/${encodeURIComponent(chatId)}`).then((r) => r?.chat?.title || null, () => null));
    chatTitles.get(chatId).then((v) => alive && setTitle(v));
    return () => {
      alive = false;
    };
  }, [chatId]);
  return title;
}

function ChatChip({ link, children }) {
  const title = useChatTitle(link.chatId);
  return (
    <a
      href={`#/c/${link.chatId}`}
      className={CHIP}
      title={t("باز کردن گفتگو")}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(link.chatId);
      }}
    >
      <MessagesSquare aria-hidden />
      <span className="truncate" dir="auto">{title || children}</span>
    </a>
  );
}

function RepoChip({ link }) {
  const [open, setOpen] = useState(false);
  const readable = link.kind === "mr" || link.kind === "pr" || link.kind === "issue" || link.kind === "pipeline";
  const { loading, data } = useLoad(readable ? `/api/link-preview?url=${encodeURIComponent(link.url)}` : null, open);
  const card = data?.preview;
  const Icon = REF_ICON[link.kind] || FolderGit2;
  const host = link.type === "github" ? "GitHub" : "GitLab";
  const project = link.project.split("/").slice(-2).join("/");
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={CHIP} title={`${host} · ${link.project}`} aria-label={`${KIND_LABEL[link.kind]()} ${refLabel(link)} · ${project}`}>
          <Icon aria-hidden />
          <bdi dir="ltr" className="truncate">{link.kind === "project" ? project : `${project.split("/").pop()} ${refLabel(link)}`}</bdi>
        </button>
      </Popover.Trigger>
      <Card label={`${KIND_LABEL[link.kind]()} ${refLabel(link)}`}>
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span>{KIND_LABEL[link.kind]()}</span>
          <bdi dir="ltr" className="min-w-0 truncate">{`${link.project}${link.ref ? ` ${refLabel(link)}` : ""}`}</bdi>
          <span className="ms-auto shrink-0">{host}</span>
        </div>
        {loading ? <Loading /> : null}
        {card ? (
          <>
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 text-sm font-semibold leading-6 text-foreground" dir="auto">{card.title}</p>
              <StateBadge state={card.state} />
            </div>
            {card.source && card.target ? (
              <bdi dir="ltr" className="block truncate text-[11px] text-muted-foreground">{`${card.source} → ${card.target}`}</bdi>
            ) : null}
            {card.author ? <p className="text-[11px] text-muted-foreground">{t("از {name}", { name: card.author })}</p> : null}
            {card.pipeline || (card.kind === "pipeline" && card.jobs != null) ? (
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Workflow className="size-3.5" aria-hidden />
                <span>{t("پایپ‌لاین")}</span>
                <StateBadge state={card.pipeline || card.state} />
                {card.kind === "pipeline" && card.failed ? <span>{t("{n} جاب ناموفق", { n: num(card.failed) })}</span> : null}
              </div>
            ) : null}
          </>
        ) : null}
        {readable && !loading && data && !card ? <p className="text-muted-foreground">{t("جزئیات این مورد خوانده نشد.")}</p> : null}
        <OpenButton href={link.url} />
      </Card>
    </Popover.Root>
  );
}

// Streamdown's `a`: the same look as its own link for everything this does not recognise.
export function SmartLink({ href, children, node: _node, className, ...rest }) {
  const link = linkKind(href, { origin: typeof location !== "undefined" ? location.origin : "" });
  if (link.type === "file") return <FileChip link={link}>{children}</FileChip>;
  if (link.type === "chat") return <ChatChip link={link}>{children}</ChatChip>;
  if (link.type === "gitlab" || link.type === "github") return <RepoChip link={link}>{children}</RepoChip>;
  if (!/^https?:\/\//i.test(String(href || ""))) {
    return (
      <a {...rest} href={href} className={className || PLAIN} data-streamdown="link" rel="noreferrer" target="_blank">
        {children}
      </a>
    );
  }
  return <PlainLink href={href} className={className}>{children}</PlainLink>;
}

// Any other web link: the address above it, with «کپی» and «باز کردن», as Streamdown's own link did before
// this file took its place (owner 2026-12-28: «چرا دیگه پیام کپی و باز کردن نمیاد؟»). Ctrl/⌘/middle click
// still opens it straight away.
function PlainLink({ href, className, children }) {
  const [open, setOpen] = useState(false);
  let host = "";
  try {
    host = new URL(href).host;
  } catch {
    /* shown as written */
  }
  const copy = () => {
    navigator.clipboard?.writeText(href).then(() => toast.success(t("پیوند کپی شد")), () => toast.error(t("کپی نشد")));
    setOpen(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <a
          href={href}
          className={className || PLAIN}
          data-streamdown="link"
          rel="noopener noreferrer"
          target="_blank"
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1) {
              event.stopPropagation();
              return;
            }
            // Radix skips its own toggle on a click that is already prevented, so it is toggled here.
            event.preventDefault();
            setOpen((was) => !was);
          }}
        >
          {children}
        </a>
      </Popover.Trigger>
      <Card label={host || href}>
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
          <Globe className="size-3.5 shrink-0" aria-hidden />
          <bdi dir="ltr" className="min-w-0 truncate">{host || href}</bdi>
        </div>
        <bdi dir="ltr" className="block max-h-24 overflow-auto break-all rounded-lg bg-muted/50 px-2 py-1.5 font-mono text-[11px] leading-5 text-foreground">{href}</bdi>
        <div className="flex items-center gap-2">
          <OpenButton href={href} />
          <button type="button" onClick={copy} className="press inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium text-foreground hover:bg-muted">
            <Copy className="size-3.5" aria-hidden />
            {t("کپی")}
          </button>
        </div>
      </Card>
    </Popover.Root>
  );
}

