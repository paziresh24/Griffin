// The sidebar's chat list as pure functions: what state a chat is in, and how a tab's
// list is filtered, sorted and grouped. The component only draws the result. Griffin keeps its own
// tabs per source, so an «origin» grouping and job/mine filters are left out; «owner» (whose
// threads, for Telegram and peer tabs) and the owner's own groups stay.
import { clockLabel } from "./elapsed.js";
import { groupSections } from "./chat-groups.js";
import { orderSections } from "./drag.js";
import { locale, t } from "./i18n.js";

export const SORTS = [
  { id: "updated", label: t("جدیدترین") },
  { id: "state", label: t("وضعیت (منتظر شما و در حال کار اول)") },
  { id: "unread", label: t("خوانده‌نشده اول") },
  { id: "title", label: t("نام (الفبا)") },
];

export const GROUPS = [
  { id: "none", label: t("بدون گروه‌بندی") },
  { id: "custom", label: t("گروه‌های خودم") },
  { id: "owner", label: t("بر اساس صاحب") },
  { id: "state", label: t("بر اساس وضعیت") },
  { id: "read", label: t("خوانده‌شده / نشده") },
  { id: "date", label: t("بر اساس تاریخ") },
  { id: "agent", label: t("بر اساس ایجنت") },
  { id: "repo", label: t("بر اساس مخزن") },
  { id: "model", label: t("بر اساس مدل") },
];

export const FILTERS = [
  { id: "all", label: t("همه") },
  { id: "unread", label: t("خوانده‌نشده") },
  { id: "ask", label: t("منتظر پاسخ شما") },
  { id: "running", label: t("در حال کار") },
  { id: "error", label: t("دارای خطا") },
  { id: "pinned", label: t("سنجاق‌شده") },
];

const STATES = { ask: t("منتظر پاسخ شما"), running: t("در حال کار"), unread: t("خوانده‌نشده"), read: t("خوانده‌شده"), error: t("خطادار") };
const STATE_ORDER = ["ask", "running", "error", "unread", "read"];

/**
 * The chat failed and he has not resolved it («حل شد» makes it "resolved"): the last run ended in an
 * error, or a message never reached the agent and was kept — unless the plan limit kept it: that one
 * goes again by itself at the reset.
 */
export const failed = (chat) => chat?.runStatus === "error" || Boolean(chat?.kept?.length && !chat?.limitResumeAt);

/**
 * The one state a chat is in, most pressing first: asking him → running → error → unread → read.
 * Only a real question (`waitingForOwner`, from the server) asks him. Errors never lead (they rank
 * after asking and running) but no longer sink below the read chats (2026-11-23): the row carries a red
 * «خطا» tag, and its unread dot while he has not opened it. A parent whose subtask still runs, or that goes on by itself when the plan
 * limit resets, is still at work.
 */
export function chatState(chat, isUnread) {
  const unread = Boolean(isUnread(chat));
  let id = "read";
  if (chat?.waitingForOwner) id = "ask";
  // A background task it left running (a watcher: «sleep» before checking CI) wakes it again.
  else if (chat?.runStatus === "running" || chat?.children?.some((k) => k.runStatus === "running") || chat?.limitResumeAt || Number(chat?.backgroundTasks) > 0) id = "running";
  else if (failed(chat)) id = "error";
  else if (unread) id = "unread";
  return { id, label: STATES[id], unread, failed: failed(chat) };
}

// `keepId`: the chat on screen stays listed whatever the filter — opening an unread chat marks it
// read, and it must not vanish from under the pointer.
// The sidebar's search text and a title, compared the same way: Arabic yeh/kaf as Persian, the
// half-space, «؛»، «-» and other marks as spaces, so «رضایی؛ افت» finds «رضایی - افت‌ها».
export const foldText = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/\u064A/g, "\u06CC")
    .replace(/\u0643/g, "\u06A9")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The sidebar's search, best first (owner 2026-11-11: «عناوین در سرچ اولویتی ندارن»): the title is the
 * text → the title holds it → the title holds every word → the messages hold the phrase (`hits`, the
 * server's /api/chats/search, newest first) → the messages hold every word. Within a rank the newest
 * chat leads. A message hit carries `searchSnippet` (the text around the match) for the row.
 * `hits`: [{ id, snippet?, loose? }] or a Set of ids (older servers).
 */
export function searchChats(list, query, hits = null) {
  const q = foldText(query);
  if (!q) return list;
  const words = q.split(" ");
  const byId = new Map();
  if (hits instanceof Set) for (const id of hits) byId.set(id, { id });
  else for (const h of hits || []) byId.set(h.id, h);
  const order = new Map([...byId.keys()].map((id, i) => [id, i]));
  const ranked = [];
  for (const chat of list) {
    const title = foldText(chat.title);
    const hit = byId.get(chat.id);
    let rank = -1;
    if (title === q) rank = 0;
    else if (title.includes(q)) rank = 1;
    else if (words.length > 1 && words.every((w) => title.includes(w))) rank = 2;
    else if (hit) rank = hit.loose ? 4 : 3;
    if (rank < 0) continue;
    // The words around a message hit; and the message to open at (`searchMessage`: the page that holds
    // it is fetched when it is older than the chat's first page).
    const item = hit && rank >= 3 && (hit.snippet || hit.message) ? { ...chat, ...(hit.snippet ? { searchSnippet: hit.snippet } : {}), ...(hit.message ? { searchMessage: hit.message } : {}) } : chat;
    ranked.push({ item, rank, at: rank >= 3 ? order.get(chat.id) : -stampOf(chat) });
  }
  return ranked.sort((a, b) => a.rank - b.rank || a.at - b.at).map((r) => r.item);
}

/**
 * The list a search looks through: this tab's chats, plus the chats the server found by their messages
 * anywhere else (another tab, Telegram, a colleague's, a thread) — a message hit is never dropped
 * because the tab shown is another one. A hit no list holds comes as a small row of its own
 * ({ id, title, updatedAt, searchElsewhere }). `all`: every chat the client holds (same archived state).
 * A scheduled job's run or a sub/side chat carries `searchKind` ("job" / "sub", from the server) so the
 * sidebar lists and labels it apart (splitSearch); the runs of one job are ONE row, its newest run,
 * with `searchRuns` (owner 2026-12-21: «اینا چین تو سرچ اومدن ؟» — every daily run was a bare row).
 */
export function searchPool(list, all, hits) {
  if (!Array.isArray(hits) || !hits.length) return list;
  const here = new Set(list.map((c) => c.id));
  const byId = new Map((all || []).map((c) => [c.id, c]));
  const extra = [];
  const runs = new Map(); // job (or, without one, title) -> its row's index in `extra`
  for (const h of hits) {
    if (!h?.id || here.has(h.id)) continue;
    here.add(h.id);
    const chat = byId.get(h.id) || { id: h.id, title: h.title || "", ...(h.updatedAt ? { updatedAt: h.updatedAt } : {}) };
    const row = { ...chat, searchElsewhere: true, ...(h.kind ? { searchKind: h.kind } : {}), ...(h.jobId ? { searchJob: h.jobId } : {}) };
    if (h.kind !== "job") {
      extra.push(row);
      continue;
    }
    const key = h.jobId || `title:${row.title}`;
    const at = runs.get(key);
    if (at == null) {
      runs.set(key, extra.length);
      extra.push({ ...row, searchRuns: 1 });
      continue;
    }
    const kept = extra[at];
    extra[at] = { ...(stampOf(row) > stampOf(kept) ? row : kept), searchRuns: kept.searchRuns + 1 };
  }
  return extra.length ? [...list, ...extra] : list;
}

/** A search's rows in two: the person's own chats, and job runs and sub chats found elsewhere — less
 *  what the own rows already show: a sub chat drawn under its parent's row (`children`) and the older
 *  runs of a job whose newest run is in the list (the one list holds it). */
export function splitSearch(found) {
  const own = found.filter((c) => !c.searchKind);
  // A job's run in the list is known by its job id, or (the list sends none) by its source and title.
  const shown = new Set(own.flatMap((c) => [...(c.children || []).map((child) => child.id), ...(c.jobId ? [`job:${c.jobId}`] : []), ...(c.source === "job" ? [`run:${c.title}`] : [])]));
  const listed = (c) => shown.has(c.id) || (c.searchKind === "job" && ((c.searchJob && shown.has(`job:${c.searchJob}`)) || shown.has(`run:${c.title}`)));
  return { own, elsewhere: found.filter((c) => c.searchKind && !listed(c)) };
}

/**
 * «جستجوی توصیفی»: the model's picks in its own order (best first), each with its reason (`searchWhy`)
 * whatever its title says — a title match does not hide the reason. Picks the client lists do not
 * hold come as small rows from the answer's titles.
 */
export function describedChats(all, hits) {
  const byId = new Map((all || []).map((c) => [c.id, c]));
  return (hits || []).filter((h) => h?.id).map((h) => {
    const chat = byId.get(h.id) || { id: h.id, title: h.title || "", searchElsewhere: true };
    const why = h.why ?? h.snippet ?? "";
    return why ? { ...chat, searchWhy: String(why) } : chat;
  });
}

// A snippet from the server marks its match between \u0002 and \u0003: [{ text, mark }] for drawing.
export function snippetParts(snippet) {
  return String(snippet || "")
    .split(/(\u0002[^\u0003]*\u0003)/)
    .filter(Boolean)
    .map((part) => (part.startsWith("\u0002") ? { text: part.slice(1, -1), mark: true } : { text: part, mark: false }));
}

export function filterChats(list, filter, isUnread, { keepId = null } = {}) {
  if (!filter || filter === "all") return [...list];
  const tests = { pinned: (c) => Boolean(c.pinned), unread: (c) => Boolean(isUnread(c)), error: failed };
  const test = tests[filter] || ((c) => chatState(c, isUnread).id === filter);
  return list.filter((c) => c.id === keepId || test(c));
}

// Stamps compared as times, not strings: the server sends both SQLite («2026-10-07 11:00:00», UTC)
// and ISO («…T10:00:00.000Z») forms, and as strings the space sorts before the «T».
const stampOf = (c) => {
  const v = c.updatedAt || c.createdAt;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const s = String(v || "");
  const t = Date.parse(/^\d{4}-\d\d-\d\d \d/.test(s) ? `${s.replace(" ", "T")}Z` : s);
  return Number.isFinite(t) ? t : 0;
};
const newest = (a, b) => stampOf(b) - stampOf(a);

export function sortChats(list, sort, isUnread) {
  const first = (test) => (a, b) => Number(test(b)) - Number(test(a)) || newest(a, b);
  const items = [...list];
  if (sort === "title") return items.sort((a, b) => String(a.title).localeCompare(String(b.title), "fa"));
  if (sort === "unread") return items.sort(first((c) => isUnread(c)));
  if (sort === "state") {
    // The same states as the row's dots, so a running subtask or a plan-limit wait counts as work.
    const rank = (c) => STATE_ORDER.indexOf(chatState(c, isUnread).id);
    return items.sort((a, b) => rank(a) - rank(b) || newest(a, b));
  }
  return items.sort(newest);
}

// Calendar days between two instants in the owner's timezone (the browser's by default).
function daysAgo(stamp, now, timeZone) {
  const day = (d) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const at = new Date(stamp);
  if (Number.isNaN(at.getTime())) return Infinity;
  return Math.round((Date.parse(day(now)) - Date.parse(day(at))) / 86_400_000);
}

/**
 * «بیشتر» of a long section opens to what is likely wanted, not the whole list (owner 2026-12-21): the
 * first click brings the chats with activity today, or else those of the last five days, or else the next
 * ten; every later click ten more. `head` is always in sight (the first `limit` and the open chat);
 * `steps[i]` is what the (i+1)-th click adds, in the list's own order.
 */
export const MORE_DAYS = 5;
export const MORE_STEP = 10;
export function moreSteps(chats, { limit, activeId = null, now = new Date(), timeZone } = {}) {
  const head = chats.filter((chat, i) => i < limit || chat.id === activeId);
  let rest = chats.filter((chat, i) => !(i < limit || chat.id === activeId));
  const steps = [];
  const age = (chat) => daysAgo(chat.updatedAt || chat.createdAt, now, timeZone);
  for (const [kind, days] of [["today", 0], ["days", MORE_DAYS - 1]]) {
    const recent = rest.filter((chat) => age(chat) <= days);
    if (!recent.length) continue;
    steps.push({ kind, chats: recent });
    rest = rest.filter((chat) => !recent.includes(chat));
    break;
  }
  for (let i = 0; i < rest.length; i += MORE_STEP) steps.push({ kind: "next", chats: rest.slice(i, i + MORE_STEP) });
  return { head, steps };
}

function bucket(list, keyOf, order = null) {
  const map = new Map();
  for (const chat of list) {
    const key = keyOf(chat);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(chat);
  }
  const keys = order ? order.filter((k) => map.has(k)) : [...map.keys()];
  return keys.map((key) => ({ key, chats: map.get(key) }));
}

/**
 * Sections of the list: [{ key, title, chats, collapsible?, groupId? }], empty ones left out (the
 * owner's own empty groups stay unless `narrowed`). The chats keep the order they came in.
 * "none" gives asking him → running → pinned → the rest: what needs him and background work must be
 * impossible to miss; failures sit at the end of pinned and of the rest.
 */
export function groupChats(list, groupBy, options = {}) {
  // By date, agent, repo or model (like Claude Desktop's folders), pinned chats stay on top. The owner's
  // own groups (the main list only) sit beside those sections, where he dragged them (drag.js), so a chat
  // can be dragged into one whatever the grouping (owner 2026-10-24); the sections themselves take the
  // order he dragged them into (`sectionOrder`).
  if (["date", "agent", "repo", "model"].includes(groupBy)) {
    const { groups = [], scope = "", narrowed = false, looseAt = null, sectionOrder = null } = options;
    const owned = scope === "manual" ? groups : [];
    const known = new Set(owned.map((g) => g.id));
    const pinned = list.filter((c) => c.pinned);
    const named = owned
      .map((g) => ({ key: `group:${g.id}`, title: g.name, groupId: g.id, chats: list.filter((c) => !c.pinned && c.groupId === g.id), collapsible: true }))
      .filter((s) => s.chats.length || !narrowed);
    const rest = list.filter((c) => !c.pinned && !known.has(c.groupId));
    const loose = orderSections(attributeGroups(rest, groupBy, options), sectionOrder).map((s, i) => ({ ...s, loose: true, looseHead: i === 0 }));
    const at = Number.isInteger(looseAt) && looseAt >= 0 ? named.filter((s) => owned.findIndex((g) => g.id === s.groupId) < looseAt).length : named.length;
    return [...(pinned.length ? [{ key: "pinned", title: t("سنجاق‌شده"), chats: pinned }] : []), ...named.slice(0, at), ...loose, ...named.slice(at)];
  }
  return attributeGroups(list, groupBy, options);
}

function attributeGroups(list, groupBy, { isUnread = () => false, now = new Date(), timeZone, agentLabel = (id) => id, groups = [], narrowed = false, scope = "", looseAt = null } = {}) {
  if (groupBy === "custom") return groupSections(list, groups, { narrowed, looseAt });
  if (groupBy === "owner") {
    // Whose threads (Telegram, peers): each person's can be folded away.
    const map = new Map();
    // A colleague's agent's chats have no owner key: they are that colleague's (caller «peer:<id>»,
    // label from the server) — before, all of them sat in one «بدون صاحب» heap (owner 2026-10-20).
    for (const chat of list) {
      const peer = !chat.ownerKey && String(chat.caller || "").startsWith("peer:");
      const key = chat.ownerKey || (peer ? chat.caller : "none");
      if (!map.has(key)) map.set(key, { key: `${scope}:${key}`, title: chat.ownerLabel || (peer ? chat.peerLabel || chat.caller.slice(5) : "") || t("بدون صاحب"), chats: [], collapsible: true });
      map.get(key).chats.push(chat);
    }
    return [...map.values()];
  }
  if (groupBy === "state") {
    return bucket(list, (c) => chatState(c, isUnread).id, STATE_ORDER).map((s) => ({ key: `state:${s.key}`, title: STATES[s.key], chats: s.chats }));
  }
  if (groupBy === "read") {
    return bucket(list, (c) => (isUnread(c) ? "unread" : "read"), ["unread", "read"]).map((s) => ({ key: `read:${s.key}`, title: STATES[s.key], chats: s.chats }));
  }
  if (groupBy === "date") {
    const names = { today: t("امروز"), yesterday: t("دیروز"), week: t("۷ روز اخیر"), older: t("قدیمی‌تر") };
    const keyOf = (c) => {
      const d = daysAgo(c.updatedAt || c.createdAt, now, timeZone);
      return d <= 0 ? "today" : d === 1 ? "yesterday" : d <= 7 ? "week" : "older";
    };
    return bucket(list, keyOf, ["today", "yesterday", "week", "older"]).map((s) => ({ key: `date:${s.key}`, title: names[s.key], chats: s.chats }));
  }
  if (groupBy === "agent") return bucket(list, (c) => c.agent || "griffin").map((s) => ({ key: `agent:${s.key}`, title: agentLabel(s.key), chats: s.chats }));
  if (groupBy === "repo") {
    const sections = bucket(list, (c) => c.repo || "").map((s) => ({ key: `repo:${s.key}`, title: s.key || t("بدون مخزن"), chats: s.chats, none: !s.key, ...(s.key ? { repo: s.key } : {}) }));
    return sections.sort((a, b) => Number(a.none) - Number(b.none)).map(({ none, ...s }) => s);
  }
  if (groupBy === "model") return bucket(list, (c) => c.model || "").map((s) => ({ key: `model:${s.key}`, title: s.key || t("مدل پیش‌فرض"), chats: s.chats }));
  const stateOf = (c) => chatState(c, isUnread).id;
  const ask = list.filter((c) => stateOf(c) === "ask");
  const running = list.filter((c) => stateOf(c) === "running");
  // Failures go last in their section, read chats before them.
  const rest = list.filter((c) => stateOf(c) !== "ask" && stateOf(c) !== "running");
  // A failure keeps its place by time (2026-11-23: a chat that hit a server error or a full account sank
  // to the bottom unseen); the red «خطا» tag on its row marks it.
  const others = rest;
  const count = (n) => (n > 1 ? ` (${n.toLocaleString(locale)})` : "");
  return [
    { key: "ask", title: t("منتظر پاسخ شما{count}", { count: count(ask.length) }), chats: ask },
    { key: "running", title: t("در حال اجرا{count}", { count: count(running.length) }), chats: running },
    { key: "pinned", title: t("سنجاق‌شده"), chats: others.filter((c) => c.pinned) },
    { key: "rest", title: null, chats: others.filter((c) => !c.pinned) },
  ].filter((s) => s.chats.length);
}

/** A row's time, as a clock (elapsed.js clockLabel) — the owner did not want «۵ دقیقه». */
export function ago(stamp, now = Date.now()) {
  return clockLabel(stamp, new Date(now));
}

// The sidebar's clock beside a chat with a reminder still to run (owner 10-24: «مثل علامت سوال»).
export const reminderLabel = (at) => {
  const when = clockLabel(at);
  return when ? t("یادآور فعال · {when}", { when }) : t("یادآور فعال");
};
