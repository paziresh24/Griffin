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
