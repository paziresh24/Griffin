import { test } from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../src/db.mjs";

test("events and held text finishing after their chat was deleted are dropped without a broadcast", () => {
  const store = openStore(":memory:", { coalesceMs: 60_000 });
  const chat = store.createChat({ title: "t" });
  const seen = [];
  store.bus.on("event", (id) => seen.push(id));
  store.deleteChat(chat.id);

  assert.doesNotThrow(() => store.appendEvent(chat.id, "run-x", "run.finished", { status: "finished" }));
  assert.doesNotThrow(() => store.appendEvent(chat.id, "run-x", "text", { text: "held until after deletion" }));
  assert.doesNotThrow(() => store.flushPendingEvents());
  assert.doesNotThrow(() => store.finishRun(chat.id, "run-x", "finished", null));
  assert.deepEqual(seen, []);
  assert.deepEqual([...store.allEvents(chat.id)], []);
  store.close();
});
