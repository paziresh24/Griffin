import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createDesk } from "../src/integrations/desk.mjs";
import { createAccountChannel } from "../src/integrations/telegram-account.mjs";
import { threadInboundPrompt } from "../src/integrations/threads.mjs";

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-edit-test-"));
  const dbPath = path.join(dir, "griffin.db");
  const store = openStore(dbPath);
  return { store, dir };
}

test("threadInboundPrompt marks edited messages clearly without breaking normal prompts", () => {
  assert.equal(threadInboundPrompt({ name: "دیوید", text: "سلام", id: 42 }), "«دیوید» (#42): سلام");
  assert.equal(threadInboundPrompt({ name: "دیوید", text: "دستیار", id: 42, edited: true }), "«دیوید» (#42، ویرایش‌شده): دستیار");
  assert.equal(
    threadInboundPrompt({ name: "دیوید", text: "دستیار", id: 42, edited: true, lateMin: 3 }),
    "«دیوید» (#42، ویرایش‌شده، 3 دقیقه پیش وقتی در حال آپدیت بودی رسید): دستیار",
  );
});

test("desk.colleague replaces waiting batch item on edit and labels drained edits", async () => {
  const { store, dir } = tmpDb();
  try {
    const sent = [];
    const runner = {
      isActive: () => false,
      send: async (chatId, payload) => {
        sent.push({ chatId, ...payload });
        store.appendEvent(chatId, null, "user", { text: payload.text });
        return { delivered: "run" };
      },
    };
    let t = 1_700_000_000_000;
    let mchat = null;
    const desk = createDesk({
      store,
      runner,
      channels: () => ({}),
      motherChat: (_intId, _key, name) => (mchat ||= store.createChat({ title: "دیوید منتظری", caller: "mother:telegram" }).id),
      now: () => t,
      burstMs: 10_000,
      ownerQuietMs: 0,
    });

    const acc = store.createIntegration({
      kind: "telegram_account",
      name: "acc",
      secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }),
      settings: {},
    });
    const p0 = store.upsertPerson({
      integrationId: acc.id,
      externalId: "110940953",
      name: "دیوید منتظری",
      data: { platform: "telegram" },
    });
    const person = store.updatePerson(p0.id, { access: { watch: true, enabled: true } });

    // 1. Message arrives and waits in burst batch; edited before drain → replaced in place
    await desk.colleague(acc.id, "110940953", { person, name: "دیوید منتظری", text: "سرور مبین خطا میده", messageId: 100 });
    t += 1000;
    await desk.colleague(acc.id, "110940953", { person, name: "دیوید منتظری", text: "سرور آسیا خطا میده", messageId: 100, edited: true });
    t += 11_000;
    await desk.drain(t);

    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /«دیوید منتظری» \(#100، ویرایش‌شده\): سرور آسیا خطا میده/);
    assert.doesNotMatch(sent[0].text, /سرور مبین خطا میده/);

    // 2. After batch drained, a later edit triggers a fresh turn clearly labeled as edited
    t += 1000;
    await desk.colleague(acc.id, "110940953", { person, name: "دیوید منتظری", text: "سرور یزد خطا میده", messageId: 100, edited: true });
    t += 11_000;
    await desk.drain(t);

    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /«دیوید منتظری» \(#100، ویرایش‌شده\): سرور یزد خطا میده/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("telegram account handles EditedMessage, ignores reactions/duplicates and own edits", async () => {
  let newHandler;
  let editHandler;
  const outbox = [];
  const colleagueCalls = [];
  const ownerLines = [];
  const storedMessages = [];

  class FakeNewMessage {}
  class FakeEditedMessage {}

  const fakePerson = {
    id: "p1",
    external_id: "110940953",
    display_name: "دیوید منتظری",
    category: "team",
    access: { watch: true, enabled: true },
    history: [],
  };

  const fakeClient = {
    connect: async () => {},
    checkAuthorization: async () => true,
    getMe: async () => ({ id: 100, username: "owner" }),
    getEntity: async () => ({ id: 110940953n, firstName: "DAVID", lastName: "Montazeri", bot: false }),
    addEventHandler: (fn, filter) => {
      if (filter instanceof FakeEditedMessage) editHandler = fn;
      else newHandler = fn;
    },
    sendMessage: async (_to, { message }) => {
      outbox.push(message);
      return { id: 500 + outbox.length };
    },
    editMessage: async () => {},
    deleteMessages: async () => {},
    getDialogs: async () => [],
    getMessages: async () => [],
    disconnect: async () => {},
  };

  const load = async () => ({
    TelegramClient: function () { return fakeClient; },
    StringSession: function () {},
    NewMessage: FakeNewMessage,
    EditedMessage: FakeEditedMessage,
    CustomFile: function () {},
  });

  const desk = {
    colleague: async (_intId, _key, payload) => { colleagueCalls.push(payload); },
    ownerLine: (_intId, _key, payload) => { ownerLines.push(payload); },
    hasAskers: () => false,
  };

  const bridge = {
    desk,
    upsertPerson: async () => fakePerson,
    addPersonMessage: (_pid, msg) => {
      storedMessages.push(msg);
      fakePerson.history.push({ id: msg.externalMessageId, direction: msg.direction, text: msg.text, data: msg.data });
    },
    listPersons: () => [fakePerson],
    integration: () => ({ settings: {} }),
  };

  const channel = createAccountChannel({
    integration: { id: "acc", secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), settings: {} },
    bridge,
    load,
    log: {},
  });
  await channel.start();

  assert.equal(typeof newHandler, "function");
  assert.equal(typeof editHandler, "function");

  const nowSec = Math.floor(Date.now() / 1000);

  // 1. Original DM arrives
  await newHandler({ message: { id: 488854, out: false, chatId: 110940953n, message: "نظرت چیه گریفین؟", date: nowSec } });
  assert.equal(colleagueCalls.length, 1);
  assert.equal(colleagueCalls[0].edited, false);

  // 2. Reaction-only update (editDate missing) is ignored
  await editHandler({ message: { id: 488854, out: false, chatId: 110940953n, message: "نظرت چیه گریفین؟", date: nowSec } });
  assert.equal(colleagueCalls.length, 1);

  // 3. Real edit arrives with editDate and new text
  await editHandler({ message: { id: 488854, out: false, chatId: 110940953n, message: "نظرت چیه دستیار؟", date: nowSec, editDate: nowSec + 5 } });
  assert.equal(colleagueCalls.length, 2);
  assert.equal(colleagueCalls[1].edited, true);
  assert.equal(colleagueCalls[1].text, "نظرت چیه دستیار؟");
  assert.equal(storedMessages.at(-1).data.edited, true);

  // 4. Subsequent reaction on that already-edited message (same editDate & text) is ignored
  await editHandler({ message: { id: 488854, out: false, chatId: 110940953n, message: "نظرت چیه دستیار؟", date: nowSec, editDate: nowSec + 5 } });
  assert.equal(colleagueCalls.length, 2);

  // 5. Same text with a different editDate (e.g. post-restart reaction / no-op edit matching history) is ignored
  await editHandler({ message: { id: 488854, out: false, chatId: 110940953n, message: "نظرت چیه دستیار؟", date: nowSec, editDate: nowSec + 10 } });
  assert.equal(colleagueCalls.length, 2);

  // 6. Own channel.edit() marks messageId in sentByUs so its EditedMessage does not trigger ownerLine
  await channel.edit("110940953", 999, "متن اصلاح‌شده");
  await editHandler({ message: { id: 999, out: true, chatId: 110940953n, message: "متن اصلاح‌شده\n\n— گریفین", date: nowSec, editDate: nowSec + 15 } });
  assert.equal(ownerLines.length, 0);
});
