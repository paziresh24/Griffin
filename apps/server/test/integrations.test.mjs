import { DEFAULT_TZ } from "../src/jobs/cron.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAsks, ASK_TOOL } from "../src/asks.mjs";
import { openStore } from "../src/db.mjs";
import { createIntegrations } from "../src/integrations/manager.mjs";
import { coverageOwnerNote } from "../src/integrations/coverage.mjs";
import { answerStamp, chunk, liveStatusLine, markdownToPlain, markdownToTelegramHtml, withAgentFooter } from "../src/integrations/format.mjs";
import { createRunner } from "../src/runner.mjs";
import { seedExampleAgents } from "./fixture-agents.mjs";

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timeout");
};

// A Bot API server in memory: tests push updates; the bot's calls are recorded.
function fakeBotApi() {
  const calls = [];
  const queue = [];
  let waiter = null;
  const fetchImpl = async (url, init) => {
    const method = String(url).split("/").pop();
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body || "{}");
    if (String(url).includes("/botBAD")) return Response.json({ ok: false, description: "Unauthorized" }, { status: 401 });
    if (method === "getUpdates") {
      if (!queue.length) await new Promise((resolve) => { waiter = resolve; init.signal?.addEventListener("abort", resolve); });
      const updates = queue.splice(0);
      return Response.json({ ok: true, result: updates });
    }
    calls.push({ method, body });
    if (method === "getMe") return Response.json({ ok: true, result: { username: "griffin_test_bot", first_name: "Griffin" } });
    return Response.json({ ok: true, result: { message_id: calls.length } });
  };
  let id = 0;
  const push = (update) => { queue.push({ update_id: ++id, ...update }); waiter?.(); waiter = null; };
  return { fetchImpl, calls, push, sent: () => calls.filter((c) => /^send/.test(c.method)) };
}

function setup({ pendingWork, sendFiles, modelChoices, watched, ownerAskWaitMs } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-int-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  seedExampleAgents(store);
  // Same cycle-breaking holder as production (index.mjs): asks needs to tell integrations a
  // question closed, but integrations itself is built later (it takes asks as an argument).
  const integrationsHolder = { current: null };
  const asks = createAsks({ store, onSettled: (chatId, info) => integrationsHolder.current?.clearQuestion(chatId, info) });
  const bot = fakeBotApi();
  // Agent: asks a question when the message says "بپرس", otherwise answers and returns a file.
  const sdk = {
    async create(options) {
      return {
        agentId: "a1",
        async send(message, sendOptions) {
          const text = typeof message === "string" ? message : message.text;
          return {
            id: "r", supports: () => true, async cancel() {},
            async wait() {
              if (/بپرس/.test(text)) {
                const args = { question: "کدام کلاستر؟", options: [{ label: "پروداکشن" }, { label: "دی‌آر" }] };
                const call = { type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: ASK_TOOL, args } };
                await sendOptions.onDelta({ update: { type: "tool-call-started", callId: "q1", toolCall: call } });
                const result = await options.local.customTools[ASK_TOOL].execute(args);
                const answer = JSON.parse(result.content[0].text).answer;
                await sendOptions.onDelta({ update: { type: "tool-call-completed", callId: "q1", toolCall: { ...call, result: { status: "success", value: result } } } });
                await sendOptions.onDelta({ update: { type: "text-delta", text: `باشه، **${answer}**` } });
              } else {
                const mediaId = store.saveMedia({ chatId: store.listChats({ archived: false })[0].id, mimeType: "image/png", data: Buffer.from("png"), meta: {} });
                const summary = JSON.stringify({ title: "عکس", media: { mediaId, mimeType: "image/png", name: "a.png" } });
                const call = { type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: "show_media", args: {} } };
                await sendOptions.onDelta({ update: { type: "tool-call-completed", callId: "m1", toolCall: { ...call, result: { status: "success", value: { content: [{ text: { text: summary } }] } } } } });
                await sendOptions.onDelta({ update: { type: "text-delta", text: "| a | b |\n|---|---|\n| 1 | 2 |" } });
              }
              return { status: "finished" };
            },
          };
        },
      };
    },
  };
  const runner = createRunner({ store, sdk, log: {}, onCancel: (c) => asks.cancel(c), agentOptions: (chat) => ({ local: { customTools: { [ASK_TOOL]: asks.tool(chat.id) } } }) });
  const integrations = createIntegrations({ store, runner, asks, fetchImpl: bot.fetchImpl, pendingWork, sendFiles, modelChoices, watched, ownerAskWaitMs, log: {} });
  integrationsHolder.current = integrations;
  const cleanup = async () => {
    integrations.stopAll();
    // In-flight ask_owner delivers may still touch the store after stopAll.
    await new Promise((r) => setTimeout(r, 50));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { store, bot, integrations, runner, asks, cleanup, holder: integrationsHolder };
}

const msg = (chatId, text, extra = {}) => ({ message: { message_id: 1, chat: { id: chatId, first_name: "سارا" }, text, ...extra } });

test("bot: wrong token rejected; strangers ignored; pairing; message → run → answer and file back", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    await assert.rejects(integrations.addBot({ kind: "telegram_bot", token: "BAD" }), /Unauthorized/);
    const added = await integrations.addBot({ kind: "telegram_bot", token: "123:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    assert.equal(added.username, "griffin_test_bot");
    assert.match(added.pairingCode, /^[A-Z0-9]{8}$/);
    assert.equal(JSON.stringify(integrations.list()).includes("ABCDEFGHIJ"), false, "token never listed");

    bot.push(msg(555, "سلام"));
    bot.push(msg(555, "/start WRONGCODE"));
    await until(() => bot.sent().length === 1);
    assert.match(bot.sent()[0].body.text, /private|خصوصی/);
    assert.equal(store.listChats({ archived: false }).length, 0, "stranger created nothing");

    bot.push(msg(777, `/start ${added.pairingCode}`));
    await until(() => bot.sent().some((c) => /connected to Griffin|به گریفین وصل شد/.test(c.body.text || "")));
    assert.deepEqual(integrations.list()[0].paired, [{ id: "777", name: "سارا" }]);
    assert.equal(integrations.list()[0].pairingCode, null, "code is single-use");

    bot.push(msg(777, "عکس را نشان بده"));
    await until(() => bot.calls.some((c) => c.method === "sendPhoto"));
    const reply = bot.sent().findLast((c) => c.method === "sendMessage");
    assert.equal(reply.body.parse_mode, "HTML");
    assert.match(reply.body.text, /<pre>a │ b\n1 │ 2<\/pre>/);
    assert.match(reply.body.text, /⏱ [۰-۹]{2}:[۰-۹]{2} · [۰-۹]+ث/, "the owner's answer says when it came and how long it took");
    assert.equal(bot.calls.find((c) => c.method === "sendPhoto").body.chat_id, "777");
    assert.equal(store.listChats({ archived: false }).length, 1);
  } finally {
    await cleanup();
  }
});

test("bot: TELEGRAM_FILES off sends the answer's text and no file", async () => {
  const { bot, integrations, cleanup } = setup({ sendFiles: () => false });
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "123:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    bot.push(msg(777, `/start ${added.pairingCode}`));
    await until(() => bot.sent().some((c) => /وصل شد|connected to Griffin/.test(c.body.text || "")));
    bot.push(msg(777, "عکس را نشان بده"));
    await until(() => bot.sent().some((c) => c.method === "sendMessage" && /<pre>a │ b/.test(c.body.text || "")));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(bot.calls.some((c) => /^send(Photo|Document)$/.test(c.method)), false, "no file reached the messenger");
  } finally {
    await cleanup();
  }
});

test("bot: getUpdates Conflict becomes unavailable with Persian userMessage", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-conflict-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  seedExampleAgents(store);
  const asks = createAsks();
  const runner = createRunner({ store, sdk: { create: async () => ({ agentId: "a", send: async () => ({ id: "r", supports: () => true, cancel: async () => {}, wait: async () => ({ status: "finished" }) }) }) }, log: {}, agentOptions: () => ({}) });
  let polls = 0;
  const fetchImpl = async (url) => {
    const method = String(url).split("/").pop();
    if (method === "getMe") return Response.json({ ok: true, result: { username: "x_bot" } });
    if (method === "getUpdates") {
      polls += 1;
      return Response.json({ ok: false, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" }, { status: 409 });
    }
    return Response.json({ ok: true, result: {} });
  };
  const integrations = createIntegrations({ store, runner, asks, fetchImpl, log: {} });
  try {
    await integrations.addBot({ kind: "telegram_bot", token: "1:CONFLICTTOKENXXXXXXXXXXXX" });
    await until(() => integrations.list()[0]?.status?.state === "unavailable", 5000);
    const view = integrations.list()[0];
    assert.equal(view.status.state, "unavailable");
    assert.match(view.status.userMessage || "", /getUpdates|دریافت/);
    assert.ok(polls >= 1);
  } finally {
    integrations.stopAll();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bot: ask_owner becomes buttons; tapping one answers the waiting agent; /new starts a fresh chat", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "bale_bot", token: "999:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    bot.push(msg(42, `/start ${added.pairingCode}`));
    await until(() => bot.sent().length === 1);
    bot.push(msg(42, "بپرس"));
    await until(() => bot.sent().some((c) => c.body.reply_markup));
    const question = bot.sent().find((c) => c.body.reply_markup);
    assert.match(question.body.text, /کدام کلاستر/);
    assert.equal(question.body.parse_mode, undefined, "Bale gets plain text");
    assert.deepEqual(question.body.reply_markup.inline_keyboard.map((row) => row[0].text), ["پروداکشن", "دی‌آر"]);
    const cb = question.body.reply_markup.inline_keyboard[1][0].callback_data;
    assert.match(cb, /^a:[a-f0-9]+:1$/i, "button bound to ask id");

    bot.push({ callback_query: { id: "cb1", data: cb, from: { id: 42 }, message: { chat: { id: 42 } } } });
    await until(() => bot.sent().some((c) => /باشه، دی‌آر/.test(c.body.text || "")));

    const first = store.linkedChat(added.id, "42");
    bot.push(msg(42, "/new"));
    await until(() => bot.sent().some((c) => /New chat started|گفتگوی تازه شروع شد/.test(c.body.text || "")));
    assert.equal(store.linkedChat(added.id, "42"), null);
    assert.ok(store.getChat(first), "old chat kept");
  } finally {
    await cleanup();
  }
});

// The owner can answer a question with free text, not only one of the offered options.
test("bot: a reply to the question message answers it in the sender's own words", async () => {
  const { bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "bale_bot", token: "999:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    bot.push(msg(42, `/start ${added.pairingCode}`));
    await until(() => bot.sent().length === 1);
    bot.push(msg(42, "بپرس"));
    await until(() => bot.sent().some((c) => c.body.reply_markup));
    const question = bot.sent().find((c) => c.body.reply_markup);
    assert.match(question.body.text, /ریپلای کن و جواب خودت را بنویس/);
    const questionId = bot.calls.indexOf(question) + 1; // the fake's message_id
    bot.push(msg(42, "هیچ‌کدام؛ گزینهٔ دیگر", { from: { id: 42 }, reply_to_message: { message_id: questionId } }));
    await until(() => bot.sent().some((c) => /باشه، هیچ‌کدام؛ گزینهٔ دیگر/.test(c.body.text || "")));
    assert.ok(bot.sent().some((c) => /گرفتم|Got it/.test(c.body.text || "")));
  } finally {
    await cleanup();
  }
});

test("coverage ask buttons stay bound to their own chat", async () => {
  const { parseAskCallback } = await import("../src/integrations/bots.mjs");
  const { COVERAGE_CALLER } = await import("../src/integrations/coverage.mjs");
  const { store, bot, integrations, runner, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "111:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.createIntegration({
      kind: "telegram_account",
      name: "acc",
      secret: "{}",
      settings: { me: { id: "5781", name: "Owner" } },
    });
    const peerA = store.createChat({ title: "/agent · A", mode: "agent", caller: COVERAGE_CALLER });
    const peerB = store.createChat({ title: "/agent · B", mode: "agent", caller: COVERAGE_CALLER });
    store.linkChat(added.id, "1001", peerA.id);
    store.linkChat(added.id, "1002", peerB.id);
    store.updateIntegration(added.id, {
      settings: {
        pairedChats: ["5781", "1001", "1002"],
        pairedNames: { 5781: "Owner", 1001: "Rad", 1002: "Team C" },
        username: "griffinops_bot",
        coverage: {
          1001: { name: "Rad", chatId: peerA.id, startedAt: new Date().toISOString() },
          1002: { name: "Team C", chatId: peerB.id, startedAt: new Date().toISOString() },
        },
      },
    });

    const ask = (chatId, q) => store.appendEvent(chatId, "r", "ask.pending", { question: q, options: [{ label: "بله" }, { label: "خیر" }] });
    ask(peerA.id, "تأیید کار احمدی؟");
    ask(peerB.id, "تأیید کار نوری؟");
    await until(() => bot.sent().filter((c) => c.body.reply_markup && /از گفتگو/.test(c.body.text || "")).length >= 2);

    const questions = bot.sent().filter((c) => c.body.reply_markup && /از گفتگو/.test(c.body.text || ""));
    const ente = questions.find((c) => /احمدی/.test(c.body.text));
    const sali = questions.find((c) => /نوری/.test(c.body.text));
    assert.ok(ente && sali);
    const enteCb = ente.body.reply_markup.inline_keyboard[0][0].callback_data;
    const saliCb = sali.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.notEqual(parseAskCallback(enteCb).askId, parseAskCallback(saliCb).askId);
    assert.equal(integrations.bridge.openOwnerAskCount(), 2);

    // With two open asks, a bare number must not guess which chat.
    assert.equal(await integrations.bridge.answerOwnerAsk(added.id, 0, null, { senderId: "5781" }), false);
    assert.equal(integrations.bridge.openOwnerAskCount(), 2);

    const enteAsk = parseAskCallback(enteCb);
    assert.equal(await integrations.bridge.answerOwnerAsk(added.id, enteAsk.index, enteAsk.askId, { senderId: "5781" }), true);
    assert.equal(integrations.bridge.openOwnerAskCount(), 1);

    const saliAsk = parseAskCallback(saliCb);
    assert.equal(await integrations.bridge.answerOwnerAsk(added.id, saliAsk.index, saliAsk.askId, { senderId: "5781" }), true);
    assert.equal(integrations.bridge.openOwnerAskCount(), 0);

    await runner.cancel(peerA.id).catch(() => {});
    await runner.cancel(peerB.id).catch(() => {});
  } finally {
    await cleanup();
  }
});

test("answer stamp: install clock and duration, nothing without an end time", () => {
  const hm = (iso) => new Intl.DateTimeFormat("fa-IR", { timeZone: DEFAULT_TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
  assert.equal(answerStamp({ startedAt: "2026-09-24T06:04:16Z", endedAt: "2026-09-24T06:04:39Z" }), `⏱ ${hm("2026-09-24T06:04:39Z")} · ۲۳ث`);
  assert.equal(answerStamp({ startedAt: "2026-09-24T06:00:00Z", endedAt: "2026-09-24T06:02:05Z" }), `⏱ ${hm("2026-09-24T06:02:05Z")} · ۲د ۵ث`);
  assert.equal(answerStamp({ endedAt: "2026-09-24T06:04:39Z" }), `⏱ ${hm("2026-09-24T06:04:39Z")}`);
  assert.equal(answerStamp({ startedAt: "2026-09-24T06:04:16Z" }), "");
});

test("formatting", () => {
  assert.equal(markdownToTelegramHtml("**فروش** `169` <x>"), "<b>فروش</b> <code>169</code> &lt;x&gt;");
  assert.equal(markdownToPlain("**a** [b](https://x.y)"), "a b (https://x.y)");
  assert.deepEqual(chunk("a".repeat(10), 4).map((p) => p.length), [4, 4, 2]);
  assert.equal(liveStatusLine({ type: "run.started" }), "شروع کار…");
  assert.equal(liveStatusLine({ type: "tool.started", data: { name: "kube_logs", args: { cluster: "prod", pod: "x" } } }), "خواندن لاگ: prod · x");
  assert.equal(liveStatusLine({ type: "tool.started", data: { name: "ask_owner" } }), "منتظر تأیید Owner");
  assert.equal(
    liveStatusLine({
      type: "tool.started",
      data: { name: "ask_agent", args: { agent: "platform", request: "فضای آزاد دیسک ۱" } },
    }),
    "platform در حال انجام فضای آزاد دیسک ۱…",
  );
  assert.equal(liveStatusLine({ type: "text.delta" }), null);
  assert.equal(liveStatusLine({ type: "tool.started", data: { name: "ask_requester" } }), null, "the question is its own message");
  assert.equal(liveStatusLine({ type: "tool.started", data: { name: "some_internal_tool", args: { cluster: "c1" } } }), "در حال کار…", "never a raw tool name");
  assert.match(withAgentFooter("سلام"), /سلام\n\n— گریفین$/);
  assert.equal(withAgentFooter(withAgentFooter("سلام")), withAgentFooter("سلام"));
  assert.equal(withAgentFooter("سلام\n\n— گریفین"), "سلام\n\n— گریفین");
  assert.equal(withAgentFooter("سلام\n\n— گریفین (یادداشت داخلی)"), "سلام\n\n— گریفین");
});

test("telegram account: live status edits one line then deletes before final", async () => {
  const { createAccountChannel } = await import("../src/integrations/telegram-account.mjs");
  const outbox = [];
  const edits = [];
  const deletes = [];
  let nextId = 800;
  const fakeClient = {
    connect: async () => {}, checkAuthorization: async () => true, getMe: async () => ({ id: 100, username: "owner" }),
    addEventHandler: () => {},
    sendMessage: async (to, { message }) => { const id = ++nextId; outbox.push({ to: String(to), message, id }); return { id }; },
    editMessage: async (to, { message, text }) => { edits.push({ to: String(to), id: message, text }); },
    deleteMessages: async (to, ids) => { deletes.push({ to: String(to), ids: [...ids] }); },
    getEntity: async (x) => x,
    getDialogs: async () => [],
    getMessages: async () => [],
    disconnect: async () => {},
  };
  const load = async () => ({ TelegramClient: function () { return fakeClient; }, StringSession: function () {}, NewMessage: function () {}, CustomFile: function () {} });
  const bridge = {
    receive: async () => {}, answer: async () => false, answerOwnerAsk: async () => false,
    isCovered: () => false, coverageName: () => null, startCoverage: async () => ({}), endCoverage: async () => null,
  };
  const channel = createAccountChannel({ integration: { id: "acc", secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), settings: {} }, bridge, load, log: {} });
  await channel.start();

  await channel.deliver("55", { status: "شروع کار…" });
  assert.match(outbox.at(-1).message, /⏳ شروع کار/);
  const statusId = outbox.at(-1).id;

  await channel.deliver("55", { status: "خواندن لاگ: prod" });
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, statusId);
  assert.match(edits[0].text, /خواندن لاگ/);
  assert.equal(outbox.filter((m) => m.to === "55").length, 1, "status stays one message");

  await channel.deliver("55", { text: "کار انجام شد." });
  assert.deepEqual(deletes[0]?.ids, [statusId]);
  assert.ok(outbox.some((m) => /کار انجام شد\./.test(m.message) && /گریفین/.test(m.message)));
});

test("telegram account tools: read, and send directly to the named chat", async () => {
  const { createAccountTools } = await import("../src/integrations/telegram-account.mjs");
  const sent = [];
  const client = {
    getDialogs: async () => [{ id: 1n, title: "آلارم‌های گریفین", isChannel: true, isGroup: true, entity: { username: "alerts" }, unreadCount: 3, date: 1789400000 }],
    getMessages: async (_entity, opts) => [{ id: 9, date: 1789400000, message: "disk full", sender: { firstName: "بات" }, media: null }].slice(0, opts.limit),
    sendMessage: async (entity, { message }) => { sent.push({ entity, message }); return { id: 10 }; },
    getEntity: async () => ({ title: "x" }),
  };
  const tools = createAccountTools({ getClient: () => client });
  const parse = (r) => JSON.parse(r.content[0].text);

  assert.equal(parse(await tools.telegram_dialogs.execute({ query: "آلارم" })).dialogs[0].type, "supergroup");
  const read = parse(await tools.telegram_read.execute({ chat: "آلارم", limit: 5 }));
  assert.equal(read.chat, "آلارم‌های گریفین");
  assert.equal(read.messages[0].text, "disk full");

  const done = parse(await tools.telegram_send.execute({ chat: "آلارم", text: "دیسک پاک شد" }));
  assert.equal(done.sent, true);
  assert.equal(done.chat, "آلارم‌های گریفین");
  assert.deepEqual(sent.map((s) => s.message), ["دیسک پاک شد"]);

  const none = createAccountTools({ getClient: () => null });
  assert.match(parse(await none.telegram_read.execute({ chat: "x" })).error, /no Telegram account/);
});

test("telegram account: Saved Messages bridge ignores its own replies and maps numbered answers", async () => {
  const { createAccountChannel } = await import("../src/integrations/telegram-account.mjs");
  let handler;
  const outbox = [];
  const fakeClient = {
    connect: async () => {}, checkAuthorization: async () => true, getMe: async () => ({ id: 100, username: "owner" }),
    addEventHandler: (fn) => { handler = fn; },
    sendMessage: async (_to, { message }) => { outbox.push(message); return { id: 500 + outbox.length }; },
    editMessage: async () => {},
    deleteMessages: async () => {},
    getDialogs: async () => [],
    getMessages: async () => [],
    disconnect: async () => {},
  };
  const load = async () => ({ TelegramClient: function () { return fakeClient; }, StringSession: function () {}, NewMessage: function () {}, CustomFile: function () {} });
  const received = [];
  const answers = [];
  const bridge = {
    receive: async (...a) => received.push(a),
    answer: async (id, chat, index) => { answers.push(index); return index === 0; },
    answerOwnerAsk: async () => false,
    isCovered: () => false,
    coverageName: () => null,
    startCoverage: async () => ({}),
    endCoverage: async () => null,
  };
  const channel = createAccountChannel({ integration: { id: "acc", secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), settings: {} }, bridge, load, log: {} });
  await channel.start();
  assert.equal(channel.status.state, "polling");

  await handler({ message: { out: true, chatId: 100n, id: 1, message: "گریفین فروش امروز؟" } });
  await handler({ message: { out: true, chatId: 200n, id: 2, message: "to someone else" } });
  await handler({ message: { out: false, chatId: 100n, id: 3, message: "incoming" } });
  await handler({ message: { out: true, chatId: 100n, id: 4, message: "یک یادداشت خصوصی" } }); // no trigger → ignored
  assert.deepEqual(received.map((r) => r[2].text), ["فروش امروز؟"]); // trigger stripped

  await channel.deliver("me", { question: { question: "کدام؟", options: [{ label: "الف" }, { label: "ب" }] } });
  assert.ok(outbox.some((m) => /🤖 ❓ کدام؟\n\n1\. الف\n2\. ب/.test(m)), "question delivered with numbered options");
  await handler({ message: { out: true, chatId: 100n, id: 501, message: outbox.at(-1) } });
  assert.equal(received.length, 1, "own reply not treated as a prompt");
  await handler({ message: { out: true, chatId: 100n, id: 7, message: "1" } });
  assert.deepEqual(answers, [0]);
  assert.equal(received.length, 1);
});

test("Saved Messages: acts only when called by name; leaves notes and passwords alone", async () => {
  const { callToGriffin } = await import("../src/integrations/telegram-account.mjs");
  assert.equal(callToGriffin("گریفین فروش امروز چقدر بود؟"), "فروش امروز چقدر بود؟");
  assert.equal(callToGriffin("griffin وضعیت کلاستر"), "وضعیت کلاستر");
  assert.equal(callToGriffin("@گریفین: دیسک ۱"), "دیسک ۱");
  assert.equal(callToGriffin("گریفین وضعیت کلاستر"), "وضعیت کلاستر");
  assert.equal(callToGriffin("گریف دیسک ۱"), "دیسک ۱");
  assert.equal(callToGriffin("/ask رمز دیتابیس"), "رمز دیتابیس");
  assert.equal(callToGriffin(". لاگ پاد"), "لاگ پاد");
  // untouched: plain notes and secrets
  assert.equal(callToGriffin("WEdKQDISfJLIVXAVoylQXYRZXR2uHu7E"), null);
  assert.equal(callToGriffin("یادداشت: فردا جلسه ساعت ۱۰"), null);
  assert.equal(callToGriffin("گریف"), null, "name with no request is ignored");
  assert.equal(callToGriffin("گریفین"), null, "griffin name alone is ignored");
});

test("owner web-chat ask_owner (no messenger link) is pushed to the Owner's bot", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "222:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    // A bot paired with the Owner's numeric id, no chat linked to any messenger.
    store.updateIntegration(added.id, {
      settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "griffinops_bot" },
    });
    const chat = store.createChat({ title: "chat", mode: "agent", caller: "owner", agent: "griffin" });
    store.appendEvent(chat.id, "r", "ask.pending", { question: "PVC را حذف کنم؟", options: [{ label: "بله" }, { label: "خیر" }] });
    await until(() => bot.sent().some((c) => c.body.reply_markup && /PVC را حذف کنم/.test(c.body.text || "")));
    assert.equal(integrations.bridge.openOwnerAskCount(), 1);
    const sent = bot.sent().find((c) => /PVC را حذف کنم/.test(c.body.text || ""));
    assert.equal(String(sent.body.chat_id), "777");
  } finally {
    await cleanup();
  }
});

// A question inside a chain an external agent started is still the owner's to answer: it must
// reach their Telegram (nobody may have a browser tab open), tagged with who is asking. Only a
// clarification the agent marked audience:"requester" stays with the requester.
test("a peer's chain asks the Owner in Telegram; a clarification does not", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "333:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, {
      settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "griffinops_bot" },
    });
    store.createPeerUser({ id: "reza-amini", label: "آقای رضایی" });
    const chat = store.createChat({ title: "peer", caller: "peer:reza-amini", agent: "griffin" });

    store.appendEvent(chat.id, "r", "ask.pending", { question: "دسترسی VPN صادر شود؟", options: [{ label: "بله" }, { label: "نه" }] });
    await until(() => bot.sent().some((c) => /دسترسی VPN صادر شود/.test(c.body.text || "")));
    const sent = bot.sent().find((c) => /دسترسی VPN صادر شود/.test(c.body.text || ""));
    assert.equal(String(sent.body.chat_id), "777");
    assert.match(sent.body.text, /آقای رضایی/, "the owner sees whose request it is");

    const before = bot.sent().length;
    store.appendEvent(chat.id, "r", "ask.pending", { question: "کدام کلاستر؟", options: [{ label: "پروداکشن" }], audience: "requester" });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(bot.sent().length, before, "a clarification for the requester is not pushed to the Owner");
  } finally {
    await cleanup();
  }
});

test("answering an ask_owner from the UI deletes the mirrored Telegram question; only open ones stay", async () => {
  const { store, bot, integrations, asks, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "333:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, {
      settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "griffinops_bot" },
    });
    const chat = store.createChat({ title: "chat", mode: "agent", caller: "owner", agent: "griffin" });
    // Simulated ask_owner tool call actually waiting, as the SDK would set up mid-run.
    const pending = asks.tool(chat.id).execute({ question: "PVC را حذف کنم؟", options: [{ label: "بله" }, { label: "خیر" }] });
    await until(() => bot.sent().some((c) => c.body.reply_markup && /PVC را حذف کنم/.test(c.body.text || "")));
    // fakeBotApi answers every non-getUpdates call with { message_id: calls.length } (1-based) —
    // recover the id it assigned to the question message from its position in the call log.
    const sentCallIndex = bot.calls.findIndex((c) => c.method === "sendMessage" && /PVC را حذف کنم/.test(c.body.text || ""));
    const assignedMessageId = sentCallIndex + 1;

    await until(() => asks.isWaiting(chat.id));

    // Owner answers from the web UI (this is what POST /api/chats/:id/answer does).
    assert.equal(asks.answer(chat.id, { answer: "بله", selected: ["بله"] }), true);
    await pending;

    // The message stays, minus its buttons, so the owner can see their tap landed — and so a
    // question sent before a restart can never look answerable again.
    await until(() => bot.calls.some((c) => c.method === "editMessageText" && /پاسخ: بله/.test(c.body.text || "")));
    const closed = bot.calls.find((c) => c.method === "editMessageText" && /پاسخ: بله/.test(c.body.text || ""));
    assert.match(closed.body.text, /PVC را حذف کنم/, "the question stays readable above the answer");
    assert.equal(String(closed.body.chat_id), "777");
    assert.equal(closed.body.message_id, assignedMessageId);
    assert.deepEqual(closed.body.reply_markup.inline_keyboard, []);
    assert.equal(integrations.bridge.openOwnerAskCount(), 0, "no longer open once answered from the UI");

    // And a restart leaves nothing tappable behind.
    store.appendEvent(chat.id, "r2", "ask.pending", { question: "یکی دیگر؟", options: [{ label: "بله" }] });
    await until(() => bot.sent().some((c) => /یکی دیگر/.test(c.body.text || "")));
    const swept = await integrations.sweepStaleAsks();
    assert.equal(swept, 1);
    assert.ok(bot.calls.some((c) => c.method === "editMessageText" && /دیگر باز نیست/.test(c.body.text || "")));
  } finally {
    await cleanup();
  }
});

// A colleague, 2026-10-24: «وقتی دارم اینجا کار می‌کنم چرا باید سؤالاتش رو بره توی سیو مسیج تلگرام بپرسه؟»
test("a question in a chat open in the browser waits there; Telegram gets it only if it stays open", async () => {
  const open = new Set();
  const { store, bot, integrations, asks, cleanup } = setup({ watched: (id) => open.has(id), ownerAskWaitMs: 150 });
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "555:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, { settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "platformops_bot" } });
    const chat = store.createChat({ title: "chat", mode: "agent", caller: "owner", agent: "griffin" });
    open.add(chat.id);
    const asked = (re) => bot.sent().some((c) => re.test(c.body.text || ""));

    // Answered in the page within the wait: nothing goes to Telegram.
    const first = asks.tool(chat.id).execute({ question: "پایگاه داده شرق را ری‌استارت کنم؟", options: [{ label: "الف" }, { label: "ب" }] });
    await until(() => asks.isWaiting(chat.id));
    assert.equal(asks.answer(chat.id, { answer: "الف", selected: ["الف"] }), true);
    await first;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(asked(/پایگاه داده شرق/), false, "an answered question never reaches Telegram");

    // Left open past the wait: it reaches Telegram after all.
    const second = asks.tool(chat.id).execute({ question: "کش آروان پاک شود؟", options: [{ label: "الف" }] });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(asked(/کش آروان/), false, "not at once while the page is open");
    await until(() => asked(/کش آروان/));
    asks.answer(chat.id, { answer: "الف", selected: ["الف"] });
    await second;

    // Nobody looking: at once, as before.
    open.delete(chat.id);
    const third = asks.tool(chat.id).execute({ question: "گزارش هفتگی ارسال شود؟", options: [{ label: "الف" }] });
    await until(() => asked(/گزارش هفتگی/));
    asks.answer(chat.id, { answer: "الف", selected: ["الف"] });
    await third;
  } finally {
    await cleanup();
  }
});

// A delegated child's question is mirrored onto the root chat by asks; only that copy may reach
// Telegram. Delivering the child's own tool.started too sent every question twice (2026-09-22).
test("a delegated child's question reaches the Owner once, under the root requester", async () => {
  const { store, bot, integrations, asks, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "444:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, {
      settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "griffin_ops_bot" },
    });
    store.createPeerUser({ id: "ali-ahmadi", label: "آقای احمدی" });
    const root = store.createChat({ title: "peer", caller: "peer:ali-ahmadi", agent: "griffin" });
    const child = store.createChat({ title: "child", caller: "griffin", agent: "platform", parentChatId: root.id });
    assert.equal(store.rootChatId(child.id), root.id);

    store.appendEvent(child.id, "r", "tool.started", { name: "ask_owner", args: { question: "روتر را بخوانم؟", options: [{ label: "بله" }, { label: "نه" }] } });
    const pending = asks.tool(child.id).execute({ question: "روتر را بخوانم؟", options: [{ label: "بله" }, { label: "نه" }] });
    await until(() => bot.sent().some((c) => /روتر را بخوانم/.test(c.body.text || "")));
    await new Promise((r) => setTimeout(r, 120));
    const copies = bot.sent().filter((c) => /روتر را بخوانم/.test(c.body.text || ""));
    assert.equal(copies.length, 1, "one message per question");
    assert.match(copies[0].body.text, /آقای احمدی/);
    assert.doesNotMatch(copies[0].body.text, /از مسیر «griffin»/);

    assert.equal(await integrations.bridge.answerOwnerAsk(added.id, 0, null, { senderId: "777" }), true);
    assert.deepEqual(JSON.parse((await pending).content[0].text).answer, "بله");

    // A guard approval raised inside the child keeps its yes/no buttons on the way up.
    const confirm = asks.confirm(child.id, { question: "روتر: کار دوم؟" });
    await until(() => bot.sent().some((c) => /کار دوم/.test(c.body.text || "")));
    const approval = bot.sent().find((c) => /کار دوم/.test(c.body.text || ""));
    assert.equal(approval.body.reply_markup?.inline_keyboard?.length, 2);
    assert.equal(await integrations.bridge.answerOwnerAsk(added.id, 1, null, { senderId: "777" }), true);
    assert.equal((await confirm).answer, "نه");
  } finally {
    await cleanup();
  }
});

// Owner 2026-09-23: «پیام خودکار رو خاموش کن» — Griffin no longer answers colleagues' signed
// assistants from the owner's account unless settings.autoReplyAgents is turned on.
test("telegram account: assistant-signed DMs are answered only when autoReplyAgents is on", async () => {
  const { createAccountChannel } = await import("../src/integrations/telegram-account.mjs");
  let handler;
  const fakeClient = {
    connect: async () => {}, checkAuthorization: async () => true, getMe: async () => ({ id: 100, username: "owner" }),
    addEventHandler: (fn) => { handler = fn; },
    sendMessage: async () => ({ id: 900 }), editMessage: async () => {}, deleteMessages: async () => {},
    getDialogs: async () => [], getMessages: async () => [], getEntity: async () => ({ firstName: "Maryam" }), disconnect: async () => {},
  };
  const load = async () => ({ TelegramClient: function () { return fakeClient; }, StringSession: function () {}, NewMessage: function () {}, CustomFile: function () {} });
  const settings = {};
  const peerCalls = [];
  const person = { id: "p1", display_name: "Maryam", access: { peerAgent: { user: "maryam-karimi" } } };
  const bridge = {
    integration: () => ({ settings }),
    upsertPerson: async () => person,
    addPersonMessage: () => {},
    receive: async () => {}, answer: async () => false, answerOwnerAsk: async () => false,
    isCovered: () => false, coverageName: () => null, startCoverage: async () => ({}), endCoverage: async () => null,
    bindPeerAgentPerson: async () => ({ user: "maryam-karimi", created: false }),
    receivePeerAgent: async (...a) => peerCalls.push(a),
  };
  const channel = createAccountChannel({ integration: { id: "acc", secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), settings: {} }, bridge, load, log: {} });
  await channel.start();
  const signed = { out: false, chatId: 42n, peerId: { userId: 42n }, id: 11, message: "سلام سارا، لاگ n8n رو می‌خوام\n— دستیار هوشمند مریم کریمی (پیام خودکار)" };

  await handler({ message: signed });
  assert.equal(peerCalls.length, 0, "off by default: no automatic reply");

  settings.autoReplyAgents = true;
  await handler({ message: { ...signed, id: 12 } });
  assert.equal(peerCalls.length, 1, "on: answered agent-to-agent");
});

// In a colleague's linked Telegram chat, approvals went nowhere (the bridge read
// tool.started, which streaming providers log with empty args) and ask_requester was never delivered.
test("in a colleague's linked chat, approval goes to the Owner's bot and a clarification to the colleague", async () => {
  const { store, bot, integrations, asks, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "555:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, {
      settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "griffin_ops_bot" },
    });
    store.createPeerUser({ id: "maryam-karimi", label: "مریم کریمی" });
    const chat = store.createChat({ title: "peer", caller: "peer:maryam-karimi", agent: "griffin" });
    store.linkChat(added.id, "10000004", chat.id);

    asks.tool(chat.id).execute({ question: "دسترسی n8n بدهم؟", options: [{ label: "بله" }, { label: "نه" }] });
    await until(() => bot.sent().some((c) => /دسترسی n8n بدهم/.test(c.body.text || "")));
    const approval = bot.sent().find((c) => /دسترسی n8n بدهم/.test(c.body.text || ""));
    assert.equal(String(approval.body.chat_id), "777", "the approval reaches the Owner, not the colleague");

    asks.answer(chat.id, { answer: "بله", selected: ["بله"] });
    asks.requesterTool(chat.id).execute({ question: "ایمیلت چیه؟" });
    await until(() => bot.sent().some((c) => /ایمیلت چیه/.test(c.body.text || "")));
    const clarify = bot.sent().find((c) => /ایمیلت چیه/.test(c.body.text || ""));
    assert.equal(String(clarify.body.chat_id), "10000004", "the clarification reaches the colleague");
  } finally {
    await cleanup();
  }
});

test("a colleague on the team roster is marked team on first contact", async () => {
  const { store, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "666:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, { settings: { teamRoster: ["Alice Example", "@bob_x"] } });
    assert.equal(integrations.bridge.upsertPerson(added.id, "333", { name: "Bob", username: "bob_x" }).category, "team", "@username entries match too");
    assert.equal(integrations.bridge.upsertPerson(added.id, "111", { name: "Alice Example" }).category, "team");
    assert.equal(integrations.bridge.upsertPerson(added.id, "222", { name: "Random Person" }).category, "unclassified");
  } finally {
    await cleanup();
  }
});

test("unwrapBrackets strips a reply wrapped whole in [ … ] and nothing else", async () => {
  const { unwrapBrackets } = await import("../src/integrations/manager.mjs");
  assert.equal(unwrapBrackets("[چیزی باز نیست. — گریفین]"), "چیزی باز نیست. — گریفین");
  assert.equal(unwrapBrackets("[NO_REPLY]"), "[NO_REPLY]");
  assert.equal(unwrapBrackets("[a] و [b]"), "[a] و [b]");
  assert.equal(unwrapBrackets("متن عادی"), "متن عادی");
});

// 2026-10-06: cancelling a stale run in a colleague's bot chat sent it «⏹ متوقف شد — گریفین».
test("a cancelled run says nothing to a colleague; the owner still sees it stopped", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "555:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, { settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "owner_bot" } });
    const run = (chat, status) => {
      const runId = store.startRun(chat.id);
      store.appendEvent(chat.id, runId, "run.started", {});
      store.appendEvent(chat.id, runId, "text", { text: "نیمه‌کاره" });
      store.finishRun(chat.id, runId, status, null);
      store.appendEvent(chat.id, runId, "run.finished", { status });
    };
    const peer = store.createChat({ title: "peer", caller: "peer:sara-karimi", agent: "griffin" });
    store.linkChat(added.id, "10000005", peer.id);
    const mine = store.createChat({ title: "mine", caller: "owner", agent: "griffin" });
    store.linkChat(added.id, "777", mine.id);
    run(peer, "cancelled");
    run(mine, "cancelled");
    await until(() => bot.sent().some((c) => String(c.body.chat_id) === "777" && /متوقف/.test(c.body.text || "")));
    assert.equal(bot.sent().some((c) => String(c.body.chat_id) === "10000005" && c.body.text), false);
  } finally {
    await cleanup();
  }
});

// 2026-10-06: «handed it to the specialist…» reached a colleague's bot — a subtask-report wake with work still open
// says nothing in a peer agent's chat either, not only in a colleague thread.
test("an internal wake (subtask report, owner note) with open subtasks says nothing to the colleague", async () => {
  const { store, bot, integrations, cleanup } = setup({ pendingWork: () => 1 });
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "555:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    // 2026-10-08: the owner's web note in a colleague thread is the same kind of internal wake.
    const cases = [
      ["peer:sara-karimi", "10000005", "[گزارش خودکار زیرکارها] یکی تمام شد"],
      ["team", "4242", coverageOwnerNote("رضا", "ادامه بده")],
    ];
    for (const [caller, external, trigger] of cases) {
      const peer = store.createChat({ title: "peer", caller, agent: "griffin" });
      store.linkChat(added.id, external, peer.id);
      const runId = store.startRun(peer.id);
      store.appendEvent(peer.id, null, "user", { text: trigger });
      store.appendEvent(peer.id, runId, "run.started", {});
      store.appendEvent(peer.id, runId, "text", { text: "سپردم به متخصص، خبر میدم" });
      store.finishRun(peer.id, runId, "finished", null);
      store.appendEvent(peer.id, runId, "run.finished", { status: "finished" });
    }
    await new Promise((r) => setTimeout(r, 100));
    // The ⏳ status line is expected in a colleague thread; the answer is not.
    for (const [, external] of cases) assert.equal(bot.sent().some((c) => String(c.body.chat_id) === external && c.body.text && !/^⏳/.test(c.body.text)), false, external);
  } finally {
    await cleanup();
  }
});

// 2026-10-07 (owner): one message that keeps showing what Griffin is doing, deleted for the final
// answer — including the ~20 minutes a delegated subtask runs after the /agent run itself ended.
test("a subtask's progress updates the colleague chat's status line; a peer agent's chat gets none", async () => {
  const { store, bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "555:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    const root = store.createChat({ title: "/agent · x", caller: "team", agent: "griffin" });
    store.linkChat(added.id, "111", root.id);
    const child = store.createChat({ title: "sub", caller: "griffin", agent: "platform", parentChatId: root.id });
    store.appendEvent(child.id, "r", "run.started", {});
    await until(() => bot.sent().some((c) => String(c.body.chat_id) === "111" && /^⏳/.test(c.body.text || "")));

    const peer = store.createChat({ title: "peer", caller: "peer:x", agent: "griffin" });
    store.linkChat(added.id, "222", peer.id);
    const peerChild = store.createChat({ title: "sub", caller: "griffin", agent: "platform", parentChatId: peer.id });
    store.appendEvent(peerChild.id, "r", "run.started", {});
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(bot.sent().some((c) => String(c.body.chat_id) === "222"), false);
  } finally {
    await cleanup();
  }
});

// 2026-10-08 (a colleague's chat): a status still being sent when the answer went out, and a failed
// edit that sent a fresh line, left four «⏳» messages behind.
test("telegram account: no status line survives the answer, even when racing or an edit fails", async () => {
  const { createAccountChannel } = await import("../src/integrations/telegram-account.mjs");
  const live = new Set();
  let nextId = 900;
  let editFails = false;
  const fakeClient = {
    connect: async () => {}, checkAuthorization: async () => true, getMe: async () => ({ id: 100, username: "owner" }),
    addEventHandler: () => {},
    sendMessage: async (_to, { message }) => { await new Promise((r) => setTimeout(r, 30)); const id = ++nextId; live.add(`${id}:${message.slice(0, 1)}`); return { id }; },
    editMessage: async () => { if (editFails) throw new Error("MESSAGE_ID_INVALID"); },
    deleteMessages: async (_to, ids) => { for (const id of ids) for (const k of [...live]) if (k.startsWith(`${id}:`)) live.delete(k); },
    getEntity: async (x) => x, getDialogs: async () => [], getMessages: async () => [], disconnect: async () => {},
  };
  const load = async () => ({ TelegramClient: function () { return fakeClient; }, StringSession: function () {}, NewMessage: function () {}, CustomFile: function () {} });
  const bridge = { receive: async () => {}, answer: async () => false, answerOwnerAsk: async () => false, isCovered: () => false, coverageName: () => null, startCoverage: async () => ({}), endCoverage: async () => null };
  const channel = createAccountChannel({ integration: { id: "acc", secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), settings: {} }, bridge, load, log: {} });
  await channel.start();
  const statuses = () => [...live].filter((k) => k.endsWith(":⏳")).length;

  channel.deliver("55", { status: "منتظر تأیید Owner" }); // not awaited — the manager fires these
  await channel.deliver("55", { text: "سلام، دارم انجام می‌دهم" });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(statuses(), 0, "a status in flight is deleted with the answer");

  await channel.deliver("55", { status: "خواندن تنظیمات" });
  editFails = true;
  await channel.deliver("55", { status: "اجرای دستور" });
  assert.equal(statuses(), 2, "a failed edit sends a fresh line");
  await channel.deliver("55", { text: "تمام شد" });
  assert.equal(statuses(), 0, "both lines go with the final answer");
});

// /model used to throw «row.map is not a function» (the menu is a flat list), and a tap on a
// model button was swallowed by the question buttons' handler; behind a webhook the thrown update
// came back as a 5xx, which Telegram resends and holds every later message behind.
test("bot: /model shows one button per model and a tap pins it; a failing webhook update is still acknowledged", async () => {
  const choices = [{ label: "GLM 5.3", value: "openai/glm-5.3", current: false }, { label: "Opus", value: "claude/claude-opus-5-5", current: true }];
  const { store, bot, integrations, cleanup } = setup({ modelChoices: async () => choices });
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "999:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    bot.push(msg(42, `/start ${added.pairingCode}`));
    await until(() => bot.sent().length === 1);
    bot.push(msg(42, "سلام", { from: { id: 42 } }));
    await until(() => store.linkedChat(added.id, "42"));
    bot.push(msg(42, "/model", { from: { id: 42 } }));
    await until(() => bot.sent().some((c) => c.body.reply_markup?.inline_keyboard?.length));
    const menu = bot.sent().find((c) => c.body.reply_markup?.inline_keyboard?.length);
    assert.deepEqual(menu.body.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text)), [["GLM 5.3"], ["✔︎ Opus"]]);
    const cb = menu.body.reply_markup.inline_keyboard[0][0].callback_data;
    bot.push({ callback_query: { id: "m1", data: cb, from: { id: 42 }, message: { chat: { id: 42 }, message_id: 7 } } });
    await until(() => store.getChat(store.linkedChat(added.id, "42")).model === "openai:glm-5.3");
    assert.equal(store.getChat(store.linkedChat(added.id, "42")).provider, "openai", "the account moves with the pin, as from the web");
    await until(() => bot.calls.some((c) => c.method === "answerCallbackQuery" && /ثبت شد/.test(c.body.text || "")));

    integrations.get(added.id).handleUpdate = async () => {
      throw new Error("boom");
    };
    assert.equal((await integrations.handleBotWebhook(added.id, msg(42, "x"), "wrong")).status, 401);
    const secret = store.getKv(`bot-hook-secret:${added.id}`);
    assert.deepEqual(await integrations.handleBotWebhook(added.id, msg(42, "x"), secret), { ok: true, status: 200 });
  } finally {
    await cleanup();
  }
});

// Owner 2026-10-25: the bot's chats list with his other chats, and /chats on the bot opens any of them.
test("bot: the owner's bot chats list as his own; /chats moves the bot onto a web chat and back to its answers", async () => {
  const { store, bot, integrations, runner, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "999:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    // The connected Telegram account proves 42 is the owner himself (chat-origin.mjs).
    store.createIntegration({ kind: "telegram_account", name: "acc", secret: "", settings: { me: { id: 42 } } });
    bot.push(msg(42, `/start ${added.pairingCode}`));
    await until(() => bot.sent().length === 1);
    bot.push(msg(42, "سلام", { from: { id: 42 } }));
    await until(() => store.linkedChat(added.id, "42"));
    const botChat = store.linkedChat(added.id, "42");
    const source = (chatId) => store.listChatsBySource().find((c) => c.id === chatId)?.source;
    assert.equal(source(botChat), "manual", "a /new on the bot is a chat like any other");

    const web = store.createChat({ title: "کار وب" });
    await runner.send(web.id, { text: "شروع", ownerText: true });
    await until(() => !runner.isActive(web.id));

    bot.push(msg(42, "/chats", { from: { id: 42 } }));
    await until(() => bot.sent().some((c) => c.body.reply_markup?.inline_keyboard?.some((row) => /کار وب/.test(row[0].text))));
    const menu = bot.sent().find((c) => c.body.reply_markup?.inline_keyboard?.some((row) => /کار وب/.test(row[0].text)));
    const rows = menu.body.reply_markup.inline_keyboard.map((row) => row[0]);
    assert.ok(rows.some((b) => b.text.startsWith("✔︎")), "the current chat is ticked");
    const pick = rows.find((b) => /کار وب/.test(b.text));
    assert.match(pick.callback_data, /^c:[a-f0-9]+:\d+$/);

    // Someone else's tap is nothing.
    bot.push({ callback_query: { id: "x", data: pick.callback_data, from: { id: 7 }, message: { chat: { id: 42 }, message_id: 9 } } });
    bot.push({ callback_query: { id: "c1", data: pick.callback_data, from: { id: 42 }, message: { chat: { id: 42 }, message_id: 9 } } });
    await until(() => bot.sent().some((c) => /💬 کار وب/.test(c.body.text || "")));
    assert.equal(store.linkedChat(added.id, "42"), web.id);
    assert.match(bot.sent().find((c) => /💬 کار وب/.test(c.body.text || "")).body.text, /آخرین جواب/);
    assert.equal(source(web.id), "manual");
    assert.equal(store.getKv(`tg-origin:${web.id}`), null, "his own bot chat does not make it a Telegram chat for good");
    assert.deepEqual(store.foreignLinksForChat(web.id), []);

    bot.push(msg(42, "ادامه بده", { from: { id: 42 } }));
    await until(() => store.allEvents(web.id).some((e) => e.type === "user" && e.data.text === "ادامه بده"));
    const own = store.allEvents(web.id).find((e) => e.type === "user" && e.data.text === "ادامه بده");
    assert.equal(own.data.ownerText, true);
    assert.equal(own.data.from, undefined);
    await until(() => !runner.isActive(web.id));
    bot.push(msg(42, "متن کس دیگر", { from: { id: 42 }, forward_date: 1 }));
    await until(() => store.allEvents(web.id).some((e) => e.type === "user" && e.data.text === "متن کس دیگر"));
    const fwd = store.allEvents(web.id).find((e) => e.type === "user" && e.data.text === "متن کس دیگر");
    assert.equal(fwd.data.from?.kind, "telegram", "a forward is marked as someone else's words");
  } finally {
    await cleanup();
  }
});

test("bot: /chats is refused in a group", async () => {
  const { bot, integrations, cleanup } = setup();
  try {
    const added = await integrations.addBot({ kind: "telegram_bot", token: "999:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    bot.push(msg(-100, `/start ${added.pairingCode}`));
    await until(() => bot.sent().length === 1);
    bot.push(msg(-100, "/chats", { from: { id: 42 } }));
    await until(() => bot.sent().some((c) => /فقط در گفتگوی خصوصی/.test(c.body.text || "")));
  } finally {
    await cleanup();
  }
});

// 2026-12-21 «چرا نمی‌گه گرفتم چرا کار شروع کرده؟»: the bot kept which card belonged to which ask in
// memory only. The owner replied to a card sent before a restart (the agent had asked again since):
// his answer became a new request in his bot chat and no «گرفتم» came.
test("bot: a reply to a card from before a restart reaches its chat's question asked again; with nothing open it is never a new request", async () => {
  const first = setup();
  const { store, bot, asks, runner } = first;
  let second = null;
  try {
    const added = await first.integrations.addBot({ kind: "telegram_bot", token: "444:ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    store.updateIntegration(added.id, { settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" }, username: "owner_test_bot" } });
    const chat = store.createChat({ title: "یزد و تهران", mode: "agent", caller: "owner", agent: "griffin" });
    const ask = (question) => asks.tool(chat.id).execute({ question, options: [{ label: "بله" }, { label: "نه" }] });
    const cardOf = (re) => bot.calls.findLastIndex((c) => c.method === "sendMessage" && c.body.reply_markup && re.test(c.body.text || "")) + 1;
    ask("نسخهٔ یزد خاموش شود؟");
    await until(() => cardOf(/نسخهٔ یزد خاموش شود/) > 0);
    const oldCard = cardOf(/نسخهٔ یزد خاموش شود/);

    // The restart: the run (and its question) ends, a new process starts with empty memory.
    asks.cancel(chat.id);
    first.integrations.stopAll();
    second = createIntegrations({ store, runner, asks, fetchImpl: bot.fetchImpl, log: {} });
    first.holder.current = second;
    second.startAll();
    await second.sweepStaleAsks();
    const chats = () => store.listChats({ archived: false }).length;
    const before = chats();
    const sends = () => bot.sent().filter((c) => c.method === "sendMessage").length;

    // Nothing open behind the card yet: «no longer open», and not a new request.
    let n = sends();
    bot.push(msg(777, "خاموش نکن", { from: { id: 777 }, reply_to_message: { message_id: oldCard } }));
    await until(() => sends() > n);
    assert.match(bot.sent().at(-1).body.text, /دیگر باز نیست/);
    assert.equal(chats(), before, "a reply to a closed card starts nothing");

    // The agent asks again (new id, new card); the owner replies to the OLD card.
    const answered = ask("نسخهٔ یزد خاموش شود؟");
    await until(() => cardOf(/نسخهٔ یزد خاموش شود/) > oldCard);
    const newCard = cardOf(/نسخهٔ یزد خاموش شود/);
    n = sends();
    bot.push(msg(777, "فقط اگر تهران در دسترس نبود", { from: { id: 777 }, reply_to_message: { message_id: oldCard } }));
    const result = JSON.parse((await answered).content[0].text);
    assert.equal(result.answer, "فقط اگر تهران در دسترس نبود");
    await until(() => sends() > n);
    assert.match(bot.sent().at(-1).body.text, /گرفتم — به «یزد و تهران» رسید/);
    assert.equal(chats(), before, "the answer is not a new request");
    // Both cards show the answer, without buttons.
    for (const id of [oldCard, newCard]) {
      await until(() => bot.calls.some((c) => c.method === "editMessageText" && c.body.message_id === id && /پاسخ: فقط اگر تهران/.test(c.body.text || "")));
      const edit = bot.calls.findLast((c) => c.method === "editMessageText" && c.body.message_id === id);
      assert.deepEqual(edit.body.reply_markup.inline_keyboard, []);
      assert.match(edit.body.text, /نسخهٔ یزد خاموش شود/, "the question stays readable above the answer");
    }

    // A number in reply to a card picks that card's option.
    const third = ask("پشتیبان بگیرم؟");
    await until(() => cardOf(/پشتیبان بگیرم/) > 0);
    bot.push(msg(777, "2", { from: { id: 777 }, reply_to_message: { message_id: cardOf(/پشتیبان بگیرم/) } }));
    assert.equal(JSON.parse((await third).content[0].text).answer, "نه");
  } finally {
    second?.stopAll();
    await first.cleanup();
  }
});
