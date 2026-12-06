// Telegram Premium (custom) emoji for a message the owner's own account sends (owner 2026-12-06: «ایموجی پریمیوم رو هم بزن»).
//
// A bot cannot send them; the owner's Premium account can: the text carries the plain emoji, and a
// MessageEntityCustomEmoji over it (offset/length in UTF-16 units, which is what a JS string index is)
// names the animated one. The ids are not guessed: they are read from Telegram itself — the featured and
// searched emoji packs — and the pack that has the most of the emoji we use wins, so the message looks
// like one set. Anything that fails leaves the plain emoji: a message is never lost for its decoration.

export const WANTED_EMOJI = ["🟢", "🟡", "🔴", "👤", "👥", "📊"];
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
        if (attr?.alt && bare(attr.alt) === bare(ch)) list.push({ id: String(d.id), pack: attr.stickerset?.id != null ? String(attr.stickerset.id) : "" });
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
        const key = attr?.alt ? bare(attr.alt) : "";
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
export function createPremiumSender({ getClient, cache = { get: () => null, set: () => {} }, loadApi = async () => (await import("teleproto")).Api, markSent = () => {}, now = () => Date.now() }) {
  async function ids(client, Api) {
    const cached = cache.get();
    if (cached && now() - cached.at < (Object.keys(cached.ids || {}).length ? WEEK : RETRY)) return new Map(Object.entries(cached.ids || {}));
    const found = await discoverEmojiIds(client, Api);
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
      const entity = chat === "me" && typeof client.getMe === "function" ? await client.getMe() : chat;
      const sent = await client.sendMessage(entity, { message: String(text), formattingEntities: emojiEntities(text, found, Api), linkPreview: false });
      if (sent?.id != null) markSent(sent.id);
      return true;
    },
  };
}
