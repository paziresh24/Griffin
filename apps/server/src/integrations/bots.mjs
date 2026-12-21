import crypto from "node:crypto";
import { markdownToPlain, markdownToTelegramHtml, splitMarkdown, withAgentFooter } from "./format.mjs";
import { MAX_AUDIO_BYTES } from "../stt.mjs";
import { PERSONA } from "../persona.mjs";
import { tr, withLang } from "../i18n.mjs";
import { withoutInertMarks, withoutInertMarksIn } from "../redact.mjs";

// Telegram and Bale speak the same Bot API; only the base URL and formatting differ.
// i18n-dynamic-start: labels, translated where shown (manager.mjs)
export const BOT_KINDS = {
  telegram_bot: { label: "ربات تلگرام", base: "https://api.telegram.org", html: true, fileBase: "https://api.telegram.org/file" },
  bale_bot: { label: "ربات بله", base: "https://tapi.bale.ai", html: false, fileBase: "https://tapi.bale.ai/file" },
};
// i18n-dynamic-end

export class BotApiError extends Error {
  constructor(message, { conflict = false } = {}) {
    super(message);
    this.conflict = conflict;
  }
}

// apiBase: a Bot API mirror for Telegram (env GRIFFIN_TELEGRAM_BOT_API) for a host that cannot reach api.telegram.org directly. Unset (the
// default) = api.telegram.org as before. Telegram only — Bale keeps its own host.
export const TELEGRAM_BOT_API_CONFIG = "TELEGRAM_BOT_API";
const BAD_BASE = "GRIFFIN_TELEGRAM_BOT_API must be an http(s) URL with a host and no query";
/** The mirror base without trailing slashes, "" when unset; throws (no token anywhere) when fetch could not parse it. */
export function botApiBase(value) {
  const base = String(value || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  // Parsed here, where no token is in the string: a base fetch cannot parse would put the whole
  // URL, token included, into the error the Settings page and the log show.
  let url;
  try {
    url = new URL(`${base}/botX/getMe`);
  } catch {
    throw new Error(BAD_BASE);
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.search || url.hash || /\s/.test(base)) throw new Error(BAD_BASE);
  return base;
}
export function createBotApi({ kind, token, fetchImpl = fetch, apiBase = "" }) {
  const known = BOT_KINDS[kind];
  if (!known) throw new Error(`unknown bot kind ${kind}`);
  const mirror = kind === "telegram_bot" ? botApiBase(apiBase) : "";
  const spec = mirror ? { ...known, base: mirror, fileBase: `${mirror}/file` } : known;
  async function call(method, params = {}, { timeoutMs = 40_000, signal, form } = {}) {
    const init = { method: "POST", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) };
    // A redirecting mirror would turn the POST into a GET without its body (getUpdates loses its offset).
    if (mirror) init.redirect = "error";
    if (form) init.body = form;
    else {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(params);
    }
    const response = await fetchImpl(`${spec.base}/bot${token}/${method}`, init);
    const body = await response.json().catch(() => ({}));
    if (!body.ok) {
      const description = body.description || `http ${response.status}`;
      const conflict = /terminated by other getUpdates|Conflict:.*getUpdates/i.test(description);
      throw new BotApiError(`${method}: ${description}`, { conflict });
    }
    return body.result;
  }
  return {
    kind,
    spec,
    call,
    getMe: () => call("getMe", {}, { timeoutMs: 15_000 }),
    async downloadFile(fileId) {
      const file = await call("getFile", { file_id: fileId }, { timeoutMs: 20_000 });
      const response = await fetchImpl(`${spec.fileBase}/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000), ...(mirror ? { redirect: "error" } : {}) });
      if (!response.ok) throw new BotApiError(`download http ${response.status}`);
      return { data: Buffer.from(await response.arrayBuffer()), path: file.file_path };
    },
  };
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no look-alikes (0/O, 1/I)

export function pairingCode(length = 8) {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** callback_data: `a:<askId>:<index>` (bound) or legacy `ask:<index>`. */
export function parseAskCallback(data) {
  const s = String(data || "");
  let m = s.match(/^a:([a-f0-9]{6,16}):(\d+)$/i);
  if (m) return { askId: m[1].toLowerCase(), index: Number(m[2]) };
  m = s.match(/^ask:(\d+)$/);
  if (m) return { askId: null, index: Number(m[1]) };
  return null;
}

/** callback_data for the model menu: `m:<pick-id>:<i>` — a tap picks the i-th offered choice. */
export function parseModelCallback(data) {
  const m = String(data || "").match(/^m:([a-f0-9]{6,16}):(\d+)$/i);
  return m ? { pickId: m[1].toLowerCase(), index: Number(m[2]) } : null;
}

/** callback_data for the /chats list: `c:<pick-id>:<i>` opens the i-th chat, `c:<pick-id>:n|p` turns the page. */
export function parseChatCallback(data) {
  const m = String(data || "").match(/^c:([a-f0-9]{6,16}):(\d+|n|p)$/i);
  if (!m) return null;
  const pickId = m[1].toLowerCase();
  return /^\d+$/.test(m[2]) ? { pickId, index: Number(m[2]) } : { pickId, step: m[2].toLowerCase() === "n" ? 1 : -1 };
}

/** The /chats list as an inline keyboard: one chat per row, then the page buttons. */
export function chatMenuKeyboard(menu) {
  const rows = (menu.buttons || []).map((b) => [{ text: String(b.text).slice(0, 60), callback_data: `c:${menu.pickId}:${b.index}` }]);
  const turn = [];
  if (menu.back) turn.push({ text: tr("→ قبلی"), callback_data: `c:${menu.pickId}:p` });
  if (menu.more) turn.push({ text: tr("بعدی ←"), callback_data: `c:${menu.pickId}:n` });
  if (turn.length) rows.push(turn);
  return { inline_keyboard: rows };
}

/** «fa»/«en» from the sender's Telegram language_code, or undefined (install default) for the owner or none. */
export function updateLang(update, isOwner = () => false) {
  const from = update?.message?.from || update?.edited_message?.from || update?.callback_query?.from;
  const chat = update?.message?.chat || update?.edited_message?.chat || update?.callback_query?.message?.chat;
  const code = String(from?.language_code || "");
  if (!code || isOwner(String(chat?.id ?? from?.id), from?.id ?? null)) return undefined;
  return code.startsWith("fa") ? "fa" : code.startsWith("en") ? "en" : undefined;
}

// One running bot: receives via webhook (preferred) or getUpdates long-poll; only talks to paired chats.
// What the writer of a voice message hears when it could not be read (bots.mjs, never the cause).
// i18n-dynamic-start: sent as tr(VOICE_FAILED_TEXT)
export const VOICE_FAILED_TEXT = "این پیام صوتی خوانده نشد؛ لطفاً متنش را بنویسید.";
// i18n-dynamic-end

// voiceSettings(): the owner's STT settings from Settings (stt.mjs config: telegramBotVoice "on"|"off"), read per message.
export function createBotChannel({ integration, api, bridge, transcribe = null, voiceSettings = () => ({}), log = console, webhookUrl = null, webhookSecret = null }) {
  const { id } = integration;
  let stopped = false;
  let controller = null;
  const status = {
    state: "starting",
    lastError: null,
    lastPollAt: null,
    username: integration.settings.username || null,
    // Persian, safe to show in UI when receive is disrupted (e.g. getUpdates Conflict).
    userMessage: null,
  };


  const paired = () => new Set((bridge.integration?.(id)?.settings.pairedChats || []).map(String));

  // Text over Telegram's 4096-character limit goes out as several messages in order, split on
  // paragraph/line boundaries and never inside a code block (splitMarkdown), each part converted to
  // HTML on its own (cutting the HTML could split a tag). `extra` (a question's buttons) rides on
  // the last part only. If Telegram rejects one part's HTML, only THAT part is resent as plain text.
  // A chat that is not paired (a stranger who found the bot) is signed with the assistant's name
  // only, never a SIGNATURE that names the owner.
  async function sendText(chatId, markdown, extra = {}, thread = {}) {
    const html = api.spec.html;
    const footer = paired().has(String(chatId)) ? null : `— ${PERSONA.name}`;
    const parts = splitMarkdown(withAgentFooter(withoutInertMarks(markdown), footer), html ? 3500 : 3900);
    let last;
    for (let i = 0; i < parts.length; i++) {
      const more = i === parts.length - 1 ? extra : {};
      const plain = { chat_id: chatId, text: markdownToPlain(parts[i]) || parts[i], ...thread, ...more };
      if (!html) {
        last = await api.call("sendMessage", plain);
        continue;
      }
      const body = markdownToTelegramHtml(parts[i]);
      try {
        if (body.length > 4096) throw new BotApiError("sendMessage: Bad Request: part too long as HTML");
        last = await api.call("sendMessage", { chat_id: chatId, text: body, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...thread, ...more });
      } catch (error) {
        // Bad HTML from an unusual answer: this part only, as plain text. A network failure is not
        // a formatting problem — rethrow it.
        if (!(error instanceof BotApiError) || !/Bad Request/i.test(error.message)) throw error;
        last = await api.call("sendMessage", plain);
      }
    }
    return last;
  }

  async function sendFile(chatId, file) {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    const caption = withAgentFooter(withoutInertMarks(file.caption || file.name || ""));
    if (caption) form.set("caption", caption.slice(0, 1000));
    const isPhoto = /^image\/(png|jpeg|webp)$/.test(file.mimeType) && file.data.length < 10 * 1024 * 1024;
    const field = isPhoto ? "photo" : file.mimeType?.startsWith("video/") ? "video" : "document";
    form.set(field, new Blob([file.data], { type: file.mimeType }), file.name);
    const method = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument" }[field];
    return api.call(method, {}, { form, timeoutMs: 120_000 });
  }

  const statusByChat = new Map(); // chatId -> { messageId, text }
  const questionByChat = new Map(); // chatId -> messageId of the currently-open ask_owner question
  const modelMenuByChat = new Map(); // chatId -> { messageId, pickId } of the last /model menu

  async function setStatus(chatId, line) {
    const body = `⏳ ${withoutInertMarks(line || tr("در حال کار…")).slice(0, 180)}`;
    const prev = statusByChat.get(String(chatId));
    if (prev?.messageId && prev.text === body) return;
    if (prev?.messageId) {
      try {
        await api.call("editMessageText", { chat_id: chatId, message_id: prev.messageId, text: body });
        statusByChat.set(String(chatId), { messageId: prev.messageId, text: body });
        return;
      } catch {
        /* send fresh */
      }
    }
    const sent = await api.call("sendMessage", { chat_id: chatId, text: body });
    statusByChat.set(String(chatId), { messageId: sent.message_id ?? sent.id, text: body });
  }

  async function clearStatus(chatId) {
    const key = String(chatId);
    const prev = statusByChat.get(key);
    statusByChat.delete(key);
    if (!prev?.messageId) return;
    try {
      await api.call("deleteMessage", { chat_id: chatId, message_id: prev.messageId });
    } catch {
      /* ignore */
    }
  }

  const channel = {
    id,
    kind: integration.kind,
    status,

    /** A new forum topic in a group (the bot must be an admin who may manage topics); resolves to its thread id. */
    async createForumTopic(chatId, name) {
      const res = await api.call("createForumTopic", { chat_id: chatId, name: String(name).slice(0, 128) });
      return res?.message_thread_id ?? null;
    },

    async deliver(externalChat, raw) {
      const message = withoutInertMarksIn(raw);
      if (message.clearStatus) return message.done === false ? undefined : clearStatus(externalChat);
      if (message.status) return setStatus(externalChat, message.status);
      if (message.question) {
        await clearStatus(externalChat);
        const options = (message.question.options || []).slice(0, 6);
        const askId = message.question.askId ? String(message.question.askId) : null;
        // Buttons hold 60 characters and no description: when that loses meaning, spell the
        // options out in the message so the owner sees what each choice actually does.
        const spelled = options.some((o) => o.description || String(o.label).length > 30)
          ? `\n\n${options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}`).join("\n")}`
          : "";
        const hint = askId
          ? `${spelled}\n\n${options.length ? tr("دکمه را بزن، عدد گزینه را بفرست، یا روی همین پیام ریپلای کن و جواب خودت را بنویس.") : tr("روی همین پیام ریپلای کن و جواب خودت را بنویس.")}`
          : options.length ? `${spelled}\n\n${tr("دکمه را بزن یا عدد گزینه را بفرست.")}` : "";
        const sent = await sendText(externalChat, `❓ ${message.question.question}${hint}`, options.length
          ? {
            reply_markup: {
              inline_keyboard: options.map((o, i) => [{
                text: o.label.slice(0, 60),
                // Bound to this ask so concurrent coverage chats cannot steal the answer.
                callback_data: askId ? `a:${askId}:${i}` : `ask:${i}`,
              }]),
            },
          }
          : {});
        const messageId = sent?.message_id ?? sent?.id;
        if (messageId != null) questionByChat.set(String(externalChat), messageId);
        return sent;
      }
      // A question that is no longer open: leave the message in place but strip its buttons and
      // say what happened. Deleting it (the old behaviour) left the owner with no sign that their
      // tap landed, and any question delivered before a restart stayed tappable forever.
      if (message.closeQuestion) {
        const { messageId, note } = message.closeQuestion;
        if (messageId == null) return null;
        try {
          await api.call("editMessageText", {
            chat_id: externalChat,
            message_id: messageId,
            text: String(note || tr("این سؤال دیگر باز نیست.")).slice(0, 3500),
            reply_markup: { inline_keyboard: [] },
          });
        } catch {
          /* message too old to edit, or already changed — nothing to do */
        }
        if (questionByChat.get(String(externalChat)) === messageId) questionByChat.delete(String(externalChat));
        return null;
      }
      // The question was answered elsewhere (UI or Telegram) or the run ended: remove it so only
      // open questions stay visible here.
      if (message.clearQuestion) {
        const key = String(externalChat);
        const messageId = questionByChat.get(key);
        questionByChat.delete(key);
        if (messageId == null) return null;
        try {
          await api.call("deleteMessage", { chat_id: externalChat, message_id: messageId });
        } catch {
          /* too old to delete / already gone — ignore */
        }
        return null;
      }
      if (message.typing) return api.call("sendChatAction", { chat_id: externalChat, action: "typing" }).catch(() => {});
      if (message.text) {
        await clearStatus(externalChat);
        // threadId: a forum topic of a group (the hourly company report), every part of the text lands in it.
        await sendText(externalChat, message.text, {}, message.threadId ? { message_thread_id: Number(message.threadId) } : {});
      }
      for (const file of message.files || []) await sendFile(externalChat, file).catch((error) => sendText(externalChat, tr("(ارسال فایل {name} نشد: {error})", { name: file.name, error: error.message })));
      return null;
    },

    // Fixed replies follow the sender's Telegram language; the owner's stay in the install default.
    handleUpdate(update) {
      return withLang(updateLang(update, (chat, sender) => bridge.ownerSender?.(id, chat, sender)), () => channel.handleOneUpdate(update));
    },

    async handleOneUpdate(update) {
      // The model menu's own buttons (parseModelCallback), before the question buttons below, which
      // ack and drop every callback they do not parse (or model taps would do nothing). The owner picks a model for
      // THIS conversation; the run in flight keeps its model, the next turn runs on the new one.
      const chatTap = update.callback_query ? parseChatCallback(update.callback_query.data) : null;
      if (chatTap) {
        const query = update.callback_query;
        const from = String(query.message?.chat?.id ?? query.from?.id);
        const ack = (text) => api.call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text, show_alert: false } : {}) }).catch(() => {});
        const messageId = query.message?.message_id;
        if (!paired().has(from) || String(query.from?.id ?? "") !== from) {
          await ack();
          return;
        }
        if (chatTap.step) {
          const menu = bridge.chatMenuPage?.(id, from, chatTap.pickId, chatTap.step);
          if (!menu?.buttons) {
            await ack(tr("این فهرست دیگر باز نیست؛ /chats را دوباره بفرستید."));
            return;
          }
          await ack();
          await api.call("editMessageText", { chat_id: from, message_id: messageId, text: menu.text, reply_markup: chatMenuKeyboard(menu) }).catch(() => {});
          return;
        }
        const picked = await bridge.pickChat?.(id, from, chatTap.pickId, chatTap.index);
        if (!picked) {
          await ack(tr("این فهرست دیگر باز نیست؛ /chats را دوباره بفرستید."));
          return;
        }
        await ack(tr("✅ وصل شد"));
        if (messageId != null) {
          await api.call("editMessageText", { chat_id: from, message_id: messageId, text: tr("✅ گفتگوی فعلی: {title}", { title: picked.title }), reply_markup: { inline_keyboard: [] } }).catch(() => {});
        }
        const state = picked.waiting ? tr("❓ منتظر جواب شماست.") : picked.running ? tr("⏳ الان در حال کار است؛ جوابش همین‌جا می‌آید.") : "";
        const tail = tr("از این به بعد هر چه بنویسید به همین گفتگو می‌رود. /chats برای عوض کردن، /new برای گفتگوی تازه.");
        await sendText(from, [`💬 ${picked.title}`, picked.last ? tr("آخرین جواب:\n{last}", { last: picked.last }) : tr("هنوز جوابی در این گفتگو نیست."), state, tail].filter(Boolean).join("\n\n")).catch(() => {});
        return;
      }

      const modelTap = update.callback_query ? parseModelCallback(update.callback_query.data) : null;
      if (modelTap) {
        const query = update.callback_query;
        const from = String(query.message?.chat?.id ?? query.from?.id);
        const ack = (text) => api.call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text, show_alert: false } : {}) }).catch(() => {});
        const senderId = query.from?.id ?? null;
        if (!paired().has(from)) {
          await ack();
          return;
        }
        const saved = modelMenuByChat.get(String(from));
        if (!saved || saved.pickId !== modelTap.pickId) {
          await ack(tr("این منو دیگر باز نیست؛ /model را دوباره بفرست."));
          return;
        }
        const picked = await bridge.pickModel?.(id, from, modelTap.index, { senderId });
        if (!picked) {
          await ack(tr("این سؤال دیگر باز نیست"));
          return;
        }
        if (picked.busy) {
          await ack(tr("یک کار در جریان است؛ وقتی تمام شد دوباره بزن."));
          return;
        }
        modelMenuByChat.delete(String(from));
        try {
          await api.call("editMessageText", {
            chat_id: from,
            message_id: saved.messageId,
            text: tr("✅ مدل این گفتگو: {model}", { model: picked.label }),
            reply_markup: { inline_keyboard: [] },
          });
        } catch {
          /* too old to edit — the ack already said it */
        }
        await ack(tr("✅ ثبت شد"));
        return;
      }

      if (update.callback_query) {
        const query = update.callback_query;
        const from = String(query.message?.chat?.id ?? query.from?.id);
        const ack = (text) => api.call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text, show_alert: false } : {}) }).catch(() => {});
        const parsed = parseAskCallback(query.data);
        if (!parsed) {
          await ack();
          return;
        }
        // Coverage ask_owner may target this bot even if the Owner chat isn't the linked team chat.
        // The tapper (from.id), not the chat: in a group the chat is everyone's.
        const delivered =
          (await bridge.answerOwnerAsk?.(id, parsed.index, parsed.askId, { senderId: query.from?.id ?? null })) ||
          (paired().has(from) ? await bridge.answer(id, from, parsed.index, parsed.askId, { senderId: query.from?.id ?? null }) : false);
        if (delivered) {
          await ack(tr("✅ ثبت شد"));
          return;
        }
        // A member's tap in a group: only the owner answers there. The question stays open, so its
        // buttons stay for him.
        if (paired().has(from) && bridge.mayAnswerIn && !bridge.mayAnswerIn(id, from, query.from?.id ?? null)) {
          await ack(tr("فقط صاحبِ ربات می‌تواند به این سؤال جواب بدهد"));
          return;
        }
        // A tap on a question whose run is long gone (most often: the server restarted after it
        // was sent). Say so and take the buttons away instead of silently doing nothing.
        await ack(tr("این سؤال دیگر باز نیست"));
        const messageId = query.message?.message_id;
        if (messageId != null) {
          await api.call("editMessageText", {
            chat_id: from,
            message_id: messageId,
            text: `${String(query.message.text || "").slice(0, 3000)}\n\n${tr("⏹ این سؤال دیگر باز نیست.")}`,
            reply_markup: { inline_keyboard: [] },
          }).catch(() => {});
        }
        return;
      }
      const message = update.message || update.edited_message;
      if (!message) return;
      const from = String(message.chat.id);
      const text = String(message.text || message.caption || "").trim();

      const start = text.match(/^\/start(?:@\w+)?\s*(\S+)?$/);
      if (start) {
        const code = bridge.integration(id)?.settings.pairingCode;
        if (code && start[1] && start[1].toUpperCase() === code) {
          bridge.pair(id, from, message.chat);
          await sendText(from, tr("✅ این گفتگو به {name} وصل شد. هر چه بنویسی به ایجنت می‌رسد.\n/new گفتگوی تازه · /chats گفتگوهای قبلی · /model انتخاب مدل · /stop توقف کار فعلی", { name: PERSONA.name, latin: PERSONA.latin }));
        } else if (!paired().has(from)) {
          await sendText(from, tr("این ربات خصوصی است. کد اتصال را از تنظیمات بگیر و بفرست: /start CODE"));
        }
        return;
      }

      // Numbered answer to a pending /agent ask_owner (before the private-chat gate), from the
      // owner only (manager.mjs senderOwns): anyone else's number is an ordinary message.
      const choice = text.match(/^([1-6])$/);
      const senderId = message.from?.id ?? null;
      // A reply to a question card, in the owner's (or requester's) own words or as an option's
      // number. The card is looked up in the database (manager.mjs askForCard), so one sent before a
      // restart, or closed and asked again since, still reaches its chat's open question; a reply to
      // a card with nothing open behind it is never a new request.
      const repliedTo = message.reply_to_message?.message_id;
      const card = repliedTo != null ? bridge.askForCard?.(id, from, Number(repliedTo)) : null;
      const answerCard = async (words) => {
        const closeCard = (note) => channel.deliver(from, { closeQuestion: { messageId: Number(repliedTo), note: card.text ? `❓ ${card.text}\n\n${note}` : note } });
        // A number picks the card's own option; on a later question of the chat it goes as that label.
        const picked = choice && words === text ? Number(choice[1]) - 1 : null;
        const index = picked != null && !card.successor ? picked : null;
        const answer = index != null ? null : picked != null && card.options[picked] ? card.options[picked] : words;
        const done =
          !card.closed &&
          ((await bridge.answerOwnerAsk?.(id, index, card.askId, { senderId, text: answer })) ||
            (paired().has(from) ? await bridge.answer(id, from, index, card.askId, { senderId, text: answer }) : false));
        if (!done) {
          if (card.closed) await closeCard(tr("⏹ این سؤال دیگر باز نیست."));
          await sendText(from, tr("این سؤال دیگر باز نیست.")).catch(() => {});
          return;
        }
        // The card answered was this one's successor: this one shows the answer too (its own is
        // closed by clearQuestion).
        if (card.successor) await closeCard(tr("✅ پاسخ: {answer}", { answer: String(answer).slice(0, 200) }));
        await sendText(from, card.title ? tr("✅ گرفتم — به «{title}» رسید.", { title: card.title }) : tr("✅ گرفتم.")).catch(() => {});
      };
      if (card && text) {
        await answerCard(text);
        return;
      }
      if (choice && (bridge.ownerAskCountFor?.(id, senderId) || 0) > 0) {
        if (await bridge.answerOwnerAsk?.(id, Number(choice[1]) - 1, null, { senderId })) {
          await sendText(from, tr("✅ گرفتم.")).catch(() => {});
          return;
        }
        if (bridge.ownerAskCountFor(id, senderId) > 1) {
          await sendText(from, tr("چند سؤال باز است؛ دکمهٔ همان پیام را بزن تا به چت درست برود.")).catch(() => {});
          return;
        }
      }

      if (!paired().has(from)) return; // strangers get nothing after the /start hint

      // /model and /models both show the models this conversation may run on as buttons with the
      // current one ticked. The pick pins the chat's model column, so it survives a restart and
      // holds until the next /model.
      if (/^\/(?:model|models)(?:@\w+)?\s*$/.test(text)) {
        const menu = await bridge.modelMenu?.(id, from, {});
        if (!menu) return;
        if (!menu.buttons?.length) {
          await sendText(from, menu.text || tr("مدلی برای انتخاب نیست."));
          return;
        }
        const prev = modelMenuByChat.get(String(from));
        modelMenuByChat.set(String(from), { pickId: menu.pickId, messageId: null });
        const sent = await sendText(from, menu.text, {
          // manager.mjs modelMenu gives a flat list, one model per row; a row of buttons is taken too.
          reply_markup: { inline_keyboard: menu.buttons.map((row) => (Array.isArray(row) ? row : [row]).map((b) => ({ text: String(b.text).slice(0, 60), callback_data: `m:${menu.pickId}:${b.index}` }))) },
        });
        const entry = modelMenuByChat.get(String(from));
        if (entry?.pickId === menu.pickId) entry.messageId = sent?.message_id ?? sent?.id ?? null;
        // Only the latest menu stays live; an older one edits to a closed note when it is tapped.
        if (prev?.messageId != null && prev.messageId !== entry?.messageId) {
          try {
            await api.call("editMessageReplyMarkup", { chat_id: from, message_id: prev.messageId, reply_markup: { inline_keyboard: [] } });
          } catch {
            /* already gone */
          }
        }
        return;
      }
      // /chats [متن]: his chats as buttons (manager.mjs chatMenu); a tap moves this conversation onto one.
      const chats = text.match(/^\/chats(?:@\w+)?(?:\s+([\s\S]+))?$/);
      if (chats) {
        const menu = bridge.chatMenu?.(id, from, { query: chats[1] || "" });
        if (!menu) return;
        await sendText(from, menu.text, menu.buttons?.length ? { reply_markup: chatMenuKeyboard(menu) } : {});
        return;
      }
      if (/^\/new(?:@\w+)?$/.test(text)) {
        bridge.newChat(id, from);
        await sendText(from, tr("🆕 گفتگوی تازه شروع شد. سؤالت را بفرست."));
        return;
      }
      if (/^\/stop(?:@\w+)?$/.test(text)) {
        const outcome = await bridge.stop(id, from);
        await sendText(from, outcome ? tr("⏹ متوقف شد.") : tr("کاری در جریان نیست."));
        return;
      }

      if (choice && (await bridge.answer(id, from, Number(choice[1]) - 1, null, { senderId }))) return;

      const images = [];
      const photo = message.photo?.at(-1);
      if (photo) {
        const file = await api.downloadFile(photo.file_id).catch(() => null);
        if (file) images.push({ mimeType: "image/jpeg", data: file.data.toString("base64") });
      }
      const audio = message.voice || message.audio || (message.document && (/^audio\//.test(String(message.document.mime_type || "")) || message.document.mime_type === "application/ogg") ? message.document : null);
      let transcript = "";
      const botVoiceEnabled = String(voiceSettings()?.telegramBotVoice || "on").trim().toLowerCase() !== "off";
      if (audio && botVoiceEnabled) {
        if (Number(audio.file_size || 0) > MAX_AUDIO_BYTES) {
          await sendText(from, tr("این پیام صوتی بزرگ‌تر از ۱۵ مگابایت است؛ کوتاه‌تر بفرستید.")).catch(() => {});
          if (!text && !images.length) return;
        } else if (typeof transcribe !== "function") {
          if (!text && !images.length) {
            await sendText(from, tr("تبدیل پیام صوتی به متن روی این ربات فعال نیست.")).catch(() => {});
            return;
          }
        } else {
          await api.call("sendChatAction", { chat_id: from, action: "typing" }).catch(() => {});
          try {
            const file = await api.downloadFile(audio.file_id);
            const mime = audio.mime_type || (message.voice ? "audio/ogg" : "audio/mpeg");
            transcript = String((await transcribe(file.data, mime)) || "").trim();
          } catch (error) {
            // The reason (a missing key, a refused model) is the owner's setup: it goes to the log, never
            // to whoever wrote to the bot. Caption/images still go on.
            log.warn?.(`[bots] ${id}: voice not transcribed: ${error?.message || error}`);
            if (!text && !images.length) {
              await sendText(from, tr(VOICE_FAILED_TEXT)).catch(() => {});
              return;
            }
          }
          if (card && transcript) {
            await answerCard(transcript);
            return;
          }
          if (!transcript && !text && !images.length) {
            await sendText(from, tr("چیزی در پیام صوتی شنیده نشد.")).catch(() => {});
            return;
          }
        }
      }
      const combinedText = [transcript ? `[پیام صوتی]: ${transcript}` : "" /* i18n-ignore: text for the model */, text].filter(Boolean).join("\n");
      if (!combinedText && !images.length) return;
      await api.call("sendChatAction", { chat_id: from, action: "typing" }).catch(() => {});
      await bridge.receive(id, from, {
        text: combinedText || "این تصویر را ببین.", /* i18n-ignore: text for the model */ images, title: message.chat.title || message.chat.first_name,
        // Who wrote it, and whether it is someone else's message passed on (manager.mjs ownerWroteIt).
        senderId: message.from?.id ?? null,
        // An inline bot's result (via_bot) was written by that bot, not by the sender.
        forwarded: Boolean(message.forward_origin || message.forward_from || message.forward_from_chat || message.forward_sender_name || message.forward_date || message.via_bot),
        person: { name: [message.chat.first_name, message.chat.last_name].filter(Boolean).join(" ") || message.chat.title || from, username: message.from?.username || null, data: { platform: "telegram", chatType: message.chat.type || null } },
      });
    },

    async start() {
      let offset = 0;
      let delay = 1000;
      try {
        const me = await api.getMe();
        status.username = me.username || me.first_name;
        bridge.saveSettings(id, { username: status.username });
        // The bot's own «/» menu (/new /stop /model /models) — the
        // exact commands handleUpdate answers to, so the button never offers something dead.
        try {
          await api.call("setMyCommands", {
            commands: [
              { command: "new", description: tr("گفتگوی تازه") },
              { command: "chats", description: tr("گفتگوهای من (رفتن به یکی و جواب دادن)") },
              { command: "model", description: tr("مدل این گفتگو (انتخاب با دکمه)") },
              { command: "models", description: tr("مدل‌های قابل انتخاب") },
              { command: "stop", description: tr("توقف کار فعلی") },
            ],
          });
        } catch (error) {
          log.warn?.(`[${integration.kind}] setMyCommands failed: ${error.message}`);
        }
      } catch (error) {
        status.lastError = error.message;
      }

      // Prefer webhook when we have a public HTTPS URL — avoids getUpdates Conflict with other pollers.
      if (webhookUrl) {
        try {
          await api.call("setWebhook", {
            url: webhookUrl,
            allowed_updates: ["message", "edited_message", "callback_query"],
            // Messages written while we restarted (a deploy) are still delivered (2026-12 audit).
            drop_pending_updates: false,
            ...(webhookSecret ? { secret_token: webhookSecret } : {}),
          });
          status.state = "webhook";
          status.lastError = null;
          status.userMessage = null;
          status.lastPollAt = new Date().toISOString();
          log.info?.(`[${integration.kind}] webhook ${status.username || id} → ${webhookUrl}`);
          return;
        } catch (error) {
          status.lastError = error.message;
          log.error?.(`[${integration.kind}] setWebhook failed: ${error.message}; falling back to getUpdates`);
        }
      }

      try {
        await api.call("deleteWebhook", { drop_pending_updates: false });
      } catch {
        /* ignore */
      }

      while (!stopped) {
        controller = new AbortController();
        try {
          status.state = "polling";
          const updates = await api.call("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "edited_message", "callback_query"] }, { timeoutMs: 40_000, signal: controller.signal });
          status.lastPollAt = new Date().toISOString();
          status.lastError = null;
          status.userMessage = null;
          delay = 1000;
          for (const update of updates) {
            offset = update.update_id + 1;
            await channel.handleUpdate(update).catch((error) => log.error?.(`[${integration.kind}] update: ${error.message}`));
          }
        } catch (error) {
          if (stopped) break;
          // Another process is already long-polling this bot token — receiving here cannot work.
          // Adapt: mark inbound unavailable, keep trying slowly, never surface a raw stack to the UI.
          if (error?.conflict || /terminated by other getUpdates|Conflict:.*getUpdates/i.test(String(error?.message || ""))) {
            status.state = "unavailable";
            status.lastError = error.message;
            status.userMessage = tr(
              "دریافت پیام این ربات موقتاً در دسترس نیست: توکن هم‌زمان جای دیگری getUpdates می‌شود. ارسال از سوکان‌بان ممکن است هنوز کار کند؛ برای دریافت، long-poll موازی را قطع کن یا ربات جدا بگذار.");
            log.error?.(`[${integration.kind}] getUpdates conflict — inbound unavailable`);
            for (let i = 0; i < 60 && !stopped; i += 1) {
              await new Promise((resolve) => setTimeout(resolve, 1000));
            }
            continue;
          }
          status.state = "error";
          status.lastError = error.message;
          status.userMessage = null;
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * 2, 60_000);
        }
      }
      status.state = "stopped";
    },

    stop() {
      stopped = true;
      controller?.abort();
      if (webhookUrl) {
        api.call("deleteWebhook", { drop_pending_updates: false }).catch(() => {});
      }
    },
  };
  return channel;
}
