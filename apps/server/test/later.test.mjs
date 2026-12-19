import test from "node:test";
import assert from "node:assert/strict";
import { isReminder, laterTool, parseIn, reminderMessage } from "../src/later.mjs";

test("later writes a timed reminder into the same chat; it comes back framed as the agent's own", async () => {
  assert.equal(parseIn("2h"), 7_200_000);
  assert.ok(Number.isNaN(parseIn("soon")));
  const notes = [];
  const store = { listNotes: () => notes, createNote: (n) => { const row = { id: "n1", chat_id: n.chatId, status: "open", text: n.text, options: JSON.stringify(n.options), run_at: n.runAt, created_at: "t" }; notes.push(row); return row; } };
  const tool = laterTool({ store, chatId: "c1", now: () => Date.parse("2026-10-21T10:00:00Z") });
  const out = JSON.parse((await tool.execute({ in: "90m", text: "به آقای حسینی نتیجهٔ بکاپ را بگو" })).content[0].text);
  assert.equal(out.runAt, "2026-10-21T11:30:00.000Z");
  assert.match(reminderMessage(notes[0]), /حرف Owner نیست[\s\S]*آقای حسینی/);
  assert.equal(reminderMessage({ options: null, text: "x" }), null);
  assert.equal(isReminder(notes[0]), true, "the web keeps it in its chat, out of the sidebar and the inbox");
  assert.equal(isReminder({ options: "{}" }), false);
  assert.equal(isReminder({ options: "not json" }), false);
  assert.equal((await tool.execute({ in: "40d", text: "x" })).isError, true);
});

test("a chat with a reminder still to run carries its time for the sidebar's clock", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { openStore } = await import("../src/db.mjs");
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-later-")), "db.sqlite"));
  const chat = store.createChat({ title: "یادآور" });
  assert.equal(store.nextNoteAt(chat.id), null);
  store.createNote({ text: "بی‌زمان", chatId: chat.id });
  assert.equal(store.nextNoteAt(chat.id), null, "an untimed note is no reminder");
  store.createNote({ text: "دیرتر", chatId: chat.id, runAt: "2026-10-25T10:00:00.000Z", options: { reminder: true } });
  const first = store.createNote({ text: "زودتر", chatId: chat.id, runAt: "2026-10-24T10:00:00.000Z" });
  assert.equal(store.nextNoteAt(chat.id), "2026-10-24T10:00:00.000Z");
  store.claimNote(first.id);
  assert.equal(store.nextNoteAt(chat.id), "2026-10-25T10:00:00.000Z", "one that ran is gone from the clock");
});

// An in-memory store shaped like db.mjs's: notes of several chats, some the person's own.
function fakeStore(rows) {
  const table = rows.map((row) => ({ ...row }));
  const visible = (row) => row.status !== "deleted" && row.status !== "done";
  return {
    table,
    createNote: (n) => { const row = { id: `n${table.length + 1}`, chat_id: n.chatId, user_id: n.userId || null, status: "open", text: n.text, options: n.options ? JSON.stringify(n.options) : null, run_at: n.runAt || null, created_at: "t" }; table.push(row); return { ...row }; },
    getNote: (id) => { const row = table.find((r) => r.id === id && visible(r)); return row ? { ...row } : null; },
    deleteNote: (id) => { const row = table.find((r) => r.id === id && r.status !== "deleted"); if (!row) return false; row.status = "deleted"; return true; },
    listNotes: () => table.filter(visible).map((row) => ({ ...row })),
    listChatNotes: (chatId) => table.filter((row) => visible(row) && row.chat_id === chatId).map((row) => ({ ...row })),
  };
}

test("later list shows only this chat's own pending reminders, earliest first", async () => {
  const store = fakeStore([
    { id: "late", chat_id: "c1", status: "open", text: "فردا", run_at: "2026-12-10T08:00:00.000Z", options: JSON.stringify({ reminder: true, setAt: "2026-12-05T08:00:00.000Z" }) },
    { id: "soon", chat_id: "c1", status: "open", text: "امشب", run_at: "2026-12-05T18:30:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "failed", chat_id: "c1", status: "failed", text: "خطا خورد", run_at: "2026-12-04T09:00:00.000Z", options: JSON.stringify({ reminder: true }), error: "engine down" },
    { id: "other", chat_id: "c2", status: "open", text: "چت دیگر", run_at: "2026-12-05T12:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "mine", chat_id: "c1", status: "open", text: "یادداشت خودم", run_at: "2026-12-05T13:00:00.000Z", options: "{}" },
    { id: "ran", chat_id: "c1", status: "started", text: "در حال اجرا", run_at: "2026-12-05T07:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "gone", chat_id: "c1", status: "deleted", text: "لغو شده", run_at: "2026-12-05T07:30:00.000Z", options: JSON.stringify({ reminder: true }) },
  ]);
  const tool = laterTool({ store, chatId: "c1", now: () => Date.parse("2026-12-05T10:00:00Z") });
  const out = JSON.parse((await tool.execute({ action: "list" })).content[0].text);
  assert.equal(out.ok, true);
  assert.deepEqual(out.reminders.map((r) => r.id), ["failed", "soon", "late"], "failed and open, earliest first; no other chat, no own note, no started or deleted one");
  assert.equal(out.count, 3);
  assert.equal(out.reminders[1].text, "امشب");
  assert.equal(out.reminders[1].runAt, "2026-12-05T18:30:00.000Z");
  assert.equal(out.reminders[0].error, "engine down");
  assert.equal(out.reminders[2].setAt, "2026-12-05T08:00:00.000Z");
  const empty = JSON.parse((await laterTool({ store, chatId: "c-none" }).execute({ action: "list" })).content[0].text);
  assert.deepEqual(empty, { ok: true, count: 0, reminders: [] });
});

test("later cancel removes one of this chat's reminders; other chats' and the person's own notes stay", async () => {
  const store = fakeStore([
    { id: "soon", chat_id: "c1", status: "open", text: "امشب", run_at: "2026-12-05T18:30:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "failed", chat_id: "c1", status: "failed", text: "خطا خورد", run_at: "2026-12-04T09:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "other", chat_id: "c2", status: "open", text: "چت دیگر", run_at: "2026-12-05T12:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "mine", chat_id: "c1", status: "open", text: "یادداشت خودم", run_at: "2026-12-05T13:00:00.000Z", options: "{}" },
    { id: "ran", chat_id: "c1", status: "started", text: "در حال اجرا", run_at: "2026-12-05T07:00:00.000Z", options: JSON.stringify({ reminder: true }) },
  ]);
  const tool = laterTool({ store, chatId: "c1", now: () => Date.parse("2026-12-05T10:00:00Z") });

  const out = JSON.parse((await tool.execute({ action: "cancel", id: "soon" })).content[0].text);
  assert.deepEqual(out, { ok: true, id: "soon", cancelled: true, runAt: "2026-12-05T18:30:00.000Z" });
  assert.equal(store.getNote("soon"), null, "it is deleted, and the sidebar clock follows (nextNoteAt reads status open only)");
  assert.equal((await tool.execute({ action: "cancel", id: "failed" })).isError, undefined, "a failed reminder can be cancelled too");

  for (const id of ["nope", "other", "mine", "soon"]) {
    const res = await tool.execute({ action: "cancel", id });
    assert.equal(res.isError, true, `${id} must be refused`);
    assert.match(res.content[0].text, /no such reminder in this chat/);
  }
  const running = await tool.execute({ action: "cancel", id: "ran" });
  assert.equal(running.isError, true, "a reminder running right now is not cancelled from under the run");
  assert.match(running.content[0].text, /running right now/);
  const bare = await tool.execute({ action: "cancel" });
  assert.equal(bare.isError, true);
  assert.match(bare.content[0].text, /give the reminder id/);
  assert.equal(store.getNote("other")?.status, "open", "another chat's reminder is untouched");
  assert.equal(store.getNote("mine")?.status, "open", "the person's own note is untouched");
  assert.equal(store.getNote("ran")?.status, "started");
  assert.deepEqual(store.table.map((r) => r.id).sort(), ["failed", "mine", "other", "ran", "soon"], "nothing is removed from the table; a cancel is the soft delete");
});

test("later without action still sets a reminder, and the cap counts this chat's open reminders", async () => {
  const store = fakeStore([
    { id: "other", chat_id: "c2", status: "open", text: "چت دیگر", run_at: "2026-12-05T12:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "mine", chat_id: "c1", status: "open", text: "یادداشت خودم", run_at: "2026-12-05T13:00:00.000Z", options: "{}" },
  ]);
  const tool = laterTool({ store, chatId: "c1", now: () => Date.parse("2026-12-05T10:00:00Z") });
  const out = JSON.parse((await tool.execute({ in: "1h", text: "بکاپ را چک کن" })).content[0].text);
  assert.equal(out.ok, true);
  assert.equal(out.runAt, "2026-12-05T11:00:00.000Z");
  const explicit = JSON.parse((await tool.execute({ action: "set", at: "2026-12-05T11:30:00.000Z", text: "دوباره" })).content[0].text);
  assert.equal(explicit.ok, true);
  assert.equal(explicit.runAt, "2026-12-05T11:30:00.000Z");
  const list = JSON.parse((await tool.execute({ action: "list" })).content[0].text);
  assert.deepEqual(list.reminders.map((r) => r.text), ["بکاپ را چک کن", "دوباره"], "the person's own note and the other chat's reminder are not listed");
  assert.equal((await tool.execute({ text: "بدون زمان" })).isError, true, "set without in/at is still refused");
  assert.equal((await tool.execute({ action: "bogus" })).isError, true);
});

test("the cap counts only this chat's open reminders, not failed ones or another chat's", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, chat_id: "c1", status: "open", text: `یادآور ${i}`, run_at: `2026-12-06T0${i % 10}:00:00.000Z`, options: JSON.stringify({ reminder: true }) }));
  rows.push(
    { id: "f", chat_id: "c1", status: "failed", text: "خطا", run_at: "2026-12-04T09:00:00.000Z", options: JSON.stringify({ reminder: true }) },
    { id: "o", chat_id: "c2", status: "open", text: "چت دیگر", run_at: "2026-12-05T12:00:00.000Z", options: JSON.stringify({ reminder: true }) },
  );
  const store = fakeStore(rows);
  const tool = laterTool({ store, chatId: "c1", now: () => Date.parse("2026-12-05T10:00:00Z") });
  const full = await tool.execute({ in: "1h", text: "بیست و یکم" });
  assert.equal(full.isError, true);
  assert.match(full.content[0].text, /this chat already has 20 pending reminders/);
  store.table.find((r) => r.id === "r5").status = "deleted";
  const again = JSON.parse((await tool.execute({ in: "1h", text: "بیست و یکم" })).content[0].text);
  assert.equal(again.ok, true, "after a cancel there is room again");
  assert.equal(store.table.length, 23, "the refused set wrote nothing");
});

test("a store without listChatNotes falls back to listNotes; a reminder with 500+ notes elsewhere is still found", async () => {
  const store = fakeStore([{ id: "soon", chat_id: "c1", status: "open", text: "امشب", run_at: "2026-12-05T18:30:00.000Z", options: JSON.stringify({ reminder: true }) }]);
  // The fake's listChatNotes is what db.mjs now has; drop it to imitate a store from before this change.
  const old = { ...store, listChatNotes: undefined };
  const out = JSON.parse((await laterTool({ store: old, chatId: "c1" }).execute({ action: "list" })).content[0].text);
  assert.deepEqual(out.reminders.map((r) => r.id), ["soon"]);
});

test("against the real store: list reads a chat's reminders past listNotes' 500 cap and user_id filter", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { openStore } = await import("../src/db.mjs");
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-later-")), "db.sqlite"));
  const chat = store.createChat({ title: "یادآور" });
  const other = store.createChat({ title: "چت دیگر" });
  // The person's own notes crowd listNotes (the old path): 505 of them, with a user id listNotes(userId=null) never returns.
  const own = Array.from({ length: 505 }, (_, i) => store.createNote({ text: `یادداشت ${i}`, chatId: other.id, userId: 7 }));
  assert.equal(store.listNotes({ limit: 500 }).length, 0, "the old path sees none of the person's notes here, but it would miss ours among 500 others");
  store.createNote({ text: "امشب", chatId: chat.id, runAt: "2026-12-05T18:30:00.000Z", options: { reminder: true, setAt: "2026-12-05T08:00:00.000Z" } });
  store.createNote({ text: "فردا", chatId: chat.id, runAt: "2026-12-06T18:30:00.000Z", options: { reminder: true } });
  const late = store.createNote({ text: "پریروز", chatId: chat.id, runAt: "2026-12-03T18:30:00.000Z", options: { reminder: true } });
  store.claimNote(late.id);
  store.finishNote(late.id, { error: "engine down" });
  store.createNote({ text: "چت دیگر", chatId: other.id, runAt: "2026-12-05T12:00:00.000Z", options: { reminder: true } });
  const created = store.listChatNotes(chat.id).find((row) => row.status === "open" && row.text === "امشب");
  const tool = laterTool({ store, chatId: chat.id, now: () => Date.parse("2026-12-05T10:00:00Z") });
  const list = JSON.parse((await tool.execute({ action: "list" })).content[0].text);
  assert.deepEqual(list.reminders.map((r) => [r.text, r.status]), [["پریروز", "failed"], ["امشب", "open"], ["فردا", "open"]], "earliest first, the failed one keeps its old time");
  assert.equal(store.listChatNotes(chat.id).length, 3, "the person's 505 notes of another chat do not crowd it out");
  const cancel = JSON.parse((await tool.execute({ action: "cancel", id: created.id })).content[0].text);
  assert.equal(cancel.cancelled, true);
  assert.equal(store.getNote(created.id), null);
  assert.equal(store.nextNoteAt(chat.id), "2026-12-06T18:30:00.000Z", "the sidebar clock skips the cancelled one (it counts open reminders only, not the failed one)");
});

// 2026-12 audit (later.mjs:69): a member's chat set a reminder as an owner note (user_id NULL), so it
// was listed in the owner's notes and its failure reached him.
test("a member's chat keeps its reminder in that member's notes", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { openStore } = await import("../src/db.mjs");
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-later-")), "db.sqlite"));
  const member = store.createChat({ title: "عضو", userId: "u-sara" });
  const owner = store.createChat({ title: "مالک" });
  const at = () => Date.parse("2026-12-18T08:00:00Z");
  for (const chat of [member, owner]) await laterTool({ store, chatId: chat.id, now: at }).execute({ in: "1h", text: `یادآوری ${chat.title}` });
  assert.deepEqual(store.listNotes().map((n) => n.text), ["یادآوری مالک"]);
  assert.deepEqual(store.listNotes({ userId: "u-sara" }).map((n) => n.text).sort(), ["یادآوری عضو"]);
});
