import test from "node:test";
import assert from "node:assert/strict";
import { pollMs, runningFor, taskKind, visibleTasks } from "../src/tasks-peek.js";

test("background tasks: oldest first, a stopped one hidden at once", () => {
  const tasks = [{ id: "b", startedAt: 20 }, { id: "a", startedAt: 10 }, { id: "c", startedAt: 30 }, null];
  assert.deepEqual(visibleTasks(tasks, new Set(["c"])).map((t) => t.id), ["a", "b"]);
  assert.deepEqual(visibleTasks(undefined), []);
});

test("background tasks: how long each has run, what kind it is, how often to ask", () => {
  assert.equal(runningFor(0, 45_000), "۴۵ ثانیه");
  assert.equal(runningFor(0, 3 * 60_000 + 5_000), "۳ دقیقه");
  assert.equal(runningFor(0, 2 * 3_600_000), "۲ ساعت");
  assert.equal(taskKind("local_bash"), "ترمینال");
  assert.equal(taskKind("local_agent"), "ایجنت");
  assert.equal(taskKind(null), "کار");
  assert.ok(pollMs(1) < pollMs(0));
});

test("ended tasks with an output stay ten minutes, labelled by how they ended", async () => {
  const { endedLabel, recentEnded } = await import("../src/tasks-peek.js");
  const now = 1_000_000_000;
  const ended = [{ id: "a", endedAt: now - 60_000 }, { id: "b", endedAt: now - 11 * 60_000 }, { endedAt: now }];
  assert.deepEqual(recentEnded(ended, now).map((t) => t.id), ["a"]);
  assert.deepEqual(recentEnded(undefined, now), []);
  assert.equal(endedLabel("failed"), "شکست خورد");
  assert.equal(endedLabel(undefined), "تمام شد");
});

test("a task with no description is named by its kind, never by the bare id; sub-agents running now are picked out", async () => {
  const { taskTitle, runningChildren } = await import("../src/tasks-peek.js");
  assert.equal(taskTitle({ id: "bed7m8cnd", type: "monitor_mcp" }), "پایش · bed7m8cnd");
  assert.equal(taskTitle({ id: "x", description: "  sleep 5 " }), "sleep 5");
  assert.equal(taskKind("local_workflow"), "گردش‌کار");
  assert.deepEqual(runningChildren([{ id: "a", runStatus: "running" }, { id: "b", runStatus: "idle" }, null]).map((c) => c.id), ["a"]);
  assert.deepEqual(runningChildren(undefined), []);
});

test("sub-agents that just ended stay listed (done) for a while; each says its role and model", async () => {
  const { childEndedLabel, childModel, childRole, recentChildren, roleLabel } = await import("../src/tasks-peek.js");
  const now = Date.parse("2026-12-18T10:00:00Z");
  const children = [
    { id: "a", runStatus: "finished", updatedAt: "2026-12-18T09:58:00Z", title: "⚙ scan: لاگ" },
    { id: "b", runStatus: "running", updatedAt: "2026-12-18T09:59:00Z", title: "← گریفین: x" },
    { id: "c", runStatus: "error", updatedAt: "2026-12-18T09:00:00Z", title: "مشورت با sonnet: y" },
    { id: "d", runStatus: null, updatedAt: "2026-12-18T09:59:00Z" },
  ];
  assert.deepEqual(recentChildren(children, now).map((c) => c.id), ["a"], "running, long-ended and never-run children are not 'just ended'");
  assert.equal(childRole(children[0]), "worker");
  assert.equal(childRole({ title: "✎ w1: edit" }), "writer");
  assert.equal(childRole(children[2]), "consult");
  assert.equal(childRole(children[1]), "agent");
  assert.equal(childRole({ role: "worker", title: "x" }), "worker");
  assert.equal(roleLabel("worker"), "کارگر");
  assert.equal(childModel({ model: "claude-2:haiku" }), "haiku · claude-2");
  assert.equal(childModel({ model: "auto", provider: "openai-codex" }), "openai-codex");
  assert.equal(childModel({}), "");
  assert.equal(childEndedLabel("error"), "شکست خورد");
  assert.equal(childEndedLabel("finished"), "تمام شد");
});

test("TasksPeek lists finished sub-agents with their chat, and WorkFloat shows the sub-agent count beside a plan", async () => {
  const fs = await import("node:fs");
  const peek = fs.readFileSync(new URL("../src/components/TasksPeek.jsx", import.meta.url), "utf8");
  assert.match(peek, /recentChildren\(children, now\)/);
  assert.match(peek, /agentsDone\.map\(\(child\) =>[\s\S]*?navigate\(child\.id\)/);
  const float = fs.readFileSync(new URL("../src/components/WorkFloat.jsx", import.meta.url), "utf8");
  assert.match(float, /export function WorkFloat\(\{[^}]*agents/);
  assert.match(float, /export function WorkPill\(\{[^}]*agents/);
  const app = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /workAgents = showSubagents && \(showPlan \|\| showTodos\)/);
  assert.match(app, /<WorkPill pill=\{workPill\} short=\{workShort\} agents=\{workAgents\} \/>/);
});

test("Tool cards: delegate is «سپردن به ایجنت», Claude's Agent opens a subchat card, run_workers has its own card", async () => {
  const fs = await import("node:fs");
  const tool = fs.readFileSync(new URL("../src/components/Tool.jsx", import.meta.url), "utf8");
  assert.match(tool, /\n  delegate: \{[^\n]*label: t\("سپردن به ایجنت"\)/);
  assert.doesNotMatch(tool, /ترد تازه/);
  assert.match(tool, /props\.toolName === "Agent"[^\n]*<TaskCard/);
  assert.match(tool, /props\.toolName === "run_workers"\) return <WorkersCard/);
  assert.match(tool, /function WorkersCard[\s\S]*?navigate\(s\.subtask\)/);
  assert.match(tool, /steps\.length \? taskFinalText\(steps\) : agentText\(result\)/);
});
