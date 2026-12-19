import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Brain, ChevronDown, Wrench } from "lucide-react";
import { unwrapResult } from "../result.js";
import { ToolCard, stepLine, stepTitle, toolIcon } from "./Tool.jsx";
import { useFlag, useLook } from "../ui-prefs.js";
import { groupLabel, groupNow, groupWork } from "../work-groups.js";
import { locale, t } from "../i18n.js";
import { parseStamp } from "../elapsed.js";

// Tools whose output is the answer itself; they stay visible outside the collapsed work log.
// send_to_person: every message that reached a colleague keeps its «📤» card in sight; owner_task:
// the chore the board links to (its run often ends with no answer, so it was all folded away);
// consult: another model's answer, which the agent usually works on after (folded away otherwise).
const RESULT_TOOLS = new Set(["show_media", "browser_screenshot", "s3_get", "visualize", "preview_start", "ask_owner", "ask_requester", "ask_agent", "consult", "send_to_person", "owner_task", "settings_suggest"]);

// Splits an assistant run into the work log (thinking, tool calls, narration between them) and the
// answer (text after the last working tool, plus charts/files/questions wherever they appeared).
// An answered question is history: it stays where it happened in the work log. A question still
// open is pulled out — otherwise it sat under all later work (2026-09-24). Open means not answered,
// not only "still running": a run that stopped leaves its question unanswered, and the card still
// takes an answer (as a new message); folded into the log it was never seen (2026-10-15).
// Closed without an answer, so it stays history: the nag guard's duplicate, a plan-limit card once
// over, a withdrawn card, a chain nobody watches (scheduler/job/ops: refused for the owner), and a
// question the tool itself refused (a tool choice, an empty question: an error with its own text).
// Open: still waiting, or the run stopped/died (no result) or the owner did not answer in time.
function askClosed(part) {
  if (part.status === "running") return false;
  const { result, isError } = unwrapResult(part);
  if (result?.answered || result?.duplicate || part.args?.kind === "plan-fallback") return true;
  if (/nobody is watching|withdrawn/.test(String(result?.reason || ""))) return true;
  return Boolean(isError && result && !result.cancelled);
}
const isResult = (part) =>
  part.type === "tool" && RESULT_TOOLS.has(part.name) && !((part.name === "ask_owner" || part.name === "ask_requester") && askClosed(part));

// The built-in AskUserQuestion, when the host routed it through ask_owner, lands twice: as the native
// call (raw JSON, no card) and as the ask_owner card, whose callId is `<native callId>:ask:<n>`
// (Karsara's canUseAskUserQuestion; migrated chats carry both). The native twin is dropped once every
// one of its questions has its card: asked one at a time, a stopped run leaves the later ones only there.
// ExitPlanMode too: with PLAN_APPROVAL its plan is the ask_owner card `<native callId>:ask:plan`.
const TWINNED = new Set(["AskUserQuestion", "ExitPlanMode"]);
function askTwins(parts) {
  const cards = new Map();
  for (const part of parts) {
    const id = part?.type === "tool" && part.name === "ask_owner" ? String(part.callId || "") : "";
    if (id.includes(":ask:")) cards.set(id.slice(0, id.indexOf(":ask:")), (cards.get(id.slice(0, id.indexOf(":ask:"))) || 0) + 1);
  }
  const ids = new Set();
  for (const part of parts) {
    if (part?.type !== "tool" || !TWINNED.has(part.name)) continue;
    const asked = part.name === "AskUserQuestion" && Array.isArray(part.args?.questions) ? part.args.questions.length : 1;
    if ((cards.get(part.callId) || 0) >= Math.max(1, asked)) ids.add(part.callId);
  }
  return ids;
}

// The part types this renderer can draw. Any other type (a `suggestion` card, a `chapter` divider,
// or one added later) has no text and no tool fields: it is returned apart in `other` for the
// thread to draw (chat-tools.js answerItems), and otherwise not shown.
const DRAWN_PARTS = new Set(["text", "reasoning", "tool"]);

export function splitRun(parts) {
  const twins = askTwins(parts || []);
  const visible = (parts || []).filter((part) => DRAWN_PARTS.has(part?.type) && !(TWINNED.has(part.name) && twins.has(part.callId)));
  const other = (parts || []).filter((part) => part && !DRAWN_PARTS.has(part.type));
  let lastWork = -1;
  visible.forEach((part, i) => {
    if (part.type === "tool" && !isResult(part)) lastWork = i;
  });
  const work = [];
  const answer = [];
  visible.forEach((part, i) => {
    if (isResult(part)) answer.push(part);
    else if (part.type === "reasoning" || i <= lastWork) work.push(part);
    else answer.push(part);
  });
  return { work, answer, other };
}

export function toolProps(part) {
  const { result, isError } = unwrapResult(part);
  return {
    toolName: part.name,
    args: part.args && typeof part.args === "object" ? part.args : {},
    result,
    isError,
    callId: part.callId || null,
    status: { type: part.status === "running" ? "running" : "complete" },
  };
}

export function WorkLog({ run, parts, renderText, renderReasoning }) {
  const running = run.status === "running";
  const [open, setOpen] = useState(null);
  const karsara = useLook() === "karsara";
  // Folded by default, also while running (owner 2026-10-17, «مثل کلاد»): the head says in one line
  // what the agent is doing right now. «مراحل کار باز، هنگام اجرا» (ui-prefs.js) keeps it open instead.
  const openWhileRunning = useFlag("workLogOpen");
  // «روایت بین مراحل» (like Claude Desktop): the agent's narration stays on the page and only the
  // steps between two narrations fold, each group on its own.
  const inline = useFlag("workInline");
  const expanded = open ?? (openWhileRunning ? running : false);
  if (!parts.length) return null;

  const tools = parts.filter((p) => p.type === "tool").length;
  const thoughts = parts.filter((p) => p.type === "reasoning").length;
  const seconds = run.endedAt && run.startedAt ? Math.max(1, Math.round((new Date(run.endedAt) - new Date(run.startedAt)) / 1000)) : null;
  const summary = [
    seconds ? t("{formatDuration} کار", { formatDuration: formatDuration(seconds, { compact: true }) }) : running ? t("در حال کار") : t("کار"),
    tools ? t("{toLocaleString} ابزار", { toLocaleString: tools.toLocaleString(locale) }) : null,
    thoughts ? t("{toLocaleString} فکر", { toLocaleString: thoughts.toLocaleString(locale) }) : null,
  ].filter(Boolean).join(" · ");
  const current = running ? [...parts].reverse().find((p) => p.type === "tool") : null;
  const now = running && !openWhileRunning && !expanded ? nowLine(parts) : null;
  const currentTitle = current && !expanded ? (
    stepTitle(current.name, current.args)
      ? <span dir="auto" className="max-w-64 truncate text-xs opacity-70">{stepTitle(current.name, current.args)}</span>
      : <span className="ltr max-w-48 truncate text-xs opacity-70">{current.name}</span>
  ) : null;
  const hasError = !running && parts.some((p) => p.type === "tool" && toolProps(p).isError);
  const body = (part, i) => (
    <motion.div
      key={part.callId || `${part.type}-${i}`}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      className="relative"
    >
      {karsara ? null : part.type === "tool" ? (
        // A tool wears its own icon on the timeline, where the dot was (Erfan 2026-12-08).
        <span className="g-step-icon absolute -start-[1.5rem] top-[0.4rem] flex size-5 items-center justify-center rounded-full bg-background text-muted-foreground" aria-hidden>
          {(() => { const Icon = toolIcon(part.name); return <Icon className="size-3.5" />; })()}
        </span>
      ) : (
        <span className="absolute -start-[1.3rem] top-3 size-2 rounded-full border-2 border-background bg-border" />
      )}
      {part.type === "tool" ? (
        <ToolCard {...toolProps(part)} />
      ) : part.type === "reasoning" ? (
        renderReasoning(part, run)
      ) : (
        <div className="py-1 text-sm text-muted-foreground">{renderText(part, run, true)}</div>
      )}
    </motion.div>
  );

  if (inline) return <InlineWork run={run} parts={parts} body={body} renderText={renderText} running={running} karsara={karsara} />;

  // The Karsara look: a flat row (a ring while running, no icon box) with smooth collapse.
  if (karsara) {
    return (
      <div className="my-2">
        <button type="button" onClick={() => setOpen(!expanded)} aria-expanded={expanded} className="g-worklog-head flex items-center gap-2 rounded-md py-1 pe-2 text-sm text-muted-foreground hover:text-foreground">
          {hasError ? <span className="size-2 shrink-0 rounded-full bg-bad" title={t("خطا در ابزار")} /> : <Brain className="size-3.5" />}
          {now ? (
            <span dir="auto" className="min-w-0 flex-1 truncate">{now}</span>
          ) : (
            <>
              <span>{summary}</span>
              {currentTitle}
            </>
          )}
          <ChevronDown className={`size-3.5 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} />
        </button>
        <AnimatePresence initial={false}>
          {expanded ? (
            <motion.div key="klog" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }} className="overflow-hidden">
              <div className="ms-2 mt-0.5 border-s ps-2">{parts.map(body)}</div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    );
  }

  return (
    <div className="my-2">
      <button
        type="button"
        onClick={() => setOpen(!expanded)}
        aria-expanded={expanded}
        className="g-worklog-head group/work flex items-center gap-2 rounded-lg py-1 pe-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className={`relative flex size-6 items-center justify-center rounded-md bg-muted transition-colors group-hover/work:bg-accent ${running ? "text-signal" : hasError ? "text-bad" : ""}`}>
          {running ? <Wrench className="size-3.5" /> : <Brain className="size-3.5" />}
          {hasError ? <span className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-bad ring-2 ring-background" title={t("خطا در ابزار")} /> : null}
        </span>
        {now ? (
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={now} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -3 }} transition={{ duration: 0.14 }} dir="auto" className="shimmer min-w-0 flex-1 truncate">{now}</motion.span>
          </AnimatePresence>
        ) : (
          <>
            <span className={running ? "shimmer" : ""}>{summary}</span>
            {currentTitle}
          </>
        )}
        <motion.span animate={{ rotate: expanded ? 180 : 0 }} transition={{ duration: 0.2 }} className="flex">
          <ChevronDown className="size-3.5" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="log"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
            className="overflow-hidden"
          >
            <div className="ms-3 mt-1 border-s ps-4">{parts.map(body)}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

// The work as narration plus folded step groups (flag workInline): «الان چک می‌کنم» stays as text,
// the commands that follow fold into «۳ دستور اجرا شد ⌄»; the group still running shows its newest step.
function InlineWork({ run, parts, body, renderText, running, karsara }) {
  const segments = groupWork(parts);
  return (
    <div className="my-2 flex flex-col gap-1">
      {segments.map((seg, i) =>
        seg.kind === "text" ? (
          <div key={`t${i}`} className="py-1 text-[15px] leading-7">{renderText(seg.part, run)}</div>
        ) : (
          <StepGroup key={`s${i}`} parts={seg.parts} body={body} active={running && i === segments.length - 1} karsara={karsara} />
        ),
      )}
    </div>
  );
}

function StepGroup({ parts, body, active, karsara }) {
  const [open, setOpen] = useState(null);
  const expanded = open ?? false;
  const failed = !active && parts.some((p) => p.type === "tool" && toolProps(p).isError);
  const label = active ? groupNow(parts, stepLine) : groupLabel(parts, stepLine);
  return (
    <div>
      <button type="button" onClick={() => setOpen(!expanded)} aria-expanded={expanded} className="g-worklog-head group/work flex max-w-full items-center gap-2 rounded-lg py-1 pe-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
        {failed ? (
          <span className="size-2 shrink-0 rounded-full bg-bad" title={t("خطا")} aria-hidden />
        ) : (
          <Brain className="size-3.5 shrink-0" />
        )}
        <span dir="auto" className={`min-w-0 truncate ${active ? "shimmer" : ""}`}>{label}</span>
        <ChevronDown className={`size-3.5 shrink-0 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div key="log" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }} className="overflow-hidden">
            <div className={`ms-3 mt-1 border-s ps-4 ${karsara ? "ms-2 ps-2" : ""}`}>{parts.map(body)}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

// The one line a folded, running work log shows: the newest step — a tool's plain title, the agent's
// own narration («دارم دیسک node-3 را می‌بینم…»), or that it is thinking.
export function nowLine(parts) {
  const last = parts[parts.length - 1];
  if (!last) return t("در حال کار");
  if (last.type === "reasoning") return t("در حال فکر کردن…");
  if (last.type === "tool") return stepLine(last.name, last.args) || t("در حال اجرای یک ابزار…");
  const text = String(last.text || "").replace(/\s+/g, " ").trim();
  const sentence = text.split(/(?<=[.!?؟。])\s/)[0]; // i18n-ignore
  return sentence ? sentence.slice(0, 160) : t("در حال کار");
}

// When an answer arrived: "۰۹:۳۴" today, with the date on any other day. On the browser's own clock,
// like the owner's message above it (clockLabel): a fixed Tehran zone here put the answer 3.5 hours
// away from its question on any browser not set to Tehran (audit 12-17, Work.jsx).
const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
const dayKey = new Intl.DateTimeFormat("en-CA");

export function formatAnsweredAt(iso, now = new Date()) {
  const at = parseStamp(iso);
  if (!at) return null;
  const time = clock.format(at);
  return dayKey.format(at) === dayKey.format(now) ? time : t("{format}، {time}", { format: day.format(at), time });
}

export function formatDuration(seconds, { compact = false } = {}) {
  const fa = (n) => n.toLocaleString(locale);
  if (seconds < 60) return compact ? t("{fa}ث", { fa: fa(seconds) }) : t("{fa} ثانیه", { fa: fa(seconds) });
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (compact) return mins ? t("{h}س {m}د", { h: fa(hours), m: fa(mins) }) : t("{h}س", { h: fa(hours) });
    return mins ? t("{h} ساعت و {m} دقیقه", { h: fa(hours), m: fa(mins) }) : t("{h} ساعت", { h: fa(hours) });
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (compact) return rest ? t("{fa}د {fa2}ث", { fa: fa(minutes), fa2: fa(rest) }) : t("{fa}د", { fa: fa(minutes) });
  return rest ? t("{fa} دقیقه و {fa2} ثانیه", { fa: fa(minutes), fa2: fa(rest) }) : t("{fa} دقیقه", { fa: fa(minutes) });
}
