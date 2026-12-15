// Telegram Premium (custom) emoji for a message the owner's own account sends (owner 2026-12-06: «ایموجی پریمیوم رو هم بزن»).
//
// A bot cannot send them; the owner's Premium account can: the text carries the plain emoji, and a
// MessageEntityCustomEmoji over it (offset/length in UTF-16 units, which is what a JS string index is)
// names the animated one. The ids are not guessed: they are read from Telegram itself — the featured and
// searched emoji packs — and the pack that has the most of the emoji we use wins, so the message looks
// like one set. Anything that fails leaves the plain emoji: a message is never lost for its decoration.

// The emoji the owner's messages use, each mapped to a STATIC (not animated) Premium custom emoji picked for what it MEANS
// in the message, not for the plain emoji it replaces (owner 2026-12-06: «نیاز نیست با ایموجی‌های تو یکی باشن… آیکن
// خوبی برای یه جایی باشن و متن رو حذف کنن»). They all come from one flat icon pack (Bot API getStickerSet "Business_Emojis":
// neither is_animated nor is_video), so the message looks like one set. The plain emoji is only the placeholder in the text
// (and what a bot would show): ⏳ the five-hour window (a clock), 📅 the weekly one (a calendar), 📊 the title (a chart),
// ✅ ok (a check), ❗️ nearly full (an alert), ‼️ full (a red cross), 👤 a person, 👥 several, 🔥 who spent the last five
// hours, 🧠 the models (a head with gears).
export const KNOWN_PREMIUM_EMOJI = {
  "✅": "5321210956414459578",
  "❗️": "5321490326857195357",
  "‼️": "5318894152270749024",
  "🔥": "5321364617459408766",
};
export const WANTED_EMOJI = ["🔥", "✅", "❗️", "‼️"];

// A custom emoji document is static when it is a plain image: animated ones are .tgs or video.
const isStatic = (d) => !d?.mimeType || d.mimeType === "image/webp";

const bare = (e) => String(e).replace(/\uFE0F/g, "");
const MAX_SETS = 16;

/**
 * @returns Map<emoji, documentId string> for the emoji in `want` that Telegram has a Premium one for.
 * First by asking Telegram directly (messages.searchCustomEmoji: the custom emoji for this emoji), keeping the pack
 * that covers most of ours so the message looks like one set; what that misses is looked for in the featured and
 * searched emoji packs.
 */
export async function discoverEmojiIds(client, Api, want = WANTED_EMOJI) {
  const out = new Map();
  // 1. direct search
  const cand = new Map(); // emoji → [{ id, pack }]
  for (const ch of want) {
    try {
      const found = await client.invoke(new Api.messages.SearchCustomEmoji({ emoticon: ch, hash: 0n }));
      const ids = (found?.documentId || []).slice(0, 24);
      if (!ids.length) continue;
      const docs = await client.invoke(new Api.messages.GetCustomEmojiDocuments({ documentId: ids }));
      const list = [];
      for (const d of docs || []) {
        const attr = (d.attributes || []).find((x) => x.className === "DocumentAttributeCustomEmoji");
        if (attr?.alt && bare(attr.alt) === bare(ch) && isStatic(d)) list.push({ id: String(d.id), pack: attr.stickerset?.id != null ? String(attr.stickerset.id) : "" });
      }
      if (list.length) cand.set(ch, list);
    } catch {
      /* this emoji has no direct answer: the packs below may */
    }
  }
  const votes = new Map();
  for (const list of cand.values()) for (const pack of new Set(list.map((c) => c.pack))) if (pack) votes.set(pack, (votes.get(pack) || 0) + 1);
  const best = [...votes].sort((x, y) => y[1] - x[1])[0]?.[0];
  for (const [ch, list] of cand) out.set(ch, (list.find((c) => c.pack === best) || list[0]).id);
  const missing = want.filter((w) => !out.has(w));
  if (!missing.length) return out;
  // 2. packs
  const sets = new Map(); // set id → { id, accessHash }
  const addSets = (list) => {
    for (const s of list || []) {
      const set = s?.set || s;
      if (set?.id != null && set.accessHash != null) sets.set(String(set.id), { id: set.id, accessHash: set.accessHash });
    }
  };
  try {
    addSets((await client.invoke(new Api.messages.GetFeaturedEmojiStickers({ hash: 0n })))?.sets);
  } catch {
    /* no featured list: the searches below still can */
  }
  for (const ch of missing) {
    try {
      addSets((await client.invoke(new Api.messages.SearchEmojiStickerSets({ q: ch, excludeFeatured: false, hash: 0n })))?.sets);
    } catch {
      /* one emoji without a pack */
    }
  }
  const packs = [];
  for (const s of [...sets.values()].slice(0, MAX_SETS)) {
    try {
      const got = await client.invoke(new Api.messages.GetStickerSet({ stickerset: new Api.InputStickerSetID({ id: s.id, accessHash: s.accessHash }), hash: 0 }));
      const by = new Map();
      for (const d of got?.documents || []) {
        const attr = (d.attributes || []).find((x) => x.className === "DocumentAttributeCustomEmoji");
        const key = attr?.alt && isStatic(d) ? bare(attr.alt) : "";
        if (key && !by.has(key)) by.set(key, String(d.id));
      }
      if (by.size) packs.push(by);
    } catch {
      /* a pack that will not open */
    }
  }
  const covers = (by) => missing.filter((w) => by.has(bare(w))).length;
  packs.sort((x, y) => covers(y) - covers(x));
  for (const w of missing) {
    const pack = packs.find((by) => by.has(bare(w)));
    if (pack) out.set(w, pack.get(bare(w)));
  }
  return out;
}

/** Markdown with each wanted emoji as the Telegram rich-text custom-emoji image (![🔥](tg://emoji?id=…)). */
export function premiumMarkdown(text, ids) {
  let out = String(text);
  for (const [emoji, id] of ids) out = out.split(emoji).join(`![${emoji}](tg://emoji?id=${id})`);
  return out;
}

/** The entities that turn every wanted emoji in `text` into its Premium one. */
export function emojiEntities(text, ids, Api) {
  const entities = [];
  const s = String(text);
  for (const [emoji, id] of ids) {
    for (let at = s.indexOf(emoji); at !== -1; at = s.indexOf(emoji, at + emoji.length)) {
      entities.push(new Api.MessageEntityCustomEmoji({ offset: at, length: emoji.length, documentId: BigInt(id) }));
    }
  }
  return entities.sort((a, b) => a.offset - b.offset);
}

const WEEK = 7 * 86_400_000;
const RETRY = 3_600_000;

/**
 * { send(text) → true when sent as the owner's account with Premium emoji; false/throws → the caller falls back }.
 * getClient: the owner's Telegram account client (null when none); cache: { get(), set(v) } for the ids.
 */
export function createPremiumSender({ getClient, cache = { get: () => null, set: () => {} }, loadApi = async () => (await import("teleproto")).Api, loadRich = async () => (await import("teleproto")).Rich, markSent = () => {}, now = () => Date.now() }) {
  async function ids(client, Api) {
    const cached = cache.get();
    if (cached && now() - cached.at < (Object.keys(cached.ids || {}).length ? WEEK : RETRY)) return new Map([...Object.entries(KNOWN_PREMIUM_EMOJI), ...Object.entries(cached.ids || {})]);
    // Telegram's own listed ids first; only what they do not cover is asked of the account.
    const found = new Map(Object.entries(KNOWN_PREMIUM_EMOJI));
    const missing = WANTED_EMOJI.filter((w) => !found.has(w));
    if (missing.length) for (const [emoji, id] of await discoverEmojiIds(client, Api, missing)) found.set(emoji, id);
    cache.set({ at: now(), ids: Object.fromEntries(found) });
    return found;
  }
  return {
    ids,
    async send(text, chat = "me") {
      const client = getClient();
      if (!client) return false;
      const Api = await loadApi();
      const found = await ids(client, Api);
      if (!found.size) return false;
      const entity = chat === "me" && typeof client.getMe === "function" ? await client.getMe() : /^-?\d+$/.test(String(chat)) ? Number(chat) : chat;
      // Rich text (Markdown: heading, bold, list) with the Premium emoji as custom-emoji images; right-to-left for Persian.
      const markdown = premiumMarkdown(text, found);
      const Rich = await loadRich();
      const sent = await client.sendMessage(entity, { richMessage: Rich.markdown(markdown, { rtl: /[\u0600-\u06FF]/.test(markdown) }) });
      if (sent?.id != null) markSent(sent.id);
      return true;
    },
  };
}
