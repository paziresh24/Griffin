import { test } from "node:test";
import assert from "node:assert/strict";
import { createPremiumSender, discoverEmojiIds, emojiEntities } from "../src/premium-emoji.mjs";

// A stand-in for teleproto's Api: every class just keeps its arguments.
const cls = (name) => class { constructor(a = {}) { Object.assign(this, a); this.className = name; } };
const Api = {
  messages: { GetFeaturedEmojiStickers: cls("GetFeatured"), SearchEmojiStickerSets: cls("Search"), GetStickerSet: cls("GetSet"), SearchCustomEmoji: cls("SearchCustom"), GetCustomEmojiDocuments: cls("CustomDocs") },
  InputStickerSetID: cls("InputStickerSetID"),
  MessageEntityCustomEmoji: cls("MessageEntityCustomEmoji"),
};
const doc = (id, alt) => ({ id, attributes: [{ className: "DocumentAttributeCustomEmoji", alt }] });
// Two packs: «small» has one of our emoji, «big» has four.
const packs = {
  1: { documents: [doc(101n, "🟢")] },
  2: { documents: [doc(201n, "🟢"), doc(202n, "🔴"), doc(203n, "👤"), doc(204n, "📊"), doc(205n, "😀")] },
};
const fakeClient = (log = []) => ({
  invoke: async (req) => {
    log.push(req.className);
    if (req.className === "SearchCustom") throw new Error("no direct search in this fake");
    if (req.className === "GetFeatured") return { sets: [{ set: { id: 1n, accessHash: 11n } }] };
    if (req.className === "Search") return { sets: [{ set: { id: 2n, accessHash: 22n } }] };
    if (req.className === "GetSet") return packs[Number(req.stickerset.id)];
    throw new Error("unexpected " + req.className);
  },
});

test("discover: the pack with most of our emoji wins, the rest fill from the other packs", async () => {
  const ids = await discoverEmojiIds(fakeClient(), Api);
  assert.equal(ids.get("🟢"), "201", "from the big pack, not the small one");
  assert.equal(ids.get("🔴"), "202");
  assert.equal(ids.get("👤"), "203");
  assert.equal(ids.get("📊"), "204");
  assert.ok(!ids.has("🟡"), "an emoji no pack has stays plain");
});

test("a client that fails everywhere finds nothing, without throwing", async () => {
  const ids = await discoverEmojiIds({ invoke: async () => { throw new Error("FLOOD_WAIT"); } }, Api);
  assert.equal(ids.size, 0);
});

test("entities sit on every wanted emoji, in UTF-16 units, in order", () => {
  const text = "‏📊 مصرف\n‏🟢 a\n‏👤 b 🟢";
  const e = emojiEntities(text, new Map([["🟢", "201"], ["📊", "204"], ["👤", "203"]]), Api);
  assert.equal(e.length, 4);
  assert.deepEqual(e.map((x) => x.offset), [...e.map((x) => x.offset)].sort((a, b) => a - b));
  for (const x of e) assert.equal(x.length, 2, "an emoji is two UTF-16 units");
  for (const x of e) assert.ok(["🟢", "📊", "👤"].includes(text.slice(x.offset, x.offset + x.length)), "the entity covers exactly an emoji");
  assert.equal(e[0].documentId, 204n);
});

test("the sender: ids are cached, Saved Messages is the target, no client means no send", async () => {
  const log = [];
  const sent = [];
  let kv = null;
  const client = { ...fakeClient(log), getMe: async () => ({ id: "me-entity" }), sendMessage: async (entity, opts) => (sent.push({ entity, opts }), { id: 77 }) };
  const marked = [];
  const sender = createPremiumSender({ getClient: () => client, cache: { get: () => kv, set: (v) => (kv = v) }, loadApi: async () => Api, markSent: (id) => marked.push(id) });
  assert.equal(await sender.send("🟢 hi"), true);
  assert.equal(sent[0].entity.id, "me-entity");
  assert.equal(sent[0].opts.formattingEntities.length, 1);
  assert.equal(sent[0].opts.formattingEntities[0].documentId, 201n);
  assert.deepEqual(marked, [77]);
  const calls = log.length;
  assert.equal(await sender.send("🔴 again"), true);
  assert.equal(log.length, calls, "the second message reads no packs: the ids are cached");
  assert.equal(await createPremiumSender({ getClient: () => null, loadApi: async () => Api }).send("x"), false);
  // nothing found: not sent here (the caller falls back to the bot), and it is not retried for an hour
  const empty = createPremiumSender({ getClient: () => ({ invoke: async () => { throw new Error("x"); }, sendMessage: async () => assert.fail("must not send") }), loadApi: async () => Api });
  assert.equal(await empty.send("🟢"), false);
});

test("discover asks Telegram for each emoji directly and keeps the pack that covers most", async () => {
  const mk = (id, alt, pack) => ({ id, attributes: [{ className: "DocumentAttributeCustomEmoji", alt, stickerset: { id: pack } }] });
  const bySearch = { "🟢": [1n, 2n], "🔴": [3n], "👤": [4n] };
  const docs = { 1n: mk(1n, "🟢", 10n), 2n: mk(2n, "🟢", 20n), 3n: mk(3n, "🔴", 20n), 4n: mk(4n, "👤", 20n) };
  const client = {
    invoke: async (req) => {
      if (req.className === "SearchCustom") return { documentId: bySearch[req.emoticon] || [] };
      if (req.className === "CustomDocs") return req.documentId.map((i) => docs[i]);
      throw new Error("packs not needed here");
    },
  };
  const ids = await discoverEmojiIds(client, Api, ["🟢", "🔴", "👤"]);
  assert.equal(ids.get("🟢"), "2", "pack 20 has all three: its green circle, not the first one found");
  assert.equal(ids.get("🔴"), "3");
  assert.equal(ids.get("👤"), "4");
});
