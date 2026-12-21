// The page a person lands on (owner 2026-12-21: «تو صفحه اصلی هم که دیگه بدتر به هیچ دردی نمیخوره»):
// the greeting and the box first, then only what is worth doing now — one notice, what waits for
// them, the chats to pick up again, today's scheduled jobs and the reminders — each part only when it
// has something. Starters only on a new install. With nothing connected at all the page is the one
// «connect a model» step instead (notices.js blocking); nothing else competes with it.
import { useMemo } from "react";
import { CalendarClock, Plug } from "lucide-react";
import { AgentGlyph } from "./Controls.jsx";
import { NovaMascot } from "./NovaMascot.jsx";
import { NeedsYou } from "./Board.jsx";
import { HomeNotes } from "./Notes.jsx";
import { HomeNotice, useNotices } from "./Notices.jsx";
import { noticeText } from "../notices.js";
import { continueChats, stepLine, todayJobs } from "../board.js";
import { useInbox } from "../inbox.js";
import { navigate, usePolling } from "../api.js";
import { ago } from "../chat-list.js";
import { exactTime } from "../elapsed.js";
import { isUnreadChat, seenOf, useSeenVersion } from "../seen.js";
import { isPlainClick } from "../sidebar-width.js";
import { pickSuggestions } from "../suggestions.js";
import { readProfileCache } from "../profile.js";
import { useFlag, useLook } from "../ui-prefs.js";
import { isRtl, locale, t } from "../i18n.js";

const dir = isRtl ? "rtl" : "ltr";

function greeting(now = new Date()) {
  const name = (readProfileCache()?.name || "").trim();
  const first = name && name.toLowerCase() !== "owner" ? name.split(/\s+/)[0] : "";
  const hr = now.getHours();
  if (hr < 5 || hr >= 22) return first ? t("شب بخیر، {first}", { first }) : t("سلام، شب‌زنده‌دار");
  if (hr < 12) return first ? t("صبح بخیر، {first}", { first }) : t("صبح بخیر");
  if (hr < 17) return first ? t("ظهر بخیر، {first}", { first }) : t("ظهر بخیر");
  return first ? t("عصر بخیر، {first}", { first }) : t("عصر بخیر");
}

const open = (event, id) => {
  if (!isPlainClick(event)) return;
  event.preventDefault();
  navigate(id);
};

function Section({ title, children, nova }) {
  return (
    <section className="w-full space-y-1.5" aria-label={title}>
      <h3 className="px-1 text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className={`divide-y overflow-hidden rounded-xl border bg-card ${nova ? "g-nova-board-card" : ""}`}>{children}</ul>
    </section>
  );
}

const rowClass = (nova) => `${nova ? "g-nova-board-row" : "g-list-row hover:bg-muted"} flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2 text-start text-sm`;

function ContinueList({ chats, todos, nova }) {
  useSeenVersion(); // opening a chat elsewhere clears its dot here
  const logos = useFlag("agentLogos");
  const rows = continueChats(chats, todos);
  if (!rows.length) return null;
  return (
    <Section title={t("ادامه بدهید")} nova={nova}>
      {rows.map((row) => {
        const { chat } = row;
        const unread = isUnreadChat(chat, seenOf(chat.id));
        const dot = row.working ? "bg-primary animate-pulse" : unread ? "bg-signal" : chat.runStatus === "error" ? "bg-bad" : "bg-transparent";
        return (
          <li key={chat.id}>
            <a href={`#/c/${chat.id}`} onClick={(e) => open(e, chat.id)} className={rowClass(nova)}>
              <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
              {logos ? <AgentGlyph id={chat.agent} className="size-4 shrink-0" /> : null}
              <span className="min-w-0 flex-1 truncate" dir="auto">{chat.title || t("گفتگوی جدید")}</span>
              <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground" title={exactTime(chat.updatedAt)}>{row.working ? stepLine(row) : ago(chat.updatedAt)}</span>
            </a>
          </li>
        );
      })}
    </Section>
  );
}

function TodayJobs({ nova }) {
  const data = usePolling("/api/jobs", 5 * 60_000);
  const jobs = todayJobs(data?.jobs);
  if (!jobs.length) return null;
  return (
    <Section title={t("امروز")} nova={nova}>
      {jobs.map((job) => (
        <li key={job.id}>
          <a href="#/jobs" className={rowClass(nova)}>
            <CalendarClock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate" dir="auto">{job.name || t("جاب")}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{new Date(job.nextAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</span>
          </a>
        </li>
      ))}
    </Section>
  );
}

/** Nothing connected yet: one step, nothing else. */
function ConnectModel({ notice, agent }) {
  const words = noticeText(notice);
  return (
    <div className="g-home-empty mx-auto my-auto flex w-full max-w-md flex-col items-center gap-4 px-4 py-10 text-center" dir={dir}>
      <AgentGlyph id={agent} className="size-14" />
      <div className="space-y-1.5">
        <h2 className="text-xl font-semibold">{words.title}</h2>
        <p className="text-sm text-muted-foreground">{words.body}</p>
      </div>
      <a href={notice.href} className="g-home-cta press inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground no-underline shadow-sm hover:opacity-90">
        <Plug className="size-4" aria-hidden />
        {words.label}
      </a>
    </div>
  );
}

export function Home({ agent, composer, chats = [], recentTitles = [], onSuggestion, compact = false }) {
  const nova = useLook() === "nova";
  const board = useFlag("homeBoard"); // «کارهای منتظر شما و در جریان» off: the greeting, the box and the notice only
  const inbox = useInbox();
  const { list } = useNotices();
  const blocking = compact ? null : list.find((n) => n.severity === "blocking");
  const fresh = !chats.length;
  const starters = useMemo(() => (fresh ? pickSuggestions(agent, { count: 4, recentTitles, salt: "" }) : []), [fresh, agent, recentTitles]);
  if (blocking) return <ConnectModel notice={blocking} agent={agent} />;
  return (
    <div className={`g-home mx-auto flex w-full max-w-2xl flex-col gap-5 ${compact ? "my-auto py-6" : "pb-10"} ${nova ? "is-nova" : ""}`} dir={dir}>
      {/* The greeting and the box are one calm block in the upper middle of the page (owner 2026-12-21:
          «چت باکس خیلی رفته بالا»): a fixed height with the box at its foot, so it stands in the same place
          whether the list under it is long, short or still loading — nothing jumps when it arrives. */}
      <div className={`flex flex-col justify-end gap-5 ${compact ? "" : "min-h-[min(34dvh,22rem)] sm:min-h-[min(42dvh,26rem)]"}`}>
        <div className="flex items-center justify-center gap-3">
          <AgentGlyph id={agent} className="size-9 shrink-0" />
          <h2 className={nova ? "g-nova-greeting-text" : "text-xl font-semibold sm:text-2xl"}>{greeting()}</h2>
        </div>
        <div className="relative w-full">
          {nova ? (
            <div className="g-nova-composer-buddy pointer-events-none absolute -top-[18px] end-7 z-10 hidden sm:block">
              <NovaMascot size={38} mood="peek" />
            </div>
          ) : null}
          {composer}
        </div>
      </div>
      {compact ? null : <HomeNotice />}
      {starters.length ? (
        <div className="flex flex-wrap justify-center gap-2">
          {starters.map((item) => (
            <button key={item.title} type="button" onClick={() => onSuggestion?.(item.prompt)} className={nova ? "g-nova-pill" : "press rounded-full border bg-card px-3.5 py-2 text-sm text-foreground/90 hover:border-primary/50"}>
              {item.title}
            </button>
          ))}
        </div>
      ) : null}
      {compact || !board ? null : (
        <>
          <div className="w-full empty:hidden"><NeedsYou inbox={inbox} /></div>
          <ContinueList chats={chats} todos={inbox.todos} nova={nova} />
          <TodayJobs nova={nova} />
          <div className="w-full empty:hidden"><HomeNotes /></div>
        </>
      )}
    </div>
  );
}
