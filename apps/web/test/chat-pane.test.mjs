import test from "node:test";
import assert from "node:assert/strict";
import { cleanPane, diffRows, emptyPane, missingViews, paneReducer, planLive, planSummary, spanMinutes, taskState, PANE_VIEWS } from "../src/chat-pane.js";

const run = (state, ...actions) => actions.reduce(paneReducer, state);

test("the pinned view stays first, has no close, and the panel opens on it", () => {
  let s = run(emptyPane(), { type: "tab", id: "changes" }, { type: "tab", id: "terminal" });
  assert.deepEqual(s.tabs, ["plan", "changes", "terminal"]);
  assert.equal(run(s, { type: "closeTab", id: "plan" }).tabs.includes("plan"), true);
  s = run(s, { type: "pin", id: "changes" });
  assert.deepEqual([s.pinned, s.tabs[0]], ["changes", "changes"]);
  s = run(s, { type: "close" }, { type: "toggle" });
  assert.deepEqual([s.open, s.tab], [true, "changes"]);
  s = run(s, { type: "pin", id: "changes" });
  assert.equal(s.pinned, null);
});

test("closing the last view closes the panel; opening again brings a view", () => {
  let s = run({ open: true, tabs: ["terminal"], tab: "terminal", pinned: null }, { type: "closeTab", id: "terminal" });
  assert.deepEqual([s.open, s.tabs], [false, []]);
  s = run(s, { type: "toggle" });
  assert.deepEqual([s.open, s.tabs, s.tab], [true, ["plan"], "plan"]);
});

test("closing the view on screen falls to the pinned one", () => {
  const s = run({ open: true, tabs: ["plan", "changes", "side"], tab: "side", pinned: "plan" }, { type: "closeTab", id: "side" });
  assert.equal(s.tab, "plan");
});

test("plus offers only what is not open", () => {
  const s = { tabs: ["plan", "changes"] };
  assert.deepEqual(missingViews(s), ["terminal", "browser", "artifacts", "side"]);
  assert.deepEqual(missingViews(s, ["plan", "changes", "terminal"]), ["terminal"]);
  assert.deepEqual(missingViews({ tabs: [...PANE_VIEWS] }), []);
});

test("a stored state is cleaned", () => {
  assert.deepEqual(cleanPane(null), emptyPane());
  const s = cleanPane({ open: 1, tabs: ["side", "bad", "side"], tab: "gone", pinned: "plan" });
  assert.deepEqual(s, { open: true, tabs: ["plan", "side"], tab: "plan", pinned: "plan" });
  assert.equal(cleanPane({ tabs: ["plan"], pinned: null }).pinned, null);
});

test("plan summary: the current subtask is the marked one, else the next", () => {
  const sub = (id, status) => ({ id, title: id, status });
  const plan = (state, ...subs) => ({ state, tasks: [{ id: "t", title: "t", subs }] });
  assert.equal(planSummary(null).none, true);
  assert.equal(planSummary(plan("proposed", sub("a", "pending"))).current, null);
  assert.equal(planSummary(plan("active", sub("a", "done"), sub("b", "pending"))).current.id, "b");
  assert.equal(planSummary(plan("active", sub("a", "pending"), sub("b", "in_progress"))).current.id, "b");
  assert.equal(planSummary(plan("active", sub("a", "done"))).finished, true);
});

test("diff rows drop the file header", () => {
  const rows = diffRows("diff --git a b\nindex 1\n--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same\n");
  assert.deepEqual(rows.map((r) => r.kind), ["hunk", "del", "add", "same"]);
});

test("togglePanel opens only the requested panel when closed, stacks panels when open, and closes when empty", () => {
  let s = emptyPane();
  s = paneReducer(s, { type: "togglePanel", id: "changes" });
  assert.equal(s.open, true);
  assert.deepEqual(s.tabs, ["changes"]);
  assert.equal(s.tab, "changes");
  s = paneReducer(s, { type: "togglePanel", id: "browser" });
  assert.deepEqual(s.tabs, ["changes", "browser"]);
  s = paneReducer(s, { type: "togglePanel", id: "terminal" });
  assert.deepEqual(s.tabs, ["changes", "browser", "terminal"]);
  s = paneReducer(s, { type: "togglePanel", id: "browser" });
  assert.deepEqual(s.tabs, ["changes", "terminal"]);
  s = paneReducer(s, { type: "removeTab", id: "changes" });
  assert.deepEqual(s.tabs, ["terminal"]);
  assert.equal(s.open, true);
  s = paneReducer(s, { type: "removeTab", id: "terminal" });
  assert.deepEqual(s.tabs, []);
  assert.equal(s.open, false);
});

test("plan v2 summary: steps, the current one, its state, and when the plan is worth a line", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const sub = (id, status) => ({ id, title: id, status });
  const plan = (extra, ...tasks) => ({ v: 2, state: "active", at: "2026-12-22T11:59:00Z", tasks, ...extra });
  const task = (id, ...subs) => ({ id, title: id, subs });
  const running = plan({}, task("a", sub("a1", "done")), task("b", sub("b1", "done"), sub("b2", "doing")), task("c", sub("c1", "pending")));
  const s = planSummary(running, now);
  assert.deepEqual([s.steps, s.stepsDone, s.stepIndex, s.current.id, s.done, s.total], [3, 1, 1, "b2", 2, 4]);
  assert.equal(planLive(running, now), true);
  assert.equal(taskState(task("x", sub("x1", "skipped"))), "skipped");
  assert.equal(taskState(task("x", sub("x1", "done"), sub("x2", "blocked"))), "blocked");
  assert.equal(taskState({ id: "y", title: "y", status: "doing", subs: [] }), "doing", "a step with no sub-steps is its own unit");
  // A blocked or half-done (paused) sub-step is where the plan stands.
  assert.equal(planSummary(plan({}, task("a", sub("a1", "done"), sub("a2", "paused"), sub("a3", "pending"))), now).current.id, "a2");
  assert.equal(planSummary(plan({}, task("a", sub("a1", "blocked"))), now).blocked, true);
  // Untouched for over a week: stalled, no longer a line in the chat.
  const stale = plan({ at: "2026-12-10T00:00:00Z" }, task("a", sub("a1", "pending")));
  assert.equal(planSummary(stale, now).stale, true);
  assert.equal(planLive(stale, now), false);
  assert.equal(planLive(plan({}, task("a", sub("a1", "done"))), now), false, "finished");
  assert.equal(planLive({ ...running, state: "archived" }, now), false);
  assert.equal(planLive({ ...running, state: "draft" }, now), true);
  assert.equal(planSummary({ state: "proposed", tasks: running.tasks }).draft, true, "a v1 proposal reads as a draft");
  assert.equal(planSummary({ state: "active", tasks: [task("a", sub("a1", "in_progress"))] }).current.id, "a1", "v1 in_progress reads as doing");
  assert.equal(spanMinutes("2026-12-22T11:00:00Z", "2026-12-22T11:42:00Z"), 42);
  assert.equal(spanMinutes(null), null);
});

test("status phrases: only the short exact ones; a real instruction is never swallowed", async () => {
  const { statusPhrase } = await import("../src/chat-pane.js");
  for (const yes of ["کجاییم؟", "کجاییم", " كجاییم ? ", "چی شد؟", "چی شد", "به کجا رسید", "به کجا رسید؟!"]) assert.equal(statusPhrase(yes), true, yes);
  for (const no of ["کجاییم؟ لاگ‌ها رو هم بفرست", "چی شد که خطا داد؟ درستش کن", "به کجا رسید پرونده‌ی فلانی", "کجا", "شد", "", null, "کجاییم و چرا کنده"]) assert.equal(statusPhrase(no), false, String(no));
});

test("status card: current step and sub-step, progress, and the next step that will ask", async () => {
  const { planStatus } = await import("../src/plan-status.js");
  const now = Date.parse("2026-12-22T12:00:00Z");
  const plan = {
    v: 2, state: "active", at: "2026-12-22T11:59:00Z", startedAt: "2026-12-22T11:18:00Z",
    tasks: [
      { id: "t1", title: "پایه", subs: [{ id: "a", title: "a", status: "done" }] },
      { id: "t2", title: "موتور", subs: [{ id: "b", title: "راند رابین", status: "doing", startedAt: "2026-12-22T11:54:00Z" }, { id: "c", title: "c", status: "pending" }] },
      { id: "t3", title: "نصب", asks: true, subs: [{ id: "d", title: "d", status: "pending" }] },
    ],
  };
  const st = planStatus(plan, { now });
  assert.deepEqual([st.n, st.steps, st.title, st.sub, st.subMinutes, st.done, st.total, st.minutes], [2, 3, "موتور", "راند رابین", 6, 1, 4, 42]);
  assert.deepEqual(st.nextAsk, { n: 3, title: "نصب" });
  assert.equal(planStatus({ ...plan, state: "draft" }, { now }), null);
});

test("the current step is where work is under way; an outside wait is told apart; a pre-approved step is not «will ask»", async () => {
  const { planSummary } = await import("../src/chat-pane.js");
  const { planStatus } = await import("../src/plan-status.js");
  const plan = {
    v: 2, state: "active", at: new Date().toISOString(),
    tasks: [
      { id: "t1", title: "DNS", subs: [{ id: "a", title: "a", status: "blocked", recheckAt: "2026-12-22T20:00:00Z" }] },
      { id: "t2", title: "نصب", subs: [{ id: "b", title: "b", status: "doing" }] },
      { id: "t3", title: "پایلوت", asks: true, subs: [{ id: "c", title: "c", status: "pending" }] },
    ],
    grants: [{ stepId: "t3", kind: "pre" }],
  };
  const s = planSummary(plan);
  assert.equal(s.currentTask.id, "t2");
  assert.equal(s.waitingOutside, true);
  assert.equal(planStatus(plan).nextAsk, null);
  plan.tasks[0].subs[0].recheckAt = undefined;
  assert.equal(planSummary(plan).waitingOutside, false);
});
