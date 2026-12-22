// A chat's plan, a live tracker (owner 2026-12-22: «این خیلی بده هم لاجیکی هم ui ، کلا سیستم تسک خیلی
// وابسته به انسانه و هی تایید میخواد، شاید بشه ازش برای پیگیری از چت استفاده کرد.» → direction A, «Yes,
// build A»). Before: the agent proposed, ended its turn and waited for one yes on the whole list — in
// every permission mode; 36 proposals, 0 rejected, a median 3.5 minutes idle each. Now the agent writes
// the plan and starts at once; the owner follows it beside the chat and changes it any time. Only plan
// mode («برنامه‌ریزی») keeps a draft he approves first. Risky actions still ask through the guard.
//
// kv chatplan:<chatId> = { v: 2, state: "draft" | "active" | "paused" | "archived", goal?, rev, seenRev?,
//   seq, at, startedAt?, tasks: [{ id, title, by?, status?, startedAt?, doneAt?, agentNote?, chats?, subs:
//   [{ id, title, status, by?, startedAt?, doneAt?, agentNote?, chats? }] }] }. A sub-step's status: pending | doing | paused | done | skipped | blocked;
// a step's own status counts only while it has no sub-steps. «paused» is a sub-step a run left in the
// middle (watchPlans): the run ended, nothing works on it. A plan nobody touched for STALE_MS while not
// finished reads as stale («متوقف‌شده»). v1 entries ({state: proposed|active, in_progress, suggestions})
// are read as v2 (normalize) and rewritten once at boot (migratePlans).

import { maskText } from "./redact.mjs";
import { tr } from "./i18n.mjs";

export const PLAN_TOOL = "chat_plan";
const STATUSES = new Set(["pending", "doing", "paused", "done", "skipped", "blocked"]);
// What the agent may set; «paused» belongs to the run's end.
const AGENT_STATUSES = new Set(["pending", "doing", "done", "skipped", "blocked"]);
const ALIAS = { in_progress: "doing", completed: "done", cancelled: "skipped" };
const CLOSED = new Set(["done", "skipped"]);
const MAX_TASKS = 20;
const MAX_SUBS = 30;
const MAX_LINKS = 10;
export const STALE_MS = 7 * 86_400_000;
const PREFIX = "chatplan:";
const key = (chatId) => `${PREFIX}${chatId}`;
const clean = (text) => maskText(String(text ?? "")).trim().slice(0, 200);
const reply = (value, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const statusOf = (value) => ALIAS[value] || value;

/** Any stored shape -> v2, or null. */
export function normalize(raw) {
  if (!raw || !Array.isArray(raw.tasks)) return null;
  if (raw.v === 2) return raw;
  const tasks = raw.tasks.map((t) => ({ ...t, subs: (t.subs || []).map((s) => ({ ...s, status: STATUSES.has(statusOf(s.status)) ? statusOf(s.status) : "pending" })) }));
  // v1 suggestions waited for his yes; now the agent adds steps itself, marked as its own.
  for (const s of raw.suggestions || []) {
    const task = tasks.find((t) => t.id === s.taskId);
    if (task && task.subs.length < MAX_SUBS) task.subs.push({ id: s.id, title: s.title, status: "pending", by: "agent" });
  }
  return { v: 2, state: raw.state === "proposed" ? "draft" : "active", tasks, rev: 0, seq: raw.seq || 0, at: raw.at || new Date().toISOString() };
}

export const getPlan = (store, chatId) => normalize(store.getKv(key(chatId)));
const savePlan = (store, chatId, plan) => {
  const next = { ...plan, v: 2, at: new Date().toISOString() };
  store.setKv(key(chatId), next);
  return next;
};
export const dropPlan = (store, chatId) => store.deleteKv(key(chatId));

const nextId = (plan, prefix) => {
  plan.seq = (plan.seq || 0) + 1;
  return `${prefix}${plan.seq}`;
};

/** The units progress counts: a step's sub-steps, or the step itself while it has none. */
export const units = (plan) => (plan?.tasks || []).flatMap((t) => (t.subs.length ? t.subs : [{ ...t, status: t.status || "pending" }]));

export const planDone = (plan) => {
  const all = units(plan);
  return Boolean(plan) && plan.state !== "draft" && plan.state !== "archived" && all.length > 0 && all.every((s) => CLOSED.has(s.status));
};

export const planStale = (plan, now = Date.now()) => plan?.state === "active" && !planDone(plan) && now - Date.parse(plan.at || 0) > STALE_MS;

/**
 * Agent's or owner's whole list -> a plan; no valid task means null. `prev` keeps ids, statuses and times
 * by title, each old item once (a repeated title is a new item, not a copy of a finished one). `seq`: where
 * new ids start when there is no `prev`, so an id is not reused for another item.
 */
export function buildPlan(tasks, state, { prev = null, goal = "", by = "agent", seq = 0 } = {}) {
  const plan = { v: 2, state, tasks: [], seq: prev?.seq || seq, rev: prev?.rev || 0, ...(goal ? { goal: clean(goal) } : prev?.goal ? { goal: prev.goal } : {}), ...(prev?.startedAt ? { startedAt: prev.startedAt } : {}) };
  const oldTasks = prev?.tasks || [];
  const oldSubs = oldTasks.flatMap((t) => t.subs);
  const used = new Set();
  const take = (items, title) => {
    const hit = items.find((item) => item.title === title && !used.has(item.id));
    if (hit) used.add(hit.id);
    return hit;
  };
  const wanted = (Array.isArray(tasks) ? tasks.slice(0, MAX_TASKS) : [])
    .map((task) => ({ title: clean(task?.title), subs: (Array.isArray(task?.subtasks) ? task.subtasks : []).slice(0, MAX_SUBS).map(clean).filter(Boolean) }))
    .filter((task) => task.title)
    .map((task) => ({ ...task, old: take(oldTasks, task.title) }));
  // Under the same step first; only what is left over is matched across steps (a sub-step that moved).
  const own = wanted.map((task) => task.subs.map((title) => take(task.old?.subs || [], title)));
  wanted.forEach((task, i) => {
    const next = task.old ? { ...task.old, subs: [] } : { id: nextId(plan, "t"), title: task.title, ...(by !== "agent" ? { by } : {}), subs: [] };
    task.subs.forEach((title, j) => {
      const was = own[i][j] || take(oldSubs, title);
      next.subs.push(was ? { ...was } : { id: nextId(plan, "s"), title, status: "pending" });
    });
    plan.tasks.push(next);
  });
  return plan.tasks.length ? plan : null;
}

/** «## step» / «- step» / «1. step» lines of a markdown plan (Claude's ExitPlanMode) -> tasks for buildPlan. */
export function tasksFromMarkdown(text) {
  const tasks = [];
  const lines = String(text || "").split("\n");
  const headed = lines.some((l) => /^#{1,6}\s+\S/.test(l));
  const strip = (s) => s.replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*+]|[0-9۰-۹]+[.)])\s+/, "").replace(/^#{1,6}\s+/, "").trim();
  for (const line of lines) {
    const heading = /^#{1,6}\s+\S/.test(line);
    const item = /^(\s*)(?:[-*+]|[0-9۰-۹]+[.)])\s+\S/.exec(line);
    if (heading) {
      // The document's own title (the first heading, before any step) is not a step.
      if (/^#\s/.test(line) && !tasks.length) continue;
      tasks.push({ title: strip(line), subtasks: [] });
    } else if (item) {
      const nested = headed || item[1].length >= 2;
      if (nested && tasks.length) tasks.at(-1).subtasks.push(strip(line));
      else if (!headed) tasks.push({ title: strip(line), subtasks: [] });
    }
  }
  return tasks.filter((t) => t.title);
}

const stamp = (item, status, now) => {
  const next = { ...item, status };
  if (status === "doing" && !next.startedAt) next.startedAt = now;
  if (CLOSED.has(status)) {
    next.doneAt = now;
    if (!next.startedAt) next.startedAt = now;
  } else delete next.doneAt;
  return next;
};
const hasSub = (plan, id) => plan.tasks.some((t) => t.subs.some((s) => s.id === id));
const hasTask = (plan, id) => plan.tasks.some((t) => t.id === id);

/**
 * One change, pure. -> { plan } or { error }. plan null means «no plan any more».
 * add-task on no plan starts the owner's own, already active. `by`: "owner" (the page) or "agent" (the tool).
 */
export function applyEdit(current, edit, now = new Date().toISOString()) {
  const op = edit?.op;
  const by = edit?.by === "agent" ? "agent" : "owner";
  const title = clean(edit?.title);
  let plan = current ? { ...current, tasks: current.tasks } : null;
  if (op === "add-task") {
    if (!title) return { error: "title is required" };
    plan = plan || { v: 2, state: "active", tasks: [], seq: 0, rev: 0 };
    if (plan.tasks.length >= MAX_TASKS) return { error: `at most ${MAX_TASKS} tasks` };
    const id = nextId(plan, "t");
    return { plan: { ...plan, tasks: [...plan.tasks, { id, title, by, subs: [] }] } };
  }
  if (!plan) return { error: "this chat has no plan" };
  if (op === "add-sub") {
    if (!title) return { error: "title is required" };
    const task = plan.tasks.find((t) => t.id === edit.taskId);
    if (!task) return { error: `no task ${edit.taskId}` };
    if (task.subs.length >= MAX_SUBS) return { error: `at most ${MAX_SUBS} subtasks` };
    const id = nextId(plan, "s");
    return { plan: { ...plan, tasks: plan.tasks.map((t) => (t.id === task.id ? { ...t, subs: [...t.subs, { id, title, status: "pending", by }] } : t)) } };
  }
  if (op === "remove-sub") {
    if (!hasSub(plan, edit.id)) return { error: `no subtask ${edit.id}` };
    return { plan: { ...plan, tasks: plan.tasks.map((t) => ({ ...t, subs: t.subs.filter((s) => s.id !== edit.id) })) } };
  }
  if (op === "remove-task") {
    if (!hasTask(plan, edit.id)) return { error: `no task ${edit.id}` };
    const tasks = plan.tasks.filter((t) => t.id !== edit.id);
    return { plan: tasks.length ? { ...plan, tasks } : null };
  }
  if (op === "set") {
    const status = statusOf(edit.status);
    if (!(by === "agent" ? AGENT_STATUSES : STATUSES).has(status)) return { error: `status must be one of ${[...(by === "agent" ? AGENT_STATUSES : STATUSES)].join(", ")}` };
    if (by === "agent" && plan.state === "draft") return { error: "this plan is a draft (plan mode): nothing of it runs until the owner approves it" };
    if (!hasSub(plan, edit.id) && !hasTask(plan, edit.id)) return { error: `no subtask ${edit.id}` };
    const whole = plan.tasks.find((t) => t.id === edit.id && t.subs.length);
    if (whole) return { error: `${edit.id} has sub-steps: set their status instead (${whole.subs.map((s) => s.id).join(", ")})` };
    const tasks = plan.tasks.map((t) => {
      if (t.id === edit.id && !t.subs.length) return stamp(t, status, now);
      return { ...t, subs: t.subs.map((s) => (s.id === edit.id ? stamp(s, status, now) : s)) };
    });
    return { plan: { ...plan, tasks, ...(status === "doing" && !plan.startedAt ? { startedAt: now } : {}) } };
  }
  // The agent's own line on an item (what it waits on, why it was skipped) and the sub-chats working on it.
  if (op === "agent-note" || op === "link") {
    if (!hasSub(plan, edit.id) && !hasTask(plan, edit.id)) return { error: `no step or subtask ${edit.id}` };
    const change = op === "agent-note"
      ? (item) => { const { agentNote: _old, ...rest } = item; const text = clean(edit.text); return text ? { ...rest, agentNote: text } : rest; }
      : (item) => ({ ...item, chats: [...new Set([...(item.chats || []), String(edit.chatId || "").slice(0, 80)])].filter(Boolean).slice(-MAX_LINKS) });
    return { plan: { ...plan, tasks: plan.tasks.map((t) => (t.id === edit.id ? change(t) : { ...t, subs: t.subs.map((s) => (s.id === edit.id ? change(s) : s)) })) } };
  }
  if (op === "pause") {
    if (plan.state !== "active") return { error: "only a running plan can be paused" };
    return { plan: { ...plan, state: "paused" } };
  }
  // «ادامه»: a paused or stalled plan runs again; an active one the last run left unfinished is picked up.
  if (op === "resume") {
    if (plan.state !== "paused" && plan.state !== "active") return { error: "the plan is not paused" };
    if (planDone(plan)) return { error: "the plan is finished" };
    return { plan: { ...plan, state: "active" } };
  }
  if (op === "close") {
    if (plan.state === "draft") return { error: "a draft is approved or rejected" };
    return { plan: { ...plan, state: "archived" } };
  }
  if (op === "reopen") {
    if (plan.state !== "archived") return { error: "the plan is not closed" };
    return { plan: { ...plan, state: "active" } };
  }
  return { error: `unknown edit ${op}` };
}

export function editPlan(store, chatId, edit) {
  const current = getPlan(store, chatId);
  const result = applyEdit(current, edit);
  if (result.error) return result;
  if (result.plan) return { plan: savePlan(store, chatId, result.plan) };
  // A draft emptied by hand is a rejected draft: the plan it was written over stays.
  if (current?.state === "draft") return { plan: rejectDraft(store, chatId) };
  dropPlan(store, chatId);
  return { plan: null };
}

export const offersPlan = (chat, { rootCaller, unattended }) => !unattended && rootCaller === "owner" && !chat.parent_chat_id && !chat.side_of;

/** A plan still worth keeping: not closed, not finished. */
const unfinished = (plan) => (plan && plan.state !== "archived" && !planDone(plan) ? plan : null);

/** A draft written over a running plan keeps it aside (`replaces`): «رد» brings it back. */
const aside = (current) => {
  const replaced = current?.state === "draft" ? current.replaces : unfinished(current);
  return replaced ? { replaces: replaced } : {};
};

/** No sub-step stays «doing» where nothing is working on it. */
const paused = (plan) => {
  const doing = (s) => s.status === "doing";
  const tasks = plan.tasks.map((t) => (t.subs.length ? { ...t, subs: t.subs.map((s) => (doing(s) ? { ...s, status: "paused" } : s)) } : doing(t) ? { ...t, status: "paused" } : t));
  return { ...plan, tasks };
};

/** A draft from Claude Code's ExitPlanMode text (plan mode). Each new text replaces the draft before it. */
export function draftFromMarkdown(store, chatId, text) {
  const current = getPlan(store, chatId);
  const plan = buildPlan(tasksFromMarkdown(text), "draft", { prev: unfinished(current), seq: current?.seq });
  if (plan) return savePlan(store, chatId, { ...plan, source: "exit-plan", ...aside(current) });
  // A text with no steps: an older draft must not be what his yes activates.
  if (current?.state === "draft" && current.source === "exit-plan") rejectDraft(store, chatId);
  return null;
}

/** The draft becomes the running plan (his yes: a button, or Claude's plan card). */
export function activateDraft(store, chatId) {
  const plan = getPlan(store, chatId);
  if (plan?.state !== "draft") return null;
  const { source: _source, replaces: _replaces, ...rest } = plan;
  return savePlan(store, chatId, { ...rest, state: "active" });
}

/** His no: the draft goes, and a plan it was written over is back as it was. Returns that plan or null. */
export function rejectDraft(store, chatId) {
  const plan = getPlan(store, chatId);
  if (plan?.state !== "draft") return null;
  if (plan.replaces) return savePlan(store, chatId, paused(plan.replaces));
  dropPlan(store, chatId);
  return null;
}

// i18n-ignore-start: tool text for the model
export function chatPlanTool({ store, chatId, planMode = () => false }) {
  return {
    description:
      "This chat's plan: steps and sub-steps the owner sees beside the chat as a live tracker. For work with several real steps write it (action set) and START AT ONCE: it is a tracker, not a request for permission; the owner follows it and can change it any time. Skip it for a quick job. " +
      "Keep it true as you go (action update): a sub-step doing when you start it, done when it is really finished, skipped when it is no longer needed, blocked when it waits on something you cannot do (say what in its note). A sub-chat or delegation you start for an item: give its chat_id. A missing step you add yourself (update with add); it shows as added by you. Use set again only when the work really changed shape: finished items are kept by their title. " +
      "Risky actions still ask the owner through the usual approval cards; nothing else waits for him. Only in plan mode (the owner chose «برنامه‌ریزی») is a set plan a draft: present it and end your turn; nothing of it runs before he approves (Claude Code: present it with ExitPlanMode as usual). Short Persian titles, never tool names.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["set", "update"] },
        goal: { type: "string", description: "set: one line, what the whole plan delivers." },
        tasks: {
          type: "array",
          maxItems: MAX_TASKS,
          description: "set: the whole plan, step by step.",
          items: {
            type: "object",
            properties: { title: { type: "string" }, subtasks: { type: "array", maxItems: MAX_SUBS, items: { type: "string" } } },
            required: ["title"],
            additionalProperties: false,
          },
        },
        updates: {
          type: "array",
          description: "update: step or sub-step ids with their new status, a short note (what it waits on, why it was skipped; empty clears it) and/or chat_id, a sub-chat or delegation working on it.",
          items: {
            type: "object",
            properties: { id: { type: "string" }, status: { type: "string", enum: [...AGENT_STATUSES] }, note: { type: "string" }, chat_id: { type: "string" } },
            required: ["id"],
            additionalProperties: false,
          },
        },
        seen_rev: { type: "number", description: "update: the plan revision you have read (the rev in the plan line), after the owner changed it." },
        add: {
          type: "array",
          description: "update: new sub-steps (task_id = the step they belong to), or new steps (no task_id).",
          items: {
            type: "object",
            properties: { task_id: { type: "string" }, title: { type: "string" } },
            required: ["title"],
            additionalProperties: false,
          },
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(args) {
      // v1 names, in case a model still uses them: propose = set, suggest = add.
      const action = args?.action === "propose" ? "set" : args?.action === "suggest" ? "update" : args?.action;
      const current = getPlan(store, chatId);
      if (action === "set") {
        const draft = Boolean(planMode());
        // A closed or finished plan is over: the new list starts clean, even with the same titles.
        const keep = unfinished(current);
        const plan = buildPlan(args?.tasks, draft ? "draft" : keep?.state === "paused" ? "paused" : "active", { prev: keep, goal: args?.goal, seq: current?.seq });
        if (!plan) return reply("tasks is empty", true);
        const saved = savePlan(store, chatId, draft ? { ...plan, ...aside(current) } : { ...plan, startedAt: plan.startedAt || new Date().toISOString() });
        const placed = draft
          ? "پیش‌نویس پلن به Owner نشان داده شد (حالت برنامه‌ریزی). تا تأیید نکند کاری از آن را اجرا نکن؛ نوبتت را تمام کن."
          : "پلن کنار گفتگو نشان داده شد و در جریان است. بدون منتظر ماندن شروع کن و وضعیت هر زیرگام را به‌روز نگه دار.";
        return reply({ placed, plan: saved });
      }
      if (action === "update") {
        const updates = Array.isArray(args?.updates) ? args.updates : [];
        const adds = Array.isArray(args?.add) ? args.add : args?.action === "suggest" ? [{ task_id: args?.task_id, title: args?.title }] : [];
        const seen = Number.isFinite(Number(args?.seen_rev)) && args?.seen_rev !== undefined && args?.seen_rev !== null ? Number(args.seen_rev) : null;
        if (!updates.length && !adds.length && seen === null) return reply("updates is empty", true);
        if (!current) return reply("this chat has no plan: write one with action set", true);
        let plan = current;
        for (const item of adds) {
          const result = applyEdit(plan, item?.task_id ? { op: "add-sub", taskId: item.task_id, title: item?.title, by: "agent" } : { op: "add-task", title: item?.title, by: "agent" });
          if (result.error) return reply(result.error, true);
          plan = result.plan;
        }
        for (const update of updates) {
          const edits = [
            ...(update?.status ? [{ op: "set", id: update.id, status: update.status }] : []),
            ...(typeof update?.note === "string" ? [{ op: "agent-note", id: update.id, text: update.note }] : []),
            ...(update?.chat_id ? [{ op: "link", id: update.id, chatId: update.chat_id }] : []),
          ];
          if (!edits.length) return reply(`update ${update?.id}: give a status, a note or a chat_id`, true);
          for (const edit of edits) {
            const result = applyEdit(plan, { ...edit, by: "agent" });
            if (result.error) return reply(result.error, true);
            plan = result.plan;
          }
        }
        if (seen !== null) plan = { ...plan, seenRev: Math.min(plan.rev || 0, seen) };
        return reply({ plan: savePlan(store, chatId, plan) });
      }
      return reply("action must be set or update", true);
    },
  };
}

/** The line a turn of this conversation reads while it has a plan. */
export function planLine(store, chatId) {
  const plan = getPlan(store, chatId);
  if (!plan || plan.state === "archived" || planDone(plan)) return null;
  if (plan.state === "draft") return "[پیش‌نویس پلن (حالت برنامه‌ریزی) هنوز تأیید Owner را ندارد: کاری از آن را اجرا نکن. اگر چیزی خواست عوض شود، با chat_plan {action: \"set\"} نسخهٔ تازه را بده.]";
  const mark = { pending: " ", doing: "~", paused: "=", done: "x", skipped: "-", blocked: "!" };
  const line = (item) => `[${mark[item.status || "pending"] || " "}] ${item.id} ${item.title}${item.by === "owner" ? " (Owner)" : ""}${item.agentNote ? ` — ${item.agentNote}` : ""}`;
  const lines = plan.tasks.map((t) => (t.subs.length ? `${t.id} ${t.title}${t.by === "owner" ? " (Owner)" : ""}\n${t.subs.map((s) => `  ${line(s)}`).join("\n")}` : line(t))).join("\n");
  const head = plan.state === "paused"
    ? "Owner پلن را مکث کرد: زیرگامی را که در آن هستی تمام کن، وضعیتش را ثبت کن و نوبتت را تمام کن؛ گام تازه‌ای شروع نکن تا بگوید ادامه بده."
    : "پلن این گفتگو (در جریان؛ Owner هر لحظه می‌تواند عوضش کند و همین نسخه معتبر است). بدون منتظر ماندن پیش برو و وضعیت‌ها را با chat_plan {action: \"update\"} ثبت کن (doing / done / skipped / blocked)؛ زیرگامِ جاافتاده را خودت با add اضافه کن. [=] یعنی نیمه‌کاره ماند.";
  return `[${head}\n${lines}]`;
}
// i18n-ignore-end

/** A run that ended leaves no sub-step «doing»: it reads «paused» until the agent picks it up again. */
export function pauseDoing(store, chatId) {
  const plan = getPlan(store, chatId);
  if (!plan || plan.state === "draft" || plan.state === "archived") return null;
  if (!units(plan).some((s) => s.status === "doing")) return null;
  // Not savePlan: the plan's «at» is when it was last worked on, which the staleness reads.
  const next = paused(plan);
  store.setKv(key(chatId), next);
  return next;
}

export function watchPlans(store) {
  const onChats = (e) => {
    try {
      if (e?.type !== "run" || e.status === "running" || !e.chatId) return;
      pauseDoing(store, e.chatId);
    } catch (error) {
      console.error(`[plan] ${error.message}`);
    }
  };
  store.bus.on("chats", onChats);
  return () => store.bus.off("chats", onChats);
}

/**
 * Once at boot: every v1 plan rewritten as v2. A proposal older than STALE_MS is closed; a newer one is
 * a draft where the chat is still in plan mode, otherwise it is paused: he never said yes to it, so it
 * waits for his «ادامه» instead of running on the chat's next turn. No run survives a boot, so nothing
 * stays «doing».
 */
export function migratePlans(store, now = Date.now()) {
  let moved = 0;
  for (const [k, raw] of store.kvWithPrefix?.(PREFIX) || []) {
    if (raw?.v === 2) continue;
    const plan = normalize(raw);
    if (!plan) continue;
    const chatId = k.slice(PREFIX.length);
    if (raw.state === "proposed") {
      const old = now - Date.parse(raw.at || 0) > STALE_MS;
      const planMode = store.getChat?.(chatId)?.mode === "plan";
      plan.state = old ? "archived" : planMode ? "draft" : "paused";
    }
    store.setKv(k, paused(plan));
    moved += 1;
  }
  return moved;
}

export function chatPlanRoutes(api, { store, send, asks = null, setMode = () => {} }) {
  const chatOf = (c) => store.getChat(c.req.param("id"));
  const json = (c) => c.req.json().catch(() => ({}));
  api.get("/api/chats/:id/plan", (c) => (chatOf(c) ? c.json({ plan: getPlan(store, c.req.param("id")) }) : c.json({ error: "not found" }, 404)));
  api.post("/api/chats/:id/plan/edit", async (c) => {
    if (!chatOf(c)) return c.json({ error: "not found" }, 404);
    const chatId = c.req.param("id");
    const body = await json(c);
    const result = editPlan(store, chatId, { ...body, by: "owner" });
    if (result.error) return c.json({ error: result.error }, 400);
    // «مکث بعد از این زیرگام» reaches a running turn at once; «ادامه» wakes the chat.
    if (body.op === "pause") await send(chatId, tr("پلن را مکث کردم: زیرگامی را که در آن هستی تمام کن و بایست؛ گام تازه‌ای شروع نکن."), "steer");
    if (body.op === "resume") await send(chatId, tr("پلن را ادامه بده."));
    return c.json({ plan: result.plan });
  });
  // Plan mode only: his yes to a draft. A Claude plan card open in this chat is answered instead
  // (its approval activates the draft and leaves plan mode, providers/claude.mjs).
  api.post("/api/chats/:id/plan/approve", async (c) => {
    const chat = chatOf(c);
    if (!chat) return c.json({ error: "not found" }, 404);
    const chatId = c.req.param("id");
    if (getPlan(store, chatId)?.state !== "draft") return c.json({ error: "no plan is waiting for approval" }, 409);
    if (asks?.approvePlanByText?.(chatId, "approve")) return c.json({ plan: getPlan(store, chatId) });
    const next = activateDraft(store, chatId);
    if (chat.mode === "plan") setMode(chatId, "agent");
    await send(chatId, tr("پلن را تأیید کردم. طبق آن شروع کن."));
    return c.json({ plan: next });
  });
  api.post("/api/chats/:id/plan/reject", async (c) => {
    if (!chatOf(c)) return c.json({ error: "not found" }, 404);
    const chatId = c.req.param("id");
    if (getPlan(store, chatId)?.state !== "draft") return c.json({ error: "no plan is waiting for approval" }, 409);
    const note = tr("پلن را رد کردم. چیزی از آن را شروع نکن و بپرس به‌جایش چه کار کنی.");
    // A Claude plan card still open in this chat is what the run waits on: it gets the no itself.
    const answered = asks?.keepPlanning?.(chatId, note);
    const plan = rejectDraft(store, chatId);
    if (!answered) await send(chatId, note);
    return c.json({ plan });
  });
}
