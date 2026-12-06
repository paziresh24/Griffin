// A token estimate that reads the script (2026-12-06, phase 3 of the token-efficiency upgrade).
// The old rule was characters / 3 everywhere. That is right for Latin text and under for Persian,
// but how far under depends on the engine's tokenizer, so the Persian rate is per model family.
//
// MEASURED 2026-12-06 with the open tokenizers on 862 chunks of this install's own text (HANDOFF.md
// and 159 recent chats; 47 % Latin, 50 % Persian letters, 1 % ZWNJ), least-squares fit of tokens
// per character:                       Latin   Persian letter   ZWNJ
//   GPT-5 / Codex   (o200k_base)       0.30      0.39           ~0.7
//   DeepSeek-V3                        0.32      0.44           ~2 (1 % of the text: noisy)
//   GLM-4.5                            0.30      0.47           ~1.2
//   Qwen3                              0.31      0.72           ~0.5
//   old GPT-4       (cl100k_base)      0.30      0.87           ~1.2
// Claude's and Gemini's tokenizers are not public, so they are NOT measured: they use the default
// profile, which sits between the measured ones (on purpose a little high, never low).
// The Latin rate stays 1/3 (measured 0.30–0.32: a small safety margin, and Latin text behaves exactly
// as it always did). The estimate only decides "is this prompt about to outgrow its window / its
// budget"; a real usage report replaces it as soon as one arrives.
//
// Per code point: ASCII 1/3; an Arabic-script letter the family's Persian rate; ZWNJ 1.0 (measured
// range 0.5–2); any other two-byte letter 0.6; other three-byte 0.8 (symbols, arrows: measured
// 0.6–0.9); four-byte 1.5 (emoji: not measured).

const LATIN = 1 / 3;
const OTHER_TWO = 0.6;
const ZWNJ = 1.0;
const OTHER_THREE = 0.8;
const FOUR = 1.5;

// Persian-letter rate per family, the measured fit rounded UP to the next 0.05.
export const PERSIAN_RATE = Object.freeze({ default: 0.6, gpt: 0.4, deepseek: 0.45, glm: 0.5, qwen: 0.75 });

/** The estimate family of a model id ("gpt-5.5", "deepseek-v4.1-flash", "glm-5.4" …); "default" when unknown. */
export function estimateFamily(modelId) {
  const id = String(modelId ?? "").toLowerCase();
  if (/deepseek/.test(id)) return "deepseek";
  if (/glm|z-ai|zai/.test(id)) return "glm";
  if (/qwen/.test(id)) return "qwen";
  if (/gpt|codex|(^|[/:-])o\d/.test(id)) return "gpt";
  return "default";
}

const isArabicScript = (code) => (code >= 0x600 && code <= 0x6ff) || (code >= 0x750 && code <= 0x77f) || (code >= 0xfb50 && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff);

function weigh(code, persian) {
  if (code < 0x80) return LATIN;
  if (code === 0x200c) return ZWNJ;
  if (isArabicScript(code)) return persian;
  if (code < 0x800) return OTHER_TWO;
  return code < 0x10000 ? OTHER_THREE : FOUR;
}

/** Estimated tokens of one string for a family (never negative, rounded up). */
export function estimateTextTokens(text, family = "default") {
  const value = typeof text === "string" ? text : String(text ?? "");
  const persian = PERSIAN_RATE[family] ?? PERSIAN_RATE.default;
  let tokens = 0;
  for (const char of value) tokens += weigh(char.codePointAt(0), persian);
  return Math.ceil(tokens);
}

/** The longest prefix of `text` that fits in `tokens` (never splits a code point). */
export function fitPrefix(text, tokens, family = "default") {
  const value = typeof text === "string" ? text : String(text ?? "");
  const persian = PERSIAN_RATE[family] ?? PERSIAN_RATE.default;
  let used = 0;
  let out = 0;
  for (const char of value) {
    used += weigh(char.codePointAt(0), persian);
    if (used > tokens) break;
    out += char.length;
  }
  return value.slice(0, out);
}
