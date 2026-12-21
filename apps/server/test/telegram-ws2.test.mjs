import test from "node:test";
import assert from "node:assert/strict";
import { createBotChannel } from "../src/integrations/bots.mjs";

function bot(bridgeExtra = {}) {
  const sent = [];
  let nextId = 500;
  const api = {
    spec: { html: false },
    call: async (method, params) => {
      sent.push({ method, params });
      return { message_id: nextId++ };
    },
    downloadFile: async () => ({ data: Buffer.from("x"), path: "x" }),
  };
  const calls = [];
  const bridge = {
    integration: () => ({ settings: { pairedChats: ["100"] } }),
    receive: async (...a) => calls.push(["receive", ...a]),
    answerOwnerAsk: async (...a) => (calls.push(["answerOwnerAsk", ...a]), true),
    answer: async (...a) => (calls.push(["answer", ...a]), true),
    ownerAskCountFor: () => 2,
    ...bridgeExtra,
  };
  const channel = createBotChannel({ integration: { id: "bot-1", kind: "telegram_bot", settings: { pairedChats: ["100"] } }, api, bridge, log: {} });
  return { channel, sent, calls };
}

// 2026-12 audit (bots.mjs `!choice`): «2» sent as a reply to one question, with two open, was refused
// as ambiguous («چند سؤال باز است») instead of answering the question it replied to.
test("a number in reply to a question answers that question's option, even with several open", async () => {
  // The card → ask lookup is the manager's (askForCard, kept in the database).
  const { channel, sent, calls } = bot({ askForCard: (id, chat, messageId) => (messageId === 500 ? { askId: "ask-7", text: "کدام؟", options: ["الف", "ب"], title: "" } : null) });
  const q = await channel.deliver("100", { question: { question: "کدام؟", askId: "ask-7", options: [{ label: "الف" }, { label: "ب" }] } });
  await channel.handleUpdate({ message: { chat: { id: 100, type: "private" }, from: { id: 100 }, text: "2", reply_to_message: { message_id: q.message_id } } });
  const answered = calls.find((c) => c[0] === "answerOwnerAsk");
  assert.deepEqual(answered.slice(1, 4), ["bot-1", 1, "ask-7"]);
  assert.ok(!sent.some((s) => /چند سؤال باز است/.test(s.params?.text || "")));
});

// 2026-12 audit (manager.mjs ownBotChat): any paired private chat counted as the owner's own, so a
// colleague paired with the bot could list and move onto the owner's chats with /chats.
test("/chats opens only in the owner's own bot chat, not a colleague's paired one", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { openStore } = await import("../src/db.mjs");
  const { createIntegrations } = await import("../src/integrations/manager.mjs");
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ownbot-")), "db.sqlite"));
  store.createChat({ title: "گفتگوی خصوصی مالک" });
  const botRow = store.createIntegration({ kind: "telegram_bot", name: "b", secret: "t", settings: { pairedChats: ["111", "222"] } });
  const integrations = createIntegrations({ store, runner: { isActive: () => false }, asks: null, channelFactories: { telegram_bot: () => ({ kind: "telegram_bot", status: {}, start() {}, stop() {} }) }, log: {} });
  // No Telegram account to prove it by: the first paired private chat is his, a later one is not.
  assert.ok(integrations.bridge.chatMenu(botRow.id, "111").buttons?.length);
  assert.equal(integrations.bridge.chatMenu(botRow.id, "222").buttons, undefined);
  // With his account connected, only the proven id is his.
  store.createIntegration({ kind: "telegram_account", name: "a", secret: "{}", settings: { me: { id: "333" } } });
  assert.equal(integrations.bridge.chatMenu(botRow.id, "111").buttons, undefined);
  assert.ok(integrations.bridge.chatMenu(botRow.id, "333").buttons?.length);
});

test("a restart keeps the messages written meanwhile (no drop_pending_updates)", async () => {
  const calls = [];
  const api = {
    spec: { html: false },
    getMe: async () => ({ username: "b" }),
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === "setWebhook") return true;
      return true;
    },
  };
  const channel = createBotChannel({ integration: { id: "bot-9", kind: "telegram_bot", settings: {} }, api, bridge: { integration: () => ({ settings: {} }), saveSettings() {} }, webhookUrl: "https://x.example/hook", log: {} });
  await channel.start();
  const hook = calls.find((c) => c.method === "setWebhook");
  assert.equal(hook.params.drop_pending_updates, false);
  await channel.stop?.();
});
