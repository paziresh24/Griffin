import test from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseAnswer, digestLines, MAX_PICKS } from "../src/describe-search.mjs";

const chats = [
  { id: "a", title: "قطعی QuestDB", updated_at: "2026-12-11 10:00:00", first: "سرور  QuestDB\nپایین است" },
  { id: "b", title: "لیمیت هیدروژن", updated_at: "2026-12-12T08:00:00Z", first: "مدل لیمیت خورده" },
];

test("digest: one numbered line per chat, whitespace folded", () => {
  const lines = digestLines(chats);
  assert.equal(lines[0], "1 | 2026-12-11 | قطعی QuestDB | سرور QuestDB پایین است");
  assert.match(lines[1], /^2 \| 2026-12-12 \|/);
  assert.match(buildPrompt("چت کوئست", chats), /Description: چت کوئست/);
});

test("answer: only real numbers, each chat once, tolerant of prose around the JSON", () => {
  const out = parseAnswer('بفرمایید:\n[{"n":2,"why":"دربارهٔ هیدروژن"},{"n":2,"why":"تکراری"},{"n":9,"why":"نیست"},{"n":1}]', chats);
  assert.deepEqual(out, [{ id: "b", reason: "دربارهٔ هیدروژن" }, { id: "a", reason: "" }]);
  assert.deepEqual(parseAnswer("[]", chats), []);
  assert.deepEqual(parseAnswer("نمی‌دانم", chats), []);
  assert.deepEqual(parseAnswer("[{broken", chats), []);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, title: "t", first: "" }));
  assert.equal(parseAnswer(JSON.stringify(many.map((_, i) => ({ n: i + 1 }))), many).length, MAX_PICKS);
});

import { wordFallback } from "../src/describe-search.mjs";

test("fallback: chats sharing the most words come first; nothing shared = nothing", () => {
  const out = wordFallback("چت قطعی QuestDB آیدا", [
    { id: "x", title: "سلام", first: "" },
    { id: "a", title: "قطعی QuestDB", first: "پیام آیدا" },
    { id: "b", title: "QuestDB", first: "" },
  ]);
  assert.deepEqual(out.map((r) => r.id), ["a", "b"]);
  assert.match(out[0].reason, /questdb/);
  assert.deepEqual(wordFallback("زززز", [{ id: "x", title: "سلام", first: "" }]), []);
  assert.deepEqual(wordFallback("", []), []);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createApp } from "../src/app.mjs";
import { DIGEST_BUDGET } from "../src/describe-search.mjs";

test("digest: the newest chats get their latest messages and answer; the whole list stays under the budget", () => {
  const rich = { id: "r", title: "t", updated_at: "2026-12-12", first: "شروع", latest: "آخرین پیام", answer: "x".repeat(500) + " خلاصهٔ پایانی" };
  const [line] = digestLines([rich]);
  assert.match(line, /\| آخرین پیام \| …x+ خلاصهٔ پایانی$/);
  const many = Array.from({ length: 250 }, (_, i) => ({ ...rich, id: `c${i}`, latest: "پ".repeat(300) }));
  const lines = digestLines(many, 20_000);
  assert.ok(lines.join("\n").length <= 20_000);
  assert.match(lines[0], /خلاصه/, "the newest keeps its detail");
  assert.doesNotMatch(lines[249], /خلاصه/, "the oldest fall back to title + opening");
  assert.ok(buildPrompt("x", many).length < DIGEST_BUDGET + 2000);
});

test("chatDigests: first message, latest two and the end of the latest answer, for many chats in one query", () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-desc-")), "db.sqlite"));
  try {
    const a = store.createChat({ title: "a", model: "m", mode: "agent" });
    store.appendEvent(a.id, null, "user", { text: "اول" });
    store.appendEvent(a.id, "r", "text", { text: "پاسخ میانی" });
    store.appendEvent(a.id, null, "user", { text: "دوم" });
    store.appendEvent(a.id, null, "user", { text: "سوم" });
    store.appendEvent(a.id, "r2", "text", { text: "جمع‌بندی نهایی" });
    const b = store.createChat({ title: "b", model: "m", mode: "agent" });
    const out = store.chatDigests([a.id, b.id]);
    assert.deepEqual(out.get(a.id), { first: "اول", latest: "سوم / دوم", answer: "جمع‌بندی نهایی" });
    assert.deepEqual(out.get(b.id), { first: "", latest: "", answer: "" });
  } finally {
    store.close();
  }
});

test("POST /api/chats/describe-search: the model sees the digest; picks carry title and why", async () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-desc-")), "db.sqlite"));
  try {
    const a = store.createChat({ title: "قطعی", model: "m", mode: "agent" });
    store.appendEvent(a.id, null, "user", { text: "سرور پایین است" });
    store.appendEvent(a.id, "r", "text", { text: "مشکل از QuestDB بود" });
    let seen = "";
    const app = createApp({ store, runner: {}, asks: {}, describeSearch: async (prompt) => ((seen = prompt), '[{"n":1,"why":"دربارهٔ QuestDB"}]') });
    const out = await (await app.request("/api/chats/describe-search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "همان چت QuestDB" }) })).json();
    assert.match(seen, /مشکل از QuestDB بود/, "the answer's end reaches the model");
    assert.deepEqual(out, { hits: [{ id: a.id, title: "قطعی", why: "دربارهٔ QuestDB", snippet: "دربارهٔ QuestDB" }], on: true });
  } finally {
    store.close();
  }
});
