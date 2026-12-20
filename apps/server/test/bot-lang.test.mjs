import test from "node:test";
import assert from "node:assert/strict";
import { createBotChannel, updateLang } from "../src/integrations/bots.mjs";

test("bot: a stranger's fixed replies follow their Telegram language; the owner's stay in the install's", async () => {
  const msg = (id, code) => ({ message: { message_id: 1, chat: { id }, from: { id, ...(code ? { language_code: code } : {}) }, text: "/start WRONG" } });
  const owner = (chat) => chat === "1";
  assert.equal(updateLang(msg(2, "en-US"), owner), "en");
  assert.equal(updateLang(msg(2, "fa"), owner), "fa");
  assert.equal(updateLang(msg(2, "de"), owner), undefined);
  assert.equal(updateLang(msg(2), owner), undefined);
  assert.equal(updateLang(msg(1, "en"), owner), undefined, "the owner: install default");
  assert.equal(updateLang({ callback_query: { from: { id: 3, language_code: "en" }, message: { chat: { id: 3 } } } }), "en");

  const sent = [];
  const api = { spec: { html: false }, call: async (method, params) => (sent.push(params.text), { message_id: sent.length }) };
  const bridge = { integration: () => ({ settings: { pairingCode: "CODE", pairedChats: [] } }), ownerSender: (_id, chat) => chat === "1" };
  const bot = createBotChannel({ integration: { id: "b1", kind: "bale_bot", settings: {} }, api, bridge, log: {} });
  await bot.handleUpdate(msg(2, "en"));
  await bot.handleUpdate(msg(1, "en"));
  assert.match(sent[0], /^This bot is private/);
  assert.match(sent[1], /^این ربات خصوصی است/, "the owner (install default fa) gets Persian");
});
