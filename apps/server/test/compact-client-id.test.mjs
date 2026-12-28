import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { addTurn } from "../src/fork.mjs";

// A typed «/compact» never confirmed in the composer: its turn was stored without the composer's clientId
// and the chat looked as if nothing had happened (owner 2026-12-28).
test("a /compact turn keeps the composer's clientId, so the message it already shows is confirmed", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-compact-cid-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const chat = store.createChat({ title: "c" });
  addTurn(store, chat.id, "/compact", "در حال نوشتن خلاصه", { clientId: "cid-42" });
  assert.ok(store.userEventIdByClientId(chat.id, "cid-42"), "found by its clientId");
  const user = store.eventsAfter(chat.id).find((e) => e.type === "user");
  assert.equal(user.data.clientId, "cid-42");
  addTurn(store, chat.id, "x", "y");
  assert.equal(store.eventsAfter(chat.id).filter((e) => e.type === "run.finished").length, 2);
});
