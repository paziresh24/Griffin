import { t } from "./i18n.js";
// Quoted selections waiting in a chat's composer («به گفتگو»): each is kept folded above the
// input with the owner's note about it, and joins the message only when it is sent. Kept per
// chat in the browser, like the draft.
export const MAX_QUOTES = 20;
const key = (chatId) => `griffin:quotes:${chatId || "new"}`;

function read(storage, chatId) {
  try {
    const list = JSON.parse(storage?.getItem(key(chatId)) || "[]");
    return Array.isArray(list) ? list.filter((q) => q && typeof q.text === "string" && q.text.trim()) : [];
  } catch {
    return [];
  }
}

function write(storage, chatId, list) {
  try {
    if (!storage) return;
    if (!list.length) storage.removeItem(key(chatId));
    else storage.setItem(key(chatId), JSON.stringify(list));
  } catch {
    /* private mode or a full quota: the quotes last for this page only */
  }
}

/** The message as the agent reads it: every quote as a blockquote, its note under it, then the typed text. */
export function withQuotes(quotes, text) {
  const blocks = (quotes || []).map((q) => {
    const quoted = `> ${String(q.text).split("\n").join("\n> ")}`;
    const note = String(q.note || "").trim();
    return note ? `${quoted}\n\n${note}` : quoted;
  });
  const typed = String(text || "").trim();
  if (typed) blocks.push(typed);
  return blocks.join("\n\n");
}

/** What goes to the server for a typed message (attachments.js attachmentPayload) and its quotes: a
 * new object, so `typed.typed` stays for the box when the send fails (2026-10-29: deleting it from the
 * same object lost a new chat's text on a 504 during a restart). */
export function sendBody(typed, quotes) {
  const { typed: text, ...body } = typed;
  return quotes?.length ? { ...body, text: withQuotes(quotes, text) } : body;
}

/** One folded line for the composer chip. */
export function quotePreview(text, max = 90) {
  const line = String(text || "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
}

// One store per page: the selection popup adds, the composer shows, the send takes.
export function createQuoteStore(storage) {
  const cache = new Map();
  const listeners = new Set();
  let seq = 0;
  const get = (chatId) => {
    const k = chatId || "new";
    if (!cache.has(k)) cache.set(k, read(storage, chatId));
    return cache.get(k);
  };
  const set = (chatId, list) => {
    cache.set(chatId || "new", list);
    write(storage, chatId, list);
    for (const listener of listeners) listener();
  };
  return {
    get,
    add(chatId, { text, note = "" }) {
      const clean = String(text || "").trim();
      if (!clean) return null;
      const quote = { id: `${Date.now().toString(36)}-${(seq += 1)}-${Math.random().toString(36).slice(2, 7)}`, text: clean, note: String(note || "").trim() };
      set(chatId, [...get(chatId), quote].slice(-MAX_QUOTES));
      return quote;
    },
    // The owner's edit of a waiting quote, in place. A quote cannot be emptied (× removes it), and
    // one already sent is not brought back.
    update(chatId, id, { text, note = "" }) {
      const clean = String(text || "").trim();
      const list = get(chatId);
      const at = list.findIndex((q) => q.id === id);
      if (!clean || at < 0) return null;
      const quote = { ...list[at], text: clean, note: String(note || "").trim() };
      if (quote.text !== list[at].text || quote.note !== (list[at].note || "")) set(chatId, list.map((q, i) => (i === at ? quote : q)));
      return quote;
    },
    // After a send: take out the quotes it carried, but not one edited meanwhile — the message held
    // the old version, so the edit waits for the next one.
    removeSent(chatId, sent) {
      const delivered = new Set(sent);
      const next = get(chatId).filter((q) => !delivered.has(q));
      if (next.length !== get(chatId).length) set(chatId, next);
    },
    remove(chatId, ids) {
      const drop = new Set([].concat(ids));
      const next = get(chatId).filter((q) => !drop.has(q.id));
      if (next.length !== get(chatId).length) set(chatId, next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function pageStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export const quoteStore = createQuoteStore(pageStorage());

// A quote sent to another chat (new or existing): the quote, the owner's words under it, then this line
// naming the chat it came from, so the agent can read that chat when it needs more (chat_read).
export function newChatContextNote(id, title = "") {
  const name = String(title || "").replace(/\s+/g, " ").trim();
  return t("این بخش از گفتگوی {v}(شناسهٔ {id}) است؛ اگر زمینهٔ بیشتری لازم شد، آن گفتگو را با chat_read بخوان.", { v: name ? `«${name}» ` : "", id });
}

// «به چت جدید»: the line naming the chat the quote came from (newChatContextNote).
const ORIGIN_LINE = /^این بخش از گفتگوی (?:«([^»\n]*)» )?\(شناسهٔ ([\w-]+)\) است؛[^\n]*$/; // i18n-ignore

/** A sent message read back for its bubble: [{ type: "quote", text } | { type: "text", text } |
 *  { type: "origin", chatId, title }] in order — what withQuotes (and a pasted «> » blockquote, a
 *  side-chat insert) wrote. null when it has no quote and no origin line: the bubble shows it as is. */
export function parseQuoted(message) {
  const lines = String(message || "").split("\n");
  const parts = [];
  let found = false;
  const push = (type, line) => {
    const last = parts.at(-1);
    if (last && last.type === type) last.lines.push(line);
    else parts.push({ type, lines: [line] });
  };
  // Inside a ``` / ~~~ code block a «>» is code (a shell prompt, a diff, a heredoc), never a quote
  // (audit 12-17: a pasted block with «> » lines was broken into quote bubbles).
  let fence = null;
  for (const line of lines) {
    const opens = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (opens && opens[1][0] === fence[0] && opens[1].length >= fence.length && !line.trim().slice(opens[1].length).trim()) fence = null;
      push("text", line);
      continue;
    }
    if (opens) {
      fence = opens[1];
      push("text", line);
      continue;
    }
    const quoted = /^>\s?(.*)$/.exec(line);
    if (quoted) {
      found = true;
      push("quote", quoted[1]);
      continue;
    }
    const origin = ORIGIN_LINE.exec(line.trim());
    if (origin) {
      found = true;
      parts.push({ type: "origin", chatId: origin[2], title: origin[1] || "", lines: [] });
      continue;
    }
    push("text", line);
  }
  if (!found) return null;
  return parts
    .map((p) => (p.type === "origin" ? { type: "origin", chatId: p.chatId, title: p.title } : { type: p.type, text: p.lines.join("\n").replace(/^\n+|\n+$/g, "") }))
    .filter((p) => p.type === "origin" || p.text.trim());
}
