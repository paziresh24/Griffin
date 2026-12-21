// The home page's parts: the inbox store, the chats to pick up again and today's jobs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cardHead, continueChats, createInboxStore, sourceTag, stepLine, todayJobs, workingTasks } from "../src/board.js";

const tick = () => new Promise((r) => setImmediate(r));
const NOW = Date.parse("2026-10-12T12:00:00.000Z");
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const chat = (id, extra = {}) => ({ id, title: id, source: "manual", runStatus: "finished", updatedAt: iso(10), ...extra });
const src = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

test("inbox store: a refresh asked for mid-fetch runs once more after it; subscribers get the latest", async () => {
  const pending = [];
  const store = createInboxStore(() => new Promise((resolve) => pending.push(resolve)));
  let notified = 0;
  store.subscribe(() => (notified += 1));
  const first = store.refresh();
  await tick();
  assert.equal(pending.length, 1);
  assert.equal(store.refresh(), first, "same promise while one is in flight");
  store.refresh();
  pending[0]({ items: [{ id: "a" }], count: 1, todos: {} });
  await tick();
  assert.equal(pending.length, 2, "the coalesced re-run");
  pending[1]({ items: [{ id: "a" }, { id: "b" }], count: 2, todos: { c1: { done: 1, total: 2, current: "x" } } });
  await first;
  assert.equal(pending.length, 2, "exactly two fetches");
  assert.equal(notified, 2);
  assert.deepEqual(store.get().items.map((i) => i.id), ["a", "b"]);
  assert.equal(store.get().count, 2);
  assert.equal(store.get().loaded, true);
  assert.equal(store.get().todos.c1.current, "x");
});

test("inbox store: a failed fetch keeps the last list and marks it loaded", async () => {
  let fail = false;
  const store = createInboxStore(async () => {
    if (fail) throw new Error("502");
    return { items: [{ id: "a" }], count: 1, todos: {} };
  });
  await store.refresh();
  fail = true;
  await store.refresh();
  assert.deepEqual(store.get().items.map((i) => i.id), ["a"]);
  const fresh = createInboxStore(() => {
    throw new Error("down");
  });
  await fresh.refresh();
  assert.equal(fresh.get().loaded, true);
  assert.deepEqual(fresh.get().items, []);
  await fresh.refresh(); // not stuck on the failed run
});

test("workingTasks: running chats, parents of running subtasks and plan-limit waits; newest first, capped", () => {
  const list = [
    chat("done"),
    chat("run", { runStatus: "running", runStartedAt: iso(5), waitingForOwner: true }),
    chat("parent", { runStartedAt: iso(30), children: [{ id: "k1", runStatus: "running" }, { id: "k2", runStatus: "finished" }] }),
    chat("limit", { runStartedAt: iso(60), limitResumeAt: NOW + 3600_000 }),
  ];
  const rows = workingTasks(list, { run: { done: 1, total: 3, current: "بررسی دیسک" } });
  assert.deepEqual(rows.map((r) => r.chat.id), ["run", "parent", "limit"]);
  assert.equal(rows[0].todo.current, "بررسی دیسک");
  assert.equal(rows[0].waiting, true);
  assert.equal(rows[0].resumeAt, null);
  assert.equal(rows[1].runningChildren, 1);
  assert.equal(rows[1].todo, null);
  assert.equal(rows[2].resumeAt, NOW + 3600_000);
  // A task that runs only through its subtasks can still be stopped (cancelling the root cancels its
  // delegates); a plan-limit wait has its own «لغو».
  assert.deepEqual(rows.map((r) => r.stoppable), [true, true, false]);
  const many = Array.from({ length: 20 }, (_, i) => chat(`r${i}`, { runStatus: "running", runStartedAt: iso(i) }));
  assert.equal(workingTasks(many).length, 12);
  assert.equal(workingTasks(many)[0].chat.id, "r0");
});

test("continueChats: the owner's own chats, at work first, then the latest; capped at five", () => {
  const list = [
    chat("old", { updatedAt: iso(300) }),
    chat("new", { updatedAt: iso(5) }),
    chat("busy", { runStatus: "running", updatedAt: iso(600) }),
    chat("tg", { source: "telegram", updatedAt: iso(1) }),
    chat("mother", { mother: true, updatedAt: iso(1) }),
    chat("sub", { parentChatId: "new", updatedAt: iso(1) }),
  ];
  const rows = continueChats(list, { busy: { done: 1, total: 2 } });
  assert.deepEqual(rows.map((r) => r.chat.id), ["busy", "new", "old"]);
  assert.equal(rows[0].working, true);
  assert.equal(stepLine(rows[0]), "۱/۲");
  assert.equal(rows[1].working, false);
  assert.equal(continueChats(Array.from({ length: 9 }, (_, i) => chat(`c${i}`))).length, 5);
});

test("todayJobs: enabled jobs that run before the day ends, soonest first", () => {
  const now = new Date(2026, 11, 21, 9, 0);
  const at = (h, m = 0, d = 21) => new Date(2026, 11, d, h, m).toISOString();
  const jobs = [
    { id: "late", enabled: true, nextAt: at(18) },
    { id: "soon", enabled: true, nextAt: at(10) },
    { id: "off", enabled: false, nextAt: at(11) },
    { id: "tomorrow", enabled: true, nextAt: at(8, 0, 22) },
    { id: "none", enabled: true, nextAt: null },
  ];
  assert.deepEqual(todayJobs(jobs, now).map((j) => j.id), ["soon", "late"]);
  assert.deepEqual(todayJobs(null, now), []);
});

test("a kept row is sent again or resolved («بستن» gave way: «حل شد» settles it)", () => {
  const kept = between(src("components/Board.jsx"), 'if (item.kind === "kept") {', 'if (item.kind === "note") {');
  assert.match(kept, /\/retry`/);
  assert.match(kept, /\/resolve`/);
  assert.match(kept, /حل شد/);
  assert.doesNotMatch(kept, /\/kept\//, "«حذف» gave way to «حل شد»");
});

test("stepLine and sourceTag", () => {
  assert.equal(stepLine({ todo: { done: 2, total: 5, current: "بررسی دیسک" } }), "۲/۵ — بررسی دیسک");
  assert.equal(stepLine({ todo: { done: 5, total: 5, current: null } }), "۵/۵");
  assert.match(stepLine({ resumeAt: NOW }), /^ساعت [۰-۹]{2}:[۰-۹]{2} خودش ادامه می‌دهد$/);
  assert.equal(stepLine({}), "در حال کار");
  assert.equal(sourceTag({ source: "peer" }), "همکار");
  assert.equal(sourceTag({ source: "manual", mother: true }), "تلگرام");
  assert.equal(sourceTag({ source: "manual" }), null);
});

test("cardHead: the title, and the chain it came from on its own line — chores included", () => {
  assert.deepEqual(cardHead({ kind: "question", title: "دسترسی لاگ", who: "خانم سارا احمدی" }), { title: "دسترسی لاگ", who: "از گفتگو با «خانم سارا احمدی»" });
  assert.deepEqual(cardHead({ kind: "chore", title: "علی را به گروه X اضافه کن", who: "آقای علی رضایی" }), { title: "", who: "از گفتگو با «آقای علی رضایی»" });
  assert.deepEqual(cardHead({ kind: "kept", chatTitle: "گزارش" }), { title: "گزارش", who: null });
});

test("Board.jsx: one row per kind of decision, settled one by one or all at once; raw errors behind «جزئیات»", () => {
  const board = src("components/Board.jsx");
  const needs = between(board, "export function NeedsYou(", "\n}\n");
  assert.match(needs, /if \(!inbox\.items\.length && !inbox\.limit && !archived\.length && \(!suggestions \|\| onePlace\)\) return null;/);
  assert.match(needs, /groups\.map\(\(group\) => <WaitingGroup/);
  assert.match(needs, /inbox\.items\.filter\(\(item\) => item\.group === group\.key\)/);
  assert.match(needs, /<Heading count=\{inbox\.count\}>/, "the badge is the server's count of groups");
  assert.match(needs, /inbox\.limit \? <LimitLine/, "an engine's limit is one line, not a card per chat");
  assert.match(needs, /archived\.length \? <WaitingGroup key="older"/);
  assert.match(needs, /onePlace \? null : <SidebarSuggestions \/>/, "the sidebar's copy refreshes the store; no second fetch per chat-list change");
  const group = between(board, "function WaitingGroup(", "\n}\n");
  assert.match(group, /openState \?\? items\.length <= 3/, "a long group starts folded");
  assert.match(group, /items\.slice\(0, ROWS_SHOWN\)/);
  assert.match(board, /const ROWS_SHOWN = 20;/);
  const row = between(board, "function WaitingRow(", "\n}\n");
  assert.match(row, /<details[^>]*>\s*<summary[^>]*>\{t\("جزئیات"\)\}/);
  // A held draft goes out one by one, never with «همه دوباره».
  assert.match(board, /bulk: item\.waitingKind !== "draft"/);
});

test("home page: the greeting and the box first, then the notice and what is worth doing; the blocking step alone", () => {
  const thread = src("components/Thread.jsx");
  const body = between(thread, "function ThreadBody(", "// Nova (owner 2026-12-07)");
  assert.match(body, /<Home agent=\{agent\}[^\n]*composer=\{<Composer \{\.\.\.composerProps\} variant="hero" \/>\}/);
  assert.match(body, /readOnly \|\| showHero \? null/, "no docked box under the home page");
  const home = src("components/Home.jsx");
  const tree = home.slice(home.indexOf("export function Home("));
  assert.match(tree, /if \(blocking\) return <ConnectModel/, "no engine: the connect step and nothing else");
  const slots = ["{greeting()}", "{composer}", "<HomeNotice />", "starters.map", "<NeedsYou", "<ContinueList", "<TodayJobs", "<HomeNotes />"];
  const at = slots.map((slot) => tree.indexOf(slot));
  assert.ok(at.every((i) => i > 0), `every part is there: ${slots.filter((_, i) => at[i] < 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "in that order");
  assert.match(tree, /fresh \? pickSuggestions/, "starters only on a new install");
});

// 2026-10-20: a chat whose turn ended on a watcher (a background task it waits on) read «تمام شد»;
// it wakes when the task ends, so it is still at work.
test("a chat waiting on its own background task is at work, not done", () => {
  const now = Date.parse("2026-10-20T05:00:00Z");
  const chat = { id: "c1", title: "دیزاین", runStatus: "finished", backgroundTasks: 1, source: "manual", updatedAt: "2026-10-20T04:59:00Z" };
  const [row] = workingTasks([chat]);
  assert.equal(row.chat.id, "c1");
  assert.equal(row.background, 1);
  assert.match(stepLine(row), /کار پس‌زمینه/);
  assert.equal(continueChats([chat])[0].working, true);
  assert.equal(continueChats([{ ...chat, backgroundTasks: 0 }], {}, { now })[0].working, false);
});

test("«هر چیز فقط یک جا»: an ask is a linked line answered in its chat; without it the card is in place", () => {
  const board = src("components/Board.jsx");
  const row = between(board, "function WaitingRow(", "\n}\n");
  assert.match(row, /ask && !onePlace \? \(\s*<AskCard/);
  assert.match(row, /href=\{open \? `#\/c\/\$\{open\}` : undefined\}/);
});

test("the inbox store keeps the server's groups, the limit line and what aged out", async () => {
  const store = createInboxStore(async () => ({ items: [{ id: "a", group: "kept" }], groups: [{ key: "kept", count: 1 }], limit: { count: 3 }, archived: [{ id: "o" }], count: 1 }));
  await store.refresh();
  assert.deepEqual([store.get().groups[0].key, store.get().limit.count, store.get().archived[0].id, store.get().count], ["kept", 3, "o", 1]);
});
