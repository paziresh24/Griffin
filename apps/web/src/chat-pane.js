// The pane beside a chat (components/ChatPane.jsx). Pure logic, so node tests import it directly.
// A view is one tab of the pane; one may be pinned: it stays first, has no close, the panel opens on
// it, and the top button of the chat shows it. Kept on this device, the same for every chat.

export const PANE_VIEWS = ["plan", "changes", "terminal", "browser", "artifacts", "side"];
const ALL_VIEWS = PANE_VIEWS;
export const emptyPane = () => ({ open: false, tabs: ["plan"], tab: "plan", pinned: "plan" });

export function cleanPane(value) {
  const base = emptyPane();
  if (!value || typeof value !== "object") return base;
  const tabs = Array.isArray(value.tabs) ? [...new Set(value.tabs)].filter((id) => ALL_VIEWS.includes(id)) : base.tabs;
  const pinned = value.pinned == null ? null : ALL_VIEWS.includes(value.pinned) ? value.pinned : base.pinned;
  const all = pinned && !tabs.includes(pinned) ? [pinned, ...tabs] : tabs;
  return { open: Boolean(value.open), tabs: all, tab: all.includes(value.tab) ? value.tab : all[0] || "plan", pinned };
}

export function paneReducer(state, action) {
  switch (action?.type) {
    case "tab": {
      const tabs = state.tabs.includes(action.id) ? state.tabs : [...state.tabs, action.id];
      return { ...state, open: true, tabs, tab: action.id };
    }
    case "toggle": {
      if (state.open) return { ...state, open: false };
      const tabs = state.tabs.length ? state.tabs : [state.pinned || "plan"];
      return { ...state, open: true, tabs, tab: state.pinned || (tabs.includes(state.tab) ? state.tab : tabs[0]) };
    }
    case "close":
      return { ...state, open: false };
    case "closeTab": {
      if (action.id === state.pinned) return state;
      const tabs = state.tabs.filter((id) => id !== action.id);
      const tab = state.tab === action.id ? state.pinned || tabs[tabs.length - 1] || "plan" : state.tab;
      return { ...state, tabs, tab, open: tabs.length ? state.open : false };
    }
    case "pin": {
      if (state.pinned === action.id) return { ...state, pinned: null };
      return { ...state, pinned: action.id, tabs: [action.id, ...state.tabs.filter((id) => id !== action.id)] };
    }
    case "togglePanel": {
      if (!ALL_VIEWS.includes(action.id)) return state;
      if (!state.open) {
        return { ...state, open: true, tabs: [action.id], tab: action.id, pinned: state.pinned === action.id ? state.pinned : null };
      }
      if (state.tabs.includes(action.id)) {
        const tabs = state.tabs.filter((id) => id !== action.id);
        const pinned = state.pinned === action.id ? null : state.pinned;
        const tab = state.tab === action.id ? tabs[tabs.length - 1] || "plan" : state.tab;
        return { ...state, tabs, tab, pinned, open: tabs.length > 0 };
      }
      return { ...state, open: true, tabs: [...state.tabs, action.id], tab: action.id };
    }
    case "removeTab": {
      const tabs = state.tabs.filter((id) => id !== action.id);
      const pinned = state.pinned === action.id ? null : state.pinned;
      const tab = state.tab === action.id ? tabs[tabs.length - 1] || "plan" : state.tab;
      return { ...state, tabs, tab, pinned, open: tabs.length > 0 ? state.open : false };
    }
    default:
      return state;
  }
}

/** What «+» offers: only the views that are not open. */
export const missingViews = (state, available = PANE_VIEWS) => available.filter((id) => !state.tabs.includes(id));

// The chat plan as the live tracker draws it (server chat-plan.mjs, v2; a v1 entry still reads).
// A sub-step: pending | doing | paused (a run ended in its middle) | done | skipped | blocked.
const CLOSED = new Set(["done", "skipped", "completed"]);
const STATUS_ALIAS = { in_progress: "doing", completed: "done", cancelled: "skipped" };
export const PLAN_STALE_MS = 7 * 86_400_000;
const statusOf = (item) => STATUS_ALIAS[item?.status] || item?.status || "pending";
/** What progress counts in a step: its sub-steps, or the step itself while it has none. */
export const planUnits = (task) => (task.subs?.length ? task.subs.map((s) => ({ ...s, status: statusOf(s) })) : [{ ...task, status: statusOf(task) }]);

/** One step's state: done | skipped | blocked | doing | paused | partial | pending. */
export function taskState(task) {
  const units = planUnits(task);
  if (units.every((s) => CLOSED.has(s.status))) return units.every((s) => s.status === "skipped") ? "skipped" : "done";
  for (const state of ["blocked", "doing", "paused"]) if (units.some((s) => s.status === state)) return state;
  return units.some((s) => CLOSED.has(s.status)) ? "partial" : "pending";
}
export const taskDone = (task) => ["done", "skipped"].includes(taskState(task));

export function planSummary(plan, now = Date.now()) {
  const tasks = plan?.tasks || [];
  const units = tasks.flatMap(planUnits);
  const done = units.filter((s) => CLOSED.has(s.status)).length;
  const state = plan ? (plan.state === "proposed" ? "draft" : plan.state || "active") : null;
  const running = state === "active" || state === "paused";
  const finished = running && units.length > 0 && done === units.length;
  const stale = state === "active" && !finished && now - Date.parse(plan?.at || 0) > PLAN_STALE_MS;
  // The step the work is on: one marked doing, blocked or left paused, else the first not finished.
  // Work under way wins over a step left blocked on something outside (its recheck comes later).
  const has = (states) => (t) => planUnits(t).some((u) => states.includes(u.status === "in_progress" ? "doing" : u.status));
  const currentTask = running && !finished
    ? tasks.find(has(["doing"])) || tasks.find(has(["blocked", "paused"])) || tasks.find((t) => !taskDone(t)) || null
    : null;
  const pick = (list) => ["doing", "blocked", "paused"].map((st) => list.find((s) => s.status === st)).find(Boolean) || list.find((s) => !CLOSED.has(s.status)) || null;
  return {
    none: !plan,
    state,
    draft: state === "draft",
    proposed: state === "draft",
    active: running,
    paused: state === "paused",
    archived: state === "archived",
    stale,
    finished,
    done,
    total: units.length,
    blocked: running && units.some((s) => s.status === "blocked"),
    // Every blocked item waits on something outside that the agent rechecks itself: nothing asked of him.
    waitingOutside: running && units.some((s) => s.status === "blocked") && units.filter((s) => s.status === "blocked").every((s) => s.recheckAt),
    recheckAt: units.filter((s) => s.status === "blocked" && s.recheckAt).map((s) => s.recheckAt).sort()[0] || null,
    // The sub-steps proper (the thread's «پلن ساخته شد · … زیرگام» counts these); a step with none counts in steps.
    subsDone: tasks.flatMap((t) => (t.subs || []).map(statusOf)).filter((st) => CLOSED.has(st)).length,
    subsTotal: tasks.reduce((n, t) => n + (t.subs?.length || 0), 0),
    steps: tasks.length,
    stepsDone: tasks.filter(taskDone).length,
    stepIndex: currentTask ? tasks.indexOf(currentTask) : -1,
    currentTask,
    current: currentTask ? pick(planUnits(currentTask)) : null,
  };
}

/** Whether the plan is worth a line in the chat: running, paused or a draft (not finished, closed or stale). */
export const planLive = (plan, now = Date.now()) => {
  const s = planSummary(plan, now);
  return Boolean(plan) && (s.draft || (s.active && !s.finished && !s.stale));
};

// «کجاییم؟» while a run is on (direction A, phase 5): answered at once from the plan, with no model call.
// Only these short phrases, exactly (punctuation, spaces and Arabic letter forms aside): anything longer
// is a real message and goes to the agent.
// i18n-ignore-start: the owner's words this matches
const STATUS_PHRASES = new Set(["کجاییم", "چی شد", "به کجا رسید"]);
// i18n-ignore-end
export function statusPhrase(text) {
  const plain = String(text || "").replace(/[\u200c\u200f\u200e]/g, " ").replace(/\u064a/g, "\u06cc").replace(/\u0643/g, "\u06a9").replace(/[\u061f?!.…\u060c,\s]+$/u, "").replace(/\s+/g, " ").trim();
  return STATUS_PHRASES.has(plain);
}

/** Minutes between two stamps (or until now), at least one once started. */
export function spanMinutes(start, end = null, now = Date.now()) {
  if (!start) return null;
  const ms = (end ? Date.parse(end) : now) - Date.parse(start);
  return Number.isFinite(ms) ? Math.max(1, Math.round(ms / 60_000)) : null;
}

/** A unified diff as rows to draw: no file header, each line with its kind. */
export function diffRows(text) {
  const rows = [];
  let body = false;
  for (const line of String(text || "").split("\n")) {
    if (line.startsWith("@@")) body = true;
    if (!body) continue;
    rows.push({ kind: line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "same", text: line });
  }
  if (rows[rows.length - 1]?.text === "") rows.pop();
  return rows;
}
