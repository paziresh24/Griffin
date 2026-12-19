import assert from "node:assert/strict";
import { it } from "node:test";
import { createSentIds, mediaFiles, mediaImages, mediaLabel, sniffImageMime } from "../src/integrations/telegram-account.mjs";

it("takes a text file or PDF a colleague sent as an attachment, and nothing else", async () => {
  const client = { downloadMedia: async () => Buffer.from("خطا در ساخت\nline 2") };
  const text = { media: {}, document: { mimeType: "text/plain", size: 20, attributes: [{ fileName: "log.txt" }] } };
  const [file] = await mediaFiles(client, text);
  assert.equal(file.name, "log.txt");
  assert.equal(Buffer.from(file.data, "base64").toString("utf8"), "خطا در ساخت\nline 2");
  assert.deepEqual(await mediaFiles(client, { media: {}, document: { mimeType: "application/zip", size: 20 } }), []);
  assert.deepEqual(await mediaFiles(client, { media: {}, document: { mimeType: "text/plain", size: 50 * 1024 * 1024 } }), []);
  assert.deepEqual(await mediaFiles(client, { media: {}, photo: {} }), []);
  const fake = { media: {}, document: { mimeType: "application/pdf", size: 20 } };
  assert.deepEqual(await mediaFiles({ downloadMedia: async () => Buffer.from("not a pdf") }, fake), []);
});

it("labels media and turns photos / GIF previews into images", async () => {
  assert.equal(mediaLabel({ media: {}, gif: {} }), "[گیف]");
  assert.equal(mediaLabel({}), "");
  const calls = [];
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]);
  const client = { downloadMedia: async (_m, opts) => (calls.push(opts), jpeg) };
  assert.equal((await mediaImages(client, { media: {}, photo: {} }))[0].mimeType, "image/jpeg");
  const gif = { media: {}, gif: {}, document: { mimeType: "video/mp4", thumbs: [{}, {}] } };
  assert.equal((await mediaImages(client, gif)).length, 1);
  assert.deepEqual(calls[1], { thumb: 1 });
  assert.deepEqual(await mediaImages(client, { media: {}, document: { mimeType: "video/mp4", thumbs: [] } }), []);
});

// 2026-12 audit: a sticker's WEBP preview went out as «image/jpeg» and the engine refused the turn.
it("a picture is sent with its real type; what is no picture (Lottie, garbage) is dropped", async () => {
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.alloc(300, 2)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 3)]);
  const sticker = { media: {}, sticker: {}, document: { mimeType: "image/webp", thumbs: [{}] } };
  assert.equal((await mediaImages({ downloadMedia: async () => webp }, sticker))[0].mimeType, "image/webp");
  assert.equal((await mediaImages({ downloadMedia: async () => png }, { media: {}, photo: {} }))[0].mimeType, "image/png");
  const lottie = { media: {}, sticker: {}, document: { mimeType: "application/x-tgsticker", thumbs: [{}] } };
  assert.deepEqual(await mediaImages({ downloadMedia: async () => Buffer.alloc(400, 0x1f) }, lottie), []);
  assert.equal(sniffImageMime(Buffer.from("GIF89a" + "x".repeat(20))), "image/gif");
});

it("sent ids are per chat: a supergroup message with the id of our DM send is not ours", () => {
  const sent = createSentIds(() => "1");
  sent.add({ id: 42, chatId: 555 });
  assert.equal(sent.has({ id: 42, chatId: 555 }), true);
  assert.equal(sent.has({ id: 42, chatId: -100777 }), false);
  sent.add(77);
  assert.equal(sent.has({ id: 77, chatId: -100777 }), true, "a bare id still matches any chat");
});
