// A cold chat opens as fast as a warm one (its reads never wait for the move: they read both files),
// and the move back runs on the mover's thread in batches short enough that the server's own writes
// never wait long (archive-worker.mjs). Measured on a 50 000-event chat; the numbers are printed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { openStore } from "../src/db.mjs";
import { moveStep } from "../src/archive-db.mjs";
import { createTimelineCache } from "../src/timeline-cache.mjs";

const N = 50_000;
const ms = (t) => Math.round((performance.now() - t) * 10) / 10;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** The first page of a chat's timeline as the page asks for it after a restart (fresh cache: saved fold + the rest). */
async function firstPage(store, chatId) {
  const t = performance.now();
  const entry = await createTimelineCache({ store }).get(chatId);
  const page = entry.tail(40);
  assert.ok(page.body.length > 0);
  return ms(t);
}

test("a 50 000-event chat: cold opens within 2x of warm, and is warm again in the background without holding the server", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-warm-")), "griffin.sqlite");
  const store = openStore(file);
  const chat = store.createChat({ title: "big" });
  const other = store.createChat({ title: "busy" });
  const insert = store.db.prepare("INSERT INTO events (chat_id, run_id, type, data, at) VALUES (?, ?, ?, ?, ?)");
  store.db.exec("BEGIN");
  for (let i = 0; i < N; i += 1) {
    const type = i % 50 === 0 ? "user" : i % 3 ? "text" : "thinking";
    insert.run(chat.id, `r${Math.floor(i / 50)}`, type, JSON.stringify({ text: `piece ${i} `.repeat(8) }), new Date().toISOString());
  }
  store.db.exec("COMMIT");

  await firstPage(store, chat.id); // folds all and saves the fold (the snapshot a restart starts from)
  const warm = median([await firstPage(store, chat.id), await firstPage(store, chat.id), await firstPage(store, chat.id)]);
  const warmPage = [...store.eventsAfter(chat.id, 0, 2000)].length;
  const dropFold = () => store.db.prepare("DELETE FROM timeline_snaps WHERE chat_id = ?").run(chat.id);
  dropFold();
  const warmFull = await firstPage(store, chat.id); // no saved fold: all 50 000 (and saves it again)

  store.db.prepare("UPDATE chats SET updated_at = ?, active_at = NULL WHERE id = ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString(), chat.id);
  while (moveStep(store.db).more);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM main.events WHERE chat_id = ?").get(chat.id).n, 0);
  const cold = median([await firstPage(store, chat.id), await firstPage(store, chat.id), await firstPage(store, chat.id)]);
  assert.equal([...store.eventsAfter(chat.id, 0, 2000)].length, warmPage);
  dropFold();
  const coldFull = await firstPage(store, chat.id); // no saved fold: all 50 000 from the archive

  // Opened: the mover brings it back as index.mjs paces it (10 ms between batches), while the server
  // writes to another chat every few ms and its event loop is watched.
  store.db.prepare("UPDATE chats SET active_at = ? WHERE id = ?").run(new Date().toISOString(), chat.id);
  const worker = new Worker(new URL("../src/archive-worker.mjs", import.meta.url), { workerData: { file } });
  const step = () => new Promise((resolve) => { worker.once("message", resolve); worker.postMessage({ enabled: true, toArchive: false, coldDays: 7 }); });
  let writeMax = 0;
  let lagMax = 0;
  let writes = 0;
  let last = performance.now();
  const watch = setInterval(() => {
    const now = performance.now();
    lagMax = Math.max(lagMax, now - last - 5);
    last = now;
    const w = performance.now();
    store.appendEvent(other.id, null, "text", { text: `write ${writes++}` });
    writeMax = Math.max(writeMax, performance.now() - w);
  }, 5);
  const started = performance.now();
  let batches = 0;
  let batchMax = 0;
  for (;;) {
    const answer = await step();
    assert.equal(answer.error, undefined);
    if (!answer.more) break;
    batches += 1;
    batchMax = Math.max(batchMax, answer.ms);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const toWarm = ms(started);
  clearInterval(watch);
  await worker.terminate();
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM main.events WHERE chat_id = ?").get(chat.id).n, N);
  assert.equal(store.db.prepare("SELECT events_in FROM chats WHERE id = ?").get(chat.id).events_in, null);

  console.log(`[archive-warm] first page: warm ${warm} ms, cold ${cold} ms; without a saved fold: warm ${warmFull} ms, cold ${coldFull} ms`);
  console.log(`[archive-warm] warm again: ${toWarm} ms in ${batches} batches (longest ${Math.round(batchMax)} ms); server writes meanwhile: ${writes}, longest ${Math.round(writeMax)} ms; event loop lag max ${Math.round(lagMax)} ms`);
  assert.ok(cold < 100, `cold first page ${cold} ms`);
  assert.ok(cold <= 2 * warm + 10, `cold ${cold} ms vs warm ${warm} ms`);
  assert.ok(coldFull <= 2 * warmFull + 20, `without a saved fold: cold ${coldFull} ms vs warm ${warmFull} ms`);
  // Batched at all (a single transaction would be one batch). The time bound is the server's
  // busy_timeout, past which a write fails: tighter bounds measured the disk (a shared CI runner took
  // 161 ms for one batch, a busy disk 2.9 s).
  assert.ok(batches >= 10, `moved in ${batches} batches`);
  assert.ok(batchMax < 5000, `longest batch ${batchMax} ms`);
  assert.ok(writeMax < 5000, `longest server write ${writeMax} ms`);
});
