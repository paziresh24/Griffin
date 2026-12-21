// The sidebar search finds words inside a chat's messages, not only its title,
// behind CHAT_SEARCH_MESSAGES (off by default, so other installs search titles as before and their
// database gets no index at all).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { createApp } from "../src/app.mjs";
import { openStore, searchMatch, searchUnits } from "../src/db.mjs";

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-search-")), "db.sqlite");
const searchable = (file = tempFile()) => {
  const store = openStore(file);
  assert.equal(store.enableSearch(), true);
  return store;
};
const objects = (file) => {
  const db = new DatabaseSync(file);
  const names = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'events_fts%' OR name = 'events_run_text'").all().map((r) => r.name);
  db.close();
  return names;
};

// An answer as Griffin stores it: streamed pieces under one run, then run.finished.
function answer(store, chatId, runId, pieces) {
  for (const text of pieces) store.appendEvent(chatId, runId, "text", { text });
  store.appendEvent(chatId, runId, "run.finished", { status: "finished" });
}

// As a database looks before the index existed (or after it was dropped): events, no index, no cursor.
function oldDb(file, fill) {
  const store = openStore(file);
  const chat = store.createChat({ title: "قدیمی", model: "m", mode: "agent" });
  store.close();
  const db = new DatabaseSync(file);
  const insert = db.prepare("INSERT INTO events (chat_id, run_id, type, data, at) VALUES (?, ?, ?, ?, 'x')");
  fill((runId, type, data) => insert.run(chat.id, runId, type, JSON.stringify(data)));
  db.close();
  return chat;
}

test("off (the default) makes nothing: no index, no triggers, no cursor — opening and writing cost what they did", () => {
  const file = tempFile();
  const store = openStore(file);
  try {
    const chat = store.createChat({ title: "x", model: "m", mode: "agent" });
    answer(store, chat.id, "r", ["سلام"]);
    assert.deepEqual(objects(file), []);
    assert.equal(store.getKv("search:ceiling"), null);
    assert.deepEqual(store.searchChatIds("سلام"), [], "nothing to search");
    assert.equal(store.indexSearchBatch(), false);
  } finally {
    store.close();
  }
});

test("new messages are searchable at once; quotes and FTS syntax are taken literally; delete forgets", () => {
  const store = searchable();
  try {
    const a = store.createChat({ title: "گفتگو", model: "m", mode: "agent" });
    const b = store.createChat({ title: "دیگری", model: "m", mode: "agent" });
    const c = store.createChat({ title: "سوم", model: "m", mode: "agent" });
    store.appendEvent(a.id, null, "user", { text: "کلاستر نمونه کند شده" });
    answer(store, b.id, "r1", ["پرداخت ویزیت آنلاین"]);
    store.appendEvent(b.id, null, "tool.done", { text: "نمونه", name: "x" });
    store.appendEvent(c.id, null, "user", { text: 'گفت "نمونه OR کلاستر" را بنویس' });
    assert.deepEqual(store.searchChatIds("نمونه").sort(), [a.id, c.id].sort(), "user messages match; a tool result does not");
    assert.deepEqual(store.searchChatIds("ویزیت آنلاین"), [b.id], "an answer's text matches as a phrase");
    assert.deepEqual(store.searchChatHits("آنلاین ویزیت").map((h) => [h.id, h.loose]), [[b.id, true]], "every word in one message, marked loose");
    assert.match(store.searchChatHits("ویزیت آنلاین")[0].snippet, /\u0002ویزیت آنلاین\u0003/, "the snippet marks the match");
    // Read as FTS syntax, «نمونه OR کلاستر» would match chat a too; taken literally it is c's phrase only.
    assert.deepEqual(store.searchChatIds('"نمونه OR کلاستر"'), [c.id], "quotes and OR are text, not a query");
    assert.deepEqual(store.searchChatIds("..."), [], "punctuation alone finds nothing and does not throw");
    store.deleteChat(a.id);
    assert.deepEqual(store.searchChatIds("کند شده"), [], "a deleted chat's words leave the index");
  } finally {
    store.close();
  }
});

test("an answer is one row: pieces streamed back to back join as they are, pieces around a tool call stay apart", () => {
  const file = tempFile();
  const store = searchable(file);
  try {
    const chat = store.createChat({ title: "بی‌عنوان", model: "m", mode: "agent" });
    store.appendEvent(chat.id, "r1", "text", { text: "مشکل پرد" });
    store.appendEvent(chat.id, "r1", "text", { text: "اخت را می‌خوانم" });
    store.appendEvent(chat.id, "r1", "tool.started", { name: "Bash" });
    store.appendEvent(chat.id, "r1", "tool.done", { name: "Bash" });
    store.appendEvent(chat.id, "r1", "text", { text: "مشکل در پورت است" });
    store.appendEvent(chat.id, "r1", "run.finished", { status: "finished" });
    assert.deepEqual(store.searchChatIds("پرداخت"), [chat.id], "a word split between two pieces");
    assert.deepEqual(store.searchChatIds("مشکل در پورت"), [chat.id], "the text after a tool call is its own words");
    // The owner types the next message while the answer streams; a side run writes too.
    const other = store.createChat({ title: "دیگر", model: "m", mode: "agent" });
    store.appendEvent(other.id, "r2", "text", { text: "ورود به سا" });
    store.appendEvent(other.id, null, "user", { text: "یک پیام وسط" });
    store.appendEvent(other.id, "side", "text", { text: "متنِ دیگر" });
    store.appendEvent(other.id, "r2", "text", { text: "مانه شد" });
    store.appendEvent(other.id, "r2", "run.finished", { status: "finished" });
    assert.deepEqual(store.searchChatIds("سامانه"), [other.id], "events of others in between do not split the word");
    const check = new DatabaseSync(file);
    assert.equal(check.prepare("SELECT COUNT(*) AS n FROM events_fts WHERE chat_id = ?").get(chat.id).n, 2, "one row for the whole answer (and one for the tool call)");
    check.close();
  } finally {
    store.close();
  }
});

test("Arabic yeh and kaf match the Persian letters, both ways; the last word matches as a prefix", () => {
  const store = searchable();
  try {
    const a = store.createChat({ title: "x", model: "m", mode: "agent" });
    const b = store.createChat({ title: "y", model: "m", mode: "agent" });
    store.appendEvent(a.id, null, "user", { text: "پيام كوتاه" }); // ي and ك
    store.appendEvent(b.id, null, "user", { text: "نوبت‌دهی پزشک" });
    assert.deepEqual(store.searchChatIds("پیام کوتاه"), [a.id]);
    assert.deepEqual(store.searchChatIds("پزشك"), [b.id]);
    assert.deepEqual(store.searchChatIds("پیا"), [a.id], "a prefix of a word");
    assert.deepEqual(store.searchChatIds("پیام کوت"), [a.id], "a phrase whose last word is cut");
  } finally {
    store.close();
  }
});

test("one letter finds nothing; a one-letter last word is matched whole, not as a prefix; a common word reads at most `scan` rows", () => {
  const store = searchable();
  try {
    const ids = [];
    for (let i = 0; i < 10; i++) {
      const c = store.createChat({ title: `c${i}`, model: "m", mode: "agent" });
      store.appendEvent(c.id, null, "user", { text: "سلام نمونه" });
      ids.push(c.id);
    }
    const x = store.createChat({ title: "x", model: "m", mode: "agent" });
    store.appendEvent(x.id, null, "user", { text: "سرور م کار نمی‌کند" });
    assert.deepEqual(store.searchChatIds("س"), []);
    assert.deepEqual(store.searchChatIds("سرور م"), [x.id], "«م» as a whole word");
    assert.deepEqual(store.searchChatIds("سلام م"), [], "as a prefix «م» would match «نمونه» in all ten chats");
    assert.equal(store.searchChatIds("سلام").length, 10);
    assert.deepEqual(store.searchChatIds("سلام", { scan: 3 }), ids.slice(-3).reverse(), "the newest rows only");
  } finally {
    store.close();
  }
});

test("switched on over an old DB: indexed one short transaction per step, answers joined, new messages not doubled", () => {
  const file = tempFile();
  const chat = oldDb(file, (put) => {
    for (let i = 0; i < 25; i++) put(null, "user", { text: `پیام شماره${i}` });
    put("old", "text", { text: "کلاس" });
    put("old", "text", { text: "تر یزد" });
    put("old", "run.finished", { status: "finished" });
  });
  const store = searchable(file);
  try {
    assert.deepEqual(store.searchChatIds("شماره3"), [], "not indexed yet");
    store.appendEvent(chat.id, null, "user", { text: "پیام تازه" });
    let steps = 1;
    while (store.indexSearchBatch({ chunk: 10 })) steps += 1;
    assert.equal(steps, 3, "28 old events, 10 per step");
    assert.equal(store.indexSearchBatch(), false, "nothing left");
    assert.deepEqual(store.searchChatIds("شماره24"), [chat.id]);
    assert.deepEqual(store.searchChatIds("کلاستر"), [chat.id], "an old answer's pieces were joined");
    assert.deepEqual(store.searchChatIds("تازه"), [chat.id]);
    const check = new DatabaseSync(file);
    assert.equal(check.prepare("SELECT COUNT(*) AS n FROM events_fts").get().n, 27, "each message and the answer indexed once");
    check.close();
  } finally {
    store.close();
  }
});

// An earlier schema's shape: a row per streamed piece, a delete trigger blind to run.finished,
// no prefix index.
const EARLIER = `
  CREATE VIRTUAL TABLE events_fts USING fts5(chat_id UNINDEXED, body);
  CREATE TRIGGER events_fts_ai AFTER INSERT ON events WHEN NEW.type IN ('user', 'text') AND json_extract(NEW.data, '$.text') IS NOT NULL
  BEGIN INSERT INTO events_fts (rowid, chat_id, body) VALUES (NEW.id, NEW.chat_id, json_extract(NEW.data, '$.text')); END;
  CREATE TRIGGER events_fts_ad AFTER DELETE ON events WHEN OLD.type IN ('user', 'text')
  BEGIN DELETE FROM events_fts WHERE rowid = OLD.id; END;`;

test("a DB that ran the earlier shape loses it on open (search on or off), and is indexed anew when switched on", () => {
  const file = tempFile();
  const chat = oldDb(file, (put) => put(null, "user", { text: "پیام قدیمی" }));
  const db = new DatabaseSync(file);
  db.exec(EARLIER);
  db.prepare("INSERT INTO events_fts (rowid, chat_id, body) VALUES (999999, ?, 'تکه')").run(chat.id);
  db.close();
  let store = openStore(file);
  try {
    assert.deepEqual(objects(file), [], "off: the earlier index and both its triggers are gone");
    store.appendEvent(chat.id, null, "user", { text: "پس از باز شدن" });
    assert.deepEqual(objects(file), [], "and nothing writes an index while off");
  } finally {
    store.close();
  }
  store = searchable(file);
  try {
    while (store.indexSearchBatch()) {}
    assert.deepEqual(store.searchChatIds("تکه"), [], "the earlier rows are gone");
    assert.deepEqual(store.searchChatIds("قدیمی"), [chat.id]);
    answer(store, chat.id, "r", ["پاسخ تازه"]);
    store.deleteChat(chat.id);
    assert.deepEqual(store.searchChatIds("پاسخ"), [], "the new delete trigger takes an answer's row with its chat");
    assert.ok(!objects(file).includes("events_fts_ai"));
  } finally {
    store.close();
  }
});

test("GET /api/chats/search: off by default (titles only); CHAT_SEARCH_MESSAGES=on answers", async () => {
  const store = searchable();
  try {
    const chat = store.createChat({ title: "x", model: "m", mode: "agent" });
    store.appendEvent(chat.id, null, "user", { text: "کلاستر نمونه" });
    const off = createApp({ store, runner: {}, asks: {} });
    // Off, but an index is here: the sidebar is told so it can offer the switch (never switched on by itself).
    assert.deepEqual(await (await off.request("/api/chats/search?q=" + encodeURIComponent("نمونه"))).json(), { ids: [], hits: [], on: false, ready: true });
    const on = createApp({ store, runner: {}, asks: {}, searchMessages: () => true });
    const event = store.db.prepare("SELECT id FROM events WHERE chat_id = ? AND type = 'user'").get(chat.id).id;
    const updatedAt = store.db.prepare("SELECT updated_at FROM chats WHERE id = ?").get(chat.id).updated_at;
    assert.deepEqual(await (await on.request("/api/chats/search?q=" + encodeURIComponent("نمونه"))).json(), { ids: [chat.id], hits: [{ id: chat.id, event, title: "x", updatedAt, message: `u${event}`, snippet: "کلاستر \u0002نمونه\u0003" }], on: true });
  } finally {
    store.close();
  }
});

test("the half-space: «میشود» finds «می‌شود» and the other way round; «کتابها» finds «کتاب‌ها»", () => {
  const store = searchable();
  try {
    const a = store.createChat({ title: "a", model: "m", mode: "agent" });
    const b = store.createChat({ title: "b", model: "m", mode: "agent" });
    store.appendEvent(a.id, null, "user", { text: "این کار انجام می‌شود حتما" });
    store.appendEvent(b.id, null, "user", { text: "کتاب‌ها را بیاور" });
    assert.deepEqual(store.searchChatIds("میشود"), [a.id]);
    assert.deepEqual(store.searchChatIds("می‌شود"), [a.id]);
    assert.deepEqual(store.searchChatIds("انجام میشود"), [a.id], "the phrase, joined form");
    assert.deepEqual(store.searchChatIds("کتابها"), [b.id]);
    const c = store.createChat({ title: "c", model: "m", mode: "agent" });
    store.appendEvent(c.id, null, "user", { text: "نمیدانم چرا" }); // typed without the half-space
    assert.deepEqual(store.searchChatIds("نمی‌دانم"), [c.id]);
    assert.equal(searchMatch("م"), null);
    assert.deepEqual(searchUnits("میشود کار"), [["میشود", "می شود"], ["کار"]]);
  } finally {
    store.close();
  }
});

test("tool outputs and Telegram notes are searchable; a person's search sees only their chats", () => {
  const store = searchable();
  try {
    const mine = store.createChat({ title: "mine", model: "m", mode: "agent" });
    store.appendEvent(mine.id, "r1", "tool.done", { callId: "c", name: "kube_get", result: { content: [{ type: "text", text: "pod zeplin-7f9 CrashLoopBackOff" }] } });
    store.appendEvent(mine.id, null, "tg.note", { kind: "proposal", name: "آیدا", title: "کلاستر یزد", text: "" });
    assert.deepEqual(store.searchChatIds("CrashLoopBackOff"), [mine.id]);
    assert.deepEqual(store.searchChatHits("آیدا").map((h) => h.message), [store.searchChatHits("آیدا")[0].message]);
    assert.match(store.searchChatHits("آیدا")[0].message, /^n\d+$/);
    const theirs = store.createChat({ title: "theirs", model: "m", mode: "agent" });
    store.db.prepare("UPDATE chats SET user_id = 'u7' WHERE id = ?").run(theirs.id);
    store.appendEvent(theirs.id, null, "user", { text: "CrashLoopBackOff again" });
    assert.deepEqual(store.searchChatIds("CrashLoopBackOff"), [mine.id], "the owner's list: user_id NULL only");
    assert.deepEqual(store.searchChatIds("CrashLoopBackOff", { userId: "u7" }), [theirs.id]);
  } finally {
    store.close();
  }
});

test("GET /api/chats/:id/search: every matching message of one chat, newest first", async () => {
  const store = searchable();
  try {
    const chat = store.createChat({ title: "x", model: "m", mode: "agent" });
    const other = store.createChat({ title: "y", model: "m", mode: "agent" });
    store.appendEvent(chat.id, null, "user", { text: "اول یزد" });
    store.appendEvent(chat.id, null, "user", { text: "دوم یزد" });
    store.appendEvent(other.id, null, "user", { text: "یزد" });
    const app = createApp({ store, runner: {}, asks: {}, searchMessages: () => true });
    const out = await (await app.request(`/api/chats/${chat.id}/search?q=` + encodeURIComponent("یزد"))).json();
    assert.equal(out.hits.length, 2);
    assert.ok(out.hits[0].event > out.hits[1].event);
    assert.match(out.hits[0].snippet, /دوم/);
    const off = createApp({ store, runner: {}, asks: {} });
    assert.deepEqual(await (await off.request(`/api/chats/${chat.id}/search?q=x`)).json(), { hits: [], on: false });
  } finally {
    store.close();
  }
});

test("an index made before tool outputs were indexed (events_fts_ai2) keeps its rows and gets the old outputs on its own cursor", () => {
  const file = tempFile();
  const store0 = searchable(file);
  const chat = store0.createChat({ title: "x", model: "m", mode: "agent" });
  store0.appendEvent(chat.id, null, "user", { text: "پیام کهنه" });
  store0.appendEvent(chat.id, "r", "tool.done", { name: "ssh_exec", result: { content: [{ type: "text", text: "uptime خروجی‌قدیمی" }] } });
  store0.close();
  // Back to the earlier shape: its trigger name, no tool rows.
  const db = new DatabaseSync(file);
  db.exec(`DELETE FROM events_fts WHERE rowid IN (SELECT id FROM events WHERE type = 'tool.done');
    DROP TRIGGER events_fts_ai3; DROP TRIGGER events_fts_ad;
    CREATE TRIGGER events_fts_ai2 AFTER INSERT ON events WHEN NEW.type = 'user' BEGIN INSERT INTO events_fts (rowid, chat_id, body) VALUES (NEW.id, NEW.chat_id, json_extract(NEW.data, '$.text')); END;
    CREATE TRIGGER events_fts_ad AFTER DELETE ON events WHEN OLD.type = 'user' BEGIN DELETE FROM events_fts WHERE rowid = OLD.id; END;`);
  db.close();
  const store = openStore(file);
  try {
    assert.ok(objects(file).includes("events_fts_ai3"));
    assert.ok(!objects(file).includes("events_fts_ai2"));
    assert.deepEqual(store.searchChatIds("کهنه"), [chat.id], "old rows kept");
    assert.deepEqual(store.searchChatIds("uptime"), [], "old output not yet");
    assert.equal(store.searchBackfillDone(), false);
    while (store.indexSearchBatch()) {}
    assert.deepEqual(store.searchChatIds("uptime"), [chat.id]);
    assert.equal(store.searchBackfillDone(), true);
    store.appendEvent(chat.id, "r", "tool.done", { name: "kube_logs", result: "تازه‌ترین لاگ" });
    assert.deepEqual(store.searchChatIds("kube_logs"), [chat.id], "the new trigger indexes outputs");
  } finally {
    store.close();
  }
});

test("the server's backfill thread (search-worker.mjs) indexes an old DB step by step on its own connection", async () => {
  const file = tempFile();
  const chat = oldDb(file, (put) => {
    for (let i = 0; i < 250; i++) put(null, "user", { text: `پیام شماره${i}` });
  });
  const store = openStore(file); // search not made here: the worker makes it
  const worker = new Worker(new URL("../src/search-worker.mjs", import.meta.url), { workerData: { file } });
  try {
    let steps = 0;
    await new Promise((resolve, reject) => {
      worker.on("error", reject);
      worker.on("message", ({ more, error }) => {
        steps += 1;
        if (error) return reject(new Error(error));
        if (more) worker.postMessage("step");
        else resolve();
      });
      worker.postMessage("step");
    });
    assert.equal(steps, 3, "250 events, 100 per step");
    assert.equal(store.searchBackfillDone(), true, "nothing left: the server starts no worker");
    assert.deepEqual(store.searchChatIds("شماره249"), [chat.id]);
    assert.deepEqual(store.searchChatIds("شماره0"), [chat.id]);
  } finally {
    await worker.terminate();
    store.close();
  }
});

test("each hit says when its chat last moved and whether it is a job run or a sub chat", () => {
  const store = searchable();
  try {
    const own = store.createChat({ title: "own", model: "m", mode: "agent" });
    const run = store.createChat({ title: "run", model: "m", mode: "agent" });
    const sub = store.createChat({ title: "sub", model: "m", mode: "agent" });
    const side = store.createChat({ title: "side", model: "m", mode: "agent" });
    store.db.prepare("UPDATE chats SET job_id = 'j1' WHERE id = ?").run(run.id);
    store.db.prepare("UPDATE chats SET parent_chat_id = ? WHERE id = ?").run(own.id, sub.id);
    store.db.prepare("UPDATE chats SET side_of = ? WHERE id = ?").run(own.id, side.id);
    for (const c of [own, run, sub, side]) store.appendEvent(c.id, null, "user", { text: "گزارش سهمیه" });
    const hits = new Map(store.searchChatHits("سهمیه").map((h) => [h.id, h]));
    assert.equal(hits.get(own.id).kind, undefined);
    assert.deepEqual([hits.get(run.id).kind, hits.get(run.id).jobId], ["job", "j1"]);
    assert.equal(hits.get(sub.id).kind, "sub");
    assert.equal(hits.get(side.id).kind, "sub");
    assert.equal(hits.get(sub.id).jobId, undefined);
    assert.equal(hits.get(own.id).updatedAt, store.db.prepare("SELECT updated_at FROM chats WHERE id = ?").get(own.id).updated_at);
  } finally {
    store.close();
  }
});
