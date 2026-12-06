import test from "node:test";
import assert from "node:assert/strict";
import { axisTicks, chartBars, dayBars, formatDayCalendar, formatTokens, labelledDays, modelOrder, niceAxisMax } from "../src/tokens-format.js";

const DAYS = [
  { date: "2026-10-04", total: 0, byModel: {} },
  { date: "2026-10-05", total: 200, byModel: { opus: 150, "GLM-5.3": 50 } },
  { date: "2026-10-06", total: 100, byModel: { "GLM-5.3": 100 } },
];

test("modelOrder: biggest consumer first, so every day stacks in the same order", () => {
  assert.deepEqual(modelOrder(DAYS), ["opus", "GLM-5.3"]);
});

test("dayBars: heights are relative to the busiest day; an empty day has no segments", () => {
  const bars = dayBars(DAYS, modelOrder(DAYS));
  assert.deepEqual(bars[0], { date: "2026-10-04", total: 0, height: 0, segments: [] });
  assert.equal(bars[1].height, 1);
  assert.deepEqual(bars[1].segments, [{ model: "opus", index: 0, tokens: 150, share: 0.75 }, { model: "GLM-5.3", index: 1, tokens: 50, share: 0.25 }]);
  assert.equal(bars[2].height, 0.5);
  assert.deepEqual(dayBars([], []), []);
});

test("formatTokens reaches billions: a month of totals is not written as thousands of millions", () => {
  assert.equal(formatTokens(1_917_000_000), "1.9B");
  assert.equal(formatTokens(774_000_000), "774M");
});

test("labelledDays: about eight evenly spaced labels that always include today and never crowd it", () => {
  const picks = (n) => [...Array(n).keys()].filter((i) => labelledDays(n)(i));
  assert.deepEqual(picks(7), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(picks(30), [1, 5, 9, 13, 17, 21, 25, 29]);
  const ninety = picks(90);
  assert.equal(ninety.at(-1), 89);
  assert.ok(ninety.every((v, k) => k === 0 || v - ninety[k - 1] === 12), "even gaps");
});

test("niceAxisMax and chartBars compute readable Y ticks and separate fresh usage from cache reads", () => {
  assert.equal(niceAxisMax(420_000), 500_000);
  assert.equal(niceAxisMax(1_300_000), 1_500_000);
  const ticks = axisTicks(420_000, 3);
  assert.equal(ticks[0], 500_000);
  assert.equal(ticks.at(-1), 0);

  const sample = [
    { date: "2026-11-28", input: 100, output: 50, cacheWrite: 50, cacheRead: 10_000, total: 10_200, turns: 4, byModel: { a: 10_200 }, freshByModel: { a: 200 }, turnsByModel: { a: 4 } },
    { date: "2026-11-29", input: 300, output: 100, cacheWrite: 0, cacheRead: 500, total: 900, turns: 2, byModel: { a: 900 }, freshByModel: { a: 400 }, turnsByModel: { a: 2 } },
  ];
  const freshChart = chartBars(sample, ["a"], "fresh");
  assert.equal(freshChart.rawMax, 400);
  assert.equal(freshChart.bars[0].value, 200);
  assert.equal(freshChart.bars[1].value, 400);
  assert.equal(freshChart.bars[1].heightPct, 100);

  const turnsChart = chartBars(sample, ["a"], "turns");
  assert.equal(turnsChart.rawMax, 4);
  assert.equal(turnsChart.bars[0].value, 4);

  assert.equal(formatDayCalendar("2026-11-29", "short", "en"), "Nov 29");
});
