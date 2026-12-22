// Archived chats' events in a second file (src/archive-db.mjs): moved, never lost or doubled, and read
// back the same by every reader (timeline, search, usage, run events, the blob sweep).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore, findSweepCandidates } from "../src/db.mjs";
import { archivePathOf, attachArchive, moveBatch, moveStep, pendingMoves, COLD_AFTER_MS, HIDDEN_IDLE_MS } from "../src/archive-db.mjs";

const later = Date.now() + COLD_AFTER_MS + 60_000; // past the wait after a chat's last change
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-archive-")), "griffin.sqlite");
const count = (store, schema, chatId) => store.db.prepare(`SELECT COUNT(*) AS n FROM ${schema}.events WHERE chat_id = ?`).get(chatId).n;
const where = (store, chatId) => store.db.prepare("SELECT events_in FROM chats WHERE id = ?").get(chatId).events_in;
const drain = (db, options = {}) => {
  let steps = 0;
  while (moveStep(db, { now: later, toArchive: true, ...options }).more) steps += 1;
  return steps;
};
function chatWith(store, n = 30, title = "a") {
  const chat = store.createChat({ title });
  for (let i = 0; i < n; i += 1) {
    store.appendEvent(chat.id, "r1", i % 3 ? "text" : "user", { text: `${title} message ${i} پرداخت` });
  }
  return chat;
}

test("an archived chat's events move to the archive file and read back the same", () => {
  const file = tmp();
  const store = openStore(file);
  assert.ok(fs.existsSync(archivePathOf(file)), "griffin.archive.sqlite next to griffin.sqlite");
  const chat = chatWith(store, 25);
  const live = chatWith(store, 5, "live");
  const before = [...store.allEvents(chat.id)];
  assert.equal(drain(store.db), 0, "nothing archived, nothing moves");
  store.updateChat(chat.id, { archived: true });
  assert.equal(drain(store.db, { now: Date.now() }), 0, "a chat archived just now waits");
  assert.deepEqual(pendingMoves(store.db, { now: later }), { back: 0, out: 1 });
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

test("an agent's sub chat nobody touched for a week moves too (under a live chat), and comes back when touched", () => {
  const store = openStore(tmp());
  const parent = chatWith(store, 3, "parent");
  const sub = store.createChat({ title: "sub", parentChatId: parent.id });
  store.appendEvent(sub.id, "r1", "text", { text: "work" });
  drain(store.db);
  assert.equal(where(store, sub.id), null, "a few days idle: stays");
  drain(store.db, { now: Date.now() + HIDDEN_IDLE_MS + 60_000 });
  assert.equal(where(store, sub.id), "archive");
  assert.equal(where(store, parent.id), null, "a chat in the list stays, however old");
  assert.equal([...store.allEvents(sub.id)].length, 1);
  drain(store.db, { now: Date.now(), toArchive: false }); // seen from today it was touched this week
  assert.equal(where(store, sub.id), null);
  assert.equal(count(store, "main", sub.id), 1);
});

test("a batch at a time: the mover yields after each one, and moves into the archive only when asked", () => {
  const store = openStore(tmp());
  const chat = chatWith(store, 10);
  store.updateChat(chat.id, { archived: true });
  assert.deepEqual(moveStep(store.db, { now: later, toArchive: false }), { more: false }, "not a quiet time: nothing goes out");
  const step = moveStep(store.db, { now: later, batch: 4 });
  assert.deepEqual(step, { more: true, chat: chat.id, to: "archive", moved: 4 });
  assert.equal(count(store, "main", chat.id), 6);
  assert.equal([...store.allEvents(chat.id)].length, 10, "half moved reads whole");
  assert.equal(moveStep(store.db, { now: later, batch: 4 }).moved, 4);
  assert.equal(moveStep(store.db, { now: later, batch: 4 }).moved, 2);
  assert.equal(moveStep(store.db, { now: later, batch: 4 }).moved, 0, "then the chat is marked done");
  assert.equal(where(store, chat.id), "archive");
  assert.deepEqual(moveStep(store.db, { now: later }), { more: false });
});

test("taken out of the archive, a chat comes back, even when it is not a quiet time", () => {
  const store = openStore(tmp());
  const chat = chatWith(store, 12);
  const before = [...store.allEvents(chat.id)];
  store.updateChat(chat.id, { archived: true });
  drain(store.db);
  store.updateChat(chat.id, { archived: false });
  assert.deepEqual(pendingMoves(store.db, { now: later }), { back: 1, out: 0 });
  drain(store.db, { toArchive: false });
  assert.equal(count(store, "archive", chat.id), 0);
  assert.equal(count(store, "main", chat.id), 12);
  assert.equal(where(store, chat.id), null);
  assert.deepEqual([...store.allEvents(chat.id)], before);
});

test("a new message into an archived chat: written to the main file, read in order, moved later", () => {
  const store = openStore(tmp());
  const chat = chatWith(store, 6);
  store.updateChat(chat.id, { archived: true });
  drain(store.db);
  const added = store.appendEvent(chat.id, "r2", "user", { text: "one more" });
  assert.equal(where(store, chat.id), "split");
  const all = [...store.allEvents(chat.id)];
  assert.equal(all.length, 7);
  assert.equal(all.at(-1).id, added.id);
  assert.deepEqual(all.map((e) => e.id), [...all.map((e) => e.id)].sort((a, b) => a - b));
  drain(store.db, { now: Date.now() + 10 * COLD_AFTER_MS });
  assert.equal(count(store, "main", chat.id), 0);
  assert.equal(where(store, chat.id), "archive");
});

test("the message search finds an archived chat, with its snippet, and again after it comes back", () => {
  const store = openStore(tmp());
  assert.equal(store.enableSearch(), true);
  const chat = store.createChat({ title: "t" });
  const user = store.appendEvent(chat.id, "r1", "user", { text: "سرور بانک پرداخت کند شد" });
  store.updateChat(chat.id, { archived: true });
  drain(store.db);
  assert.equal(count(store, "archive", chat.id), 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM main.events_fts WHERE rowid = ?").get(user.id).n, 0, "the main index lets go of it");
  const hits = store.searchChatHits("پرداخت");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, chat.id);
  assert.equal(hits[0].event, user.id);
  assert.match(hits[0].snippet, /\u0002پرداخت\u0003/);
  store.updateChat(chat.id, { archived: false });
  drain(store.db, { toArchive: false });
  assert.equal(store.searchChatHits("پرداخت")[0]?.id, chat.id, "indexed again by the main file's trigger");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM archive.events_fts").get().n, 0);
});

test("a stop between a batch's copy and its delete loses nothing and doubles nothing", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 9);
  const before = [...store.allEvents(chat.id)];
  store.updateChat(chat.id, { archived: true });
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
  store.updateChat(chat.id, { archived: true });
  drain(store.db);
  store.updateChat(chat.id, { archived: false });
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
  store.updateChat(chat.id, { archived: true });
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
  store.updateChat(chat.id, { archived: true });
  drain(store.db);
  const reader = new DatabaseSync(file, { readOnly: true });
  attachArchive(reader, file, { create: false });
  const found = await findSweepCandidates(reader, { startedAt: new Date().toISOString(), pause: null });
  assert.deepEqual(found.blobHashes, [], "h1 is still referenced, from the archive");
  // A hash no manifest names, but a batch moved since the scan: nothing is deleted this time.
  store.db.prepare("INSERT INTO blobs (hash, content, created_at) VALUES ('h2', 'old', '2020-01-01')").run();
  const scan = await findSweepCandidates(reader, { startedAt: new Date().toISOString(), pause: null });
  assert.deepEqual(scan.blobHashes, ["h2"]);
  store.updateChat(chat.id, { archived: false });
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
  store.updateChat(chat.id, { archived: true });
  assert.equal([...store.allEvents(chat.id)].length, 4);
  assert.equal(where(store, chat.id), null);
  store.deleteChat(chat.id);
  assert.equal(count(store, "main", chat.id), 0);
});

test("switched off with chats already in the archive: still read, and every chat comes back", () => {
  const file = tmp();
  let store = openStore(file);
  const chat = chatWith(store, 5);
  store.updateChat(chat.id, { archived: true });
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
