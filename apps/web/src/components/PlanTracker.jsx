import { useState } from "react";
import { Popover } from "radix-ui";
import { ArrowDown, ArrowUp, Bot, Check, ChevronDown, Eye, ListChecks, Loader2, MoreHorizontal, Pause, Pencil, Play, Plus, RotateCcw, ShieldAlert, SkipForward, Undo2, X } from "lucide-react";
import { planSummary, planUnits, spanMinutes, taskState } from "../chat-pane.js";
import { planStatus } from "../plan-status.js";
import { askConfirm } from "../dialog.jsx";
import { isRtl, locale, num, t } from "../i18n.js";
import { formatDuration } from "../elapsed.js";
import { PlanDecision, StepMark } from "./PlanBits.jsx";

// The chat plan as a live tracker (owner 2026-12-22, direction A: «Yes, build A»): the agent writes it
// and starts; the owner follows it here and changes it any time. Only plan mode keeps a draft to approve.
// PlanTracker is the «پلن» view (pane and phone sheet), loaded only when one of them opens (PlanBits.jsx
// holds the parts every chat draws).

const minutes = (m) => (m == null ? "" : formatDuration(m * 60));
const CLOSED = new Set(["done", "skipped"]);


const STATE_PILL = {
  draft: ["bg-warn/15 text-warn-text", () => t("پیش‌نویس · منتظر تأیید شما")],
  running: ["bg-signal/15 text-signal-text", () => t("در حال اجرا")],
  idle: ["bg-muted text-muted-foreground", () => t("منتظر ادامه")],
  waiting: ["bg-warn/15 text-warn-text", () => t("منتظر تأیید شما")],
  paused: ["bg-warn/15 text-warn-text", () => t("مکث")],
  stale: ["bg-muted text-muted-foreground", () => t("متوقف‌شده")],
  blocked: ["bg-bad/15 text-bad-text", () => t("گیر کرده")],
  finished: ["bg-ok/15 text-ok-text", () => t("تمام شد")],
  archived: ["bg-muted text-muted-foreground", () => t("بسته شد")],
};
const pillOf = (s, running) => (s.archived ? "archived" : s.draft ? "draft" : s.finished ? "finished" : s.stale ? "stale" : s.paused ? "paused" : s.blocked && !s.waitingOutside ? "blocked" : running ? "running" : "idle");

/** One line of a step's meta: «۱۸ دقیقه · ۴/۴», words between the numbers so they never run together. */
function stepMeta(task, active) {
  const units = planUnits(task);
  const closed = units.filter((u) => CLOSED.has(u.status)).length;
  const count = task.subs?.length ? `${num(closed)}/${num(units.length)}` : "";
  if (!active || (taskState(task) === "pending" && !closed)) return task.subs?.length ? t("{n} زیرگام", { n: num(task.subs.length) }) : "";
  const starts = units.map((u) => u.startedAt).filter(Boolean).sort();
  const ends = units.map((u) => u.doneAt).filter(Boolean).sort();
  const state = taskState(task);
  const span = starts.length ? spanMinutes(starts[0], ["done", "skipped"].includes(state) ? ends.at(-1) : null) : null;
  return [span ? minutes(span) : "", count].filter(Boolean).join(" · ");
}

export function PlanTracker({ plan, act, running = false, live = "", todos = null, waiting = null, answer = null, children = [], onOpenChat = null, sheet = false }) {
  const s = planSummary(plan);
  const [open, setOpen] = useState({});
  const [editing, setEditingId] = useState(null);
  // Closing the editor puts focus back on that step's pencil.
  const setEditing = (id) => {
    const was = editing;
    setEditingId(id);
    if (id === null && was) requestAnimationFrame(() => document.querySelector(`[data-edit-step="${was}"]`)?.focus());
  };
  const addTask = (title) => act("edit", { op: "add-task", title });
  if (!plan) {
    return (
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-8">
        <div className="mx-auto flex max-w-sm flex-col items-center gap-2 text-center">
          <ListChecks className="size-7 text-muted-foreground" />
          <p className="font-semibold">{t("این گفتگو هنوز پلنی ندارد")}</p>
          <p className="text-sm text-muted-foreground">{t("ایجنت برای کارهای چندمرحله‌ای پلن می‌نویسد و همین‌جا پیشرفتش را می‌بینید. خودتان هم می‌توانید گام بنویسید.")}</p>
          <div className="mt-3 w-full text-start"><AddRow placeholder={t("گام تازه")} onAdd={addTask} boxed /></div>
        </div>
      </div>
    );
  }
  // The approval this chain waits on now belongs to the step the work is on (guard asks name it too).
  const ask = waiting && s.currentTask && !s.draft ? waiting : null;
  const pill = ask ? "waiting" : pillOf(s, running);
  const [pillClass, pillText] = STATE_PILL[pill];
  const quiet = s.stale || s.archived;
  const isOpen = (task) => open[task.id] ?? (!quiet && (s.draft || task === s.currentTask));
  const flip = (task) => setOpen((prev) => ({ ...prev, [task.id]: !isOpen(task) }));
  const ends = plan.tasks.flatMap(planUnits).map((u) => u.doneAt).filter(Boolean).sort();
  const total = spanMinutes(plan.startedAt, s.finished ? ends.at(-1) || plan.at : null);
  const close = async () => {
    if (await askConfirm(t("این پلن بسته شود؟ ایجنت دیگر آن را دنبال نمی‌کند؛ بعداً می‌توانید بازش کنید."), { yes: t("بستن پلن") })) act("edit", { op: "close" });
  };
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-4">
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold leading-7" dir="auto">{plan.goal || t("پلن این گفتگو")}</h2>
          {s.state === "active" && running && !s.finished && !s.stale ? (
            <button type="button" className="press flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs font-medium hover:bg-muted pointer-coarse:min-h-11" onClick={() => act("edit", { op: "pause" })} title={t("ایجنت زیرگامی را که در آن است تمام می‌کند و می‌ایستد")}>
              <Pause className="size-3.5" />{t("مکث بعد از این زیرگام")}
            </button>
          ) : null}
          {!s.draft ? (
            <Popover.Root>
              <Popover.Trigger asChild>
                <button type="button" className="g-icon-btn flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11" aria-label={t("بیشتر")}><MoreHorizontal className="size-4" /></button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content dir={isRtl ? "rtl" : "ltr"} align="end" sideOffset={4} className="z-50 min-w-40 rounded-xl border bg-card p-1 text-sm shadow-lg">
                  {s.archived ? (
                    <Popover.Close asChild><button type="button" className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-start hover:bg-muted" onClick={() => act("edit", { op: "reopen" })}><RotateCcw className="size-4" />{t("بازگرداندن پلن")}</button></Popover.Close>
                  ) : (
                    <Popover.Close asChild><button type="button" className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-start text-bad-text hover:bg-bad/10" onClick={close}><X className="size-4" />{t("بستن پلن")}</button></Popover.Close>
                  )}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className={`inline-flex h-[22px] items-center gap-1 rounded-full px-2 font-medium ${pillClass}`}>
            {pill === "running" && running ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : null}
            {pillText()}
          </span>
          {s.active && !s.finished && s.stepIndex >= 0 ? <span>{t("گام {n} از {m}", { n: num(s.stepIndex + 1), m: num(s.steps) })}</span> : <span>{t("{m} گام", { m: num(s.steps) })}</span>}
          <span aria-hidden="true">·</span>
          <span>{s.subsTotal ? (s.active ? t("{done} از {total} زیرگام", { done: num(s.subsDone), total: num(s.subsTotal) }) : t("{total} زیرگام", { total: num(s.subsTotal) })) : t("{done} از {total} گام", { done: num(s.stepsDone), total: num(s.steps) })}</span>
          {s.active && total && !s.stale ? <><span aria-hidden="true">·</span><span>{s.finished ? t("در {time}", { time: minutes(total) }) : minutes(total)}</span></> : null}
        </div>
        {s.active || s.archived ? (
          <div className="g-plan-seg" aria-hidden="true">
            {plan.tasks.map((task) => {
              const units = planUnits(task);
              const share = units.length ? units.filter((u) => CLOSED.has(u.status)).length / units.length : 0;
              const state = taskState(task);
              return <span key={task.id} data-state={state}><i style={{ width: `${Math.round((state === "doing" || state === "blocked" || state === "paused" ? Math.max(share, 0.08) : share) * 100)}%` }} /></span>;
            })}
          </div>
        ) : null}
        <StateNote s={s} act={act} idle={pill === "idle"} />
        <div className="flex flex-col gap-1">
          {plan.tasks.map((task) => (
            editing === task.id ? (
              <StepEditor key={task.id} task={task} index={plan.tasks.indexOf(task)} count={plan.tasks.length} current={task === s.currentTask && s.active} act={act} onDone={() => setEditing(null)} />
            ) : (
              <Step key={task.id} task={task} s={s} act={act} running={running} open={isOpen(task)} onFlip={() => flip(task)} onEdit={s.archived ? null : () => setEditing(task.id)} live={task === s.currentTask && running ? live : ""} todos={task === s.currentTask && running ? todos : null} ask={task === s.currentTask ? ask : null} answer={answer} sheet={sheet} grants={plan.grants || []} childChats={children} onOpenChat={onOpenChat} />
            )
          ))}
          {!s.archived ? <AddRow placeholder={t("گام تازه")} onAdd={addTask} /> : null}
        </div>
        <EditLog plan={plan} running={running} />
      </div>
    </div>
  );
}

function StateNote({ s, act, idle }) {
  const box = "flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[13px]";
  if (s.draft) {
    return (
      <div className={`${box} border-warn/50 bg-warn/5`}>
        <p className="min-w-0 flex-1">{t("حالت برنامه‌ریزی: تا تأیید نکنید چیزی اجرا نمی‌شود. برای تغییر، در گفتگو بنویسید.")}</p>
        <PlanDecision act={act} />
      </div>
    );
  }
  if (s.stale) {
    return (
      <div className={`${box} bg-muted/40`}>
        <p className="min-w-0 flex-1 text-muted-foreground">{t("این پلن بیش از یک هفته جلو نرفته است.")}</p>
        <button type="button" className="press min-h-8 pointer-coarse:min-h-11 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground" onClick={() => act("edit", { op: "resume" })}>{t("ادامه")}</button>
        <button type="button" className="press min-h-8 pointer-coarse:min-h-11 rounded-lg px-3 text-xs text-muted-foreground hover:bg-muted" onClick={() => act("edit", { op: "close" })}>{t("بستن")}</button>
      </div>
    );
  }
  if (s.blocked && !s.paused && s.waitingOutside) {
    return (
      <div className={`${box} bg-muted/40`}>
        <p className="min-w-0 flex-1 text-muted-foreground">{t("یک زیرگام منتظر چیزی بیرونی است؛ ایجنت ساعت {time} دوباره سر می‌زند.", { time: new Date(s.recheckAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}</p>
      </div>
    );
  }
  if (s.blocked && !s.paused) {
    return (
      <div className={`${box} border-bad/40 bg-bad/5`}>
        <p className="min-w-0 flex-1">{t("یک زیرگام گیر کرده و ایجنت منتظر شماست؛ جوابش را در گفتگو بنویسید.")}</p>
      </div>
    );
  }
  if (s.paused) {
    return (
      <div className={`${box} border-warn/40 bg-warn/5`}>
        <p className="min-w-0 flex-1">{t("مکث شد: ایجنت گام تازه‌ای شروع نمی‌کند تا بگویید ادامه بده.")}</p>
        <button type="button" className="press flex min-h-8 pointer-coarse:min-h-11 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground" onClick={() => act("edit", { op: "resume" })}><Play className="size-3.5" />{t("ادامه")}</button>
      </div>
    );
  }
  // The run ended with the plan unfinished: nothing works on it until he (or a message) says go on.
  if (idle) {
    return (
      <div className={`${box} bg-muted/40`}>
        <p className="min-w-0 flex-1 text-muted-foreground">{t("کار ایجنت تمام شد ولی پلن هنوز مانده است.")}</p>
        <button type="button" className="press flex min-h-8 pointer-coarse:min-h-11 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground" onClick={() => act("edit", { op: "resume" })}><Play className="size-3.5" />{t("ادامه")}</button>
      </div>
    );
  }
  if (s.archived) {
    return (
      <div className={`${box} bg-muted/40`}>
        <p className="min-w-0 flex-1 text-muted-foreground">{t("این پلن بسته شده و ایجنت آن را دنبال نمی‌کند.")}</p>
        <button type="button" className="press min-h-8 pointer-coarse:min-h-11 rounded-lg border px-3 text-xs hover:bg-muted" onClick={() => act("edit", { op: "reopen" })}>{t("بازگرداندن پلن")}</button>
      </div>
    );
  }
  return null;
}


function Step({ task, s, act, open, onFlip, onEdit, live, todos, running, ask, answer, sheet, grants, childChats, onOpenChat }) {
  const state = taskState(task);
  const current = task === s.currentTask;
  const tone = ask ? "border-warn/50 bg-warn/5" : state === "blocked" ? "border-bad/40 bg-bad/5" : current && s.active && !s.stale ? (state === "paused" || s.paused ? "border-warn/40 bg-warn/5" : "border-signal/35 bg-signal/5") : "border-transparent";
  const meta = stepMeta(task, s.active);
  const closed = ["done", "skipped"].includes(state);
  const pre = grants.find((g) => g.stepId === task.id && g.kind === "pre");
  return (
    <div className={`group rounded-xl border ${tone}`}>
      <div className="flex items-center">
        <button type="button" className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-1 text-start hover:bg-muted/60 pointer-coarse:min-h-11" onClick={onFlip} aria-expanded={open}>
          {ask ? <ShieldAlert className="size-4 shrink-0 text-warn-text" /> : <StepMark state={s.draft ? "pending" : state} still={!running} />}
          <span className={`min-w-0 flex-1 text-sm ${closed ? "text-muted-foreground" : "font-medium"} ${state === "skipped" ? "line-through" : ""}`} dir="auto">
            {task.title}
            {task.by === "agent" && s.active ? <Badge>{t("ایجنت اضافه کرد")}</Badge> : null}
            {task.by === "owner" && s.active ? <Badge>{t("شما اضافه کردید")}</Badge> : null}
          </span>
          {meta ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span> : null}
          <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {onEdit ? (
          <button type="button" className="g-hit relative me-1 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onEdit} data-edit-step={task.id} aria-label={t("ویرایش گام «{title}»", { title: task.title })} title={t("ویرایش گام")}>
            <Pencil className="size-3.5" />
          </button>
        ) : null}
      </div>
      {task.note ? <p className="pb-1.5 pe-3 ps-9 text-xs text-muted-foreground" dir="auto"><b className="font-medium">{t("یادداشت شما:")}</b> {task.note}</p> : null}
      {task.asks && !closed && s.active && !ask ? (
        <div className="mx-2 mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-2.5 py-1.5 text-xs text-warn-text">
          <ShieldAlert className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{pre ? t("از پیش تأیید کردید؛ این گام بدون پرسیدن اجرا می‌شود") : t("پیش از اجرا از شما می‌پرسد")}</span>
          <button type="button" className="press min-h-7 rounded-md px-2 font-medium text-foreground hover:bg-muted pointer-coarse:min-h-11" onClick={() => act("grant", pre ? { stepId: task.id, drop: true } : { stepId: task.id })}>
            {pre ? t("لغو تأیید") : t("از الان تأیید کن")}
          </button>
        </div>
      ) : null}
      {ask ? <StepAsk ask={ask} answer={answer} sheet={sheet} /> : null}
      {open ? (
        <div className="flex flex-col pb-2 pe-2 ps-9">
          {task.subs.map((sub) => <Sub key={sub.id} sub={sub} s={s} act={act} running={running && !ask} now={sub.id === s.current?.id} live={sub.id === s.current?.id ? live : ""} todos={sub.id === s.current?.id ? todos : null} childChats={childChats} onOpenChat={onOpenChat} />)}
          {!task.subs.length && current && live ? <p className="py-1 text-xs text-muted-foreground" dir="auto">{t("الان: {line}", { line: live })}</p> : null}
          {!task.subs.length && current ? <Todos todos={todos} /> : null}
          {!s.archived ? <AddRow placeholder={t("زیرگام تازه")} onAdd={(title) => act("edit", { op: "add-sub", taskId: task.id, title })} small /> : null}
        </div>
      ) : null}
    </div>
  );
}

const minutesSince = (iso) => spanMinutes(iso);

/** The approval the step waits on: on a wide screen a line pointing at the card in the chat; in the
 *  phone's sheet the card itself (the chat is under it). */
function StepAsk({ ask, answer, sheet }) {
  const [rest, setRest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [yes, no] = Array.isArray(ask.options) && ask.options.length >= 2 ? ask.options.map((o) => o.label) : [t("بله"), t("نه")];
  const since = minutesSince(ask.at);
  if (!sheet || !answer) {
    // The card is in the chat: one click brings it into view.
    const show = () => {
      const card = [...document.querySelectorAll(".g-ask-card.is-waiting")].at(-1);
      card?.scrollIntoView({ block: "center", behavior: "smooth" });
      card?.querySelector("button")?.focus({ preventScroll: true });
    };
    return <button type="button" className="mx-2 mb-2 flex min-h-8 items-center gap-1.5 rounded-md px-1 ps-7 text-start text-xs font-medium text-warn-text underline-offset-2 hover:underline pointer-coarse:min-h-11" onClick={show}>{t("منتظر تأیید شما در گفتگو · {time}", { time: minutes(since) })}</button>;
  }
  const send = async (label, grant) => {
    setBusy(true);
    await answer(ask.askId, label, grant);
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-2 px-3 pb-3 ps-9">
      <p className="text-sm font-medium" dir="auto">{ask.question}</p>
      <p className="text-xs text-muted-foreground">{t("منتظر از {time} پیش", { time: minutes(since) })}</p>
      {ask.detail ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer select-none py-3.5">{t("جزئیات دستورها")}</summary><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono" dir="ltr">{ask.detail}</pre></details> : null}
      <label className="flex min-h-11 items-center gap-2 text-xs">
        <input type="checkbox" checked={rest} onChange={(e) => setRest(e.target.checked)} className="size-4 accent-[var(--primary)] dark:[color-scheme:dark]" />
        {t("برای بقیهٔ همین گام دیگر نپرس")}
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={busy} className="press min-h-11 flex-1 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50" onClick={() => send(yes, rest)}>{t("تأیید و ادامه")}</button>
        <button type="button" disabled={busy} className="press min-h-11 rounded-lg border bg-card px-3 text-sm hover:bg-muted disabled:opacity-50" onClick={() => send(no, false)}>{t("نه، اجرا نکن")}</button>
      </div>
    </div>
  );
}

const Badge = ({ children }) => <span className="ms-1.5 inline-flex items-center rounded px-1.5 py-0.5 align-[1px] text-[11px] font-medium leading-none text-muted-foreground ring-1 ring-border">{children}</span>;

function Sub({ sub, s, act, now, live, todos, running, childChats = [], onOpenChat = null }) {
  const status = sub.status === "in_progress" ? "doing" : sub.status || "pending";
  const closed = CLOSED.has(status);
  const shown = s.draft ? "pending" : status;
  return (
    <div className="flex flex-wrap items-start gap-x-1">
      <div className="flex min-h-8 min-w-0 flex-1 items-start gap-2 px-1 py-1 text-[13px] leading-6 pointer-coarse:min-h-11">
        {s.active ? (
          <button type="button" className="g-hit relative -m-1 flex h-8 w-6 shrink-0 items-center justify-center rounded-md hover:bg-muted" aria-pressed={status === "done"} aria-label={status === "done" ? t("برگرداندن به انجام‌نشده") : t("علامت زدن به‌عنوان انجام‌شده")} title={status === "done" ? t("برگرداندن به انجام‌نشده") : t("علامت زدن به‌عنوان انجام‌شده")} onClick={() => act("edit", { op: "set", id: sub.id, status: status === "done" ? "pending" : "done" })}>
            <StepMark state={shown} small still={!running} />
          </button>
        ) : <span className="flex h-6 w-4 shrink-0 items-center justify-center"><StepMark state={shown} small /></span>}
        <span className={`min-w-0 flex-1 ${closed ? "text-muted-foreground" : now && s.active ? "font-semibold" : ""} ${status === "skipped" ? "line-through" : ""}`} dir="auto">
          {sub.title}
          {sub.by === "agent" && s.active ? <Badge>{t("ایجنت اضافه کرد")}</Badge> : null}
          {sub.by === "owner" && s.active ? <Badge>{t("شما اضافه کردید")}</Badge> : null}
          {status === "skipped" && sub.skippedBy === "owner" ? <Badge>{t("شما رد کردید")}</Badge> : null}
          {sub.agentNote ? <span className={`block text-xs font-normal ${status === "blocked" ? "text-bad-text" : "text-muted-foreground"}`} dir="auto">{sub.agentNote}</span> : null}
          {status === "blocked" && !sub.agentNote ? <span className="block text-xs font-normal text-bad-text">{t("گیر کرده؛ جزئیات در گفتگو")}</span> : null}
          {status === "paused" && !s.draft ? <span className="block text-xs font-normal text-warn-text">{t("نیمه‌کاره ماند؛ ایجنت در نوبت بعد ادامه می‌دهد")}</span> : null}
          {live && status === "doing" ? <span className="block text-xs font-normal text-muted-foreground">{t("الان: {line}", { line: live })}</span> : null}
          {sub.recheckAt && status === "blocked" ? <span className="block text-xs font-normal text-muted-foreground">{t("ساعت {time} دوباره سر می‌زند", { time: new Date(sub.recheckAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}</span> : null}
          {sub.note ? <span className="block text-xs font-normal text-muted-foreground" dir="auto">{t("یادداشت شما:")} {sub.note}</span> : null}
          {(sub.chats || []).map((id) => {
            const child = childChats.find((c) => c.id === id);
            return (
              <button key={id} type="button" className="g-hit relative me-1 mt-0.5 inline-flex min-h-6 items-center gap-1 rounded-md bg-signal/10 px-1.5 text-[11px] font-medium text-signal-text hover:bg-signal/20" onClick={() => onOpenChat?.(id)}>
                <Bot className="size-3" />{child?.runStatus === "running" ? t("زیرایجنت · در حال کار") : t("زیرایجنت")}
              </button>
            );
          })}
        </span>
      </div>
      {s.draft ? (
        <button type="button" className="g-hit relative mt-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-bad-text" onClick={() => act("edit", { op: "remove-sub", id: sub.id })} aria-label={t("حذف زیرگام")} title={t("حذف زیرگام")}>
          <X className="size-3.5" />
        </button>
      ) : null}
      {now ? <Todos todos={todos} /> : null}
    </div>
  );
}

/** The engine's own steps (TodoWrite …) for the sub-step in progress: one list, nested under the plan. */
function Todos({ todos }) {
  if (!todos?.length) return null;
  return (
    <ul className="mb-1 ms-6 mt-0.5 flex w-full basis-full flex-col gap-0.5 border-s ps-3 text-xs text-muted-foreground">
      {todos.map((todo, i) => {
        const st = todo.status === "completed" ? "done" : todo.status === "in_progress" ? "doing" : "pending";
        return <li key={i} className={`flex items-center gap-1.5 ${st === "doing" ? "text-foreground" : ""}`}><StepMark state={st} small /><span className={`min-w-0 flex-1 truncate ${st === "done" ? "line-through" : ""}`} dir="auto">{todo.content || todo.title}</span></li>;
      })}
    </ul>
  );
}

function AddRow({ placeholder, onAdd, small = false, boxed = false }) {
  const [text, setText] = useState("");
  const submit = async () => {
    const value = text.trim();
    if (value && (await onAdd(value))) setText("");
  };
  return (
    <label className={`flex min-w-0 items-center gap-2 rounded-lg px-2 text-muted-foreground focus-within:text-foreground pointer-coarse:min-h-11 ${boxed ? "h-9 border bg-card" : small ? "min-h-8 text-xs" : "min-h-9 text-[13px] hover:bg-muted/60"}`}>
      <Plus className="size-3.5 shrink-0" />
      <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} placeholder={placeholder} aria-label={placeholder} dir={text ? "auto" : undefined} className="g-nova-bare-input min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground" />
    </label>
  );
}

/** His edit of one step (a3): rename, note, move, skip or bring back, remove. The running step too: the
 *  agent hears it once, at its next step (one steer message per batch, chat-plan.mjs). */
function StepEditor({ task, index, count, current, act, onDone }) {
  const [title, setTitle] = useState(task.title);
  const [note, setNote] = useState(task.note || "");
  const state = taskState(task);
  const skipped = state === "skipped";
  const keep = async () => {
    const name = title.trim();
    if (name && name !== task.title) await act("edit", { op: "rename", id: task.id, title: name });
    if (note.trim() !== (task.note || "")) await act("edit", { op: "note", id: task.id, text: note.trim() });
  };
  const save = async () => {
    await keep();
    onDone();
  };
  const remove = async () => {
    if (await askConfirm(t("گام «{title}» از پلن حذف شود؟", { title: task.title }), { yes: t("حذف گام") })) {
      await act("edit", { op: "remove-task", id: task.id });
      onDone();
    }
  };
  const tool = "press flex min-h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs hover:bg-muted disabled:opacity-40 pointer-coarse:min-h-11";
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-primary/50 bg-card p-2.5" onKeyDown={(e) => { if (e.key === "Escape") onDone(); }}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} dir="auto" autoFocus aria-label={t("عنوان گام")} className="g-input min-h-9 rounded-md border bg-background px-2.5 text-sm font-medium outline-none focus:border-primary pointer-coarse:min-h-11" />
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} dir={note ? "auto" : undefined} placeholder={t("یادداشت برای ایجنت (اختیاری)")} aria-label={t("یادداشت برای ایجنت")} className="g-input resize-none rounded-md border bg-background px-2.5 py-1.5 text-[13px] outline-none [field-sizing:content] focus:border-primary" />
      {current ? <p className="text-xs text-muted-foreground">{t("ایجنت روی همین گام است؛ تغییر را در قدم بعدی‌اش می‌بیند.")}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={tool} disabled={index === 0} onClick={() => act("edit", { op: "move", id: task.id, to: index - 1 })} aria-label={t("بالا بردن")} title={t("بالا بردن")}><ArrowUp className="size-3.5" /></button>
        <button type="button" className={tool} disabled={index === count - 1} onClick={() => act("edit", { op: "move", id: task.id, to: index + 1 })} aria-label={t("پایین بردن")} title={t("پایین بردن")}><ArrowDown className="size-3.5" /></button>
        <button type="button" className={tool} disabled={state === "done"} onClick={async () => { await keep(); await act("edit", { op: skipped ? "unskip" : "skip", id: task.id }); onDone(); }}>
          {skipped ? <><Undo2 className="size-3.5" />{t("برگرداندن")}</> : <><SkipForward className="size-3.5" />{t("رد کردن این گام")}</>}
        </button>
        <button type="button" className={`${tool} text-bad-text`} onClick={remove}><X className="size-3.5" />{t("حذف")}</button>
      </div>
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className="press min-h-8 rounded-lg px-3 text-xs hover:bg-muted pointer-coarse:min-h-11" onClick={onDone}>{t("انصراف")}</button>
        <button type="button" className="press flex min-h-8 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground pointer-coarse:min-h-11" onClick={save}><Check className="size-3.5" />{t("ذخیره")}</button>
      </div>
    </div>
  );
}

// i18n-ignore-start: op names map to the labels below
const LOG_LABEL = {
  "add-task": (e) => t("گام «{title}» را اضافه کردید", { title: e.title }),
  "add-sub": (e) => t("زیرگام «{title}» را اضافه کردید", { title: e.title }),
  "remove-task": (e) => t("گام «{title}» را حذف کردید", { title: e.title }),
  "remove-sub": (e) => t("زیرگام «{title}» را حذف کردید", { title: e.title }),
  rename: (e) => t("«{title}» را «{to}» کردید", { title: e.title, to: e.to }),
  move: (e) => t("جای «{title}» را عوض کردید", { title: e.title }),
  skip: (e) => t("«{title}» را رد کردید", { title: e.title }),
  unskip: (e) => t("«{title}» را برگرداندید", { title: e.title }),
  note: (e) => t("برای «{title}» یادداشت گذاشتید", { title: e.title }),
  set: (e) => t("وضعیت «{title}» را عوض کردید", { title: e.title }),
};
// i18n-ignore-end

/** His last edits and whether the agent has read them («ایجنت دید»: it sent seen_rev). */
function EditLog({ plan, running }) {
  const log = (plan.log || []).slice(-5).reverse();
  if (!log.length) return null;
  const seen = plan.seenRev || 0;
  return (
    <section className="mt-1 flex flex-col gap-1 border-t pt-3 text-xs" aria-label={t("تغییرهای شما")}>
      <h3 className="font-medium text-muted-foreground">{t("تغییرهای شما")}</h3>
      {log.map((e) => (
        <p key={`${e.rev}-${e.at}`} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate" dir="auto">{LOG_LABEL[e.op]?.(e) || e.title}</span>
          {e.rev <= seen
            ? <span className="inline-flex shrink-0 items-center gap-1 text-ok-text"><Eye className="size-3.5" />{t("ایجنت دید")}</span>
            : <span className="shrink-0 text-muted-foreground">{running ? t("در راه") : t("در اجرای بعدی")}</span>}
        </p>
      ))}
    </section>
  );
}

/** «کجاییم؟» while a run is on: answered here from the tracker, no model call (a1). */
export function PlanStatusCard({ plan, waiting, asked, live, onAsk, onClose, onOpen }) {
  const st = planStatus(plan, { waiting });
  if (!st) return null;
  return (
    <section className="g-box mb-2 flex flex-col gap-1.5 rounded-xl border bg-card px-3 py-2.5 text-[13px]" aria-live="polite" aria-label={t("وضعیت کار")}>
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground"><bdi dir="auto">«{asked}»</bdi>{" · "}{t("از روی پلن، بدون پرسیدن از ایجنت")}</span>
        <button type="button" className="g-hit relative -m-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={onClose} aria-label={t("بستن")}><X className="size-4" /></button>
      </div>
      <p className="font-medium" dir="auto">{t("گام {n} از {m} · {title}", { n: num(st.n), m: num(st.steps), title: st.title })}</p>
      {st.sub ? <p className="text-muted-foreground" dir="auto">{t("الان روی «{sub}»", { sub: st.sub })}{st.subMinutes ? ` · ${minutes(st.subMinutes)}` : ""}</p> : null}
      {live ? <p className="text-xs text-muted-foreground" dir="auto">{t("آخرین کار: {line}", { line: live })}</p> : null}
      <p className="text-xs text-muted-foreground">
        {st.unit === "subs" ? t("{done} از {total} زیرگام", { done: num(st.done), total: num(st.total) }) : t("{done} از {total} گام", { done: num(st.done), total: num(st.total) })}
        {st.minutes ? ` · ${minutes(st.minutes)}` : ""}
      </p>
      {st.waiting ? <p className="text-xs font-medium text-warn-text" dir="auto">{t("منتظر تأیید شماست: {q}", { q: st.waiting.question })}</p> : null}
      {st.nextAsk ? <p className="text-xs text-muted-foreground" dir="auto">{t("گام {n} («{title}») پیش از اجرا از شما می‌پرسد", { n: num(st.nextAsk.n), title: st.nextAsk.title })}</p> : null}
      <div className="mt-1 flex flex-wrap gap-2">
        <button type="button" className="press min-h-8 rounded-lg border bg-card px-3 text-xs font-medium hover:bg-muted pointer-coarse:min-h-11" onClick={onOpen}>{t("دیدن پلن")}</button>
        <button type="button" className="press min-h-8 rounded-lg px-3 text-xs hover:bg-muted pointer-coarse:min-h-11" onClick={onAsk}>{t("از خود ایجنت بپرس")}</button>
      </div>
    </section>
  );
}
