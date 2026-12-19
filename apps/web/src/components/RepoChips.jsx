import { useState } from "react";
import { Popover } from "radix-ui";
import { Command } from "cmdk";
import { Check, Folder, FolderGit2, FolderInput, GitBranch, Loader2, Plus, Server, Star } from "lucide-react";
import { toast } from "sonner";
import { api, usePolling } from "../api.js";
import { FOLDER_BUSY, folderSwitchError, folderSwitchLines } from "../folder-switch.js";
import { copyText } from "../copy.js";
import { useFlag, useLook } from "../ui-prefs.js";
import { RefChips } from "./RefChips.jsx";
import { NovaSheet, useIsMobile } from "./NovaSheet.jsx";
import { isMember } from "../auth-me.js";
import { t } from "../i18n.js";
import { askConfirm } from "../dialog.jsx";

// The row above the composer (from Karsara): where the chat runs, the repo it works on (picked
// before the first message; then fixed), its own branch and its worktree. Each chip does something:
// the repo opens the picker, branch and worktree copy themselves. Once the chat has its worktree,
// picking another repo moves the chat there after a confirmation (the old tree is set aside whole).

// «تغییر ریپو» on a chat that already works in its own worktree.
async function switchFolder(chatId, repo) {
  try {
    const preview = await api(`/api/chats/${chatId}/folder?repo=${encodeURIComponent(repo)}`);
    if (preview.busy) return toast.error(FOLDER_BUSY);
    if (!(await askConfirm(t("این گفتگو به {repo} برود؟\n\n{join}", { repo, join: folderSwitchLines(preview).join("\n") })))) return;
    await api(`/api/chats/${chatId}/folder`, { method: "POST", body: { repo } });
    toast.success(t("گفتگو به {repo} رفت", { repo }));
  } catch (error) {
    toast.error(folderSwitchError(error));
  }
}

const chip = "g-chip inline-flex h-7 max-w-56 shrink-0 items-center gap-1.5 rounded-lg border border-border/70 bg-muted/40 px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0";

function CopyChip({ icon, value, label, title }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={chip}
      title={copied ? t("کپی شد") : title || value}
      onClick={async () => {
        if (!value || !(await copyText(value))) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {icon} <span className="ltr truncate">{copied ? t("کپی شد") : label}</span>
    </button>
  );
}

// `group`: { name, onClear } — the owner's group a new chat from a group's «+» goes into (× drops it).
export function RepoChips({ chatId = null, repo: chosen = null, locked = false, branch = null, worktreePath = null, onRepoChange, group = null }) {
  // A new chat with no choice yet starts on the server's default repo (platform-gitops).
  const member = isMember();
  // A member gets only the repos the owner gave them (the server filters the list).
  const repos = usePolling("/api/repos", 5 * 60_000);
  const repo = chosen ?? (locked ? "" : repos?.default || "");
  const karsara = useFlag("repoCapsule"); // «چیپ «کپسول»» (ui-prefs.js)
  // The very first visit, before the list ever arrived: the chip's place, not «بدون ریپو» that then changes.
  const waiting = !member && !repos && chosen == null && !locked;
  if (member && !(repos?.repos || []).length) {
    if (!group) return null;
    return (
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1">
        <span className={chip} title={t("این گفتگو در این گروه ساخته می‌شود")}>
          <FolderInput /> <span className="truncate" dir="auto">{group.name}</span>
          <button type="button" onClick={group.onClear} className="-me-1 rounded-full px-1 hover:text-foreground" aria-label={t("بیرون از گروه بساز")}>×</button>
        </span>
      </div>
    );
  }
  return (
    <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {karsara ? (
        <span className={chip} title={t("محیط اجرا: کپسول")}>
          <Server /> <span>{t("کپسول")}</span>
        </span>
      ) : (
        <span className={chip} title={t("اجرا روی سرور گریفین؛ build و تست در sandbox همان سرور")}>
          <Server /> <span>{t("سرور گریفین")}</span>
        </span>
      )}
      {waiting ? (
        <span className={`${chip} w-28 animate-pulse`} aria-hidden />
      ) : locked && chatId && repo ? (
        <RepoPicker repo={repo} moving canClone={!member} onChange={(next) => next && next !== repo && switchFolder(chatId, next)} />
      ) : locked || !onRepoChange ? (
        repo ? <CopyChip icon={<Folder />} value={repo} label={repo} title={t("ریپوی این گفتگو: {repo} (کپی)", { repo })} /> : null
      ) : (
        <RepoPicker repo={repo} canClone={!member} onChange={onRepoChange} />
      )}
      {repo && branch ? <CopyChip icon={<GitBranch />} value={branch} label={branch} title={t("کپی نام شاخه: {branch}", { branch })} /> : null}
      {repo ? (
        worktreePath ? (
          <CopyChip icon={<FolderGit2 />} value={worktreePath} label="worktree" title={t("کپی مسیر worktree: {path}", { path: worktreePath })} />
        ) : karsara && !branch ? null : (
          // The karsara look shows the not-yet-made worktree only once the chat has its branch.
          <span className={chip} title={t("این گفتگو worktree و شاخهٔ جدای خودش را می‌گیرد؛ با اولین پیام ساخته می‌شود")}>
            <FolderGit2 /> <span>worktree</span>
          </span>
        )
      ) : null}
      <RefChips chatId={chatId} />
      {group ? (
        <span className={chip} title={t("این گفتگو در این گروه ساخته می‌شود")}>
          <FolderInput /> <span className="truncate" dir="auto">{group.name}</span>
          <button type="button" onClick={group.onClear} className="-me-1 rounded px-1 hover:text-foreground" aria-label={t("بیرون از گروه بساز")}>×</button>
        </span>
      ) : null}
    </div>
  );
}

function RepoPicker({ repo, onChange, moving = false, canClone = true }) {
  const mobile = useIsMobile();
  const [refresh, setRefresh] = useState(0);
  const known = usePolling("/api/repos", 5 * 60_000);
  const fresh = usePolling(refresh ? `/api/repos?r=${refresh}` : null, 5 * 60_000);
  const list = fresh || known;
  const repos = list?.repos || [];
  const [defaultRepo, setDefaultRepo] = useState(undefined);
  const currentDefault = defaultRepo !== undefined ? defaultRepo : list?.default || null;
  const [open, setOpen] = useState(false);
  // Each opening reads the list again: a repo cloned after this page loaded (another chat's agent)
  // only showed up after a reload, or once the first message moved the page to the chat (2026-10-28).
  const toggle = (next) => {
    if (next) setRefresh((n) => n + 1);
    setOpen(next);
  };
  const [query, setQuery] = useState("");
  const [cloning, setCloning] = useState(false);
  const pick = (value) => {
    onChange(value);
    setOpen(false);
  };
  // A git URL typed or pasted in the search box is cloned by the app (GitHub or any host); a GitLab
  // "group/name" goes to the install's GitLab.
  const typed = query.trim();
  const url = canClone && /^(https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)\S+$/.test(typed) ? typed : null;
  const project = canClone && !url && /^[\w.-]+(\/[\w.-]+)+$/.test(typed) ? typed : null;
  // «پیش‌فرض کن»: the repo every new chat starts on (Settings → «ریپوی پیش‌فرض» is the same setting).
  const makeDefault = async (name) => {
    try {
      const out = await api("/api/repos/default", { method: "PUT", body: { repo: name } });
      setDefaultRepo(out.default);
      toast.success(out.default ? t("«{repo}» ریپوی پیش‌فرض چت‌های تازه شد", { repo: out.default }) : t("ریپوی پیش‌فرض برداشته شد"));
    } catch (error) {
      toast.error(String(error?.message || error));
    }
  };
  const clone = async () => {
    setCloning(true);
    try {
      const result = await api("/api/repos/clone", { method: "POST", body: url ? { url } : { project } });
      setRefresh((n) => n + 1);
      toast.success(t("{repo} کلون شد", { repo: result.repo }));
      pick(result.repo);
    } catch (error) {
      toast.error(t("کلون نشد: {error}", { error: error.message }));
    } finally {
      setCloning(false);
    }
  };
  const triggerTitle = moving ? t("ریپوی این گفتگو (انتخاب ریپوی دیگر = بردن گفتگو به آن، بعد از تأیید)") : t("ریپوی این گفتگو");
  const triggerBody = (
    <>
      <Folder /> <span className="ltr truncate">{repo || t("بدون ریپو")}</span>
    </>
  );
  // On a phone the picker is a bottom sheet like the model picker: the small popover opened above the
  // composer sat behind the keyboard / other layers and its rows could not be tapped (2026-12-16).
  const body = (
          <Command loop className="flex flex-col">
            <Command.Input value={query} onValueChange={setQuery} autoFocus={!mobile} placeholder={t("جستجو، یا آدرس git برای افزودن ریپو…")} className="border-b bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-muted-foreground" />
            <Command.List className="scrollbar-thin max-h-72 overflow-y-auto p-1">
              {moving ? null : (
                <Command.Item value="__none" onSelect={() => pick("")} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 data-[selected=true]:bg-muted">
                  <span className="flex-1">{t("بدون ریپو")}</span>
                  {!repo ? <Check className="size-3.5" /> : null}
                </Command.Item>
              )}
              {repos.map((name) => (
                <Command.Item key={name} value={name} onSelect={() => pick(name)} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 data-[selected=true]:bg-muted">
                  <Folder className="size-3.5 text-muted-foreground" />
                  <span className="ltr flex-1 truncate">{name}</span>
                  {currentDefault === name ? <span className="shrink-0 rounded-md bg-primary/10 px-1.5 text-[10px] text-primary">{t("پیش‌فرض")}</span> : null}
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      makeDefault(currentDefault === name ? "" : name);
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                    className={`press shrink-0 rounded-md p-1 hover:bg-background ${currentDefault === name ? "text-primary" : "text-muted-foreground/60 hover:text-foreground"}`}
                    title={currentDefault === name ? t("برداشتن از پیش‌فرض") : t("پیش‌فرض کن: چت‌های تازه با این ریپو شروع شوند")}
                    aria-label={currentDefault === name ? t("برداشتن از پیش‌فرض") : t("پیش‌فرض کن")}
                  >
                    <Star className={`size-3.5 ${currentDefault === name ? "fill-current" : ""}`} />
                  </button>
                  {repo === name ? <Check className="size-3.5" /> : null}
                </Command.Item>
              ))}
              {!repos.length && !typed ? (
                <p className="px-2.5 py-2 text-xs leading-5 text-muted-foreground">{t("هنوز ریپویی نیست. آدرس git را این‌جا بچسبانید (مثلاً https://github.com/owner/repo) تا کلون شود.")}</p>
              ) : null}
              {url ? (
                <Command.Item value={`__clone ${url}`} disabled={cloning} onSelect={clone} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 data-[selected=true]:bg-muted">
                  {cloning ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                  <span className="min-w-0 flex-1 truncate">{t("افزودن ریپو از این آدرس")}</span>
                </Command.Item>
              ) : null}
              {project ? (
                <Command.Item value={`__clone ${project}`} disabled={cloning} onSelect={clone} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 data-[selected=true]:bg-muted">
                  {cloning ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                  <span className="flex-1">{t("کلون")} <span className="ltr">{project}</span> {t("از گیت‌لب")}</span>
                </Command.Item>
              ) : null}
            </Command.List>
          </Command>
  );
  if (mobile) {
    return (
      <>
        <button type="button" onClick={() => toggle(true)} className={chip} title={triggerTitle}>{triggerBody}</button>
        <NovaSheet open={open} onOpenChange={toggle} title={t("ریپوی این گفتگو")}>
          <div className="px-1 pb-[max(env(safe-area-inset-bottom),0.75rem)]">{body}</div>
        </NovaSheet>
      </>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Popover.Trigger asChild>
        <button type="button" className={`${chip} data-[state=open]:text-foreground`} title={triggerTitle}>{triggerBody}</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" side="top" sideOffset={8} className="pop z-50 w-72 overflow-hidden rounded-xl border bg-card text-sm shadow-xl">
          {body}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
