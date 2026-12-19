import test from "node:test";
import assert from "node:assert/strict";
import { planWaves, scopesOverlap, writesConflict, compactReceipt, MAX_TASKS, RECEIPT_TOKENS } from "../src/dag-lanes.mjs";
import { estimateTextTokens } from "../src/token-estimate.mjs";

const t = (id, deps = [], writes = []) => ({ id, deps, writes });

test("independent tasks share one wave, up to the parallel cap, in input order", () => {
  assert.deepEqual(planWaves([t("a"), t("b"), t("c")], { maxParallel: 3 }).waves, [["a", "b", "c"]]);
  assert.deepEqual(planWaves([t("a"), t("b"), t("c"), t("d")], { maxParallel: 3 }).waves, [["a", "b", "c"], ["d"]]);
  assert.deepEqual(planWaves([t("a"), t("b")], { maxParallel: 1 }).waves, [["a"], ["b"]]);
});

test("a task runs in a wave after every task it depends on", () => {
  const { waves } = planWaves([t("c", ["a", "b"]), t("a"), t("b"), t("d", ["c"])]);
  assert.deepEqual(waves, [["a", "b"], ["c"], ["d"]]);
});

test("a dependency cycle, a self dependency, an unknown dependency and a duplicate id are refused", () => {
  assert.match(planWaves([t("a", ["b"]), t("b", ["a"])]).error, /cycle/);
  assert.match(planWaves([t("a", ["a"])]).error, /itself/);
  assert.match(planWaves([t("a", ["zzz"])]).error, /unknown task: zzz/);
  assert.match(planWaves([t("a"), t("a")]).error, /duplicate/);
  assert.match(planWaves([{ deps: [] }]).error, /id/);
  assert.equal(planWaves([t("a", ["b"]), t("b", ["a"])]).ok, false);
});

test("empty, non-list and oversized plans are refused", () => {
  assert.equal(planWaves([]).ok, false);
  assert.equal(planWaves(null).ok, false);
  assert.equal(planWaves(Array.from({ length: MAX_TASKS + 1 }, (_, i) => t(`t${i}`))).ok, false);
  assert.equal(planWaves(Array.from({ length: MAX_TASKS }, (_, i) => t(`t${i}`))).ok, true);
});

test("two tasks whose write paths overlap never share a wave; disjoint ones do", () => {
  const { waves } = planWaves([t("a", [], ["/repo/src"]), t("b", [], ["/repo/src/lib.mjs"]), t("c", [], ["/repo/test"])]);
  assert.deepEqual(waves, [["a", "c"], ["b"]]);
  assert.deepEqual(planWaves([t("a", [], ["/x"]), t("b", [], ["/y"])]).waves, [["a", "b"]]);
});

test("a task that writes nothing never clashes", () => {
  assert.deepEqual(planWaves([t("a", [], ["/repo"]), t("b"), t("c")]).waves, [["a", "b", "c"]]);
});

test("scopesOverlap compares whole path segments, not prefixes of names", () => {
  assert.equal(scopesOverlap("/a/b", "/a/b/c"), true);
  assert.equal(scopesOverlap("/a/b/", "/a/b"), true);
  assert.equal(scopesOverlap("/a/b", "/a/bc"), false);
  assert.equal(scopesOverlap("/a", "/b"), false);
  assert.equal(scopesOverlap("", "/b"), true); // an empty scope means everything
  assert.equal(writesConflict(["/a"], ["/b", "/a/x"]), true);
  assert.equal(writesConflict([], ["/a"]), false);
});

test("the same plan always gives the same waves", () => {
  const plan = [t("e", ["a"]), t("a"), t("b"), t("c", ["b"]), t("d")];
  assert.deepEqual(planWaves(plan), planWaves(plan));
});

test("a receipt stays under its token budget however long the worker's text is", () => {
  const long = "این یک خلاصهٔ بسیار طولانی است. ".repeat(500);
  const { text, tokens } = compactReceipt({ id: "t1", status: "finished", summary: long, tools: ["repo_read", "repo_search"] });
  assert.ok(tokens <= RECEIPT_TOKENS, `${tokens} tokens`);
  assert.equal(tokens, estimateTextTokens(text));
  assert.match(text, /رسید کارگر t1 — finished/);
  assert.match(text, /repo_read, repo_search/);
  assert.ok(text.endsWith("…"));
});

test("a receipt takes its evidence from the tools list and the failures, and says so when nothing ran", () => {
  const none = compactReceipt({ id: "t2", status: "finished", summary: "پیدا کردم" });
  assert.match(none.text, /هیچ ابزاری اجرا نشد/);
  const failed = compactReceipt({ id: "t3", status: "error", summary: "", tools: ["kube_get", "kube_get", "http_check"], failures: ["kube_get"], unknowns: ["timeout"] });
  assert.match(failed.text, /kube_get, http_check/);
  assert.equal((failed.text.match(/kube_get/g) || []).length, 2); // once in the tool list, once in the failures
  assert.match(failed.text, /خطای ابزار \(1\)/);
  assert.match(failed.text, /نامعلوم: timeout/);
  assert.match(failed.text, /\(بدون متن\)/);
});

test("serialWrites: one writer per wave even on disjoint paths; readers still join it", () => {
  const plan = planWaves([t("w1", [], ["src/a.mjs"]), t("w2", [], ["web/b.jsx"]), t("r1"), t("w3", [], [""])], { maxParallel: 4, serialWrites: true });
  assert.deepEqual(plan.waves, [["w1", "r1"], ["w2"], ["w3"]]);
  const loose = planWaves([t("w1", [], ["src/a.mjs"]), t("w2", [], ["web/b.jsx"])], { maxParallel: 4 });
  assert.deepEqual(loose.waves, [["w1", "w2"]], "without it disjoint writers may share a wave (unchanged)");
});

test("a short receipt is kept whole", () => {
  const { text } = compactReceipt({ id: "t4", status: "finished", summary: "مسیر: apps/server/src/index.mjs:120", tools: ["repo_search"] });
  assert.match(text, /apps\/server\/src\/index\.mjs:120$/);
  assert.ok(!text.endsWith("…"));
});
