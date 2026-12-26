// A message resent under the page's client id (its answer was lost to a restart or a 502) is
// stored once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.mjs";
import { openStore } from "../src/db.mjs";
import { foldEvents } from "@griffin/timeline";

function setup(send) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-cid-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const calls = [];
  const runner = {
    isActive: () => false,
    activeCount: () => 0,
    send: async (chatId, input) => {
      calls.push(input);
      return send ? send(chatId, input, store) : (store.appendEvent(chatId, null, "user", { text: input.text, clientId: input.clientId }), { delivered: "run" });
    },
  };
  return { store, app: createApp({ store, runner }), calls };
}
const post = (app, url, body) => app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a resend with the same client id is answered without storing the message again", async () => {
  const { store, app, calls } = setup();
  const chat = store.createChat({ title: "t" });
  const first = await post(app, `/api/chats/${chat.id}/messages`, { text: "سلام", clientId: "abc-1" });
  assert.equal(first.status, 202);
  const again = await post(app, `/api/chats/${chat.id}/messages`, { text: "سلام", clientId: "abc-1" });
  assert.deepEqual(await again.json(), { delivered: "duplicate" });
  assert.equal(calls.length, 1);
  const { messages } = foldEvents(store.eventsAfter(chat.id));
  assert.deepEqual(messages.map((m) => m.clientId), ["abc-1"], "the timeline carries the id, so the page's bubble gives way");
  await post(app, `/api/chats/${chat.id}/messages`, { text: "دیگری", clientId: "abc-2" });
  assert.equal(calls.length, 2);
  assert.equal((await post(app, `/api/chats/${chat.id}/messages`, { text: "x", clientId: "bad id!" })).status, 202, "a malformed id is ignored, not refused");
});

test("a new chat's first message keeps the page's client id, so its bubble gives way there too", async () => {
  const { store, app } = setup();
  const created = await post(app, "/api/chats", { text: "سلام", clientId: "first-1" });
  assert.equal(created.status, 201);
  const { chat } = await created.json();
  assert.deepEqual(foldEvents(store.eventsAfter(chat.id)).messages.map((m) => m.clientId), ["first-1"]);
  const bad = await (await post(app, "/api/chats", { text: "سلام", clientId: "bad id!" })).json();
  assert.deepEqual(foldEvents(store.eventsAfter(bad.chat.id)).messages.map((m) => m.clientId ?? null), [null], "a malformed id is ignored, not refused");
});

test("a copy arriving while the first is in flight shares its answer", async () => {
  let release;
  const { store, app, calls } = setup(() => new Promise((resolve) => (release = () => resolve({ delivered: "run" }))));
  const chat = store.createChat({ title: "t" });
  const a = post(app, `/api/chats/${chat.id}/messages`, { text: "x", clientId: "same" });
  while (!release) await new Promise((r) => setTimeout(r, 2));
  const b = post(app, `/api/chats/${chat.id}/messages`, { text: "x", clientId: "same" });
  await new Promise((r) => setTimeout(r, 5));
  release();
  assert.equal((await a).status, 202);
  assert.deepEqual(await (await b).json(), { delivered: "duplicate" });
  assert.equal(calls.length, 1);
});

test("a message to an archived chat brings it back (the worktree sweep would stop its run)", async () => {
  const { store, app } = setup();
  const chat = store.createChat({ title: "t" });
  store.updateChat(chat.id, { archived: true });
  assert.equal((await post(app, `/api/chats/${chat.id}/messages`, { text: "ادامه" })).status, 202);
  assert.equal(store.getChat(chat.id).archived, 0);
});

test("the legacy runsOn field cannot change access outside the composer", async () => {
  const { store, app } = setup();
  const chat = store.createChat({ title: "t" });
  const patch = (body) => app.request(`/api/chats/${chat.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const runsOn of ["host", "container", null]) assert.equal((await patch({ runsOn })).status, 400);
  assert.equal(store.getChat(chat.id).runs_on, null);
});

test("only the last hour is searched for a resend: a long chat's older rows stay on the disk", () => {
  const { store } = setup();
  const chat = store.createChat({ title: "t" });
  store.appendEvent(chat.id, null, "user", { text: "old", clientId: "old-1" });
  assert.ok(store.userEventIdByClientId(chat.id, "old-1"), "nothing older marks the hour yet");
  const mark = store.appendEvent(chat.id, null, "usage", { usage: {} });
  store.db.prepare("UPDATE events SET at = ? WHERE id = ?").run(new Date(Date.now() - 2 * 3600_000).toISOString(), mark.id);
  store.appendEvent(chat.id, null, "user", { text: "new", clientId: "new-1" });
  assert.equal(store.userEventIdByClientId(chat.id, "old-1"), null);
  assert.ok(store.userEventIdByClientId(chat.id, "new-1"));
});
