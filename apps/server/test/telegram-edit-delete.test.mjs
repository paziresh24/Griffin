import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccountTools } from "../src/integrations/telegram-account.mjs";

// Owner 2026-10-19: correcting a sent message means editing/deleting it, never a second message.
test("telegram_edit edits and telegram_delete revokes messages the account sent", async () => {
  const calls = [];
  const client = {
    getInputEntity: async (c) => ({ id: 1, c }),
    getEntity: async (c) => ({ id: 1, c, title: "X" }),
    editMessage: async (entity, opts) => calls.push(["edit", opts]),
    deleteMessages: async (entity, ids, opts) => calls.push(["delete", ids, opts]),
  };
  const tools = createAccountTools({ getClient: () => client });
  assert.ok(tools.telegram_edit && tools.telegram_delete);
  const edited = await tools.telegram_edit.execute({ chat: "123", messageId: 7, text: "درست شد" });
  const deleted = await tools.telegram_delete.execute({ chat: "123", messageIds: [8, 9] });
  assert.match(edited.content[0].text, /"edited":\s*true/);
  assert.match(deleted.content[0].text, /"deleted":\s*true/);
  assert.deepEqual(calls[0][1].message, 7);
  assert.deepEqual(calls[1].slice(1), [[8, 9], { revoke: true }]);
});

test("telegram_send resolves 'me' and 'Saved Messages' to self, never a dialog containing 'me'", async () => {
  const sentTo = [];
  const self = { id: 91499258n, self: true, firstName: "Owner" };
  const client = {
    getMe: async () => self,
    getPeerId: async (entity) => String(entity.id),
    getDialogs: async () => [
      { id: 111n, title: "Mehdi Salimian", entity: { id: 111n, title: "Mehdi Salimian" } },
      { id: 222n, title: "Ops Management", entity: { id: 222n, title: "Ops Management" } },
    ],
    sendMessage: async (entity, { message }) => (sentTo.push([String(entity.id), message]), { id: 42 }),
  };
  const tools = createAccountTools({ getClient: () => client });
  const r1 = JSON.parse((await tools.telegram_send.execute({ chat: "me", text: "note 1" })).content[0].text);
  const r2 = JSON.parse((await tools.telegram_send.execute({ chat: "Saved Messages", text: "note 2" })).content[0].text);
  assert.equal(r1.sent, true);
  assert.equal(r1.chat, "Saved Messages");
  assert.equal(r2.sent, true);
  assert.deepEqual(sentTo, [["91499258", "note 1"], ["91499258", "note 2"]]);
});

test("telegram_send refuses ambiguous substring matches and prefers exact title", async () => {
  const sentTo = [];
  const client = {
    getPeerId: async (entity) => String(entity.id),
    getDialogs: async () => [
      { id: 1n, title: "Ali", entity: { id: 1n, title: "Ali" } },
      { id: 2n, title: "Alireza", entity: { id: 2n, title: "Alireza" } },
      { id: 3n, title: "Mehdi Salimian", entity: { id: 3n, title: "Mehdi Salimian" } },
      { id: 4n, title: "Mehdi Rezaei", entity: { id: 4n, title: "Mehdi Rezaei" } },
    ],
    sendMessage: async (entity, { message }) => (sentTo.push([String(entity.id), message]), { id: 50 }),
  };
  const tools = createAccountTools({ getClient: () => client });
  const exact = JSON.parse((await tools.telegram_send.execute({ chat: "Ali", text: "hi" })).content[0].text);
  assert.equal(exact.sent, true);
  assert.deepEqual(sentTo, [["1", "hi"]]);
  const ambig = JSON.parse((await tools.telegram_send.execute({ chat: "Mehdi", text: "hi" })).content[0].text);
  assert.match(ambig.error, /multiple chats match/);
  assert.equal(sentTo.length, 1);
});
