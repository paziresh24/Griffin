import { useState } from "react";
import { Check, ChevronDown, Clock, RotateCcw, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AskCard } from "./Ask.jsx";
import { SidebarSuggestions, useSuggestions } from "./ChatTools.jsx";
import { refreshInbox } from "../inbox.js";
import { ago } from "../chat-list.js";
import { waitingSend } from "../telegram.js";
import { api, navigate } from "../api.js";
import { isPlainClick } from "../sidebar-width.js";
import { exactTime } from "../elapsed.js";
import { locale, num, t } from "../i18n.js";
import { textDir } from "../dir.js";
import { focusChore } from "../focus.js";
import { useFlag, useLook } from "../ui-prefs.js";

// «منتظر شما» on the home page: what waits for the owner, one row per kind of decision (inbox.mjs
// groups), each opened to its rows and settled in place or all at once. Owner 2026-12-21: «یه سری کار
// منتظر من که من هیچکدومشون رو نمیفهمم… ۲۰۰ ۳۰۰ تا» — an engine's limit is one line of the system's,
// raw errors sit behind «جزئیات», and rows older than three days file under «قدیمی‌تر».

const fa = (n) => num(Number(n || 0));
const tag = "g-tag shrink-0 rounded bg-muted px-1.5 text-[11px] text-muted-foreground";
const btn = "g-btn press inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50 pointer-coarse:min-h-11";
const primaryBtn = "g-btn g-btn-primary press inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground disabled:opacity-50 pointer-coarse:min-h-11";

// The count as a tag: «· ۱» reads as «۱۰» (the Persian zero is a dot).
// A chat row is a real link (a long press on a phone opens the browser's own «Open in new tab» menu);
// a plain tap still opens it inside the app, Ctrl/Shift/middle click is left to the browser.
const openChat = (event, id) => {
  if (!isPlainClick(event)) return;
  event.preventDefault();
  navigate(id);
};

const Heading = ({ count = 0, children }) => (
  <h3 className="g-nova-board-heading flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
    <span>{children}</span>
    {count ? <span className={`${tag} g-nova-board-count`}>{fa(count)}</span> : null}
  </h3>
);

// The group's line, short and plain («Replies that didn't send», «Disk watch: runs didn't finish»).
export function groupTitle(group) {
  const key = group?.key || "";
  if (key.startsWith("job:")) return t("{job}: اجرا تمام نشد", { job: group.jobName || t("جاب") });
  return (
    {
      approval: t("تأییدها"),
      question: t("سؤال‌ها"),
      "telegram:failed": t("جواب‌هایی که نرفت"),
      "telegram:draft": t("پیش‌نویس‌های نگه‌داشته"),
      "telegram:brake": t("پیام‌های عقب‌افتاده"),
      access: t("دسترسی‌های خواسته‌شده"),
      chore: t("کارهای شما"),
      kept: t("پیام‌هایی که نرسید"),
      note: t("یادآورهایی که اجرا نشد"),
      older: t("قدیمی‌تر از سه روز"),
    }[key] || key
  );
}

// One row: its line, and what is behind «جزئیات» (the text, a raw provider error).
export function rowText(item) {
  if (item.kind === "telegram") return { line: item.name || "", detail: item.text || "" };
  if (item.kind === "kept") return { line: item.title || t("گفتگوی جدید"), detail: item.text || "" };
  if (item.kind === "note") return { line: item.text || "", detail: item.error || "" };
  if (item.kind === "chore") return { line: item.title || "", detail: item.detail || "" };
  return { line: item.title ? `${item.title} — ${item.question || ""}` : item.question || "", detail: item.detail || "" };
}

const post = (path, body) => api(path, { method: "POST", ...(body ? { body } : {}) });
// What settles a row: go (send again, run again, done) and let go (dismiss, resolved, delete).
// A question or an approval is answered in its own chat; a held draft goes only one by one.
export function rowActions(item) {
  if (item.kind === "telegram") {
    const send = waitingSend(item.waitingKind, item.op);
    return {
      go: send ? { label: send.label, Icon: Send, run: () => post(`/api/telegram/waiting/${item.waitingId}`, { action: "send" }), bulk: item.waitingKind !== "draft" } : null,
      drop: { label: t("ولش کن"), Icon: X, run: () => post(`/api/telegram/waiting/${item.waitingId}`, { action: "dismiss" }) },
    };
  }
  if (item.kind === "kept") {
    return {
      go: { label: t("ارسال دوباره"), Icon: RotateCcw, run: () => post(`/api/chats/${item.chatId}/retry`), bulk: true },
      // «حل شد» drops what was kept and stops counting the chat as failed.
      drop: { label: t("حل شد"), Icon: Check, run: () => post(`/api/chats/${item.chatId}/resolve`) },
    };
  }
  if (item.kind === "note") {
    return {
      go: { label: t("دوباره اجرا"), Icon: RotateCcw, run: () => post(`/api/notes/${item.noteId}/run`), bulk: true },
      drop: { label: t("حذف"), Icon: Trash2, run: () => api(`/api/notes/${item.noteId}`, { method: "DELETE" }) },
    };
  }
  if (item.kind === "chore") {
    return {
      go: { label: item.access ? t("دادم") : t("انجام شد"), Icon: Check, run: () => post(`/api/inbox/chores/${item.choreId}`, { action: "done" }) },
      drop: { label: t("ولش کن"), Icon: X, run: () => post(`/api/inbox/chores/${item.choreId}`, { action: "dismiss" }) },
    };
  }
  return { go: null, drop: null };
}

// Every row of a group, one after the other; a failed one stays (and is counted).
async function runAll(items, pick) {
  let failed = 0;
  for (const item of items) {
    const action = rowActions(item)[pick];
    if (!action) continue;
    try {
      await action.run();
    } catch {
      failed += 1;
    }
  }
  refreshInbox();
  if (failed) toast.error(t("{n} مورد انجام نشد", { n: fa(failed) }));
  else toast.success(t("انجام شد"));
}

const ROWS_SHOWN = 20;

// The engine's limit as the system's own line, never one card per chat: «Claude: 12 go on at 09:00»,
// and «use another model now» when one of them has another usable engine.
function LimitLine({ limit, nova }) {
  const [busy, setBusy] = useState(false);
  const at = new Date(limit.at);
  const clock = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  // A weekly reset is days away: its weekday, not a bare hour.
  const when = at.getTime() - Date.now() > 20 * 3_600_000 ? t("{day} ساعت {clock}", { day: at.toLocaleDateString(locale, { weekday: "long" }), clock }) : t("ساعت {clock}", { clock });
  const switchNow = async () => {
    setBusy(true);
    try {
      const { moved } = await post("/api/inbox/limit/switch");
      toast.success(t("{n} کار با مدل دیگر ادامه می‌دهد", { n: fa(moved) }));
    } catch (caught) {
      toast.error(caught.message || t("انجام نشد"));
    } finally {
      setBusy(false);
      refreshInbox();
    }
  };
  return (
    <div className={`${nova ? "g-nova-board-card rounded-2xl" : "rounded-xl bg-card"} flex min-w-0 items-center gap-3 border px-3 py-2.5 text-sm`}>
      <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{limit.engines?.length ? t("{engine}: سقف مصرف پر شد", { engine: limit.engines.join(t("، ")) }) : t("سقف مصرف پر شد")}</p>
        <p className="text-xs text-muted-foreground">{t("{n} کار {when} خودش ادامه می‌دهد", { n: fa(limit.count), when })}</p>
      </div>
      {limit.canSwitch ? (
        <button type="button" disabled={busy} onClick={switchNow} className={btn}>
          {t("الان با مدل دیگر")}
        </button>
      ) : null}
    </div>
  );
}

function WaitingRow({ item, nova, onePlace }) {
  const [busy, setBusy] = useState(false);
  const { line, detail } = rowText(item);
  const { go, drop } = rowActions(item);
  const open = item.sourceChatId || item.chatId;
  const ask = item.kind === "approval" || item.kind === "question";
  const act = async (action) => {
    setBusy(true);
    try {
      await action.run();
    } catch (caught) {
      toast.error(item.kind === "kept" && caught.status === 409 ? t("هنوز در حال کار است") : caught.message || t("انجام نشد"));
    } finally {
      setBusy(false);
      refreshInbox();
    }
  };
  return (
    <li className={`${nova ? "g-nova-board-row" : ""} px-3 py-2 text-sm`}>
      <div className="flex min-w-0 items-center gap-2">
        <a href={open ? `#/c/${open}` : undefined} onClick={(event) => (item.kind === "chore" ? focusChore(item) : open && openChat(event, open))} className="flex min-w-0 flex-1 items-center gap-2 pointer-coarse:min-h-11">
          <span className="min-w-0 flex-1 truncate" dir="auto">{line}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" title={exactTime(item.at)}>{ago(item.at)}</span>
        </a>
        {[go, drop].filter(Boolean).map((action) => (
          <button key={action.label} type="button" disabled={busy} onClick={() => act(action)} aria-label={action.label} title={action.label} className="flex size-7 shrink-0 items-center justify-center rounded-lg border text-muted-foreground transition hover:text-foreground disabled:opacity-50 pointer-coarse:size-9">
            <action.Icon className={`size-3.5 ${action.Icon === Send ? "rtl:-scale-x-100" : ""}`} />
          </button>
        ))}
      </div>
      {ask && !onePlace ? (
        <AskCard args={{ question: item.question, options: item.options, multiSelect: item.multiSelect, detail: item.detail, via: item.via, step: item.step }} chatId={item.chatId} askId={item.askId} onDone={refreshInbox} />
      ) : detail ? (
        <details className="mt-0.5 text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{t("جزئیات")}</summary>
          <p className="mt-1 line-clamp-6 whitespace-pre-wrap" dir="auto">{detail}</p>
        </details>
      ) : null}
    </li>
  );
}

function WaitingGroup({ group, items, nova, onePlace }) {
  const [openState, setOpen] = useState(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const open = openState ?? items.length <= 3;
  const shown = all ? items : items.slice(0, ROWS_SHOWN);
  const canGo = items.some((item) => rowActions(item).go?.bulk);
  const canDrop = items.some((item) => rowActions(item).drop);
  const goLabel = items.length > 1 ? t("همه دوباره") : t("دوباره");
  const dropLabel = items.length > 1 ? t("کنار گذاشتن همه") : t("ولش کن");
  const bulk = async (pick) => {
    setBusy(true);
    await runAll(items, pick);
    setBusy(false);
  };
  return (
    <li className={nova ? "" : "bg-card"}>
      <div className={`${nova ? "g-nova-board-row" : ""} flex min-w-0 items-center gap-2 px-3 py-2 text-sm`}>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 text-start pointer-coarse:min-h-11">
          <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition ${open ? "" : "-rotate-90 rtl:rotate-90"}`} aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium" dir={textDir(groupTitle(group))}>{groupTitle(group)}</span>
          <span className={`${tag} g-nova-board-count`}>{fa(items.length)}</span>
        </button>
        {canGo ? (
          <button type="button" disabled={busy} onClick={() => bulk("go")} className={primaryBtn} aria-label={goLabel} title={goLabel}>
            <RotateCcw className="size-3.5" /> <span className="hidden sm:inline">{goLabel}</span>
          </button>
        ) : null}
        {canDrop ? (
          <button type="button" disabled={busy} onClick={() => bulk("drop")} className={btn} aria-label={dropLabel} title={dropLabel}>
            <X className="size-3.5" /> <span className="hidden sm:inline">{dropLabel}</span>
          </button>
        ) : null}
      </div>
      {open ? (
        <ul className="divide-y border-t">
          {shown.map((item) => <WaitingRow key={item.id} item={item} nova={nova} onePlace={onePlace} />)}
          {items.length > shown.length ? (
            <li>
              <button type="button" onClick={() => setAll(true)} className="w-full px-3 py-2 text-start text-xs text-muted-foreground hover:text-foreground">
                {t("نمایش همه ({fa})", { fa: fa(items.length) })}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

// Open suggested chats wait for him too (the sidebar's copy keeps that store fresh; this one only reads it).
// «هر چیز فقط یک جا» (flag onePlace): a question or an approval is a linked line, answered in its chat,
// and suggestions stay in the sidebar.
export function NeedsYou({ inbox }) {
  const onePlace = useFlag("onePlace");
  const nova = useLook() === "nova";
  const suggestions = useSuggestions().open.length;
  const groups = inbox.groups || [];
  const archived = inbox.archived || [];
  if (!inbox.items.length && !inbox.limit && !archived.length && (!suggestions || onePlace)) return null;
  const listClass = nova ? "g-nova-board-card divide-y overflow-hidden rounded-2xl border" : "divide-y overflow-hidden rounded-xl border";
  return (
    <section className={`g-board w-full space-y-2 ${nova ? "g-nova-board" : ""}`} aria-label={t("منتظر شما")}>
      <Heading count={inbox.count}>{t("منتظر شما")}</Heading>
      {inbox.limit ? <LimitLine limit={inbox.limit} nova={nova} /> : null}
      {groups.length || archived.length ? (
        <ul className={listClass}>
          {groups.map((group) => <WaitingGroup key={group.key} group={group} items={inbox.items.filter((item) => item.group === group.key)} nova={nova} onePlace={onePlace} />)}
          {archived.length ? <WaitingGroup key="older" group={{ key: "older" }} items={archived} nova={nova} onePlace /> : null}
        </ul>
      ) : null}
      {onePlace ? null : <SidebarSuggestions />}
    </section>
  );
}
