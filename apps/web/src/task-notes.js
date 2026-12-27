import { num, t } from "./i18n.js";
import { taskTitle } from "./tasks-peek.js";

// The lines «کار پس‌زمینه تمام شد (…)» of a chat: neighbours fold into one row, «۱۱ کار پس‌زمینه · ۴ ناموفق»,
// that opens to a list, each task to its command and output (Owner 2026-12-27: eleven centred lines in a row).

// A note from before notes carried `task`: only its sentence, in the install's language.
const STATUS = { "تمام شد": "completed", "شکست خورد": "failed", "متوقف شد": "stopped", finished: "completed", failed: "failed", stopped: "stopped" }; // i18n-ignore: the server's words
const OLD = /^(?:کار پس‌زمینه|Background task) (تمام شد|شکست خورد|متوقف شد|finished|failed|stopped) \(([\s\S]*?)\)(?:: ([\s\S]*))?$/; // i18n-ignore
const BARE_ID = /^[a-z0-9]{9}$/;

/** The task a note tells the end of, or null for any other message. */
export function taskOf(message) {
  if (message?.role !== "note" || message.kind !== "note") return null;
  if (message.task) return { ...message.task, at: message.at };
  const old = OLD.exec(message.text || "");
  if (!old) return null;
  const bare = BARE_ID.test(old[2]);
  return { id: bare ? old[2] : message.id, name: bare ? "" : old[2], status: STATUS[old[1]], ...(old[3] ? { summary: old[3] } : {}), at: message.at };
}

// The same group object while its notes stay the same: a new one per streamed frame would redraw it each time.
const groups = new WeakMap(); // the group's last note -> group

/** The messages with each run of task notes as one { kind: "tasks", tasks }; the same array when there is none. */
export function foldTaskNotes(messages) {
  if (!messages?.some((m) => m?.role === "note" && taskOf(m))) return messages;
  const out = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (!taskOf(messages[i])) {
      out.push(messages[i]);
      continue;
    }
    let end = i;
    while (end + 1 < messages.length && taskOf(messages[end + 1])) end += 1;
    const last = messages[end];
    const held = groups.get(last);
    if (held && held.id === messages[i].id && held.tasks.length === end - i + 1) out.push(held);
    else {
      const tasks = messages.slice(i, end + 1).map(taskOf);
      const group = { id: messages[i].id, role: "note", kind: "tasks", text: groupTitle(tasks), at: last.at, tasks };
      groups.set(last, group);
      out.push(group);
    }
    i = end;
  }
  return out;
}

export const failedCount = (tasks) => tasks.filter((task) => task.status === "failed").length;
export const groupTitle = (tasks) => t("{n} کار پس‌زمینه", { n: num(tasks.length) });
/** A row's name: its description, else the first line of its command, else what it is. */
export const rowTitle = (task) => task.name || String(task.command || "").trim().split("\n")[0] || taskTitle({ id: task.id, type: task.type || "local_bash" });
/** Whether a row has anything to open. */
export const hasDetail = (task) => Boolean(task.command || task.output || task.summary || task.exitCode);
