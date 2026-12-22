// Cold chats' events in a second file (src/archive-db.mjs): moved, never lost or doubled, read back
// the same by every reader (timeline, search, usage, run events, the blob sweep), warm again on open.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore, findSweepCandidates } from "../src/db.mjs";
import { archivePathOf, attachArchive, moveBatch, moveStep, pendingMoves } from "../src/archive-db.mjs";

const DAY = 86_400_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
/** No activity on the chat for `days` (its last event, run and open that long ago). */
const idle = (store, chatId, days = 8) => store.db.prepare("UPDATE chats SET updated_at = ?, active_at = NULL WHERE id = ?").run(ago(days * DAY), chatId);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-archive-")), "griffin.sqlite");
const count = (store, schema, chatId) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${schema}.events WHERE chat_id = ?`).get(chatId).n;
const where = (store, chatId) => store.db.prepare("SELECT events_in FROM chats WHERE id = ?").get(chatId).events_in;
const drain = (db, options = {}) => {
  let steps = 0;
  while (moveStep(db, { toArchive: true, ...options }).more) steps += 1;
  return steps;
};
function chatWith(store, n = 30, title = "a") {
  const chat = store.createChat({ title });
  for (let i = 0; i < n; i += 1) {
    store.appendEvent(chat.id, "r1", i % 3 ? "text" : "user", { text: `${title} message ${i} پرداخت` });
  }
  return chat;
}

test("a chat idle for a week: its events move to the archive file and read back the same", () => {
  const file = tmp();
  const store = openStore(file);
  assert.ok(fs.existsSync(archivePathOf(file)), "griffin.archive.sqlite next to griffin.sqlite");
  const chat = chatWith(store, 25);
  const live = chatWith(store, 5, "live");
  const before = [...store.allEvents(chat.id)];
  assert.equal(drain(store.db), 0, "nothing idle, nothing moves");
  idle(store, chat.id);
  assert.deepEqual(pendingMoves(store.db), { back: 0, out: 1 });
  drain(store.db);
  assert.equal(count(store, "main", chat.id), 0);
  assert.equal(count(store, "archive", chat.id), 25);
  assert.equal(where(store, chat.id), "archive");
  assert.deepEqual([...store.allEvents(chat.id)], before, "the timeline is the same");
  assert.deepEqual(store.eventsAfter(chat.id, before[10].id, 5), before.slice(11, 16));
  assert.equal(store.countEventsAfter(chat.id, 0), 25);
  assert.equal(store.lastEventId(chat.id), before.at(-1).id);
  assert.ok(store.hasEvent(chat.id, before[3].id));
  assert.equal([...store.userEventsDesc(chat.id)][0].id, before.filter((e) => e.type === "user").at(-1).id);
  assert.equal(count(store, "main", live.id), 5, "a live chat stays");
  assert.match(store.chatDigests([chat.id]).get(chat.id).first, /message 0/);
});

test("cold is idle for the set days, whatever the chat: top-level, archived or not, a sub chat; an archived chat opened yesterday stays", () => {
  const store = openStore(tmp());
  const top = chatWith(store, 3, "top");
  const archived = chatWith(store, 3, "archived");
  store.updateChat(archived.id, { archived: true });
  const sub = store.createChat({ title: "sub", parentChatId: top.id });
  store.appendEvent(sub.id, "r1", "text", { text: "work" });
  const seen = chatWith(store, 3, "seen");
  store.updateChat(seen.id, { archived: true });
  for (const chat of [top, archived, sub, seen]) idle(store, chat.id, 6);
  store.db.prepare("UPDATE chats SET updated_at = ?, active_at = ? WHERE id = ?").run(ago(30 * DAY), ago(DAY), seen.id);
  assert.equal(drain(store.db), 0, "six days: all stay");
  assert.equal(drain(store.db, { coldDays: 5 }) > 0, true, "the days are a setting");
  for (const chat of [top, archived, sub]) assert.equal(where(store, chat.id), "archive", chat.title);
  assert.equal(where(store, seen.id), null, "opened a day ago: warm for six more days");
  assert.equal(drain(store.db, { now: Date.now() + 6.5 * DAY }) > 0, true);
  assert.equal(where(store, seen.id), "archive", "a week after it was opened");
  // A run going holds a chat in the main file, however old.
  const busy = chatWith(store, 2, "busy");
  store.startRun(busy.id);
  idle(store, busy.id);
  drain(store.db);
  assert.equal(where(store, busy.id), null);
});

test("a batch at a time: the mover yields after each one, and moves into the archive only when asked", () => {
  const store = openStore(tmp());
  const chat = chatWith(store, 10);
  idle(store, chat.id);
  assert.deepEqual(moveStep(store.db, { toArchive: false }), { more: false }, "not a quiet time: nothing goes out");
  const { ms, ...step } = moveStep(store.db, { batch: 4 });
  assert.deepEqual(step, { more: true, chat: chat.id, to: "archive", moved: 4 });
  assert.equal(typeof ms, "number", "how long the batch took, for the worker to size the next");
  assert.equal(count(store, "main", chat.id), 6);
  assert.equal([...store.allEvents(chat.id)].length, 10, "half moved reads whole");
  assert.equal(moveStep(store.db, { batch: 4 }).moved, 4);
  assert.equal(moveStep(store.db, { batch: 4 }).moved, 2);
  assert.equal(moveStep(store.db, { batch: 4 }).moved, 0, "then the chat is marked done");
  assert.equal(where(store, chat.id), "archive");
  assert.deepEqual(moveStep(store.db), { more: false });
});

test("opened: warm for another week at once (one write per 10 minutes), and its rows come back first, even when it is not a quiet time", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 12);
  const other = chatWith(store, 4, "other");
  const before = [...store.allEvents(chat.id)];
  idle(store, chat.id);
  drain(store.db);
  idle(store, other.id);
  store.db.close();
  store = openStore(file); // a later start: this process has not written the chat's activity yet
  const warm = [];
  store.bus.on("archive:warm", (id) => warm.push(id));
  assert.deepEqual([...store.allEvents(chat.id)], before, "read from the archive before anything moves");
  assert.equal(store.chatOpened(chat.id), true);
  const at = store.db.prepare("SELECT active_at FROM chats WHERE id = ?").get(chat.id).active_at;
  assert.ok(Date.now() - Date.parse(at) < 5_000);
  assert.deepEqual(warm, [chat.id], "the mover is asked to bring it back now");
  assert.equal(store.chatOpened(chat.id), false, "opened again within 10 minutes: no write");
  assert.equal(store.chatOpened(other.id), false, "a chat in the main file: its activity written, nothing to move");
  assert.ok(store.db.prepare("SELECT active_at FROM chats WHERE id = ?").get(other.id).active_at);
  assert.deepEqual(pendingMoves(store.db), { back: 1, out: 0 }, "the other one is warm too now");
  const first = moveStep(store.db, { toArchive: false, batch: 5 });
  assert.equal(first.to, "main");
  const next = moveStep(store.db, { toArchive: false, batch: 5, keep: { chat: chat.id, to: "main" } });
  assert.deepEqual([next.to, next.moved], ["main", 5], "a move back under way goes on without a new pick");
  drain(store.db, { toArchive: false });
  assert.equal(count(store, "archive", chat.id), 0);
  assert.equal(count(store, "main", chat.id), 12);
  assert.equal(where(store, chat.id), null);
  assert.deepEqual([...store.allEvents(chat.id)], before);
});

test("moves back go before moves out", () => {
  const store = openStore(tmp());
  const back = chatWith(store, 3, "back");
  idle(store, back.id);
  drain(store.db);
  const out = chatWith(store, 3, "out");
  idle(store, out.id);
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), back.id);
  assert.deepEqual(pendingMoves(store.db), { back: 1, out: 1 });
  const step = moveStep(store.db);
  assert.deepEqual([step.chat, step.to], [back.id, "main"]);
  drain(store.db, { toArchive: false });
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), out.id);
  // A move out under way gives way the moment a chat is opened, and stops for a chat warm again.
  const big = chatWith(store, 6, "big");
  idle(store, big.id);
  const first = moveStep(store.db, { batch: 2 });
  assert.deepEqual([first.chat, first.to], [big.id, "archive"]);
  const keep = { chat: big.id, to: "archive" };
  assert.equal(moveStep(store.db, { batch: 2, keep }).chat, big.id, "goes on with it");
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), big.id);
  const opened = moveStep(store.db, { batch: 2, keep, warmAsked: true });
  assert.deepEqual([opened.to, opened.chat], ["main", big.id], "warm again: its rows come back, the move out stops");
  assert.equal(moveStep(store.db, { batch: 2, keep }).to, "main", "no new move out for a warm chat");
});

test("a new message into a cold chat: written to the main file, read in order, and the rest comes back", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 6);
  idle(store, chat.id);
  drain(store.db);
  store.db.close();
  store = openStore(file);
  const warm = [];
  store.bus.on("archive:warm", (id) => warm.push(id));
  const added = store.appendEvent(chat.id, "r2", "user", { text: "one more" });
  assert.deepEqual(warm, [chat.id], "the mover is asked at once");
  assert.equal(where(store, chat.id), "split");
  const all = [...store.allEvents(chat.id)];
  assert.equal(all.length, 7);
  assert.equal(all.at(-1).id, added.id);
  assert.deepEqual(all.map((e) => e.id), [...all.map((e) => e.id)].sort((a, b) => a - b));
  assert.deepEqual(pendingMoves(store.db), { back: 1, out: 0 }, "the message is activity");
  drain(store.db, { toArchive: false });
  assert.equal(count(store, "archive", chat.id), 0);
  assert.equal(where(store, chat.id), null);
  drain(store.db, { now: Date.now() + 8 * DAY });
  assert.equal(count(store, "main", chat.id), 0, "a week later it goes again");
  assert.equal(where(store, chat.id), "archive");
});

test("the message search finds a cold chat, with its snippet, and again after it comes back", () => {
  const store = openStore(tmp());
  assert.equal(store.enableSearch(), true);
  const chat = store.createChat({ title: "t" });
  const user = store.appendEvent(chat.id, "r1", "user", { text: "سرور بانک پرداخت کند شد" });
  store.updateChat(chat.id, { archived: true });
  idle(store, chat.id);
  drain(store.db);
  assert.equal(count(store, "archive", chat.id), 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM main.events_fts WHERE rowid = ?").get(user.id).n, 0, "the main index lets go of it");
  const hits = store.searchChatHits("پرداخت");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, chat.id);
  assert.equal(hits[0].event, user.id);
  assert.match(hits[0].snippet, /\u0002پرداخت\u0003/);
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), chat.id);
  drain(store.db, { toArchive: false });
  assert.equal(store.searchChatHits("پرداخت")[0]?.id, chat.id, "indexed again by the main file's trigger");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM archive.events_fts").get().n, 0);
});

test("a stop between a batch's copy and its delete loses nothing and doubles nothing", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 9);
  const before = [...store.allEvents(chat.id)];
  idle(store, chat.id);
  // The delete fails as if the process died there: the copy is committed, the source still whole.
  const dying = new Proxy(store.db, {
    get(target, key) {
      if (key === "prepare") return (sql) => {
        if (/^DELETE FROM main\.events WHERE chat_id/.test(sql)) throw new Error("killed");
        return target.prepare(sql);
      };
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  assert.throws(() => moveBatch(dying, chat.id, "archive"), /killed/);
  assert.equal(count(store, "main", chat.id), 9);
  assert.equal(count(store, "archive", chat.id), 9, "in both files now");
  assert.deepEqual([...store.allEvents(chat.id)], before, "a reader meanwhile sees each row once (the batch's range is hidden in the archive)");
  assert.equal(store.usageRows("2000-01-01").length, 0);
  assert.equal(store.searchChatHits("پرداخت").length, 0, "no search index here: nothing to double");
  store.db.close();
  store = openStore(file); // what the next start does first
  assert.equal(count(store, "main", chat.id), 0, "the source's copy dropped");
  assert.equal(count(store, "archive", chat.id), 9);
  assert.deepEqual([...store.allEvents(chat.id)], before);
  drain(store.db);
  assert.equal(where(store, chat.id), "archive");
  assert.deepEqual([...store.allEvents(chat.id)], before);
});

test("moving back, stopped after the copy: read once meanwhile, and the archive's copy dropped on open", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 7);
  const before = [...store.allEvents(chat.id)];
  idle(store, chat.id);
  drain(store.db);
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), chat.id);
  const dying = new Proxy(store.db, {
    get(target, key) {
      if (key === "prepare") return (sql) => {
        if (/^DELETE FROM archive\.events WHERE chat_id/.test(sql)) throw new Error("killed");
        return target.prepare(sql);
      };
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  assert.throws(() => moveBatch(dying, chat.id, "main"), /killed/);
  assert.equal(count(store, "main", chat.id), 7);
  assert.equal(count(store, "archive", chat.id), 7);
  assert.deepEqual([...store.allEvents(chat.id)], before);
  store.db.close();
  store = openStore(file);
  assert.equal(count(store, "archive", chat.id), 0);
  assert.deepEqual([...store.allEvents(chat.id)], before);
});

test("usage, run events, the run's start, rewind and delete reach the archived rows", () => {
  const store = openStore(tmp());
  const chat = store.createChat({ title: "u" });
  const run = { id: store.startRun(chat.id) };
  store.appendEvent(chat.id, run.id, "run.started", { provider: "p1", model: "m1" });
  store.appendEvent(chat.id, run.id, "usage", { input_tokens: 10, output_tokens: 5 });
  const tail = store.appendEvent(chat.id, run.id, "text", { text: "done" });
  store.finishRun(chat.id, run.id, "done");
  const since = new Date(Date.now() - 3600_000).toISOString();
  const usage = store.usageSince(since);
  const rows = store.usageRows(since);
  idle(store, chat.id);
  drain(store.db);
  assert.equal(count(store, "main", chat.id), 0);
  assert.deepEqual(store.usageSince(since), usage);
  assert.deepEqual(store.usageRows(since), rows);
  assert.ok(store.firstUsageAt());
  assert.equal(store.lastRunStarted(chat.id)?.provider, "p1");
  assert.equal(store.lastRunProvider(chat.id), "p1");
  assert.equal(store.runEvents(run.id).length, 3);
  store.rewindChat(chat.id, tail.id);
  assert.equal(count(store, "archive", chat.id), 2, "rewind drops archived rows too");
  store.deleteChat(chat.id);
  assert.equal(count(store, "archive", chat.id), 0, "delete drops them");
});

test("the blob sweep counts archived manifests, and skips its deletes when rows moved meanwhile", async () => {
  const file = tmp();
  const store = openStore(file);
  const chat = store.createChat({ title: "m" });
  store.db.prepare("INSERT INTO blobs (hash, content, created_at) VALUES ('h1', 'rules', '2020-01-01')").run();
  store.appendEvent(chat.id, null, "manifest", { rules: { hash: "h1" } });
  idle(store, chat.id);
  drain(store.db);
  const reader = new DatabaseSync(file, { readOnly: true });
  attachArchive(reader, file, { create: false });
  const found = await findSweepCandidates(reader, { startedAt: new Date().toISOString(), pause: null });
  assert.deepEqual(found.blobHashes, [], "h1 is still referenced, from the archive");
  // A hash no manifest names, but a batch moved since the scan: nothing is deleted this time.
  store.db.prepare("INSERT INTO blobs (hash, content, created_at) VALUES ('h2', 'old', '2020-01-01')").run();
  const scan = await findSweepCandidates(reader, { startedAt: new Date().toISOString(), pause: null });
  assert.deepEqual(scan.blobHashes, ["h2"]);
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), chat.id);
  drain(store.db, { toArchive: false });
  assert.equal(store.applySweepCandidates({ ...scan, startedAt: new Date().toISOString() }).blobs, 0);
  const again = await findSweepCandidates(reader, { startedAt: new Date().toISOString(), pause: null });
  assert.equal(store.applySweepCandidates({ ...again, startedAt: new Date().toISOString() }).blobs, 1);
  reader.close();
});

test("off: no archive file, one file as before", () => {
  const file = tmp();
  const store = openStore(file, { archive: false });
  assert.equal(fs.existsSync(archivePathOf(file)), false);
  assert.equal(store.archiveAttached(), false);
  assert.equal(store.archiveStatus(), null);
  const chat = chatWith(store, 4);
  idle(store, chat.id);
  assert.equal(store.chatOpened(chat.id), false);
  assert.equal([...store.allEvents(chat.id)].length, 4);
  assert.equal(where(store, chat.id), null);
  store.deleteChat(chat.id);
  assert.equal(count(store, "main", chat.id), 0);
});

test("switched off with chats already in the archive: still read, and every chat comes back", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 5);
  idle(store, chat.id);
  drain(store.db);
  store.db.close();
  store = openStore(file, { archive: false });
  assert.equal(store.archiveAttached(), true, "a file already there is read");
  assert.equal([...store.allEvents(chat.id)].length, 5);
  assert.deepEqual(store.archiveStatus({ enabled: false }).pending, { back: 1, out: 0 });
  drain(store.db, { enabled: false });
  assert.equal(count(store, "main", chat.id), 5);
  assert.equal(where(store, chat.id), null);
});

test("the read view stays on events_chat: a chat's page is a merge of two index ranges", () => {
  const store = openStore(tmp());
  const plan = store.db.prepare("EXPLAIN QUERY PLAN SELECT id FROM chat_events WHERE chat_id = ? AND id > ? ORDER BY id LIMIT ?").all("c", 0, 10).map((r) => r.detail).join("\n");
  assert.match(plan, /MERGE/);
  assert.equal(plan.match(/SEARCH e USING .*INDEX events_chat \(chat_id=\? AND id>\?\)/g)?.length, 2, plan);
});
