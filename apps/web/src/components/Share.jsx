import { useCallback, useEffect, useRef, useState } from "react";
import { Accordion, Popover } from "radix-ui";
import { Check, ChevronDown, Copy, Download, FileDown, Globe, Link2, Loader2, Search, Send, Share2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { BRAND } from "../brand.js";
import { isRtl, locale, num, t } from "../i18n.js";
import { downloadChatMarkdown } from "../chat-export.js";
import { telegramLine } from "../share-lines.js";
import { TeamSharePanel } from "./TeamShare.jsx";
import { Help } from "./SettingsParts.jsx";
import { Button, IconButton } from "./form.jsx";
import { afterRefusal, confirmMatches, failedInviteNotes, needsConfirm, sourceLabel } from "../share-confirm.js";

export function shareUrl(token) {
  return `${window.location.origin}/#/s/${token}`;
}

// Sharing one chat, as a short list of sections (owner 2026-12-22: «این منوی شیر رو چند بخشی کن و لیستی»):
// each row says its state in one line and opens in place. «تیم» only when the install has someone besides
// the owner; «تلگرام» (privately with one person: the invite and a code go to their Telegram from the
// owner's account; they read live and leave notes) only with the server's PRIVATE_SHARE switch, or shares
// left from when it was on; «لینک عمومی» (anyone with it sees the whole conversation, tool output, files
// and charts included; revoking kills the link); «دانلود مارک‌داون» saves the chat as one .md file.
// Every section stays mounted (closed ones hidden) so its row can say its state before it is opened.
export function SharePanel({ chatId, privateShare = false }) {
  const [lines, setLines] = useState({}); // section → its one-line state; null hides the row, undefined: still reading
  const [open, setOpen] = useState("");
  const [saving, setSaving] = useState(false);
  const report = useCallback((id, line) => setLines((all) => (all[id] === line ? all : { ...all, [id]: line })), []);
  const onTeam = useCallback((line) => report("team", line), [report]);
  const onTelegram = useCallback((line) => report("telegram", line), [report]);
  const onLink = useCallback((line) => report("link", line), [report]);

  // «دانلود مارک‌داون»: the whole timeline (not only the page held in the open chat) as a .md file.
  const exportMd = async () => {
    setSaving(true);
    try {
      const [{ chat }, tl] = await Promise.all([api(`/api/chats/${chatId}`), api(`/api/chats/${chatId}/timeline`)]);
      // The timeline route answers { timeline: { messages, … }, rev } (an older build, the timeline itself).
      const messages = tl?.timeline?.messages || tl?.messages || [];
      if (!messages.length) throw new Error(t("گفتگو پیامی ندارد"));
      downloadChatMarkdown(chat?.title, messages);
    } catch (error) {
      toast.error(t("خطا: {message}", { message: error.message }));
    } finally {
      setSaving(false);
    }
  };

  if (!chatId) return null;
  return (
    <Accordion.Root type="single" collapsible value={open} onValueChange={setOpen} dir={isRtl ? "rtl" : "ltr"} className="text-sm">
      <ShareRow id="team" icon={Users} title={t("تیم")} line={lines.team}>
        <TeamSharePanel chatId={chatId} onState={onTeam} />
      </ShareRow>
      <ShareRow id="telegram" icon={Send} title={t("تلگرام")} line={lines.telegram}>
        <PrivateShares chatId={chatId} canInvite={privateShare} onState={onTelegram} />
      </ShareRow>
      <ShareRow id="link" icon={Globe} title={t("لینک عمومی")} line={lines.link}>
        <PublicLink chatId={chatId} onState={onLink} />
      </ShareRow>
      <button type="button" disabled={saving} onClick={exportMd} className={ROW} data-share-row="markdown">
        <RowIcon icon={FileDown} />
        <RowText title={t("دانلود مارک‌داون")} line={{ text: t("همهٔ پیام‌ها در یک فایل متنی") }} />
        {saving ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden /> : <Download className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      </button>
    </Accordion.Root>
  );
}

const ROW = "press flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-60";
const RowIcon = ({ icon: Icon, on = false }) => (
  <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${on ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`} aria-hidden>
    <Icon className="size-4" />
  </span>
);
const RowText = ({ title, line }) => (
  <span className="min-w-0 flex-1">
    <span className="block font-medium">{title}</span>
    {line === undefined ? <span className="mt-1 block h-3 w-24 animate-pulse rounded bg-muted" aria-hidden /> : line ? <span className="block truncate text-xs text-muted-foreground">{line.text}</span> : null}
  </span>
);

// One section: a row that opens in place. line: { text, on } from the section itself; null: not offered here.
function ShareRow({ id, icon, title, line, children }) {
  return (
    <Accordion.Item value={id} hidden={line === null} className="rounded-lg data-[state=open]:bg-muted/40">
      <Accordion.Header asChild>
        <div>
          <Accordion.Trigger className={`${ROW} group data-[state=open]:hover:bg-transparent`} data-share-row={id}>
            <RowIcon icon={icon} on={Boolean(line?.on)} />
            <RowText title={title} line={line} />
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" aria-hidden />
          </Accordion.Trigger>
        </div>
      </Accordion.Header>
      <Accordion.Content forceMount className="px-2 pb-3 data-[state=closed]:hidden">{children}</Accordion.Content>
    </Accordion.Item>
  );
}

// The public read-only link: make it (copied at once), copy it, turn it off.
function PublicLink({ chatId, onState }) {
  const [share, setShare] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api(`/api/chats/${chatId}/share`).then((r) => setShare(r.share), () => setShare(null));
  }, [chatId]);
  useEffect(() => {
    if (share !== undefined) onState(share ? { text: t("روشن · هر کس لینک را دارد، بدون ورود می‌بیند"), on: true } : { text: t("خاموش") });
  }, [share, onState]);

  const copy = async (token) => {
    try {
      await navigator.clipboard.writeText(shareUrl(token));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toast.success(t("لینک کپی شد"));
    } catch {
      // clipboard blocked (e.g. plain HTTP): the link is visible in the field to copy by hand
    }
  };
  const act = async (method) => {
    setBusy(true);
    try {
      const r = await api(`/api/chats/${chatId}/share`, { method });
      setShare(method === "POST" ? r.share : null);
      if (method === "POST") await copy(r.share.token);
      else toast(t("لینک عمومی غیرفعال شد"));
    } catch (error) {
      toast.error(t("خطا: {message}", { message: error.message }));
    } finally {
      setBusy(false);
    }
  };

  const help = <Help title={t("لینک عمومی")}><p>{t("هر کس لینک را داشته باشد، بدون ورود می‌بیند")}</p><p>{t("خروجی ابزارها، فایل‌ها و نمودارهای همین گفتگو هم دیده می‌شوند؛ پیام‌های بعدی هم در لینک می‌آیند.")}</p></Help>;
  if (share === undefined) return <Loader2 className="size-4 animate-spin text-muted-foreground" />;
  return share ? (
    <div className="space-y-2">
      <div className="flex items-center gap-1 rounded-lg border bg-background p-1">
        <Link2 className="ms-1.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input readOnly value={shareUrl(share.token)} onFocus={(e) => e.target.select()} aria-label={t("لینک عمومی")} className="ltr min-w-0 flex-1 bg-transparent px-1 font-mono text-xs outline-none" />
        <IconButton label={t("کپی")} onClick={() => copy(share.token)} className="sm:size-7">
          {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
        </IconButton>
      </div>
      <div className="flex items-center gap-1">
        {help}
        <Button variant="danger" size="sm" disabled={busy} onClick={() => act("DELETE")} className="ms-auto">{t("غیرفعال کردن لینک")}</Button>
      </div>
    </div>
  ) : (
    <div className="flex items-center gap-1">
      {help}
      <Button variant="primary" size="sm" icon={Globe} busy={busy} onClick={() => act("POST")} className="ms-auto">{t("ساخت لینک عمومی")}</Button>
    </div>
  );
}

export function ShareButton({ chatId, privateShare = false }) {
  const [open, setOpen] = useState(false);
  if (!chatId) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="press flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted" aria-label={t("اشتراک‌گذاری")}>
          <Share2 className="size-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="pop z-50 w-80 max-w-[calc(100vw-1rem)] scrollbar-thin overflow-y-auto rounded-xl border bg-card p-1.5 text-sm shadow-xl" collisionPadding={8} style={{ maxHeight: "var(--radix-popover-content-available-height)" }}>
          {open ? <SharePanel chatId={chatId} privateShare={privateShare} /> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const fa = (n) => num(n || 0);
const when = (iso) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "");

// Private shares of this chat: invite one person by their Telegram, see who opened it, close it.
// canInvite: the PRIVATE_SHARE switch. Off, nothing shows — unless shares made while it was on are
// left, which can still be closed here (off pauses them; it does not close them).
function PrivateShares({ chatId, canInvite, onState }) {
  const [shares, setShares] = useState(undefined);
  const [telegram, setTelegram] = useState(true);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState(null);
  const [typed, setTyped] = useState(""); // the exact @username, for someone not in the owner's contacts
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  // Search as the owner types, like Telegram's search box; the latest answer wins.
  useEffect(() => {
    const q = query.trim();
    if (picked || !q) {
      setPeople([]);
      setSearching(false);
      return undefined;
    }
    const id = ++asked.current;
    setSearching(true);
    const timer = setTimeout(() => {
      api(`/api/chats/${chatId}/private-shares/people?q=${encodeURIComponent(q)}`).then(
        (r) => id === asked.current && setPeople(r.people || []),
        (error) => id === asked.current && (setPeople([]), toast.error(error.message)),
      ).finally(() => id === asked.current && setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, picked, chatId]);

  const refresh = () =>
    api(`/api/chats/${chatId}/private-shares`).then(
      (r) => {
        setShares(r.shares);
        setTelegram(r.telegram !== false);
        for (const note of failedInviteNotes(r)) toast.error(note);
      },
      () => setShares([]),
    );
  useEffect(() => {
    refresh();
  }, [chatId]);

  const invite = async (event) => {
    event.preventDefault();
    if (!picked || (needsConfirm(picked) && !confirmMatches(picked, typed))) return;
    setBusy(true);
    try {
      const r = await api(`/api/chats/${chatId}/private-shares`, { method: "POST", body: { to: picked.peerId, ...(needsConfirm(picked) ? { confirmUsername: typed } : {}) } });
      toast.success(r.sent === "pending" ? t("دعوت برای {name} در صف تلگرام است؛ اگر نرسید همین‌جا خبر می‌دهیم.", { name: r.share.grantee }) : t("دعوت در تلگرام برای {name} رفت", { name: r.share.grantee }));
      setPicked(null);
      setTyped("");
      setQuery("");
      await refresh();
    } catch (error) {
      // Not a contact: the server asks for the exact @username first (409 + confirm).
      const again = afterRefusal(picked, error);
      if (again) setPicked(again);
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const close = async (token, grantee) => {
    try {
      await api(`/api/chats/${chatId}/private-shares/${token}`, { method: "DELETE" });
      toast(t("دسترسی {name} بسته شد", { name: grantee }));
      await refresh();
    } catch (error) {
      toast.error(error.message);
    }
  };

  useEffect(() => {
    if (shares !== undefined) onState(telegramLine(shares, canInvite, telegram));
  }, [shares, canInvite, telegram, onState]);

  if (!canInvite && !shares?.length) return null;
  return (
    <div>
      {shares === undefined ? (
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      ) : (
        <>
          {shares.length ? (
            <ul className="space-y-1.5">
              {shares.map((s) => (
                <li key={s.token} className="flex items-center gap-2 rounded-lg border bg-background px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" dir="auto">{s.grantee}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.state === "active" ? t("باز کرده · {n} بار · آخرین بار {when}", { n: fa(s.views), when: when(s.lastSeenAt || s.claimedAt) }) : t("دعوت رفته؛ هنوز باز نکرده")}
                    </p>
                  </div>
                  <IconButton label={t("بستن دسترسی")} tone="danger" onClick={() => close(s.token, s.grantee)} className="sm:size-7">
                    <X className="size-3.5" />
                  </IconButton>
                </li>
              ))}
            </ul>
          ) : null}
          {!canInvite ? null : telegram ? (
            <form onSubmit={invite} className={shares.length ? "mt-2" : ""}>
              {picked ? (
                <div className="flex items-center gap-1 rounded-lg border bg-background p-1">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5">
                    <span className="truncate font-medium" dir="auto">{picked.title}</span>
                    {picked.username ? <span className="ltr truncate text-xs text-muted-foreground">@{picked.username}</span> : null}
                  </span>
                  <button type="button" onClick={() => (setPicked(null), setTyped(""))} className="press flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" aria-label={t("انتخاب دیگری")}>
                    <X className="size-3.5" />
                  </button>
                  <button type="submit" disabled={busy || (needsConfirm(picked) && !confirmMatches(picked, typed))} className="press flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50">
                    {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />} {t("دعوت")}
                  </button>
                </div>
              ) : null}
              {picked && needsConfirm(picked) ? (
                <div className="mt-1.5 space-y-1 px-1 text-xs text-muted-foreground">
                  <p>{t("{source}؛ برای اطمینان نامِ کاربریِ دقیقش را بنویسید.", { source: sourceLabel(picked) })}</p>
                  {picked.username ? (
                    <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`@${picked.username}`} dir="ltr" autoComplete="off" className="w-full rounded-md border bg-background px-2 py-1 text-sm outline-none" />
                  ) : (
                    <p className="text-bad">{t("نامِ کاربری ندارد؛ اول او را در تلگرام به مخاطبانتان اضافه کنید.")}</p>
                  )}
                </div>
              ) : null}
              {picked ? null : (
                <>
                  <div className="flex items-center gap-1.5 rounded-lg border bg-background px-2 py-1.5">
                    {searching ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" /> : <Search className="size-3.5 shrink-0 text-muted-foreground" />}
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={t("جستجوی نام یا آی‌دی در تلگرام")}
                      className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                      dir={query ? "auto" : isRtl ? "rtl" : "ltr"}
                      autoComplete="off"
                    />
                  </div>
                  {query.trim() && !searching ? (
                    people.length ? (
                      <ul className="mt-1 max-h-56 overflow-y-auto rounded-lg border bg-background p-1">
                        {people.map((p) => (
                          <li key={p.peerId}>
                            <button type="button" onClick={() => setPicked(p)} className="press flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted">
                              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-medium text-primary">{[...(p.title || "?")][0]}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate" dir="auto">{p.title}</span>
                                {p.username ? <span className="ltr block truncate text-xs text-muted-foreground">@{p.username}</span> : null}
                                <span className="block truncate text-[11px] text-muted-foreground">{sourceLabel(p)}</span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 px-1 text-xs text-muted-foreground">{t("کسی با این نام در تلگرامِ شما پیدا نشد.")}</p>
                    )
                  ) : null}
                </>
              )}
            </form>
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">{t("برای اشتراکِ خصوصی، اول تلگرامِ خودتان را از تنظیمات به {name} وصل کنید.", { name: BRAND.name })}</p>
          )}
        </>
      )}
    </div>
  );
}
