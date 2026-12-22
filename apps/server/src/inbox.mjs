// What waits for the owner on his main page («منتظر شما»), built on demand from what already
// exists: open questions (asks, in memory), held Telegram drafts (kv tgwaiting), undelivered
// messages (kv kept:<chat>), failed «بعداً» notes, and chores the assistant left him (kv ownertasks).
// Nothing here reads the events table; kv is read by primary-key ranges only.

import { tr } from "./i18n.mjs";
import { randomBytes } from "node:crypto";
import { ownerAnswers } from "./asks.mjs";
import { motherInfo } from "./integrations/mother.mjs";
import { isReminder } from "./later.mjs";
import { maskText } from "./redact.mjs";
import { KEPT_RETRY_MAX_AGE_MS, MAX_KEPT_RETRIES, ownerTyped } from "./runner.mjs";
import { isClaudePlanLimit, resetFromText } from "./plan-fallback.mjs";
import { isCreditError } from "./engine-state.mjs";

// What waited longer than this leaves the board for «older» (still listed, never deleted): a reply
// days late, a job run two days back, is not a decision any more (owner 2026-12-21).
export const INBOX_MAX_AGE_MS = 3 * 86_400_000;
const LIMIT_RESUME_KEY = "limit-resume"; // runner.mjs: { <chatId>: { at, tries, engine } }
const time = (stamp) => (typeof stamp === "number" ? stamp : Date.parse(stamp || "")) || 0;
const isLimitError = (text) => isClaudePlanLimit(text) || isCreditError(text) || /usage limit|rate limit|limit reached|hit your limit|\b429\b|RESOURCE_EXHAUSTED|quota/i.test(String(text || ""));
// A kept message the runner still sends again by itself (runner.mjs sweepKept): not his yet.
const fromSomeoneElse = (message) => Boolean(message && typeof message === "object" && message.from && message.from.kind !== "owner_web");
function retrying(store, chat, list, now) {
  if (!Array.isArray(list) || chat.parent_chat_id || chat.side_of) return false;
  const item = list.find((k) => k.fails < MAX_KEPT_RETRIES);
  if (!item || (ownerTyped(store, chat) && !fromSomeoneElse(item.message))) return false;
  return now - (Number(item.at) || time(chat.updated_at)) <= KEPT_RETRY_MAX_AGE_MS;
}
// One group per kind of decision on the board; a job's runs are one group per job.
function groupOf(item) {
  if (item.kind === "telegram") return `telegram:${item.waitingKind}`;
  if (item.kind === "kept") return item.jobId ? `job:${item.jobId}` : "kept";
  if (item.kind === "chore") return item.access ? "access" : "chore";
  return item.kind;
}
const GROUP_ORDER = ["approval", "question", "telegram:failed", "telegram:draft", "telegram:brake", "access", "chore", "job", "kept", "note"];

const OWNER_TASKS = "ownertasks";
const OWNER_TASKS_MAX = 100;

// A chore: something only the owner can do that blocks nobody (a token to rotate, a person to
// talk to). Unlike ask_owner nothing waits on it; it stays on his board until he clears it.
// `who` is the chain it came from, like a question's: a colleague's agent can make the assistant write
// one, and its card must not read as the assistant's own.
export function addOwnerTask(store, { title, detail = "", chatId = null, askedIn = null, agent = null, access = null } = {}) {
  const clean = maskText(String(title || "")).trim().slice(0, 120);
  if (!clean) return null;
  const root = chatId ? store.getChat(store.rootChatId?.(chatId) ?? chatId) : null;
  const task = {
    id: randomBytes(4).toString("hex"),
    title: clean,
    detail: maskText(String(detail || "")).trim().slice(0, 600),
    chatId: chatId || null,
    agent: agent || null,
    who: root ? whoOf(store, root) : null,
    ...(access ? { access: maskText(String(access)).trim().slice(0, 110) } : {}),
    ...(askedIn && askedIn !== chatId ? { askedIn } : {}),
    at: new Date().toISOString(),
  };
  store.setKv(OWNER_TASKS, [...listOwnerTasks(store), task].slice(-OWNER_TASKS_MAX));
  return task;
}

export const listOwnerTasks = (store) => {
  const list = store.getKv(OWNER_TASKS);
  return Array.isArray(list) ? list : [];
};

/** Done or let go — either way it leaves the board. The task, or null when it was not there. */
export function removeOwnerTask(store, id) {
  const list = listOwnerTasks(store);
  const task = list.find((t) => t.id === id) || null;
  if (task) store.setKv(OWNER_TASKS, list.filter((t) => t.id !== id));
  return task;
}

/** { done, total, current } of a todo:<chat> row, or null when it has no steps. */
export function todoSummary(value) {
  const list = Array.isArray(value?.todos) ? value.todos : null;
  if (!list?.length) return null;
  const done = list.filter((t) => t?.status === "completed" || t?.status === "cancelled").length;
  const current = (list.find((t) => t?.status === "in_progress") || list.find((t) => t?.status === "pending"))?.content || null;
  return { done, total: list.length, current };
}

const parse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

// Who the chain is for, in the owner's words: the colleague, the colleague's agent, or the room.
function whoOf(store, root) {
  if (root.caller === "team") return (root.person_id && store.getPerson?.(root.person_id)?.display_name) || null;
  if (String(root.caller || "").startsWith("peer:")) {
    const id = root.caller.slice(5);
    return store.getPeerUser?.(id)?.label || id;
  }
  if (root.caller === "ops") return tr("اتاق عملیات");
  return null;
}

// isActive(chatId): a run of that chat is under way — its «پیام نرسید» card is being retried right
// now and comes back only if that retry fails too (2026-10-20: after «ارسال دوباره» the card stayed
// on the board while the retry ran, and read as «the retry did nothing»).
// nameOf(provider): an engine's display name; canSwitch(chatId): that chat could go on with another
// engine now (runner.fallbackOf).
export function buildInbox({ store, asks, isActive = () => false, nameOf = (id) => id, canSwitch = () => false, now = Date.now() }) {
  const asked = [];
  // A requester question is listed only where nobody but the owner can answer it (ownerAnswers);
  // a sim root is a rehearsal.
  for (const a of (asks?.list?.() || []).filter((item) => ownerAnswers(store, item))) {
    const root = store.getChat(a.rootChatId);
    if (!root || root.sim) continue;
    asked.push({
      id: `ask:${a.id}`,
      kind: a.via === "guard" ? "approval" : "question",
      askId: a.id,
      chatId: a.rootChatId,
      sourceChatId: a.sourceChatId,
      title: root.title || "",
      who: whoOf(store, root),
      agent: store.getChat(a.sourceChatId)?.agent || root.agent || null,
      question: a.question,
      options: a.options || null,
      multiSelect: a.multiSelect,
      ...(a.detail ? { detail: a.detail } : {}),
      ...(a.via ? { via: a.via } : {}),
      ...(a.step ? { step: a.step } : {}),
      at: new Date(a.at).toISOString(),
    });
  }
  const approvals = asked.filter((i) => i.kind === "approval");
  const questions = asked.filter((i) => i.kind === "question");

  // runner.mjs LIMIT_RESUME_KEY: { <chatId>: { at, tries } } of chats that continue by themselves
  // after the plan limit resets — their kept message goes again then, nothing for him to do.
  const resuming = store.getKv(LIMIT_RESUME_KEY) || {};
  const keptRows = store.kvWithPrefix ? store.kvWithPrefix("kept:") : new Map(store.db.prepare("SELECT key, value FROM kv WHERE key >= 'kept:' AND key < 'kept;'").all().map((row) => [row.key, parse(row.value)]));

  const waiting = store.getKv("tgwaiting") || [];
  // A failed reply the runner is still sending again (a limit that resets, a retry with backoff) is not his.
  const pending = (w) => w.kind === "failed" && (w.chatId in resuming || (store.getChat(w.chatId) && retrying(store, store.getChat(w.chatId), keptRows.get(`kept:${w.chatId}`), now)));
  const telegram = waiting.filter((w) => !pending(w)).map((w) => ({
    id: `tg:${w.id}`,
    kind: "telegram",
    waitingId: w.id,
    waitingKind: w.kind,
    op: w.op || null,
    reason: w.reason || null,
    personId: w.personId,
    name: w.name,
    chatId: w.chatId,
    text: String(w.text || "").slice(0, 400),
    at: w.at,
  }));

  const kept = [];
  for (const [key, list] of keptRows) {
    const chatId = key.slice(5);
    if (!Array.isArray(list) || !list.length) continue;
    // A read never deletes: an archived chat keeps its held messages for when it is unarchived,
    // and a deleted chat's leftovers go in the background sweep (db.mjs sweepOrphanChatKv).
    const chat = store.getChat(chatId);
    if (!chat || chat.archived) continue;
    if (chatId in resuming || motherInfo(store, chatId) || isActive(chatId)) continue;
    if (chat.sim || store.getChat(store.rootChatId(chatId))?.sim) continue;
    if (retrying(store, chat, list, now)) continue;
    const job = chat.job_id ? store.getJob?.(chat.job_id) : null;
    kept.push({
      id: `kept:${chatId}`,
      kind: "kept",
      chatId,
      keptId: list[0].id,
      count: list.length,
      title: chat.title || "",
      text: String(list[0].message?.text ?? list[0].message ?? "").slice(0, 200),
      ...(chat.job_id ? { jobId: chat.job_id, jobName: job?.name || null } : {}),
      at: list[0].at ? new Date(list[0].at).toISOString() : chat.updated_at,
    });
  }

  // The agent's own reminder that failed is its chat's business, not something the person acts on.
  const notes = store.listNotes().filter((n) => n.status === "failed" && !isReminder(n)).map((n) => ({
    id: `note:${n.id}`,
    kind: "note",
    noteId: n.id,
    text: String(n.text || "").slice(0, 200),
    error: n.error || null,
    chatId: n.chat_id || null,
    chatTitle: n.chat_title || null,
    at: n.updated_at,
  }));

  const chores = listOwnerTasks(store).map((t) => ({
    id: `chore:${t.id}`,
    kind: "chore",
    choreId: t.id,
    access: Boolean(t.access),
    title: t.title,
    detail: t.detail || "",
    chatId: t.chatId || null,
    who: t.who || null,
    at: t.at,
  }));

  const todos = {};
  const todoRows = store.kvWithPrefix ? store.kvWithPrefix("todo:") : new Map(store.db.prepare("SELECT key, value FROM kv WHERE key >= 'todo:' AND key < 'todo;'").all().map((row) => [row.key, parse(row.value)]));
  for (const [key, value] of todoRows) {
    const summary = todoSummary(value);
    if (summary) todos[key.slice(5)] = summary;
  }

  const all = [...approvals, ...questions, ...telegram, ...kept, ...notes, ...chores].map((i) => ({ ...i, group: groupOf(i) }));
  // A question or an approval holds a run that waits for it: it never ages out.
  const old = (i) => i.kind !== "approval" && i.kind !== "question" && now - time(i.at) > INBOX_MAX_AGE_MS;
  const items = all.filter((i) => !old(i));
  const archived = all.filter(old);

  const groups = new Map();
  for (const i of items) {
    const g = groups.get(i.group) || { key: i.group, kind: i.kind, ...(i.kind === "telegram" ? { sub: i.waitingKind } : {}), ...(i.jobId ? { jobName: i.jobName || null } : {}), count: 0, at: i.at };
    g.count += 1;
    if (time(i.at) > time(g.at)) g.at = i.at;
    groups.set(i.group, g);
  }
  const rank = (key) => GROUP_ORDER.indexOf(key.startsWith("job:") ? "job" : key);
  const list = [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key) || time(b.at) - time(a.at));

  // The chats that wait for a plan limit to reset, as one line of the system's, not a card each:
  // «Claude: 12 go on at 09:00» — and «use another model now» when one of them has another engine.
  const waits = Object.entries(resuming).filter(([chatId]) => store.getChat(chatId) && !store.getChat(chatId).archived);
  const limit = waits.length
    ? {
        count: waits.length,
        at: new Date(Math.min(...waits.map(([, w]) => Number(w.at) || now))).toISOString(),
        engines: [...new Set(waits.map(([, w]) => w.engine).filter(Boolean))].map((id) => nameOf(id) || id),
        canSwitch: waits.some(([chatId]) => canSwitch(chatId)),
      }
    : null;
  // The badge counts what needs a decision: groups, not rows.
  return { items, groups: list, count: list.length, limit, archived, todos };
}

/**
 * One-time clean-up of a board that piled up before the rules above (owner 2026-12-21: colleagues had
 * 200–300 rows): held drafts he had already answered himself go; a reply that failed on an engine's
 * limit in the last INBOX_MAX_AGE_MS waits for the reset instead (runner.mjs sends it again then),
 * spread out so they do not all go at once. Older rows are left alone and show under «older». Runs once.
 */
export const INBOX_MIGRATION_KEY = "inbox-migrated:2026-12-21";
export function migrateInbox(store, now = Date.now(), { retry = true } = {}) {
  if (store.getKv(INBOX_MIGRATION_KEY)) return null;
  const waiting = store.getKv("tgwaiting") || [];
  const resume = { ...(store.getKv(LIMIT_RESUME_KEY) || {}) };
  let dropped = 0;
  let queued = 0;
  const left = waiting.filter((w) => {
    if (w.kind === "draft" && w.reason === "owner_replied") return (dropped += 1), false;
    // AUTO_CONTINUE off, or a chat the runner would not continue (archived): the row stays, nothing is lost.
    if (!retry || w.kind !== "failed" || !isLimitError(w.text) || now - time(w.at) > INBOX_MAX_AGE_MS || !store.getChat(w.chatId) || store.getChat(w.chatId).archived) return true;
    if (!(w.chatId in resume)) {
      const reset = resetFromText(w.text, now);
      resume[w.chatId] = { at: Math.max(reset || now, now) + 60_000 + queued * 30_000, tries: 0 };
      queued += 1;
    }
    return false;
  });
  if (left.length !== waiting.length) store.setKv("tgwaiting", left);
  if (queued) store.setKv(LIMIT_RESUME_KEY, resume);
  store.setKv(INBOX_MIGRATION_KEY, { at: new Date(now).toISOString(), dropped, queued });
  return { dropped, queued };
}

// The assistant's view of the same board: answer «چی منتظر منه؟» from facts, and do not ask him again
// what already waits for him.
export function inboxTool({ store, asks }) {
  return {
    description:
      "List what is waiting for the owner on his main page right now: questions and approvals from every chain, held Telegram drafts, undelivered messages, failed «بعداً» notes, chores left for him. Read-only. Use it to answer «چی منتظر منه؟» and before asking him something that may already be waiting.", // i18n-ignore: tool description for model
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      const { items } = buildInbox({ store, asks });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              count: items.length,
              items: items.map((i) => ({
                kind: i.kind,
                title: i.title || i.name || i.chatTitle || "",
                who: i.who || i.name || null,
                text: String(i.question || i.text || i.detail || "").slice(0, 200),
                chatId: i.chatId,
                at: i.at,
              })),
            }),
          },
        ],
      };
    },
  };
}
