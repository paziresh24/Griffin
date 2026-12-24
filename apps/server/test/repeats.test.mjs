// The copies a one-day bug stored (repeats.mjs) go; what a chat shows does not change.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { foldEvents } from "@griffin/timeline";
import { openStore } from "../src/db.mjs";
import { REPEATS_DONE, repeatsPause, repeatsStep } from "../src/repeats.mjs";

const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-repeats-"));
  const file = path.join(dir, "griffin.sqlite");
  const store = openStore(file);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const add = store.db.prepare("INSERT INTO events (chat_id, run_id, type, data, at) VALUES (?, ?, ?, ?, ?)");
  const put = (chat, run, type, data, at, times = 1) => {
    for (let i = 0; i < times; i += 1) add.run(chat, run, type, JSON.stringify(data), at);
  };
  return { file, store, put };
};
const BAD = "2026-12-18T07:00:00.";
const story = ({ store, put }) => {
  const chat = store.createChat({ title: "x" }).id;
  const run = store.startRun(chat);
  put(chat, null, "user", { text: "سؤال" }, "2026-12-17T10:00:00.000Z");
  put(chat, null, "note", { text: "a note twice" }, "2026-12-17T10:00:00.000Z", 2);
  put(chat, run, "run.started", { model: "m" }, `${BAD}001Z`);
  put(chat, run, "thinking", { text: "Node" }, `${BAD}002Z`, 2093);
  put(chat, run, "thinking", { text: " exporter label" }, `${BAD}003Z`, 2);
  put(chat, run, "text", { text: "ha" }, `${BAD}004Z`, 3); // may be real: the fold keeps it
  put(chat, run, "tool.done", { callId: "c", name: "t", result: { text: "same" } }, `${BAD}005Z`, 2);
  put(chat, run, "text", { text: "پایان" }, `${BAD}006Z`, 700);
  put(chat, run, "run.finished", { status: "finished" }, `${BAD}007Z`);
  put(chat, run, "text", { text: "after the window" }, "2026-12-21T00:00:00.000Z", 6);
  return chat;
};
const rowsOf = (store, chat) => store.db.prepare("SELECT type, COUNT(*) AS n FROM chat_events WHERE chat_id = ? GROUP BY type").all(chat).reduce((all, r) => ({ ...all, [r.type]: r.n }), {});

for (const limit of [500, 10_000]) {
  test(`copies keep their first and the chat folds to the same (steps of ${limit})`, (t) => {
    const all = setup(t);
    const chat = story(all);
    const before = foldEvents([...all.store.allEvents(chat)]);
    let steps = 0;
    for (let more = true; more; steps += 1) {
      assert.ok(steps < 50, "it ends");
      ({ more } = repeatsStep(all.store.db, { limit }));
    }
    assert.deepEqual(foldEvents([...all.store.allEvents(chat)]), before);
    assert.deepEqual(rowsOf(all.store, chat), { user: 1, note: 2, "run.started": 1, thinking: 2, text: 3 + 1 + 6, "tool.done": 2, "run.finished": 1 });
    assert.equal(repeatsStep(all.store.db, { limit }).dropped, 0, "done stays done");
  });
}

test("the worker cleans both files, drops snapshots of older folding code and marks itself done", async (t) => {
  const all = setup(t);
  const { file, store } = all;
  const [here, there] = [story(all), story(all)];
  store.db.exec(`INSERT INTO archive.events SELECT * FROM main.events WHERE chat_id = '${there}'; DELETE FROM main.events WHERE chat_id = '${there}'`);
  const snap = (chat, fold) => store.putTimelineSnap(chat, { fold, lastEventId: store.lastEventId(chat), jsonBytes: 1, body: Buffer.from("x") });
  snap(here, "now");
  snap(there, "old");
  const worker = new Worker(new URL("../src/repeats-worker.mjs", import.meta.url), { workerData: { file, fold: "now" } });
  t.after(() => worker.terminate());
  const step = () => new Promise((resolve, reject) => {
    worker.once("message", resolve).once("error", reject);
    worker.postMessage("step");
  });
  let last = { more: true };
  for (let i = 0; last.more && i < 100; i += 1) last = await step();
  assert.equal(last.error, undefined);
  assert.equal(last.more, false);
  assert.deepEqual(rowsOf(store, here), rowsOf(store, there));
  assert.equal(rowsOf(store, here).thinking, 2);
  assert.equal(store.getKv(REPEATS_DONE), 2 * (2092 + 1 + 699));
  assert.ok(store.getTimelineSnapMeta(here));
  assert.equal(store.getTimelineSnapMeta(there), null);
});

test("an install that never had them is done in one step", (t) => {
  const { store } = setup(t);
  assert.deepEqual({ ...repeatsStep(store.db), ms: 0 }, { more: false, dropped: 0, total: 0, ms: 0 });
});

test("a slow step waits long by day and less at night: its commits empty the server's kv cache", () => {
  assert.equal(repeatsPause(60, 12), 5000);
  assert.equal(repeatsPause(2000, 12), 18_000);
  assert.equal(repeatsPause(60, 3), 500);
  assert.equal(repeatsPause(2000, 3), 2000);
});
