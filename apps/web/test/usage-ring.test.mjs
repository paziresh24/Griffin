import test from "node:test";
import assert from "node:assert/strict";
import { allEngines, chatEngine, contextNear, contextRows, footRing, fullest, ringLevel, ringWindow, windowPercent } from "../src/usage-ring.js";

const usage = {
  providers: [
    { id: "claude", label: "Claude", plan: "claude", enabled: true, state: "ok", windows: [{ label: "۵ ساعته", percentage: 34 }, { label: "هفتگی", percentage: 62 }] },
    { id: "codex", label: "Codex", plan: "codex", enabled: true, state: "ok", windows: [{ label: "۵ ساعته", used: 47, limit: 100 }, { label: "هفتگی", percentage: 91 }] },
    { id: "gemini-2", label: "Gemini", enabled: true, state: "auth", windows: [] },
    { id: "kimi", label: "Kimi", enabled: false, state: "auth", windows: [] },
  ],
};

test("a window's percent: the engine's own, else used / limit, else none", () => {
  assert.equal(windowPercent({ percentage: 33.6 }), 34);
  assert.equal(windowPercent({ used: 30, limit: 120 }), 25);
  assert.equal(windowPercent({ used: 30 }), null);
  assert.equal(fullest([{ pct: 10 }, { pct: null }, { pct: 80 }]).pct, 80);
  assert.equal(fullest([{ pct: null }]), null);
});

test("the ring reads the chat's own engine, its fullest window; an unlisted engine keeps its logo with no number", () => {
  const codex = chatEngine(usage, "codex");
  assert.equal(codex.worst.pct, 91);
  assert.deepEqual(codex.windows.map((w) => w.pct), [47, 91]);
  assert.equal(chatEngine(usage, "claude").worst.pct, 62);
  const bare = chatEngine(usage, "claude-3");
  assert.deepEqual([bare.logo, bare.worst, bare.windows.length], ["claude", null, 0]);
  assert.equal(chatEngine(usage, null), null);
  assert.equal(chatEngine(null, "codex").worst, null, "before /api/usage answers: the engine, no number");
});

test("the foot ring's fallback and panel: the fullest engine of all, every engine with a window or a trouble, and a red dot only for an engine that is on and needs signing in", () => {
  const { list, top, signIn } = allEngines(usage);
  assert.equal(top.id, "codex");
  assert.deepEqual(list.map((e) => e.id), ["claude", "codex", "gemini-2"]);
  assert.equal(signIn, true);
  assert.equal(allEngines({ providers: [usage.providers[0], usage.providers[3]] }).signIn, false);
  assert.deepEqual(allEngines(null), { list: [], top: null, signIn: false });
});

test("the foot ring shows the chat's engine, else the fullest; the rest of its panel is the other engines", () => {
  const onClaude = footRing(usage, "claude");
  assert.equal(onClaude.engine.id, "claude");
  assert.deepEqual(onClaude.others.map((e) => e.id), ["codex", "gemini-2"]);
  assert.equal(onClaude.signIn, true, "the red dot whatever the chat's engine");
  assert.deepEqual(footRing(usage, "gemini-2").others.map((e) => e.id), ["claude", "codex"]);
  // No chat open: the fullest engine. An engine with no plan row (an API key) still leads, bare.
  assert.equal(footRing(usage, null).engine.id, "codex");
  assert.deepEqual(footRing(usage, "openrouter").others.map((e) => e.id), ["claude", "codex", "gemini-2"]);
  // Nothing reported and no chat: no ring.
  assert.deepEqual(footRing(null, null), { engine: null, others: [], signIn: false });
  assert.equal(footRing(null, "claude").engine.logo, "claude", "before /api/usage answers: the chat's engine, no number");
});

// Owner 2026-12-22: three Antigravity accounts in use whose `agy -p /usage` failed were dropped from the panel, and a
// switched-off, blocked login was the one Antigravity row shown («هنوز اون اکانتیه که اصلا تو گریفین اکانتش نیست»).
test("the panel lists every account that is on, a failed reading with its reason, and no switched-off account", () => {
  const why = "error: Eligibility check failed: Your current account is not eligible for Antigravity";
  const live = {
    providers: [
      { id: "openai-antigravity2", label: "a2", plan: "antigravity", logo: "antigravity", enabled: true, state: "ok", windows: [], error: why },
      { id: "openai-antigravity6", label: "a6", plan: "antigravity", logo: "antigravity", enabled: true, state: "ok", windows: [], error: why },
      { id: "openai-antigravity3", label: "off", plan: "antigravity", logo: "antigravity", enabled: false, state: "off", blocked: true, windows: [{ label: "Gemini · هفتگی", percentage: 0 }] },
      { id: "openai-kimicode", label: "Kimi Code", plan: "acp", logo: "kimi-code", enabled: true, state: "ok", windows: [{ label: "ماهانه", percentage: 84 }] },
    ],
  };
  const { list } = allEngines(live);
  assert.deepEqual(list.map((e) => e.id), ["openai-antigravity2", "openai-antigravity6", "openai-kimicode"]);
  assert.equal(list[0].error, why);
  assert.equal(list[2].error, null, "a reading with windows carries no error");
  assert.equal(footRing(live, null).engine.id, "openai-kimicode", "the fullest engine that is on");
  assert.equal(chatEngine(live, "openai-kimicode").logo, "kimi", "Kimi Code wears Kimi's mark, not a chip");
});

test("ring colours: warn near full, bad at the limit, none without a reading", () => {
  assert.deepEqual([ringLevel(null), ringLevel(79), ringLevel(80), ringLevel(99), ringLevel(100), ringLevel(130)], ["none", "ok", "warn", "warn", "bad", "bad"]);
});

test("the context bar turns near within 15% of where the chat compacts, else of the window", () => {
  assert.equal(contextNear({ used: 500_000, window: 1_000_000, compactAt: 600_000 }), false);
  assert.equal(contextNear({ used: 520_000, window: 1_000_000, compactAt: 600_000 }), true);
  assert.equal(contextNear({ used: 100_000, window: 128_000, compactAt: null }), false);
  assert.equal(contextNear({ used: 110_000, window: 128_000, compactAt: null }), true);
  assert.equal(contextNear(null), false);
});

test("the breakdown: three big rows, «سایر» with its parts, the reserve and the free space; empty rows drop", () => {
  const categories = [
    { key: "messages", tokens: 116_400 },
    { key: "system_prompt", tokens: 10_900 },
    { key: "system_tools", tokens: 16_700 },
    { key: "mcp_tools", tokens: 22_800 },
    { key: "skills", tokens: 10_000 },
    { key: "memory", tokens: 1_100 },
    { key: "agents", tokens: 0 },
    { key: "autocompact_buffer", tokens: 33_000 },
    { key: "free", tokens: 289_100 },
  ];
  const { main, segments } = contextRows(categories);
  assert.deepEqual(main.map((r) => r.key), ["messages", "mcp_tools", "system_tools", "other", "autocompact_buffer", "free"]);
  const other = main.find((r) => r.key === "other");
  assert.equal(other.tokens, 22_000);
  assert.deepEqual(other.parts.map((p) => p.key), ["system_prompt", "skills", "memory"]);
  assert.equal(segments.reduce((n, s) => n + s.tokens, 0), 500_000);
  // An engine with only messages: no «سایر», no reserve.
  assert.deepEqual(contextRows([{ key: "messages", tokens: 5 }, { key: "free", tokens: 95 }]).main.map((r) => r.key), ["messages", "free"]);
});

test("the ring uses the account-wide weekly percentage even when another window is fuller", () => {
  const reading = chatEngine({ providers: [{ id: "claude-2", windows: [
    { id: "five_hour", percentage: 18 },
    { id: "seven_day", percentage: 1 },
    { id: "seven_day_opus", percentage: 12 },
  ] }] }, "claude-2");
  assert.equal(reading.worst.pct, 18);
  assert.equal(ringWindow(reading).pct, 1);
  assert.equal(ringWindow({ windows: [], worst: { pct: 18 } }).pct, 18);
});

test("a full window wins over the weekly one: the account is blocked now", () => {
  const reading = chatEngine({ providers: [{ id: "claude-2", windows: [
    { id: "five_hour", percentage: 100 },
    { id: "seven_day", percentage: 30 },
  ] }] }, "claude-2");
  assert.equal(ringWindow(reading).pct, 100);
});
