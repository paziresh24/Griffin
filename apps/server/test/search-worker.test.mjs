// The message search runs on its own worker, never on the server's one thread: one search of the archive
// held it for 58 s (2026-12-27).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createApp } from "../src/app.mjs";
import { newestOnly } from "../src/chat-search.mjs";
import { createSearchWorker } from "../src/usage-worker.mjs";

const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-search-"));
  const file = path.join(dir, "griffin.sqlite");
  const store = openStore(file);
  store.enableSearch?.();
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { file, store };
};

test("the worker finds what the store finds, in both files", async (t) => {
  const { file, store } = setup(t);
  if (!store.searchReady()) return t.skip("no FTS5 here");
  const chats = ["main one", "archived one"].map((title) => store.createChat({ title }));
  for (const chat of chats) store.appendEvent(chat.id, null, "user", { text: "دیسک سرور zebra پر شد" });
  store.db.exec(`INSERT INTO archive.events SELECT * FROM main.events WHERE chat_id = '${chats[1].id}';
    INSERT INTO archive.events_fts (rowid, chat_id, body) SELECT rowid, chat_id, body FROM main.events_fts WHERE chat_id = '${chats[1].id}';
    DELETE FROM main.events WHERE chat_id = '${chats[1].id}'`);
  const worker = createSearchWorker({ file });
  t.after(worker.stop);
  const here = store.searchChatHits("zebra");
  assert.deepEqual(here.map((h) => h.id).sort(), chats.map((c) => c.id).sort());
  assert.ok(here.every((h) => /^u\d+$/.test(h.message) && h.snippet.includes("zebra")));
  assert.deepEqual(await worker.hits("zebra", { userId: null }), here);
  assert.deepEqual(await worker.hits("zebra", { chatId: chats[1].id }), store.searchChatHits("zebra", { chatId: chats[1].id }));
  assert.deepEqual(await worker.hits("zebra", { userId: "someone" }), []);
  // The archive's rows of a move under way are hidden, as in every other read of both files.
  store.db.prepare("INSERT INTO main.archive_moving (chat_id, lo, hi, dir) VALUES (?, 0, 1000000, 'out')").run(chats[1].id);
  assert.deepEqual((await worker.hits("zebra")).map((h) => h.id), [chats[0].id]);
});

test("a worker that dies fails its question; the server's thread never searches for it", async (t) => {
  const { store } = setup(t);
  const worker = createSearchWorker({ file: "/nonexistent/none.sqlite", log: { error() {} } });
  t.after(worker.stop);
  await assert.rejects(worker.hits("zebra", {}));
  void store;
});

test("one search at a time per person; the newest waiting one wins", async () => {
  const asked = [];
  const open = [];
  const ask = newestOnly((q) => new Promise((resolve) => { asked.push(q); open.push(() => resolve([q])); }));
  const [a, b, c] = ["دی", "دیس", "دیسک"].map((q) => ask("list:me", q));
  const other = ask("list:you", "شبکه");
  assert.deepEqual(asked, ["دی", "شبکه"]);
  open[0]();
  open[1]();
  assert.deepEqual([await a, await b, await other], [["دی"], null, ["شبکه"]]);
  await new Promise((r) => setImmediate(r));
  open[2]();
  assert.deepEqual(await c, ["دیسک"]);
  assert.deepEqual(asked, ["دی", "شبکه", "دیسک"]);
});

test("a failed search lets the next one through", async () => {
  let n = 0;
  const ask = newestOnly(async () => { n += 1; if (n === 1) throw new Error("gone"); return ["ok"]; });
  const first = ask("k", "a");
  const second = ask("k", "b");
  await assert.rejects(first, /gone/);
  assert.deepEqual(await second, ["ok"]);
});

test("GET /api/chats/search asks chatHits, and an overtaken question answers 409", async (t) => {
  const { store } = setup(t);
  if (!store.searchReady()) return t.skip("no FTS5 here");
  const open = [];
  const app = createApp({ store, runner: { isActive: () => false }, searchMessages: () => true, chatHits: (q) => new Promise((resolve) => open.push(() => resolve([{ id: q }]))) });
  const get = (q) => Promise.resolve(app.request(`/api/chats/search?q=${q}`));
  const all = [get("aa"), get("bb"), get("cc")];
  await new Promise((r) => setTimeout(r, 20));
  open[0]();
  await new Promise((r) => setTimeout(r, 20));
  open[1]();
  const [a, b, c] = await Promise.all(all);
  assert.deepEqual([(await a.json()).ids, b.status, (await c.json()).ids], [["aa"], 409, ["cc"]]);
});
