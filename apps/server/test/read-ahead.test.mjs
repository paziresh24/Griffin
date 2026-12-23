// A cold fold's rows are read by a worker first, so the server's own reads find them in memory.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createReadAhead } from "../src/read-ahead.mjs";
import { createTimelineCache } from "../src/timeline-cache.mjs";

const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ahead-"));
  const file = path.join(dir, "griffin.sqlite");
  const store = openStore(file);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { file, store };
};

test("the worker answers for events and a snapshot, and starts again after it was idle", async (t) => {
  const { file, store } = setup(t);
  const chat = store.createChat({ title: "x" });
  for (let i = 0; i < 30; i += 1) store.appendEvent(chat.id, null, "user", { text: `m${i}` });
  const errors = [];
  const ahead = createReadAhead({ file, waitMs: 20_000, idleMs: 30, log: { error: (m) => errors.push(m) } });
  t.after(ahead.stop);
  const started = Date.now();
  await Promise.all([ahead.events(chat.id, 0, 10), ahead.snap(chat.id), ahead.events("no-such-chat", 0, 10)]);
  await new Promise((r) => setTimeout(r, 80));
  await ahead.events(chat.id, 5, 10);
  assert.ok(Date.now() - started < 15_000, "answered, not timed out");
  assert.deepEqual(errors, []);
});

test("a cold chat is read ahead page by page, a cached one is not; a broken worker holds nothing up", async (t) => {
  const { file, store } = setup(t);
  const chat = store.createChat({ title: "x" });
  for (let i = 0; i < 25; i += 1) store.appendEvent(chat.id, null, "user", { text: `m${i}` });
  const asked = [];
  const spy = { snap: async () => void asked.push("snap"), events: async (_id, after, limit) => void asked.push(`${after}+${limit}`) };
  const cache = createTimelineCache({ store, pageSize: 10, readAhead: spy });
  const first = store.eventsAfter(chat.id, 0, 25).map((e) => e.id);
  assert.equal((await cache.get(chat.id)).timeline.messages.length, 25);
  assert.deepEqual(asked, ["snap", "0+10", `${first[9]}+10`, `${first[19]}+10`]);
  store.appendEvent(chat.id, null, "user", { text: "new" });
  assert.equal((await cache.get(chat.id)).timeline.messages.length, 26);
  assert.equal(asked.length, 4, "only the new rows of a cached chat, straight from the database");

  const errors = [];
  const broken = createReadAhead({ file: path.join(path.dirname(file), "missing.sqlite"), log: { error: (m) => errors.push(m) } });
  t.after(broken.stop);
  const cold = createTimelineCache({ store, readAhead: broken });
  assert.equal((await cold.get(chat.id)).timeline.messages.length, 26);
  assert.equal(errors.length, 1);
});
