// The engine forms' value parsing (owner 2026-12-22: «عدد کانتکست میشد دراپ داون یا کمبو … باشه ولی الان
// فیلد متنیه»): the context-window combobox takes a preset, «auto», or a number with K/M.
import test from "node:test";
import assert from "node:assert/strict";
import { CONTEXT_PRESETS, approxTokenSize, formatTokenSize, parseTokenSize, validTimeZone, validUrl } from "../src/form-values.js";

test("context window: empty and auto mean the engine's own number", () => {
  for (const s of ["", "  ", "auto", "AUTO", "خودکار", "خودکار (از موتور)", "Auto (from the engine)", null, undefined]) assert.equal(parseTokenSize(s), null, String(s));
});

test("context window: presets, K/M suffixes, separators and Persian digits", () => {
  assert.equal(parseTokenSize("128K"), 128_000);
  assert.equal(parseTokenSize("400k"), 400_000);
  assert.equal(parseTokenSize("1M"), 1_000_000);
  assert.equal(parseTokenSize("1.5M"), 1_500_000);
  assert.equal(parseTokenSize("1.5m"), 1_500_000);
  assert.equal(parseTokenSize("200000"), 200_000);
  assert.equal(parseTokenSize("200,000"), 200_000);
  assert.equal(parseTokenSize("۲M"), 2_000_000);
  assert.equal(parseTokenSize("۱٫۵M"), 1_500_000);
  for (const n of CONTEXT_PRESETS) assert.equal(parseTokenSize(formatTokenSize(n)), n, `preset ${n} round-trips`);
});

test("context window: anything else is invalid", () => {
  for (const s of ["abc", "0", "-5", "1.5.2", "M", "12x", "0.0001K", "1e6"]) assert.ok(Number.isNaN(parseTokenSize(s)), s);
});

test("token sizes read the way people say them", () => {
  assert.equal(formatTokenSize(1_000_000), "1M");
  assert.equal(formatTokenSize(1_500_000), "1.5M");
  assert.equal(formatTokenSize(128_000), "128K");
  assert.equal(formatTokenSize(1_048_576), "1048576", "an uneven number stays exact");
  assert.equal(formatTokenSize(0), "");
  assert.equal(approxTokenSize(1_048_576), "1M");
  assert.equal(approxTokenSize(262_144), "262K");
});

test("URL and time-zone fields", () => {
  assert.ok(validUrl(""));
  assert.ok(validUrl("https://api.example.com/v1"));
  assert.ok(!validUrl("api.example.com"));
  assert.ok(!validUrl("socks5://127.0.0.1:1080"), "base URLs are http(s) only");
  assert.ok(validUrl("socks5://user:pass@127.0.0.1:1080", ["http", "https", "socks5", "socks5h"]));
  assert.ok(validTimeZone("America/Toronto"));
  assert.ok(validTimeZone(""));
  assert.ok(!validTimeZone("Mars/Base"));
});
