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

test("the kept card resolves or closes the chat", () => {
  const kept = between(src("components/Board.jsx"), 'item.kind === "kept" ? (', 'item.kind === "note" ? (');
  assert.match(kept, /\/retry`/);
  assert.match(kept, /\/resolve`/);
  assert.match(kept, /حل شد/);
  assert.match(kept, /archived: true[^]*بستن/);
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

test("Board.jsx: who off the header row, suggestions without inbox items", () => {
  const board = src("components/Board.jsx");
  const card = board.slice(board.indexOf("function InboxCard("));
  const header = between(card, '<div className="flex min-w-0 flex-wrap', "</div>");
  // At 375px a nowrap «از گفتگو با «…»» beside the title squeezed it to a few characters.
  assert.doesNotMatch(header, /\bwho\b/, "who is on its own line, not in the header row");
  assert.match(card, /\{who \? <p /);
  const needs = between(board, "export function NeedsYou(", "function InboxCard(");
  assert.match(needs, /if \(!inbox\.items\.length && \(!suggestions \|\| onePlace\)\) return null;/);
  assert.match(needs, /<SidebarSuggestions \/>/, "the sidebar's copy refreshes the store; no second fetch per chat-list change");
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

test("«هر چیز فقط یک جا»: asks are a linked line, Telegram one line, no suggestions on the board", () => {
  const board = src("components/Board.jsx");
  const needs = between(board, "export function NeedsYou(", "function AskLine(");
  assert.match(needs, /const onePlace = useFlag\("onePlace"\)/);
  assert.match(needs, /item\.kind === "approval" \|\| item\.kind === "question" \? <AskLine/);
  assert.match(needs, /href="#\/telegram"/);
  const line = between(board, "function AskLine(", "function InboxCard(");
  assert.doesNotMatch(line, /AskCard/, "the buttons live in the chat that asked");
});
