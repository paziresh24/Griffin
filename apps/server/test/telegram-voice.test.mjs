import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTranscriber } from "../src/stt.mjs";
import { VOICE_FAILED_TEXT, createBotChannel } from "../src/integrations/bots.mjs";
import { accountHistory, createAccountTools } from "../src/integrations/telegram-account.mjs";
import { createVoiceCache, isVoiceMessage, transcribeTelegramMessage } from "../src/integrations/telegram-voice.mjs";
import { rowOf, telegramChatRoutes } from "../src/telegram-chat.mjs";

test("createTranscriber supports Telegram ogg/opus audio", async () => {
  let seen;
  const stt = createTranscriber({
    getKey: () => "gsk_test",
    config: { baseUrl: "https://stt.example/v1", model: "whisper-large-v3-turbo", language: "fa" },
    fetchFn: async (url, init) => {
      seen = { url, file: init.body.get("file") };
      return Response.json({ text: "سلام" });
    },
    log: {},
  });
  const text = await stt.transcribe(Buffer.from([1, 2, 3]), "audio/ogg; codecs=opus");
  assert.equal(text, "سلام");
  assert.equal(seen.url, "https://stt.example/v1/audio/transcriptions");
  assert.equal(seen.file.name, "speech.ogg");
});

test("transcribeTelegramMessage caches and deduplicates per peer and message id", async () => {
  const kv = new Map();
  const store = { getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v) };
  const cache = createVoiceCache({ store, max: 2 });
  let calls = 0;
  const client = { downloadMedia: async () => Buffer.from([1, 2, 3]) };
  const transcribe = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return "متن ویس";
  };
  const msg = { id: 10, media: { className: "MessageMediaDocument" }, voice: true, document: { mimeType: "audio/ogg", size: 3 } };
  assert.equal(isVoiceMessage(msg), true);

  const [a, b] = await Promise.all([
    transcribeTelegramMessage({ client, message: msg, peerId: "42", transcribe, cache, log: {} }),
    transcribeTelegramMessage({ client, message: msg, peerId: "42", transcribe, cache, log: {} }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(a.text, "متن ویس");
  assert.equal(b.text, "متن ویس");
  assert.equal(calls, 1);

  const c = await transcribeTelegramMessage({ client, message: msg, peerId: "42", transcribe, cache, log: {} });
  assert.equal(c.cached, true);
  assert.equal(c.text, "متن ویس");
  assert.equal(calls, 1);

  // «تبدیل دوباره»: fresh asks the service again and rewrites the cache.
  const again = await transcribeTelegramMessage({ client, message: msg, peerId: "42", transcribe, cache, fresh: true, log: {} });
  assert.equal(again.cached, false);
  assert.equal(calls, 2);

  // Evicts oldest when exceeding max=2
  cache.set("42", 11, "دوم");
  cache.set("42", 12, "سوم");
  assert.equal(cache.get("42", 10), null);
  assert.equal(cache.get("42", 12), "سوم");
});

test("bot channel transcribes incoming voice messages and handles failures", async () => {
  const sent = [];
  const received = [];
  const api = {
    spec: { html: false },
    call: async (method, params) => {
      sent.push({ method, params });
      return { message_id: 99 };
    },
    downloadFile: async (fileId) => ({ data: Buffer.from(`audio:${fileId}`), path: "voice.ogg" }),
  };
  const bridge = {
    integration: () => ({ settings: { pairedChats: ["100"] } }),
    receive: async (id, from, payload) => received.push({ id, from, payload }),
  };

  const bot = createBotChannel({
    integration: { id: "bot-1", kind: "telegram_bot", settings: { pairedChats: ["100"] } },
    api,
    bridge,
    transcribe: async (buf, mime) => (buf.toString().includes("empty") ? "" : `شنیدم (${mime})`),
    log: {},
  });

  await bot.handleUpdate({
    message: {
      chat: { id: 100, first_name: "Erfan", type: "private" },
      from: { id: 100, username: "erfan" },
      caption: "لطفاً چک کن",
      voice: { file_id: "f1", file_size: 120, mime_type: "audio/ogg" },
    },
  });
  assert.equal(received.length, 1);
  assert.equal(received[0].payload.text, "[پیام صوتی]: شنیدم (audio/ogg)\nلطفاً چک کن");

  await bot.handleUpdate({
    message: {
      chat: { id: 100, first_name: "Erfan", type: "private" },
      from: { id: 100 },
      voice: { file_id: "empty", file_size: 10, mime_type: "audio/ogg" },
    },
  });
  assert.equal(received.length, 1);
  assert.ok(sent.some((s) => s.method === "sendMessage" && s.params.text.includes("چیزی در پیام صوتی شنیده نشد")));
});

test("telegram_read, telegram_media and accountHistory transcribe voice messages", async () => {
  const cache = createVoiceCache();
  const voiceMsg = (id, chatId = 55) => ({
    id,
    chatId,
    date: 1765890000 + id,
    out: false,
    message: "",
    voice: true,
    media: { className: "MessageMediaDocument" },
    document: { mimeType: "audio/ogg", size: 10 },
    sender: { firstName: "علی" },
  });
  const messages = [voiceMsg(5), voiceMsg(4), voiceMsg(3), voiceMsg(2)];
  const client = {
    getEntity: async () => ({ id: 55, firstName: "علی" }),
    getMessages: async (_entity, opts) => (opts?.ids ? messages.filter((m) => opts.ids.includes(m.id)) : messages),
    downloadMedia: async (m) => Buffer.from(`v-${m.id}`),
  };
  const transcribe = async (buf) => `متن ${buf.toString()}`;
  const tools = createAccountTools({ getClient: () => client, transcribe, voiceCache: cache, log: {} });

  // telegram_read auto-transcribes newest 3 uncached voice messages (5, 4, 3), leaving 2 uncached
  const readRes = JSON.parse((await tools.telegram_read.execute({ chat: "55", limit: 10 })).content[0].text);
  const byId = Object.fromEntries(readRes.messages.map((m) => [m.id, m]));
  assert.equal(byId[5].transcript, "متن v-5");
  assert.equal(byId[4].transcript, "متن v-4");
  assert.equal(byId[3].transcript, "متن v-3");
  assert.equal(byId[2].transcript, undefined);
  assert.equal(byId[2].voice, true);

  // telegram_media transcribes message 2 on demand
  const mediaRes = JSON.parse((await tools.telegram_media.execute({ chat: "55", messageId: 2 })).content[0].text);
  assert.equal(mediaRes.transcript, "متن v-2");

  // accountHistory reads cached transcript
  const hist = await accountHistory(client, "55", 10, { transcribe, voiceCache: cache });
  assert.equal(hist.find((m) => m.id === 2).text, "متن v-2");
});

test("telegramChatRoutes exposes transcript endpoint and cached transcript on rowOf", async () => {
  const row = rowOf({ id: 7, out: false, message: "", date: 1765890000, voice: true, media: { className: "MessageMediaDocument" }, document: { mimeType: "audio/ogg", size: 50, attributes: [] } }, { transcript: "سلام خوبی" });
  assert.equal(row.transcript, "سلام خوبی");

  const cache = createVoiceCache();
  const voiceMsg = { id: 7, out: false, message: "", date: 1765890000, voice: true, media: { className: "MessageMediaDocument" }, document: { mimeType: "audio/ogg", size: 50 } };
  const textMsg = { id: 8, out: false, message: "سلام", date: 1765890001 };
  const client = {
    getInputEntity: async () => ({}),
    getMessages: async (_e, { ids }) => (ids[0] === 7 ? [voiceMsg] : [textMsg]),
    downloadMedia: async () => Buffer.from("audio-bytes"),
  };
  const api = new Hono();
  telegramChatRoutes(api, {
    integrations: { accountClient: () => client },
    store: { getPerson: (id) => (id === "p1" ? { id: "p1", external_id: "55", history: [] } : null) },
    transcribe: async () => "گزارش آماده شد",
    voiceCache: cache,
  });

  const bad = await api.request("/api/telegram/chat/p1/transcribe/8", { method: "POST" });
  assert.equal(bad.status, 400);

  const ok = await api.request("/api/telegram/chat/p1/transcribe/7", { method: "POST" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { text: "گزارش آماده شد" });
  assert.equal(cache.get("55", 7), "گزارش آماده شد");
});

// 2026-12: the bot read GRIFFIN_TELEGRAM_BOT_VOICE_STT from process.env, so Settings never reached it,
// and a missing STT key's setup text («در تنظیمات … کلیدش را بگذارید») went to whoever wrote to the bot.
test("bot voice: the Settings value turns it off live, and an STT failure's cause never reaches the writer", async () => {
  const sent = [];
  const received = [];
  const api = {
    spec: { html: false },
    call: async (method, params) => {
      sent.push({ method, params });
      return { message_id: 99 };
    },
    downloadFile: async (fileId) => ({ data: Buffer.from(`audio:${fileId}`), path: "voice.ogg" }),
  };
  const bridge = {
    integration: () => ({ settings: { pairedChats: ["100"] } }),
    receive: async (id, from, payload) => received.push({ id, from, payload }),
  };
  let settings = { telegramBotVoice: "off" };
  let calls = 0;
  const bot = createBotChannel({
    integration: { id: "bot-1", kind: "telegram_bot", settings: { pairedChats: ["100"] } },
    api,
    bridge,
    voiceSettings: () => settings,
    transcribe: async () => {
      calls += 1;
      throw Object.assign(new Error("تبدیل صدا به متن راه نیفتاده؛ در تنظیمات ← «تبدیل صدا به متن» کلیدش را بگذارید."), { status: 503 });
    },
    log: {},
  });
  const voice = { chat: { id: 100, first_name: "X", type: "private" }, from: { id: 100 }, voice: { file_id: "f1", file_size: 120, mime_type: "audio/ogg" } };
  await bot.handleUpdate({ message: voice });
  assert.equal(calls, 0, "off in Settings: not transcribed");
  settings = { telegramBotVoice: "on" };
  await bot.handleUpdate({ message: voice });
  assert.equal(calls, 1, "on again without a restart");
  const texts = sent.filter((s) => s.method === "sendMessage").map((s) => s.params.text);
  assert.ok(texts.some((t) => t.startsWith(VOICE_FAILED_TEXT.slice(0, 20))), JSON.stringify(texts));
  assert.ok(!texts.some((t) => /تنظیمات|کلید/.test(t)), "the owner's setup is not told to the writer");
  assert.equal(received.length, 0);
});
