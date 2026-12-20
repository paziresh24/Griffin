import test from "node:test";
import assert from "node:assert/strict";
import { estimateTextTokens, estimateFamily, fitPrefix, PERSIAN_RATE } from "../src/token-estimate.mjs";

test("Latin text keeps the old rate of one token per three characters", () => {
  assert.equal(estimateTextTokens("abc"), 1);
  assert.equal(estimateTextTokens("a".repeat(300)), 100);
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens(null), 0);
  assert.equal(estimateTextTokens(undefined), 0);
});

test("Persian counts more tokens per character than Latin: that is the point of the estimator", () => {
  const persian = "سلام دنیا، این یک متن آزمایشی است".repeat(10);
  const latin = "x".repeat(persian.length);
  assert.ok(estimateTextTokens(persian) > estimateTextTokens(latin) * 1.5);
  // The old rule (characters / 3) under-counted it by almost half.
  assert.ok(estimateTextTokens(persian) > Math.ceil(persian.length / 3) * 1.4);
});

test("wider scripts cost more again: CJK about one token a character, emoji more", () => {
  assert.equal(estimateTextTokens("你好世界"), 4);
  assert.ok(estimateTextTokens("😀😀") >= 3);
});

test("fitPrefix returns the longest prefix that fits and never splits a code point", () => {
  const text = "سلام ".repeat(100);
  const prefix = fitPrefix(text, 50);
  assert.ok(estimateTextTokens(prefix) <= 50);
  assert.ok(text.startsWith(prefix));
  assert.ok(prefix.length > 0 && prefix.length < text.length);
  const emoji = "😀".repeat(20);
  const cut = fitPrefix(emoji, 4);
  assert.equal([...cut].length, 2); // two whole emoji, never half of a surrogate pair
  assert.equal(fitPrefix("abc", 1000), "abc");
  assert.equal(fitPrefix("abc", 0), "");
});

// Real token counts of two fixed samples, measured 2026-12-06 with the open tokenizers
// (o200k_base, DeepSeek-V3, GLM-4.5, Qwen3). The estimate may be a little high, never low.
const S1 = "دیسک سرور پر شده بود و نوشتن بکاپ گفتگوها شکست خورد؛ بعد از آزادسازی فضا، بررسی سلامت دوباره سبز شد و کارهای نیمه‌تمام ادامه پیدا کردند. این یادداشت فقط برای ثبت علت و راه‌حل است تا دفعهٔ بعد سریع‌تر پیدا شود.";
const S2 = "MR !681 روی feat/f83a7b67 مرج شد و CI سبز بود؛ بعد درخواست نصب روی سرور ثبت شد، ولی /healthz هنوز commit قبلی را نشان می‌دهد.";
const MEASURED = { gpt: [65, 42], deepseek: [80, 50], glm: [81, 48], qwen: [119, 67] };

test("per family the estimate stays within -5 % / +35 % of the measured token count on both samples", () => {
  for (const [family, [real1, real2]] of Object.entries(MEASURED)) {
    for (const [text, real] of [[S1, real1], [S2, real2]]) {
      const est = estimateTextTokens(text, family);
      assert.ok(est >= real * 0.95 && est <= real * 1.35, `${family}: estimate ${est} vs measured ${real}`);
    }
  }
});

test("the default profile (Claude, Gemini and anything unmeasured) is never below the measured GPT, DeepSeek and GLM counts", () => {
  for (const family of ["gpt", "deepseek", "glm"]) {
    assert.ok(estimateTextTokens(S1) >= MEASURED[family][0]);
    assert.ok(estimateTextTokens(S2) >= MEASURED[family][1]);
  }
});

test("families rank like the tokenizers do: GPT cheapest for Persian, Qwen dearest, default in between", () => {
  const rate = (family) => estimateTextTokens(S1, family);
  assert.ok(rate("gpt") < rate("deepseek"));
  assert.ok(rate("deepseek") <= rate("glm"));
  assert.ok(rate("glm") < rate("default"));
  assert.ok(rate("default") < rate("qwen"));
  assert.equal(estimateTextTokens(S1, "no-such-family"), estimateTextTokens(S1, "default"));
});

test("Latin text costs the same in every family", () => {
  const latin = "the quick brown fox ".repeat(40);
  const base = estimateTextTokens(latin);
  for (const family of Object.keys(PERSIAN_RATE)) assert.equal(estimateTextTokens(latin, family), base);
});

test("estimateFamily reads the model id", () => {
  assert.equal(estimateFamily("deepseek-v4.1-flash-1017"), "deepseek");
  assert.equal(estimateFamily("deepseek-v4.1-flash"), "deepseek");
  assert.equal(estimateFamily("glm-5.4"), "glm");
  assert.equal(estimateFamily("z-ai/glm-5.3-flash"), "glm");
  assert.equal(estimateFamily("gpt-5.5"), "gpt");
  assert.equal(estimateFamily("gpt-6.1-sol"), "gpt");
  assert.equal(estimateFamily("openai/gpt-oss-120b"), "gpt");
  assert.equal(estimateFamily("qwen/qwen3.8-27b"), "qwen");
  assert.equal(estimateFamily("gemini-4-hydrogen"), "default");
  assert.equal(estimateFamily("subq-savant-1.4"), "default");
  assert.equal(estimateFamily(""), "default");
  assert.equal(estimateFamily(undefined), "default");
});

test("fitPrefix takes the family too: a cheaper family fits more of the same text", () => {
  const text = "سلام ".repeat(200);
  assert.ok(fitPrefix(text, 100, "gpt").length > fitPrefix(text, 100, "qwen").length);
});
