// The chat plan's phase 3–5 (owner 2026-12-22, direction A): his edits with revisions and one steer
// per batch, approvals scoped to a step, the step named on approval cards, notifications, linked
// sub-chats and «later» for a step waiting on something outside.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { buildPlan, chatPlanRoutes, chatPlanTool, editPlan, getPlan, grantStep, linkChild, planLine, planNews, stepContext, stepGrant, steerText, unreadChanges, watchPlans } from "../src/chat-plan.mjs";
import { forgetDecisions, guardTools } from "../src/guard.mjs";
import { createAsks } from "../src/asks.mjs";

const memStore = (chats = {}) => {
  const kv = new Map();
  const notes = [];
  return {
    kv, notes, bus: new EventEmitter(),
    getChat: (id) => chats[id] || null, rootChatId: (id) => chats[id]?.parent_chat_id || id,
    getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k),
    kvWithPrefix: (p) => new Map([...kv].filter(([k]) => k.startsWith(p))),
    recordApproval() {}, appendEvent: () => ({ id: 1 }),
    createNote: (row) => { const note = { id: `n${notes.length + 1}`, chat_id: row.chatId, run_at: row.runAt, status: "open", options: JSON.stringify(row.options), text: row.text }; notes.push(note); return note; },
    listChatNotes: (chatId) => notes.filter((n) => n.chat_id === chatId),
  };
};
const call = async (tool, args) => { const r = await tool.execute(args); return { error: r.isError, text: r.content[0].text }; };
const TASKS = [{ title: "پایه", subtasks: ["ریپو", "CI"] }, { title: "نصب", subtasks: ["سرور اول", "سرور دوم"], asks: true }];
const active = (store, chatId = "c") => store.setKv(`chatplan:${chatId}`, buildPlan(TASKS, "active"));
const ids = (store, chatId = "c") => getPlan(store, chatId).tasks.map((t) => [t.id, ...t.subs.map((s) => s.id)]);

test("his edits are revisions: rename, move, skip/unskip, note; the plan line names what the agent has not read", () => {
  const store = memStore();
  active(store);
  const [[t1, s1, s2], [t2]] = ids(store);
  assert.equal(editPlan(store, "c", { op: "rename", id: s1, title: "ریپوی تازه" }).plan.rev, 1);
  editPlan(store, "c", { op: "move", id: t2, to: 0 });
  assert.deepEqual(getPlan(store, "c").tasks.map((t) => t.id), [t2, t1]);
  editPlan(store, "c", { op: "skip", id: s2 });
  assert.equal(getPlan(store, "c").tasks[1].subs[1].status, "skipped");
  assert.equal(getPlan(store, "c").tasks[1].subs[1].skippedBy, "owner");
  editPlan(store, "c", { op: "note", id: t2, text: "اول یک سرور" });
  const plan = getPlan(store, "c");
  assert.equal(plan.rev, 4);
  assert.deepEqual(plan.log.map((e) => e.op), ["rename", "move", "skip", "note"]);
  const line = planLine(store, "c");
  assert.match(line, /نسخهٔ ۴|نسخهٔ 4/);
  assert.match(line, /«ریپو» شد «ریپوی تازه»/);
  assert.match(line, /یادداشت Owner: اول یک سرور/);
  assert.match(line, /Owner رد کرد/);
  assert.equal(unreadChanges(plan).length, 4);
  editPlan(store, "c", { op: "unskip", id: s2 });
  assert.equal(getPlan(store, "c").tasks[1].subs[1].status, "pending");
  // The agent's own updates are not his revisions.
  editPlan(store, "c", { op: "set", id: s1, status: "doing", by: "agent" });
  assert.equal(getPlan(store, "c").rev, 5);
  assert.equal(editPlan(store, "c", { op: "move", id: "nope", to: 1 }).error, "no step or subtask nope");
});

test("the agent says it saw a revision; then the plan line stops repeating it", async () => {
  const store = memStore();
  const tool = chatPlanTool({ store, chatId: "c" });
  await call(tool, { action: "set", tasks: TASKS });
  const [[, s1]] = ids(store);
  editPlan(store, "c", { op: "rename", id: s1, title: "تازه" });
  assert.match(planLine(store, "c"), /هنوز نگفته‌ای دیدی/);
  await call(tool, { action: "update", seen_rev: 1 });
  assert.doesNotMatch(planLine(store, "c"), /هنوز نگفته‌ای دیدی/);
  assert.equal(getPlan(store, "c").seenRev, 1);
});

test("during a run his edits reach it as ONE steer message per batch; between runs only the plan line carries them", async () => {
  const store = memStore({ c: { id: "c" } });
  active(store);
  const sent = [];
  const routes = {};
  let running = true;
  const api = { get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h) };
  chatPlanRoutes(api, { store, send: async (chatId, text, intent) => sent.push({ text, intent }), isActive: () => running, steerMs: 15 });
  const ctx = (body = {}) => ({ req: { param: () => "c", json: async () => body }, json: (v, status = 200) => ({ v, status }) });
  const [[t1, s1, s2]] = ids(store);
  await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "rename", id: s1, title: "یک" }));
  await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "skip", id: s2 }));
  await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "note", id: t1, text: "سریع" }));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(sent.length, 1, "three clicks, one message");
  assert.equal(sent[0].intent, "steer");
  assert.match(sent[0].text, /نسخهٔ 3/);
  assert.equal(sent[0].text.split("\n- ").length - 1, 3);
  assert.equal(getPlan(store, "c").steeredRev, 3);
  // Nothing new: no second message.
  assert.equal(steerText(getPlan(store, "c")), null);
  running = false;
  await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "rename", id: s1, title: "دو" }));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sent.length, 1, "no run: nothing sent");
  assert.match(planLine(store, "c"), /«یک» شد «دو»/);
  // The tracker reads the approval waiting on this chain.
  const got = routes["GET /api/chats/:id/plan"](ctx());
  assert.equal(got.v.waiting, null);
});

test("a step approved ahead lets that step's guarded calls run; it ends with the step; «the rest of this install» covers only that tool", async () => {
  forgetDecisions();
  const store = memStore({ c: { id: "c", caller: "owner" }, k: { id: "k", caller: "owner", parent_chat_id: "c" } });
  active(store);
  const [[, s1, s2], [t2, s3, s4]] = ids(store);
  for (const id of [s1, s2]) editPlan(store, "c", { op: "set", id, status: "done", by: "agent" });
  editPlan(store, "c", { op: "set", id: s3, status: "doing", by: "agent" });
  let asked = 0;
  const asks = { confirm: async () => { asked += 1; return { answered: true, answer: "بله", stepGrant: asked === 1 }; } };
  const tools = { ssh_exec: { execute: async () => "ran" }, debug_exec: { execute: async () => "ran" } };
  const ssh = { host: "203.0.113.9", user: "root", command: "systemctl restart edge" };
  // No grant: it asks; ticking «برای بقیهٔ همین نصب دیگر نپرس» grants this tool for this step.
  assert.equal(await guardTools(tools, { chatId: "k", asks, store }).ssh_exec.execute(ssh), "ran");
  assert.equal(asked, 1);
  assert.equal(stepGrant(store, "k", "ssh_exec")?.kind, "rest", "a sub-chat of the step is the same install");
  forgetDecisions();
  assert.equal(await guardTools(tools, { chatId: "k", asks, store }).ssh_exec.execute({ ...ssh, command: "systemctl restart edge2" }), "ran");
  assert.equal(asked, 1, "the rest of the step did not ask");
  assert.equal(stepGrant(store, "c", "debug_exec"), null, "another tool still asks");
  // «از الان تأیید کن» covers any guarded call of the step.
  grantStep(store, "c", { stepId: t2, kind: "pre" });
  assert.equal(stepGrant(store, "c", "debug_exec")?.kind, "pre");
  // Done: the grants stop counting.
  for (const id of [s3, s4]) editPlan(store, "c", { op: "set", id, status: "done", by: "agent" });
  assert.equal(stepGrant(store, "c", "ssh_exec"), null);
  assert.equal(stepGrant(store, "c", "debug_exec"), null);
  forgetDecisions();
});

test("an approval card asked during a plan names its step; push says it too", async () => {
  const store = memStore({ c: { id: "c", caller: "owner" } });
  store.getChat = (id) => ({ id, caller: "owner" });
  active(store);
  const [[, s1]] = ids(store);
  editPlan(store, "c", { op: "set", id: s1, status: "doing", by: "agent" });
  assert.deepEqual(stepContext(store, "c"), { n: 1, total: 2, id: "t1", title: "پایه", sub: "ریپو" });
  const asks = createAsks({ store, log: { log() {} } });
  const pending = asks.confirm("c", { question: "نصب کنم؟" });
  const [item] = asks.list();
  assert.deepEqual(item.step, { n: 1, total: 2, id: "t1", title: "پایه", sub: "ریپو" });
  asks.answer("c", { answer: "بله", askId: item.id, stepGrant: true });
  assert.equal((await pending).stepGrant, true);
  assert.equal(stepContext(memStore(), "c"), null, "no plan, no step");
});

test("notifications: a step that got stuck and the whole plan finished, once each", async () => {
  const store = memStore();
  const news = [];
  const tool = chatPlanTool({ store, chatId: "c", notify: (item) => news.push(item) });
  await call(tool, { action: "set", tasks: [{ title: "یک", subtasks: ["الف"] }] });
  const [[, s1]] = ids(store);
  await call(tool, { action: "update", updates: [{ id: s1, status: "blocked", note: "منتظر DNS" }] });
  await call(tool, { action: "update", updates: [{ id: s1, note: "هنوز منتظر DNS" }] });
  assert.deepEqual(news.map((n) => n.kind), ["blocked"], "stuck once, not on every note");
  assert.match(news[0].text, /منتظر DNS/);
  await call(tool, { action: "update", updates: [{ id: s1, status: "done" }] });
  assert.deepEqual(news.map((n) => n.kind), ["blocked", "finished"]);
  assert.deepEqual(planNews(null, null), []);
});

test("a sub-chat whose first run starts while an item is doing is linked to it, once", () => {
  const chats = { c: { id: "c" }, k: { id: "k", parent_chat_id: "c" }, z: { id: "z", parent_chat_id: "c" } };
  const store = memStore(chats);
  active(store);
  const [[, s1, s2]] = ids(store);
  assert.equal(linkChild(store, "k"), null, "nothing doing yet");
  editPlan(store, "c", { op: "set", id: s1, status: "doing", by: "agent" });
  const stop = watchPlans(store);
  store.bus.emit("chats", { type: "run", chatId: "k", status: "running" });
  assert.deepEqual(getPlan(store, "c").tasks[0].subs[0].chats, ["k"]);
  editPlan(store, "c", { op: "set", id: s1, status: "done", by: "agent" });
  editPlan(store, "c", { op: "set", id: s2, status: "doing", by: "agent" });
  store.bus.emit("chats", { type: "run", chatId: "k", status: "running" });
  assert.equal(getPlan(store, "c").tasks[0].subs[1].chats, undefined, "a later run of the same sub-chat stays where it was linked");
  store.bus.emit("chats", { type: "run", chatId: "z", status: "running" });
  assert.deepEqual(getPlan(store, "c").tasks[0].subs[1].chats, ["z"]);
  stop();
});

test("a blocked item waiting on something outside wakes the chat later (the later tool) and shows when", async () => {
  const store = memStore({ c: { id: "c" } });
  const tool = chatPlanTool({ store, chatId: "c" });
  await call(tool, { action: "set", tasks: TASKS });
  const [[, s1]] = ids(store);
  const r = await call(tool, { action: "update", updates: [{ id: s1, status: "blocked", note: "منتظر DNS", recheck: "2h" }] });
  assert.equal(r.error, undefined, r.text);
  assert.equal(store.notes.length, 1);
  assert.match(store.notes[0].text, /منتظر DNS/);
  assert.equal(getPlan(store, "c").tasks[0].subs[0].recheckAt, store.notes[0].run_at);
  assert.equal((await call(tool, { action: "update", updates: [{ id: s1, recheck: "soon" }] })).error, true);
  // A step marked as one that will ask: he sees it ahead.
  assert.equal(getPlan(store, "c").tasks[1].asks, true);
});

test("work under way is the current step: a step left blocked on something outside does not take its approvals", () => {
  forgetDecisions();
  const store = memStore({ c: { id: "c", caller: "owner" } });
  store.setKv("chatplan:c", buildPlan([{ title: "DNS", subtasks: ["رکورد"] }, { title: "نصب", subtasks: ["سرور"] }], "active"));
  const [[t1, s1], [t2, s2]] = ids(store);
  editPlan(store, "c", { op: "set", id: s1, status: "blocked", by: "agent" });
  assert.equal(stepContext(store, "c").id, t1, "nothing else under way: the blocked step is where it is");
  grantStep(store, "c", { stepId: t1, kind: "rest", tool: "ssh_exec" });
  editPlan(store, "c", { op: "set", id: s2, status: "doing", by: "agent" });
  assert.equal(stepContext(store, "c").id, t2);
  assert.equal(stepGrant(store, "c", "ssh_exec"), null, "step 1's yes does not cover step 2's work");
});

test("a blocked item the agent rechecks itself rings nobody; leaving blocked clears its recheck", async () => {
  const store = memStore({ c: { id: "c" } });
  const news = [];
  const tool = chatPlanTool({ store, chatId: "c", notify: (item) => news.push(item) });
  await call(tool, { action: "set", tasks: TASKS });
  const [[, s1]] = ids(store);
  await call(tool, { action: "update", updates: [{ id: s1, status: "blocked", recheck: "1h" }] });
  assert.deepEqual(news, []);
  await call(tool, { action: "update", updates: [{ id: s1, status: "doing" }] });
  assert.equal(getPlan(store, "c").tasks[0].subs[0].recheckAt, undefined);
  await call(tool, { action: "update", updates: [{ id: s1, status: "blocked", note: "منتظر شما" }] });
  assert.deepEqual(news.map((n) => n.kind), ["blocked"]);
});
