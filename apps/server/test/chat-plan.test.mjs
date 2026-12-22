import test from "node:test";
import assert from "node:assert/strict";
import { activateDraft, applyEdit, buildPlan, chatPlanRoutes, chatPlanTool, draftFromMarkdown, getPlan, migratePlans, normalize, pauseDoing, planDone, planLine, planStale, STALE_MS, tasksFromMarkdown, watchPlans } from "../src/chat-plan.mjs";
import { EventEmitter } from "node:events";
import { chatChanges, chatFileDiff, chatTerminalRun } from "../src/chat-changes.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const memStore = (chats = {}) => { const kv = new Map(); return { kv, bus: new EventEmitter(), getChat: (id) => chats[id] || null, getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k), kvWithPrefix: (p) => new Map([...kv].filter(([k]) => k.startsWith(p))) }; };
const call = async (tool, args) => { const r = await tool.execute(args); return { error: r.isError, text: r.content[0].text }; };
const TASKS = [{ title: "یک", subtasks: ["الف", "ب"] }, { title: "دو", subtasks: ["ج"] }];

test("outside plan mode a plan runs at once: no gate, progress from the first call", async () => {
  const store = memStore();
  const tool = chatPlanTool({ store, chatId: "c" });
  assert.equal((await call(tool, { action: "set", tasks: [] })).error, true);
  const placed = await call(tool, { action: "set", goal: "هدف", tasks: TASKS });
  assert.equal(placed.error, undefined);
  assert.doesNotMatch(placed.text, /تأیید نکند/);
  const plan = getPlan(store, "c");
  assert.equal(plan.state, "active");
  assert.equal(plan.goal, "هدف");
  assert.ok(plan.startedAt);
  const sub = plan.tasks[0].subs[0].id;
  assert.equal((await call(tool, { action: "update", updates: [{ id: sub, status: "doing" }] })).error, undefined, "no «not approved yet»");
  assert.match(planLine(store, "c"), new RegExp(`\\[~\\] ${sub}`));
  assert.doesNotMatch(planLine(store, "c"), /تأیید Owner را ندارد/);
  // A running plan can be reshaped: what was finished is kept by title.
  await call(tool, { action: "update", updates: [{ id: sub, status: "done" }] });
  await call(tool, { action: "set", tasks: [{ title: "یک", subtasks: ["الف", "تازه"] }] });
  const again = getPlan(store, "c");
  assert.equal(again.tasks[0].subs[0].id, sub);
  assert.equal(again.tasks[0].subs[0].status, "done");
  assert.equal(again.tasks[0].subs[1].status, "pending");
  // v1 names still work.
  assert.equal((await call(tool, { action: "propose", tasks: TASKS })).error, undefined);
  assert.equal(getPlan(store, "c").state, "active");
});

test("in plan mode a set plan is a draft until approved", async () => {
  const store = memStore();
  const tool = chatPlanTool({ store, chatId: "c", planMode: () => true });
  const placed = await call(tool, { action: "set", tasks: TASKS });
  assert.match(placed.text, /تأیید نکند/);
  const plan = getPlan(store, "c");
  assert.equal(plan.state, "draft");
  const sub = plan.tasks[0].subs[0].id;
  assert.match((await call(tool, { action: "update", updates: [{ id: sub, status: "doing" }] })).text, /draft/);
  assert.match(planLine(store, "c"), /پیش‌نویس/);
  assert.equal(activateDraft(store, "c").state, "active");
  assert.equal(activateDraft(store, "c"), null, "only a draft is activated");
  assert.equal((await call(tool, { action: "update", updates: [{ id: sub, status: "doing" }] })).error, undefined);
});

test("the agent adds steps itself, marked as its own; owner steps are marked for the agent", async () => {
  const store = memStore();
  const tool = chatPlanTool({ store, chatId: "c" });
  await call(tool, { action: "set", tasks: TASKS });
  const taskId = getPlan(store, "c").tasks[1].id;
  await call(tool, { action: "update", add: [{ task_id: taskId, title: "تازه" }, { title: "گام نو" }] });
  let plan = getPlan(store, "c");
  assert.deepEqual(plan.tasks[1].subs.at(-1), { id: plan.tasks[1].subs.at(-1).id, title: "تازه", status: "pending", by: "agent" });
  assert.equal(plan.tasks.at(-1).title, "گام نو");
  assert.equal(plan.tasks.at(-1).by, "agent");
  // v1 suggest = add, no waiting list.
  await call(tool, { action: "suggest", task_id: taskId, title: "پیشنهاد" });
  plan = getPlan(store, "c");
  assert.equal(plan.tasks[1].subs.at(-1).title, "پیشنهاد");
  assert.equal(plan.suggestions, undefined);
  plan = applyEdit(plan, { op: "add-sub", taskId, title: "از من" }).plan;
  store.setKv("chatplan:c", plan);
  assert.match(planLine(store, "c"), /از من \(Owner\)/);
});

test("v1 plans read as v2: proposed is a draft, in_progress is doing, suggestions become agent steps", () => {
  const v1 = { state: "proposed", seq: 4, at: "2026-11-09T06:43:39.007Z", tasks: [{ id: "t1", title: "یک", subs: [{ id: "s2", title: "الف", status: "in_progress" }, { id: "s3", title: "ب", status: "done" }] }], suggestions: [{ id: "n4", taskId: "t1", title: "نو" }] };
  const plan = normalize(v1);
  assert.equal(plan.v, 2);
  assert.equal(plan.state, "draft");
  assert.deepEqual(plan.tasks[0].subs.map((s) => [s.id, s.status, s.by || ""]), [["s2", "doing", ""], ["s3", "done", ""], ["n4", "pending", "agent"]]);
  assert.equal(normalize({ ...v1, state: "active" }).state, "active");
  assert.equal(normalize(null), null);
});

test("migration: an old proposal is closed, a new one runs unless the chat is in plan mode", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const store = memStore({ a: { mode: "auto" }, b: { mode: "plan" }, c: { mode: "agent" }, d: { mode: "agent" } });
  const v1 = (state, at) => ({ state, at, seq: 2, tasks: [{ id: "t1", title: "یک", subs: [{ id: "s2", title: "الف", status: "pending" }] }], suggestions: [] });
  store.setKv("chatplan:a", v1("proposed", "2026-12-22T10:00:00Z"));
  store.setKv("chatplan:b", v1("proposed", "2026-12-22T10:00:00Z"));
  store.setKv("chatplan:c", v1("proposed", "2026-11-09T06:43:39.007Z"));
  store.setKv("chatplan:d", v1("active", "2026-11-01T00:00:00Z"));
  assert.equal(migratePlans(store, now), 4);
  assert.deepEqual(["a", "b", "c", "d"].map((id) => store.getKv(`chatplan:${id}`).state), ["active", "draft", "archived", "active"]);
  assert.equal(migratePlans(store, now), 0, "once");
  // Untouched for a week and not finished: stale («متوقف‌شده»), and «ادامه» brings it back.
  const d = getPlan(store, "d");
  assert.equal(planStale(d, now), true);
  assert.equal(planStale({ ...d, at: new Date(now - STALE_MS + 60_000).toISOString() }, now), false);
  const resumed = applyEdit(d, { op: "resume" }).plan;
  assert.equal(resumed.state, "active");
  assert.equal(applyEdit(d, { op: "close" }).plan.state, "archived");
  assert.equal(planLine({ getKv: () => applyEdit(d, { op: "close" }).plan }, "d"), null);
});

test("a run that ends leaves no sub-step doing; the plan's age is not touched", () => {
  const store = memStore();
  const plan = buildPlan(TASKS, "active");
  plan.tasks[0].subs[0].status = "doing";
  plan.at = "2026-12-01T00:00:00.000Z";
  store.setKv("chatplan:c", plan);
  const stop = watchPlans(store);
  store.bus.emit("chats", { type: "run", chatId: "c", status: "running" });
  assert.equal(getPlan(store, "c").tasks[0].subs[0].status, "doing");
  store.bus.emit("chats", { type: "run", chatId: "c", status: "done" });
  assert.equal(getPlan(store, "c").tasks[0].subs[0].status, "paused");
  assert.equal(getPlan(store, "c").at, "2026-12-01T00:00:00.000Z");
  assert.match(planLine(store, "c"), /\[=\]/);
  assert.equal(pauseDoing(store, "c"), null, "nothing doing, nothing written");
  stop();
});

test("pause and resume reach the running agent; approve and reject only a draft", async () => {
  const store = memStore({ c: { mode: "plan" } });
  const sent = [];
  const routes = {};
  const api = { get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h) };
  const modes = [];
  chatPlanRoutes(api, { store, send: async (chatId, text, intent) => sent.push([chatId, text, intent || null]), setMode: (id, mode) => modes.push([id, mode]) });
  const ctx = (body = {}) => ({ req: { param: () => "c", json: async () => body }, json: (v, status = 200) => ({ v, status }) });
  store.setKv("chatplan:c", buildPlan(TASKS, "active"));
  assert.equal((await routes["POST /api/chats/:id/plan/approve"](ctx())).status, 409);
  const paused = await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "pause" }));
  assert.equal(paused.v.plan.state, "paused");
  assert.equal(sent.at(-1)[2], "steer");
  assert.match(planLine(store, "c"), /مکث/);
  await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "resume" }));
  assert.equal(getPlan(store, "c").state, "active");
  // «ادامه» on a plan the last run left unfinished wakes the chat on it; a finished one has nothing to resume.
  const before = sent.length;
  assert.equal((await routes["POST /api/chats/:id/plan/edit"](ctx({ op: "resume" }))).status, 200);
  assert.equal(sent.length, before + 1);
  assert.equal(applyEdit({ ...buildPlan([{ title: "x" }], "active"), tasks: [{ id: "t1", title: "x", status: "done", subs: [] }] }, { op: "resume" }).error, "the plan is finished");
  store.setKv("chatplan:c", buildPlan(TASKS, "draft"));
  const ok = await routes["POST /api/chats/:id/plan/approve"](ctx());
  assert.equal(ok.v.plan.state, "active");
  assert.deepEqual(modes, [["c", "agent"]]);
  store.setKv("chatplan:c", buildPlan(TASKS, "draft"));
  await routes["POST /api/chats/:id/plan/reject"](ctx());
  assert.equal(getPlan(store, "c"), null);
});

test("update carries the agent's note, a linked sub-chat and the revision it read", async () => {
  const store = memStore();
  const tool = chatPlanTool({ store, chatId: "c" });
  assert.match((await call(tool, { action: "update", updates: [{ id: "s1", status: "doing" }] })).text, /no plan/);
  await call(tool, { action: "set", tasks: TASKS });
  const sub = getPlan(store, "c").tasks[0].subs[1].id;
  await call(tool, { action: "update", updates: [{ id: sub, status: "blocked", note: "منتظر DNS", chat_id: "child-1" }] });
  let item = getPlan(store, "c").tasks[0].subs[1];
  assert.deepEqual([item.status, item.agentNote, item.chats], ["blocked", "منتظر DNS", ["child-1"]]);
  assert.match(planLine(store, "c"), /\[!\] .* — منتظر DNS/);
  await call(tool, { action: "update", updates: [{ id: sub, note: "", chat_id: "child-1" }] });
  item = getPlan(store, "c").tasks[0].subs[1];
  assert.equal(item.agentNote, undefined, "an empty note clears it");
  assert.deepEqual(item.chats, ["child-1"], "a sub-chat is linked once");
  assert.equal((await call(tool, { action: "update", updates: [{ id: sub }] })).error, true, "an update says something");
  assert.equal((await call(tool, { action: "update", updates: [{ id: "nope", note: "x" }] })).error, true);
  store.setKv("chatplan:c", { ...getPlan(store, "c"), rev: 3 });
  await call(tool, { action: "update", seen_rev: 9 });
  assert.equal(getPlan(store, "c").seenRev, 3, "never past the plan's own revision");
});

test("Claude's markdown plan becomes a draft tracker", () => {
  const md = "# پلن\n\n## پایه\n- ریپو\n- مدل داده\n## موتور\n1. مسیریابی\n2. **سلامت**\n";
  assert.deepEqual(tasksFromMarkdown(md), [{ title: "پایه", subtasks: ["ریپو", "مدل داده"] }, { title: "موتور", subtasks: ["مسیریابی", "سلامت"] }]);
  assert.deepEqual(tasksFromMarkdown("۱. فایل را بساز\n۲. تست بزن\n   - واحد"), [{ title: "فایل را بساز", subtasks: [] }, { title: "تست بزن", subtasks: ["واحد"] }]);
  assert.deepEqual(tasksFromMarkdown("just prose"), []);
  const store = memStore();
  assert.equal(draftFromMarkdown(store, "c", md).state, "draft");
  assert.equal(getPlan(store, "c").tasks.length, 2);
  store.setKv("chatplan:c", { ...getPlan(store, "c"), state: "active" });
  assert.equal(draftFromMarkdown(store, "c", "## other\n- x"), null, "a running plan is not replaced");
});

test("edits: a hand-written plan is active at once; ids stay unique; the last task gone is no plan", () => {
  let { plan } = applyEdit(null, { op: "add-task", title: "من" });
  assert.equal(plan.state, "active");
  plan = applyEdit(plan, { op: "add-sub", taskId: plan.tasks[0].id, title: "x" }).plan;
  plan = applyEdit(plan, { op: "add-sub", taskId: plan.tasks[0].id, title: "y" }).plan;
  const ids = plan.tasks[0].subs.map((s) => s.id);
  plan = applyEdit(plan, { op: "remove-sub", id: ids[0] }).plan;
  plan = applyEdit(plan, { op: "add-sub", taskId: plan.tasks[0].id, title: "z" }).plan;
  assert.equal(new Set(plan.tasks[0].subs.map((s) => s.id)).size, 2);
  assert.ok(!plan.tasks[0].subs.some((s) => s.id === ids[0]));
  assert.equal(planDone(plan), false);
  for (const s of plan.tasks[0].subs) plan = applyEdit(plan, { op: "set", id: s.id, status: "done" }).plan;
  assert.equal(planDone(plan), true);
  assert.equal(applyEdit(plan, { op: "set", id: "s99", status: "done" }).error, "no subtask s99");
  assert.equal(applyEdit(plan, { op: "set", id: plan.tasks[0].subs[0].id, status: "bogus" }).error?.startsWith("status"), true);
  assert.equal(applyEdit(plan, { op: "remove-task", id: plan.tasks[0].id }).plan, null);
  assert.ok(applyEdit(null, { op: "set", id: "s1", status: "done" }).error);
});

test("changes and terminal stay in the chat's folder", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chat-changes-")));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "work");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  git("commit", "-qam", "committed change");
  fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
  const changes = await chatChanges(dir);
  assert.equal(changes.branch, "work");
  assert.deepEqual(changes.files.map((f) => [f.path, f.status, f.add]), [["a.txt", "modified", 1], ["new.txt", "new", 0]]);
  assert.match((await chatFileDiff(dir, "a.txt")).diff, /\+two/);
  assert.match((await chatFileDiff(dir, "new.txt")).diff, /\+new/);
  assert.equal(await chatFileDiff(dir, "../etc/passwd"), null);
  assert.equal(await chatChanges(os.tmpdir()), null);
  assert.equal((await chatTerminalRun(dir, { command: "pwd" })).stdout.trim(), dir);
  assert.equal((await chatTerminalRun(dir, { command: "pwd", cwd: "/etc" })).stdout.trim(), dir, "a cwd outside the folder is ignored");
  process.env.GRIFFIN_TEST_SECRET = "x";
  assert.equal((await chatTerminalRun(dir, { command: "echo ${GRIFFIN_TEST_SECRET:-none}" })).stdout.trim(), "none");
  delete process.env.GRIFFIN_TEST_SECRET;
  fs.rmSync(dir, { recursive: true, force: true });
});
