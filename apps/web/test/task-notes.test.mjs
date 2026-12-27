import assert from "node:assert/strict";
import { test } from "node:test";
import { failedCount, foldTaskNotes, hasDetail, rowTitle, taskOf } from "../src/task-notes.js";

const note = (id, text, task) => ({ id, role: "note", kind: "note", text, at: "2026-12-27T11:00:00Z", ...(task ? { task } : {}) });

test("neighbouring task notes fold into one; any other message ends the group", () => {
  const messages = [
    note("n1", "کار پس‌زمینه شکست خورد (اجرای آزمون‌ها (دور دوم))"),
    note("n2", "x", { id: "b1", name: "build", status: "completed", command: "make", output: "ok" }),
    { id: "r1", role: "assistant", parts: [] },
    note("n3", "کار پس‌زمینه تمام شد (bjekkfhzr)"),
    note("n4", "بعد از ۳ روز بی‌کاری بایگانی شد."),
  ];
  const out = foldTaskNotes(messages);
  assert.deepEqual(out.map((m) => [m.id, m.kind || m.role]), [["n1", "tasks"], ["r1", "assistant"], ["n3", "tasks"], ["n4", "note"]]);
  assert.deepEqual(out[0].tasks.map((x) => [x.name, x.status]), [["اجرای آزمون‌ها (دور دوم)", "failed"], ["build", "completed"]]);
  assert.equal(failedCount(out[0].tasks), 1);
  assert.deepEqual(out[0].tasks.map(hasDetail), [false, true]);
  assert.equal(foldTaskNotes(messages)[0], out[0], "the same group while its notes are the same");
  assert.notEqual(foldTaskNotes([...messages.slice(0, 2), note("n9", "Background task finished (deploy)")])[0], out[0]);
});

test("a chat without task notes keeps its own array", () => {
  const messages = [note("n4", "گفتگو منتقل شد."), { id: "u1", role: "user", text: "کار پس‌زمینه تمام شد (x)" }];
  assert.equal(foldTaskNotes(messages), messages);
});

test("an old note keeps its summary, and a bare id never stands as a name", () => {
  assert.equal(taskOf(note("n1", "کار پس‌زمینه متوقف شد (sleep): stopped by owner")).summary, "stopped by owner");
  assert.match(rowTitle(taskOf(note("n1", "کار پس‌زمینه تمام شد (bjekkfhzr)"))), /ترمینال/);
  assert.equal(rowTitle({ id: "b1", name: "", command: "npm test\nexit" }), "npm test");
});
