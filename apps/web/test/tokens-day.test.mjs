import test from "node:test";
import assert from "node:assert/strict";
import { addDaysToKey, dayKeyIn, dayReportText, quickDays } from "../src/tokens-format.js";

test("quickDays builds today/yesterday in the owner's zone, not the UTC date", () => {
  // 21:00Z on the 10th is already 00:30 on the 11th in Tehran (+03:30).
  const now = new Date("2026-12-10T21:00:00Z");
  assert.equal(now.toISOString().slice(0, 10), "2026-12-10");
  assert.deepEqual(quickDays(now, "Asia/Tehran"), { today: "2026-12-11", yesterday: "2026-12-10", dayBefore: "2026-12-09" });
  assert.equal(quickDays(now, "UTC").today, "2026-12-10");
  assert.equal(dayKeyIn(now, "Not/AZone"), "2026-12-10"); // a bad zone falls back to UTC instead of throwing
});

test("addDaysToKey crosses month and year ends", () => {
  assert.equal(addDaysToKey("2026-03-01", -1), "2026-02-28");
  assert.equal(addDaysToKey("2027-01-01", -2), "2026-12-30");
});

test("dayReportText: header, totals line, numbered chats by share, no table", () => {
  const day = {
    date: "2026-12-10",
    totals: { total: 270_000_000, fresh: 9_000_000, cacheRead: 261_000_000, cost: 123.4 },
    chats: [
      { chatId: "abcdef123456", title: "Griffin tokens", sharePct: 62.4, fresh: 6_000_000, total: 200_000_000, cost: 80, models: ["opus", "sonnet"], turns: 40 },
      { chatId: "zzzzzzzz9999", title: "", sharePct: 0.4, fresh: 1000, total: 5000, cost: 0.5, models: [], turns: 1 },
    ],
  };
  const lines = dayReportText(day).split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[0].includes("2026-12-10"));
  assert.ok(lines[1].includes("270M") && lines[1].includes("9M") && lines[1].includes("$123") && lines[1].includes("2"));
  assert.ok(lines[2].startsWith("1. Griffin tokens") && lines[2].includes("62%") && lines[2].includes("opus, sonnet") && lines[2].includes("40"));
  assert.ok(lines[3].startsWith("2. zzzzzzzz") && lines[3].includes("<1%"));
  assert.equal(dayReportText(day).includes("|---"), false);
});

test("dayReportText: an empty day is two lines; a long list is capped", () => {
  assert.equal(dayReportText({ date: "2026-12-10", totals: {}, chats: [] }).split("\n").length, 2);
  const chats = Array.from({ length: 5 }, (_, i) => ({ chatId: `c${i}`, title: `T${i}`, sharePct: 20, fresh: 1, total: 1, cost: 0, models: ["m"], turns: 1 }));
  const out = dayReportText({ date: "2026-12-10", totals: { total: 5, fresh: 5, cacheRead: 0, cost: 0 }, chats }, { max: 3 }).split("\n");
  assert.equal(out.length, 2 + 3 + 1);
  assert.equal(dayReportText(null), "");
});
