// The kv cache's copy rules, what a chat's delete / archive does to its kv and rows, and the
// background sweeps (audit 2026-12, workstream 5).
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { buildInbox } from "../src/inbox.mjs";
import { createRunner } from "../src/runner.mjs";
import { dropKeptFiles, keepOnDisk, parseFiles } from "../src/attachments.mjs";

const fresh = (opts) => openStore(":memory:", opts);

test("setKv(undefined) deletes the key instead of crashing on NOT NULL", () => {
  const store = fresh();
  store.setKv("x:1", { a: 1 });
  store.setKv("x:1", undefined);
  assert.equal(store.getKv("x:1"), null);
  assert.equal(store.kvWithPrefix("x:").size, 0);
  store.setKv("x:2", () => {}); // JSON.stringify gives undefined too
  assert.equal(store.getKv("x:2"), null);
});

test("getKv hands out a private copy; kvWithPrefix shares frozen values and its own Map", () => {
  const store = fresh();
  store.setKv("p:a", { list: [1, 2], n: 1 });
  const copy = store.getKv("p:a");
  copy.list.push(3);
  copy.n = 9;
  assert.deepEqual(store.getKv("p:a"), { list: [1, 2], n: 1 }, "editing the copy did not change the cache");

  const first = store.kvWithPrefix("p:");
  const value = first.get("p:a");
  assert.ok(Object.isFrozen(value) && Object.isFrozen(value.list));
  assert.throws(() => value.list.push(4), TypeError, "a caller cannot change the cache by accident");
  first.delete("p:a");
  const second = store.kvWithPrefix("p:");
  assert.equal(second.get("p:a"), value, "the same frozen object, not a deep copy per call");
  assert.deepEqual(second.get("p:a"), { list: [1, 2], n: 1 });

  store.setKv("p:b", 2);
  assert.equal(store.kvWithPrefix("p:").get("p:b"), 2, "a write shows up in the cached prefix");
  store.deleteKv("p:a");
  assert.equal(store.kvWithPrefix("p:").has("p:a"), false);
});

test("a row written behind the cache (linkChat) does not vanish from a cached prefix", () => {
  const store = fresh();
  const chat = store.createChat({ title: "t" });
  assert.equal(store.kvWithPrefix("tg-origin:").size, 0); // cached, empty
  const integration = store.createIntegration({ kind: "telegram_account", name: "tg", secret: "" });
  store.linkChat(integration.id, "ext-1", chat.id);
  assert.equal(store.kvWithPrefix("tg-origin:").get(`tg-origin:${chat.id}`), 1);
  assert.equal(store.getKv(`tg-origin:${chat.id}`), 1);
});

test("archiving keeps kept:/runq:; the inbox skips the archived chat and deletes nothing", () => {
  const store = fresh();
  const chat = store.createChat({ title: "held" });
  store.setKv(`kept:${chat.id}`, [{ id: "k1", message: "پیام", fails: 0 }]);
  store.setKv(`runq:${chat.id}`, { turn: null, queue: [{ message: "بعدی", id: null }] });
  assert.equal(buildInbox({ store }).items.filter((i) => i.kind === "kept").length, 1);
  store.updateChat(chat.id, { archived: true });
  assert.ok(store.getKv(`kept:${chat.id}`), "kept survives the archive");
  assert.ok(store.getKv(`runq:${chat.id}`), "runq survives the archive");
  assert.equal(buildInbox({ store }).items.filter((i) => i.kind === "kept").length, 0, "not shown while archived");
  assert.ok(store.getKv(`kept:${chat.id}`), "a GET deleted nothing");
  store.setKv("kept:empty", []);
  buildInbox({ store });
  assert.deepEqual(store.getKv("kept:empty"), [], "not even an empty list");
  store.updateChat(chat.id, { archived: false });
  assert.equal(buildInbox({ store }).items.filter((i) => i.kind === "kept").length, 1, "back after unarchive");
});

test("deleteChat drops the chat's kv under every prefix, its tasks, and points the rest away", () => {
  const store = fresh();
  const chat = store.createChat({ title: "gone" });
  const keep = store.createChat({ title: "stays" });
  const prefixes = ["kept:", "runq:", "pdfs:", "fast:", "resolved:", "motherof:", "side-edits:", "repomove:", "heavyok:", "resumes:", "plan-fallback:", "tglastin:", "manifest:", "account:"];
  for (const p of prefixes) {
    store.setKv(`${p}${chat.id}`, { x: 1 });
    store.setKv(`${p}${keep.id}`, { x: 1 });
  }
  assert.equal(store.kvWithPrefix("kept:").size, 2); // cached before the delete
  store.db.prepare("INSERT INTO tasks (id, user_id, caller, chat_id, start_event_id, state, created_at, updated_at) VALUES ('t1', 'u', 'peer:u', ?, 0, 'working', 'a', 'a')").run(chat.id);
  const note = store.createNote({ text: "بعداً", chatId: chat.id });
  let deleted = null;
  store.bus.on("chats", (change) => {
    if (change.type === "deleted") deleted = change;
  });
  store.deleteChat(chat.id);
  for (const p of prefixes) {
    assert.equal(store.getKv(`${p}${chat.id}`), null, `${p} of the deleted chat`);
    assert.deepEqual(store.getKv(`${p}${keep.id}`), { x: 1 }, `${p} of another chat`);
  }
  assert.equal(store.kvWithPrefix("kept:").size, 1, "the cached prefix forgot it too");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id = ?").get(chat.id).n, 0);
  assert.ok(store.getNote(note.id), "the owner's note stays (it fails visibly when run)");
  assert.equal(deleted.chatId, chat.id);
  assert.equal(deleted.chat?.id, chat.id, "the deleted event carries the row as it was");
});

test("sweepOrphanChatKv clears leftovers of deleted chats only (never archived ones, never account:)", () => {
  const store = fresh();
  const live = store.createChat({ title: "live" });
  const archived = store.createChat({ title: "archived" });
  store.updateChat(archived.id, { archived: true });
  const ghost = randomUUID();
  for (const id of [live.id, archived.id, ghost]) {
    store.setKv(`kept:${id}`, [{ id: "k", message: "m", fails: 0 }]);
    store.setKv(`runq:${id}`, { turn: null, queue: [] });
    store.setKv(`account:${id}`, { a: 1 });
  }
  store.setKv("kept:not-a-chat-id", [1]);
  assert.equal(store.kvWithPrefix("kept:").size, 4);
  const removed = store.sweepOrphanChatKv();
  assert.equal(removed, 2);
  assert.equal(store.getKv(`kept:${ghost}`), null);
  assert.equal(store.getKv(`runq:${ghost}`), null);
  assert.ok(store.getKv(`account:${ghost}`), "account: may be an engine account id");
  assert.ok(store.getKv(`kept:${archived.id}`));
  assert.ok(store.getKv(`kept:${live.id}`));
  assert.ok(store.getKv("kept:not-a-chat-id"));
  assert.equal(store.kvWithPrefix("kept:").size, 3, "the cached prefix was read again");
});

test("gcOrphanBlobs keeps the rule texts a manifest points at, drops the rest", async () => {
  const store = fresh();
  const chat = store.createChat({ title: "t" });
  const used = store.putBlob("rules in use");
  const unused = store.putBlob("rules of a deleted chat");
  store.db.prepare("UPDATE blobs SET created_at = '2000-01-01'").run();
  store.appendEvent(chat.id, null, "manifest", { rules: { hash: used, chars: 12 } });
  const removed = await store.gcOrphanBlobs({ chunk: 1 });
  assert.equal(removed, 1);
  assert.equal(store.getBlob(used), "rules in use");
  assert.equal(store.getBlob(unused), null);
});

test("a held streamed piece survives a failed write and is written on the retry", () => {
  const store = fresh({ coalesceMs: 60_000 });
  const chat = store.createChat({ title: "t" });
  const original = store._insertEventRow;
  let failures = 1;
  store._insertEventRow = (...args) => {
    if (failures > 0) {
      failures -= 1;
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    }
    return original(...args);
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    store.appendEvent(chat.id, "r1", "text", { text: "سلام " });
    store.appendEvent(chat.id, "r1", "text", { text: "دنیا" });
    store.flushPendingEvents(); // fails: the piece stays held (before, it was dropped here)
    assert.equal(failures, 0, "the write was tried");
  } finally {
    console.error = quiet;
  }
  const texts = [...store.allEvents(chat.id)].filter((e) => e.type === "text");
  assert.equal(texts.length, 1);
  assert.equal(texts[0].data.text, "سلام دنیا");
});

test("a person's history grows by append inside SQLite and stays capped at 600", () => {
  const store = fresh();
  const person = store.upsertPerson({ integrationId: "i", externalId: "42", name: "Ali" });
  for (let i = 0; i < 605; i += 1) store.addPersonMessage({ personId: person.id, externalMessageId: String(i), direction: "in", text: `m${i}` });
  const history = store.getPerson(person.id).history;
  assert.equal(history.length, 600);
  assert.equal(history[0].text, "m5");
  assert.equal(history.at(-1).text, "m604");
  assert.equal(history.at(-1).direction, "in");
  assert.equal(store.listPersonMessages(person.id, 2).map((m) => m.id).join(","), "603,604");
});

test("deleteAppUser switches the member's jobs off, or deletes them with the chats", () => {
  const store = fresh();
  const mk = (username) => store.createAppUser({ username, displayName: username, tokenHash: randomUUID() });
  const a = mk("a");
  const b = mk("b");
  const jobOf = (userId) => {
    const job = store.createJob({ name: "j", prompt: "p", triggerType: "every", trigger: { everyMinutes: 60 }, enabled: true });
    store.db.prepare("UPDATE jobs SET user_id = ? WHERE id = ?").run(userId, job.id);
    return job.id;
  };
  const ja = jobOf(a.id);
  const jb = jobOf(b.id);
  store.deleteAppUser(a.id);
  assert.equal(store.getJob(ja).enabled, false);
  store.deleteAppUser(b.id, { deleteChats: true });
  assert.equal(store.getJob(jb), null);
});

test("a timeline snapshot is not written for a chat or log that is gone", () => {
  const store = fresh();
  const chat = store.createChat({ title: "t" });
  const event = store.appendEvent(chat.id, null, "user", { text: "x" });
  store.putTimelineSnap(chat.id, { fold: "f", lastEventId: event.id, jsonBytes: 1, body: Buffer.from("x") });
  assert.ok(store.getTimelineSnap(chat.id));
  assert.equal(store.getTimelineSnapMeta(chat.id).json_bytes, 1);
  store.deleteChat(chat.id);
  store.putTimelineSnap(chat.id, { fold: "f", lastEventId: event.id, jsonBytes: 1, body: Buffer.from("x") });
  assert.equal(store.getTimelineSnap(chat.id), null, "a late write does not resurrect it");
});

test("the boot sweep moves a stranded runq's queue to kept and clears it; a resuming chat keeps its own", async () => {
  const store = fresh();
  const stranded = store.createChat({ title: "stranded" });
  const resuming = store.createChat({ title: "resuming" });
  const ghost = randomUUID();
  store.setKv(`runq:${stranded.id}`, { turn: { text: "cut" }, queue: [{ message: "بعدی", id: null }] });
  store.setKv(`runq:${resuming.id}`, { turn: { text: "cut" }, queue: [] });
  store.setKv(`runq:${ghost}`, { turn: null, queue: [{ message: "x", id: null }] });
  store.setKv("resume:pending", [{ chatId: resuming.id, cont: false }]);
  const sdk = { id: "fake", create: async () => ({ agentId: "a", send: async () => ({}), close() {} }), resume: async () => ({ agentId: "a", send: async () => ({}), close() {} }) };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { info() {}, error() {} }, resumeGapMs: 60_000 });
  assert.equal(store.getKv(`runq:${stranded.id}`), null);
  assert.equal(store.getKv(`runq:${ghost}`), null);
  assert.ok(store.getKv(`runq:${resuming.id}`), "the resume list's own entry is left for the resume");
  const kept = store.getKv(`kept:${stranded.id}`);
  assert.equal(kept.length, 1);
  assert.match(JSON.stringify(kept[0].message), /بعدی/);
  assert.equal(store.getKv(`kept:${ghost}`), null);
  await runner.shutdown({ timeoutMs: 100 });
});

test("kept files: decoded once, and a deleted chat's folder goes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-kept-"));
  const chatId = randomUUID();
  const data = Buffer.from("hello").toString("base64");
  const first = keepOnDisk(root, chatId, { name: "a.bin", data });
  const second = keepOnDisk(root, chatId, { name: "a.bin", data });
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(second, "utf8"), "hello");
  assert.equal(dropKeptFiles(root, "../x"), false, "never a path outside its own folder");
  assert.equal(dropKeptFiles(root, chatId), true);
  assert.equal(fs.existsSync(path.join(root, chatId)), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("parseFiles keeps already-clean base64 as it came and re-encodes anything else", () => {
  const bytes = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n");
  const clean = bytes.toString("base64");
  const wrapped = `${clean.slice(0, 10)}\n${clean.slice(10)}`;
  const a = parseFiles([{ name: "a.pdf", mimeType: "application/pdf", data: clean }]);
  const b = parseFiles([{ name: "b.pdf", mimeType: "application/pdf", data: wrapped }]);
  assert.equal(a.files[0].data, clean);
  assert.equal(b.files[0].data, clean);
});

test("sweep-worker + applySweepCandidates sweeps orphan kv and blobs off-thread and preserves blobs referenced after top", async (t) => {
  const { Worker } = await import("node:worker_threads");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-sweep-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "test.sqlite");
  const store = openStore(file);
  t.after(() => store.close());

  const chat = store.createChat({ title: "live" });
  const ghost = randomUUID();
  store.setKv(`kept:${chat.id}`, [{ id: "k1", message: "ok" }]);
  store.setKv(`kept:${ghost}`, [{ id: "k2", message: "orphan" }]);
  store.setKv(`account:${ghost}`, { a: 1 });
  assert.equal(store.kvWithPrefix("kept:").size, 2);

  const used = store.putBlob("rules used before scan");
  const lateUsed = store.putBlob("rules reused after top while worker ran");
  const unused = store.putBlob("rules never used");
  store.db.prepare("UPDATE blobs SET created_at = '2000-01-01T00:00:00.000Z'").run();
  store.appendEvent(chat.id, null, "manifest", { rules: { hash: used, chars: 10 } });

  const startedAt = new Date().toISOString();
  const msg = await new Promise((resolve, reject) => {
    const w = new Worker(new URL("../src/sweep-worker.mjs", import.meta.url), {
      workerData: { file, startedAt, chunk: 1, pauseMs: 1 },
    });
    w.on("message", resolve);
    w.on("error", reject);
  });
  assert.equal(msg.error, undefined);
  assert.deepEqual(msg.kvKeys, [`kept:${ghost}`]);
  assert.equal(msg.blobHashes.includes(used), false);
  assert.equal(msg.blobHashes.includes(lateUsed), true);
  assert.equal(msg.blobHashes.includes(unused), true);

  // Simulate a new turn referencing `lateUsed` after the worker recorded `top`
  store.appendEvent(chat.id, null, "manifest", { rules: { hash: lateUsed, chars: 10 } });
  const applied = store.applySweepCandidates({ ...msg, startedAt });
  assert.deepEqual(applied, { kv: 1, blobs: 1 });
  assert.equal(store.getKv(`kept:${ghost}`), null);
  assert.equal(store.kvWithPrefix("kept:").size, 1, "kv prefix cache invalidated");
  assert.ok(store.getKv(`account:${ghost}`), "account: never swept");
  assert.equal(store.getBlob(used), "rules used before scan");
  assert.equal(store.getBlob(lateUsed), "rules reused after top while worker ran");
  assert.equal(store.getBlob(unused), null);
});

test("backfillRunModelsStep and usageRows persist historical run model/provider onto runs", () => {
  const store = fresh();
  const chat = store.createChat({ title: "legacy" });
  const r1 = store.startRun(chat.id);
  const r2 = store.startRun(chat.id);
  const r3 = store.startRun(chat.id);
  store.appendEvent(chat.id, r1, "run.started", { model: "sonnet", provider: "claude-2" });
  store.appendEvent(chat.id, r1, "usage", { input_tokens: 10, output_tokens: 5 });
  store.appendEvent(chat.id, r2, "run.started", { model: "opus", provider: "claude-3" });
  store.appendEvent(chat.id, r2, "usage", { input_tokens: 20, output_tokens: 8 });
  store.appendEvent(chat.id, r3, "run.started", { model: "haiku", provider: "claude-4" });
  store.appendEvent(chat.id, r3, "usage", { input_tokens: 30, output_tokens: 9 });

  // Simulate legacy runs created before runs.model / runs.provider existed
  store.db.prepare("UPDATE runs SET model = NULL, provider = NULL").run();

  const ceiling = store.maxRunRowid();
  const step1 = store.backfillRunModelsStep({ afterRowid: 0, uptoRowid: ceiling, limit: 2 });
  assert.equal(step1.updated, 2);
  assert.ok(step1.nextCursor > 0 && step1.nextCursor < ceiling);

  // usageRows resolves the remaining run (r3) and persists it onto runs too
  const rows = store.usageRows("2000-01-01T00:00:00.000Z");
  assert.deepEqual(
    rows.map((r) => [r.model, r.provider]),
    [["sonnet", "claude-2"], ["opus", "claude-3"], ["haiku", "claude-4"]],
  );
  const persisted = store.db.prepare("SELECT id, model, provider FROM runs ORDER BY rowid").all();
  assert.deepEqual(
    persisted.map((r) => [r.id, r.model, r.provider]),
    [[r1, "sonnet", "claude-2"], [r2, "opus", "claude-3"], [r3, "haiku", "claude-4"]],
  );
});
