import test from "node:test";
import assert from "node:assert/strict";
import { chatsByDay, dayWindowUtc, isDateKey } from "../src/token-usage.mjs";

test("chatsByDay: a multi-day chat counts only the target day's turns", () => {
  const rows = [
    { at: "2026-12-09T10:00:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 1000, output_tokens: 1000 } },
    { at: "2026-12-10T08:00:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300 } },
    { at: "2026-12-10T09:00:00Z", chatId: "b", title: "B", model: "sonnet", usage: { input_tokens: 1, output_tokens: 2 } },
    { at: "2026-12-11T08:00:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 5000, output_tokens: 5000 } },
  ];
  const out = chatsByDay(rows, { date: "2026-12-10", timeZone: "Asia/Tehran" });
  const a = out.chats.find((c) => c.chatId === "a");
  assert.equal(a.turns, 1);
  assert.equal(a.total, 330);
  assert.equal(a.fresh, 30);
  assert.equal(a.cacheRead, 300);
  assert.equal(a.lastAt, "2026-12-10T08:00:00.000Z");
  assert.equal(out.chats.length, 2);
});

test("chatsByDay: Tehran 00:00–03:30 (the previous UTC day) belongs to the Tehran day", () => {
  const rows = [
    { at: "2026-12-09T20:45:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 7, output_tokens: 3 } }, // 00:15 on the 10th in Tehran
    { at: "2026-12-10T20:45:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 100, output_tokens: 100 } }, // 00:15 on the 11th
  ];
  const tehran = chatsByDay(rows, { date: "2026-12-10", timeZone: "Asia/Tehran" });
  assert.equal(tehran.totals.total, 10);
  assert.equal(chatsByDay(rows, { date: "2026-12-10", timeZone: "UTC" }).totals.total, 200);
  // the UTC window used by the route holds the row either way
  const { since, until } = dayWindowUtc("2026-12-10");
  for (const r of rows.slice(0, 1)) assert.ok(r.at >= since && r.at < until);
});

test("chatsByDay: Σ chats equals totals, shares add to 100, an empty day is never NaN", () => {
  const rows = [
    { at: "2026-12-10T08:00:00Z", chatId: "a", title: "A", model: "sonnet", usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 20, cache_read_input_tokens: 900 } },
    { at: "2026-12-10T09:00:00Z", chatId: "b", title: "B", model: "sonnet", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 40 } },
    { at: "2026-12-10T10:00:00Z", chatId: "a", title: "A", model: "unpriced-model-x", usage: { input_tokens: 3, output_tokens: 3 } },
    { at: "2026-12-10T11:00:00Z", chatId: "c", title: "C", model: "sonnet", usage: {} }, // no usage: ignored
  ];
  const out = chatsByDay(rows, { date: "2026-12-10", timeZone: "Asia/Tehran" });
  const sum = (k) => out.chats.reduce((s, c) => s + c[k], 0);
  for (const k of ["fresh", "total", "input", "output", "cacheWrite", "cacheRead", "turns"]) assert.equal(sum(k), out.totals[k], k);
  assert.ok(Math.abs(sum("cost") - out.totals.cost) < 1e-9);
  assert.ok(Math.abs(sum("sharePct") - 100) < 1e-6);
  assert.equal(out.chats.some((c) => c.chatId === "c"), false);
  assert.ok(out.chats.every((c, i, l) => i === 0 || l[i - 1].cost >= c.cost));
  assert.ok(out.chats.every((c) => Number.isFinite(c.sharePct)));

  const empty = chatsByDay([], { date: "2026-12-10", timeZone: "UTC" });
  assert.equal(empty.totals.total, 0);
  assert.deepEqual(empty.chats, []);
  // no priced model → falls back to fresh, still finite and summing to 100
  const free = chatsByDay([{ at: "2026-12-10T08:00:00Z", chatId: "z", title: "Z", model: "unpriced-model-x", usage: { input_tokens: 5, output_tokens: 5 } }], { date: "2026-12-10", timeZone: "UTC" });
  assert.equal(free.chats[0].sharePct, 100);
});

test("isDateKey accepts only real YYYY-MM-DD dates", () => {
  assert.equal(isDateKey("2026-12-10"), true);
  for (const bad of ["2026-13-01", "2026-02-30", "26-12-10", "2026-12-10T00:00", "", undefined]) assert.equal(isDateKey(bad), false, String(bad));
});
