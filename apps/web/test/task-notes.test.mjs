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

test("other one-line notes in a row fold into one; a single one, a card and a task group stay as they are", async () => {
  const { foldNotes } = await import("../src/task-notes.js");
  const messages = [
    note("p1", "chat d59: worktree /workspace/repos/_wt/chat-d59 was missing - re-added on its branch chat/d59"),
    note("p2", "بعد از ۳ روز بی‌کاری بایگانی شد."),
    { id: "w1", role: "note", kind: "watch", text: "needs you", at: "2026-12-27T11:00:00Z" },
    note("p3", "حساب عوض شد"),
    { id: "a1", role: "assistant", parts: [] },
    note("t1", "کار پس‌زمینه تمام شد (build)"),
    note("p4", "یک"),
    note("p5", "دو"),
    note("p6", "سه"),
  ];
  const out = foldNotes(messages);
  assert.deepEqual(out.map((m) => [m.id, m.kind || m.role]), [["p1", "notes"], ["w1", "watch"], ["p3", "note"], ["a1", "assistant"], ["t1", "tasks"], ["p4", "notes"]]);
  assert.deepEqual(out[0].notes.map((n) => n.id), ["p1", "p2"]);
  assert.equal(out[5].notes.length, 3);
  assert.equal(foldNotes(messages)[0], out[0], "the same group while its notes are the same");
  const plain = [note("x1", "تنها"), { id: "u1", role: "user", text: "hi" }];
  assert.equal(foldNotes(plain), plain, "nothing to fold keeps the array");
});

test("a compaction note is read as one line with its summary, and never folds with other notes", async () => {
  const { compactOf, foldNotes } = await import("../src/task-notes.js");
  const text = "**گفتگو خودکار فشرده شد: نوبت قبل حدود ۵۸۳ هزار توکن کانتکست فرستاده بود. نوبت بعد از این خلاصه و چند پیام آخر شروع می‌شود؛ متن کامل گفتگو سر جایش است.**\n\n## Primary request and intent\nمالک کار را پیش می‌برد.";
  const c = compactOf(note("c1", text));
  assert.equal(c.auto, true);
  assert.equal(c.k, 583);
  assert.match(c.summary, /^## Primary request/);
  assert.equal(compactOf(note("c2", "**The conversation was compacted. The next turn starts from this summary.**\n\nSummary")).auto, false);
  assert.equal(compactOf(note("c3", "بعد از ۳ روز بی‌کاری بایگانی شد.")), null);
  const out = foldNotes([note("p1", "یک"), note("c1", text), note("p2", "دو")]);
  assert.deepEqual(out.map((m) => m.kind), ["note", "note", "note"]);
});
