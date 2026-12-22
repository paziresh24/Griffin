import { Dialog } from "radix-ui";
import { AlertTriangle, Check, ChevronDown, Circle, CircleDot, ListChecks, Loader2, Pause, ShieldAlert, X } from "lucide-react";
import { planLive, planSummary, planUnits, taskState } from "../chat-pane.js";

export { planLive };
import { isRtl, num, t } from "../i18n.js";

// The small, always-loaded parts of the chat plan (owner 2026-12-22, direction A: «Yes, build A»): the
// phone's strip under the header, the draft's line above the chat box (plan mode only) and the floating
// list while it runs. The tracker itself (PlanTracker.jsx) loads with the pane or the phone's sheet.

const CLOSED = new Set(["done", "skipped"]);

export function StepMark({ state, small = false, still = false }) {
  const size = small ? "size-3.5" : "size-4";
  if (state === "done") return <span className={`flex ${small ? "size-4" : "size-5"} shrink-0 items-center justify-center rounded-full bg-ok/15 text-ok-text`}><Check className={small ? "size-3" : "size-3.5"} /></span>;
  if (state === "skipped") return <X className={`${size} shrink-0 text-muted-foreground`} />;
  // «doing» with no run behind it (the page is between turns): a still mark, never a spinner.
  if (state === "doing" && still) return <CircleDot className={`${size} shrink-0 text-signal-text`} />;
  if (state === "doing") return <Loader2 className={`${size} shrink-0 animate-spin text-signal-text motion-reduce:animate-none`} />;
  if (state === "blocked") return <AlertTriangle className={`${size} shrink-0 text-bad-text`} />;
  if (state === "paused") return <Pause className={`${size} shrink-0 text-warn-text`} />;
  return <Circle className={`${small ? "size-3" : "size-4"} shrink-0 text-muted-foreground/70`} />;
}

export function PlanDecision({ act, small = false }) {
  const size = small ? "min-h-8 px-3 text-xs pointer-coarse:min-h-11" : "min-h-9 px-3.5 text-sm pointer-coarse:min-h-11";
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <button type="button" className={`press rounded-lg bg-primary font-medium text-primary-foreground ${size}`} onClick={() => act("approve")}>{t("تأیید و شروع")}</button>
      <button type="button" className={`press rounded-lg text-muted-foreground hover:bg-muted ${size}`} onClick={() => act("reject")}>{t("رد")}</button>
    </span>
  );
}

/** The phone's line under the header: where the plan is; a tap opens the sheet. */
export function PlanStrip({ plan, running, onOpen, waiting = null }) {
  const s = planSummary(plan);
  if (!planLive(plan)) return null;
  const state = s.draft ? "pending" : s.blocked ? "blocked" : s.paused ? "paused" : running ? "doing" : taskState(s.currentTask || plan.tasks[0]);
  // An approval waits on the current step: the strip turns amber and opens the sheet with its card (a5).
  const ask = waiting && !s.draft;
  return (
    <button type="button" className={`flex min-h-11 w-full items-center gap-2 border-b px-3 text-start text-[13px] sm:hidden ${ask ? "bg-warn/10" : "bg-card"}`} onClick={onOpen} aria-haspopup="dialog" data-plan-strip="" title={t("باز کردن پلن")}>
      {ask ? <ShieldAlert className="size-4 shrink-0 text-warn-text" /> : <StepMark state={state === "partial" ? "pending" : state} still={!running} />}
      <span className="min-w-0 flex-1 truncate" dir="auto">
        {s.draft
          ? <><b>{t("پیش‌نویس پلن")}</b>{" · "}{t("منتظر تأیید شما")}</>
          : ask
            ? <><b className="text-warn-text">{t("منتظر تأیید شما")}</b>{" · "}{t("گام {n}", { n: num(s.stepIndex + 1) })}{" · "}{s.currentTask?.title}</>
            : <><b>{t("گام {n} از {m}", { n: num(s.stepIndex + 1), m: num(s.steps) })}</b>{" · "}{s.paused ? t("مکث") : s.currentTask?.title}</>}
      </span>
      {!s.draft ? <bdi className="ltr shrink-0 text-xs tabular-nums text-muted-foreground">{s.subsTotal ? `${num(s.subsDone)}/${num(s.subsTotal)}` : `${num(s.stepsDone)}/${num(s.steps)}`}</bdi> : null}
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** Above the chat box, only while a draft (plan mode) waits for him. */
export function PlanDraftBar({ plan, act, onOpen }) {
  const s = planSummary(plan);
  if (!s.draft) return null;
  return (
    <section className="g-box mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-warn/50 bg-card px-3 py-2 text-[13px]" aria-label={t("پیش‌نویس پلن")}>
      <ListChecks className="size-4 shrink-0 text-warn-text" />
      <span className="min-w-0 flex-1">
        <b>{t("پیش‌نویس پلن")}</b>{" "}
        <span className="text-muted-foreground">{t("{m} گام، {total} زیرگام", { m: num(s.steps), total: num(s.total) })}</span>
        {" "}
        <button type="button" className="g-hit relative text-xs font-medium text-warn-text underline underline-offset-2" onClick={onOpen}>{t("دیدن پلن")}</button>
      </span>
      <PlanDecision act={act} small />
    </section>
  );
}

/** The floating list while the plan runs (WorkFloat): one line per step, the current one with its sub-step. */
export function PlanFloat({ plan, onOpen }) {
  const s = planSummary(plan);
  if (!planLive(plan) || s.draft) return null;
  return (
    <div className="g-box mb-2 max-h-36 overflow-y-auto rounded-xl border bg-card p-1 text-[13px]">
      {plan.tasks.map((task) => {
        const state = taskState(task);
        const current = task === s.currentTask;
        const units = planUnits(task);
        return (
          <button key={task.id} type="button" className="flex min-h-7 w-full items-center gap-2 rounded-lg px-2 text-start hover:bg-muted" onClick={onOpen}>
            <StepMark state={state === "partial" ? "pending" : state} small />
            <span className={`min-w-0 flex-1 truncate ${["done", "skipped"].includes(state) ? "text-muted-foreground" : current ? "font-medium" : ""}`} dir="auto">{current && s.current && s.current !== task ? `${task.title} — ${s.current.title}` : task.title}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{num(units.filter((u) => CLOSED.has(u.status)).length)}/{num(units.length)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The phone's plan: a bottom sheet over the chat. */
export function PlanSheet({ open, onOpenChange, children }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content dir={isRtl ? "rtl" : "ltr"} aria-describedby={undefined} className="fixed inset-x-0 bottom-0 z-50 flex max-h-[86dvh] flex-col overflow-hidden rounded-t-2xl border bg-card pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none">
          <div className="relative flex h-11 shrink-0 items-center justify-center">
            <span className="h-1 w-9 rounded-full bg-border" aria-hidden="true" />
            <Dialog.Title className="sr-only">{t("پلن")}</Dialog.Title>
            <Dialog.Close className="press absolute end-1 top-0 flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted" aria-label={t("بستن")}><X className="size-4" /></Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}


