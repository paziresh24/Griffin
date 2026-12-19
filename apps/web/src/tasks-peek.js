import { num, t } from "./i18n.js";

// Config CLAUDE_BACKGROUND_TASKS: the chat's background tasks above the composer (TasksPeek.jsx).
export const TASKS_LABEL = t("در پس‌زمینه");
// How often the list is asked for: often while something runs, rarely while nothing does.
export const pollMs = (count) => (count ? 4_000 : 20_000);

// "۳ دقیقه" / "۴۵ ثانیه" since a task started.
export function runningFor(startedAt, now = Date.now()) {
  const s = Math.max(0, Math.round((now - (startedAt == null ? now : Number(startedAt))) / 1000));
  if (s < 60) return t("{n} ثانیه", { n: num(s) });
  const m = Math.floor(s / 60);
  if (m < 60) return t("{n} دقیقه", { n: num(m) });
  return t("{n} ساعت", { n: num(Math.floor(m / 60)) });
}

const KIND = {
  local_bash: t("ترمینال"),
  local_agent: t("ایجنت"),
  remote_agent: t("ایجنت"),
  local_workflow: t("گردش‌کار"),
  monitor_mcp: t("پایش"),
  dream: t("پایش"),
};
export const taskKind = (type) => KIND[type] || (/monitor/i.test(String(type || "")) ? t("پایش") : t("کار"));

// A row's name: its own description, else what it is («پایش · bed7m8cnd») — never the bare id alone.
export function taskTitle(task) {
  const own = String(task?.description || "").trim();
  if (own) return own;
  const id = String(task?.id || "");
  return `${taskKind(task?.type)}${id ? ` · ${id.slice(0, 12)}` : ""}`;
}

// Sub-agents of this chat (delegate / ask_agent children) that run now: they sit in the same list.
export const runningChildren = (children) =>
  (Array.isArray(children) ? children : []).filter((c) => c?.id && c.runStatus === "running");

// Which kind of sub-agent a child chat is. publicChat sends no role, so it is read from how the server
// titles each kind (peers.mjs): «⚙ id: …» a run_workers worker, «✎ id: …» a worker that edits files,
// «مشورت با …» a consult, anything else an agent asked or handed work (ask_agent / delegate).
export function childRole(child) {
  if (child?.role) return String(child.role);
  const title = String(child?.title || "").trim();
  if (title.startsWith("✎")) return "writer";
  if (title.startsWith("⚙")) return "worker";
  if (/^مشورت با/.test(title)) return "consult"; // i18n-ignore: the server's title, not UI text
  return "agent";
}
const ROLE = { worker: t("کارگر"), writer: t("کارگر نویسنده"), consult: t("مشورت"), agent: t("زیرایجنت") };
export const roleLabel = (role) => ROLE[role] || ROLE.agent;

// "haiku · claude-2" from a child's "claude-2:haiku" (and its provider when the model names none).
export function childModel(child) {
  const raw = String(child?.model || "").trim();
  const at = raw.indexOf(":");
  const model = at > 0 ? raw.slice(at + 1) : raw;
  const provider = (at > 0 ? raw.slice(0, at) : "") || String(child?.provider || "");
  if (!model || model === "auto") return provider;
  return provider ? `${model} · ${provider}` : model;
}

// Sub-agents that ended lately stay in the list, marked done, instead of vanishing the moment they
// finish (2026-12-18): the owner could not see what had just run or open its chat.
export function recentChildren(children, now = Date.now(), windowMs = ENDED_SHOWN_MS) {
  return (Array.isArray(children) ? children : []).filter((c) => {
    if (!c?.id || !c.runStatus || c.runStatus === "running") return false;
    const at = Date.parse(c.updatedAt || "");
    return Number.isFinite(at) && now - at < windowMs;
  });
}
const CHILD_ENDED = { finished: t("تمام شد"), resolved: t("تمام شد"), error: t("شکست خورد"), cancelled: t("متوقف شد") };
export const childEndedLabel = (status) => CHILD_ENDED[status] || t("تمام شد");

// The list as the server sends it, oldest first; a task stopped here is hidden at once.
export function visibleTasks(tasks, gone = new Set()) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter((task) => task?.id && !gone.has(task.id))
    .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
}

// Ended tasks that left an output (a background shell's log) stay a while, so its end can be read.
export const ENDED_SHOWN_MS = 10 * 60_000;
const ENDED = { completed: t("تمام شد"), failed: t("شکست خورد"), stopped: t("متوقف شد"), killed: t("متوقف شد") };
export const endedLabel = (status) => ENDED[status] || t("تمام شد");
export function recentEnded(ended, now = Date.now(), windowMs = ENDED_SHOWN_MS) {
  return (Array.isArray(ended) ? ended : []).filter((task) => task?.id && now - Number(task.endedAt || 0) < windowMs);
}
