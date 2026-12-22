import test from "node:test";
import assert from "node:assert/strict";
import { allEngines, chatEngine, contextNear, contextRows, footRing, fullest, ringLevel, windowPercent } from "../src/usage-ring.js";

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

test("the foot ring shows the chat's engine, else the fullest; its panel lists that one first, then the rest", () => {
  const onClaude = footRing(usage, "claude");
  assert.equal(onClaude.engine.id, "claude");
  assert.deepEqual(onClaude.shown.map((e) => e.id), ["claude", "codex", "gemini-2"]);
  assert.equal(onClaude.signIn, true, "the red dot whatever the chat's engine");
  assert.deepEqual(footRing(usage, "gemini-2").shown.map((e) => e.id), ["gemini-2", "claude", "codex"]);
  // No chat open: the fullest engine. An engine with no plan row (an API key) still leads, bare.
  assert.equal(footRing(usage, null).engine.id, "codex");
  assert.deepEqual(footRing(usage, "openrouter").shown.map((e) => e.id), ["openrouter", "claude", "codex", "gemini-2"]);
  // Nothing reported and no chat: no ring.
  assert.deepEqual(footRing(null, null), { engine: null, shown: [], signIn: false });
  assert.equal(footRing(null, "claude").engine.logo, "claude", "before /api/usage answers: the chat's engine, no number");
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
