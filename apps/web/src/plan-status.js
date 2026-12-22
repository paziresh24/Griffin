// The «کجاییم؟» card's facts (PlanTracker.jsx PlanStatusCard), kept out of the first load.
import { planSummary, spanMinutes, taskDone } from "./chat-pane.js";

/** What the status card says: where the work is, how far, and the next step that will ask him. */
export function planStatus(plan, { waiting = null, now = Date.now() } = {}) {
  const s = planSummary(plan, now);
  if (!plan || s.draft || !s.currentTask) return null;
  const idx = s.stepIndex;
  const pre = new Set((plan.grants || []).filter((g) => g.kind === "pre").map((g) => g.stepId));
  const next = plan.tasks.slice(idx).find((t, i) => t.asks && !pre.has(t.id) && !taskDone(t) && (i > 0 || !waiting));
  return {
    n: idx + 1,
    steps: s.steps,
    title: s.currentTask.title,
    sub: s.current && s.current !== s.currentTask ? s.current.title : null,
    subMinutes: spanMinutes(s.current?.startedAt, null, now),
    done: s.subsTotal ? s.subsDone : s.stepsDone,
    total: s.subsTotal || s.steps,
    unit: s.subsTotal ? "subs" : "steps",
    minutes: spanMinutes(plan.startedAt, null, now),
    waiting: waiting ? { question: waiting.question } : null,
    nextAsk: next ? { n: plan.tasks.indexOf(next) + 1, title: next.title } : null,
  };
}
