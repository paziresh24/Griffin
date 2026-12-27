// Jobs pinned on gemini-4-hydrogen sat for 58h when all six accounts hit «Individual quota reached»
// while a same-tier model on another provider was free (owner 2026-12-12).
import test from "node:test";
import assert from "node:assert/strict";
import { compareModelDistance, equivalentModel, equivalentTwins, isBigStepDown, modelDistance, modelTier, nearestTwins, resolveScore, scoreCeiling, scoreOf, setModelLabeler, setScoreTable } from "../src/model-tier.mjs";
import { keepPinnedModel } from "../src/model-policy.mjs";
import { pickRoute } from "../src/plan-fallback.mjs";
import { rankByState } from "../src/engine-state.mjs";

test("tiers: Gemini 4 / Sonnet / GLM-5 share a tier; flash and mini are lighter; Opus heavier; auto unknown", () => {
  assert.equal(modelTier("gemini-4-hydrogen"), 2);
  assert.equal(modelTier("claude-2:sonnet"), 2);
  assert.equal(modelTier("glm-5.1"), 2);
  assert.equal(modelTier("gemini-3.1-pro"), 2);
  assert.equal(modelTier("gemini-3-flash"), 1);
  assert.equal(modelTier("glm-5.3-flash"), 1);
  assert.equal(modelTier("openai/gpt-4o-mini"), 1);
  assert.equal(modelTier("opus"), 3);
  assert.equal(modelTier("auto"), null);
  assert.equal(modelTier(null), null);
  assert.ok(equivalentModel("gemini-4-hydrogen", "sonnet"));
  assert.ok(!equivalentModel("gemini-4-hydrogen", "haiku"));
  assert.ok(!equivalentModel("auto", "auto"));
});

const kind = (id) => (/^ag\d*$/.test(id) ? "plan-ag" : id);
const raw = [
  { provider: "ag1", model: "gemini-4-hydrogen" },
  { provider: "ag2", model: "gemini-4-argon" },
  { provider: "zai", model: "glm-5.3-flash" },
  { provider: "claude-2", model: "haiku" },
];
const catalogs = { zai: [{ id: "glm-5.3-flash" }, { id: "glm-5.1" }], "claude-2": [{ id: "haiku" }, { id: "sonnet" }, { id: "opus" }] };

test("equivalentTwins adds a same-tier model per account, behind the chosen model, never replacing", () => {
  const kept = keepPinnedModel(raw, { kind, samePool: (a, b) => kind(a) === kind(b) });
  const out = equivalentTwins(kept, { lists: (id) => catalogs[id] || [] });
  const names = out.map((c) => `${c.provider}:${c.model}`);
  assert.ok(names.indexOf("zai:glm-5.1") > names.indexOf("ag2:gemini-4-hydrogen"));
  assert.ok(names.indexOf("zai:glm-5.1") < names.indexOf("zai:glm-5.3-flash"), "before the weaker default");
  assert.ok(names.includes("claude-2:sonnet") && !names.includes("claude-2:opus"));
  assert.equal(out.length, kept.length + 2);
});

test("every gemini account spent: the run goes to the same-tier model on another provider, not to the wait", () => {
  const kept = keepPinnedModel(raw, { kind, samePool: (a, b) => kind(a) === kind(b) });
  const list = equivalentTwins(kept, { lists: (id) => catalogs[id] || [] });
  const down = new Set(["ag1", "ag2"]);
  const stateOf = (id) => (down.has(id) ? { state: "limited", until: Date.now() + 3_600_000 } : { state: "ok" });
  const opts = { usable: (id) => stateOf(id).state === "ok", enabled: () => true, kindOf: kind, pinnedModel: "gemini-4-hydrogen" };
  const picked = pickRoute(rankByState(list, stateOf), { ...opts, equivalent: (c, pin) => equivalentModel(c.model, pin) });
  assert.equal(picked.model, "glm-5.1");
  // Switch off: the old behaviour, wait on the chosen model.
  assert.equal(pickRoute(rankByState(list, stateOf), opts).model, "gemini-4-hydrogen");
  // Only lighter models free: still waits, never a weaker model.
  const onlyLight = (id) => (id === "zai" ? { state: "ok" } : { state: "limited", until: Date.now() + 1e6 });
  const light = [{ provider: "ag1", model: "gemini-4-hydrogen" }, { provider: "zai", model: "glm-5.3-flash" }];
  const p2 = pickRoute(rankByState(light, onlyLight), { usable: (id) => onlyLight(id).state === "ok", enabled: () => true, kindOf: kind, pinnedModel: "gemini-4-hydrogen", equivalent: (c, pin) => equivalentModel(c.model, pin) });
  assert.equal(p2.model, "gemini-4-hydrogen");
});

import { parseScores, refreshScores } from "../src/model-scores.mjs";


const row = (slug, name, score, released = "2026-10-01") => ({ slug, name, release_date: released, evaluations: { artificial_analysis_intelligence_index: score } });
// Real Artificial Analysis values read 2026-12-13 (headline row + effort variants).
const aa = { data: [
  row("claude-sonnet-5-5", "Claude Sonnet 5.5 (max)", 55, "2026-09-28"),
  row("claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (medium)", 31, "2026-09-28"),
  row("claude-sonnet-5-5-high", "Claude Sonnet 5.5 (high)", 41, "2026-09-28"),
  row("claude-sonnet-4-5", "Claude Sonnet 4.5", 40, "2026-02-01"),
  row("gemini-4-hydrogen", "Gemini 4 Hydrogen", 54, "2026-11-12"),
  row("gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (medium)", 41, "2026-11-12"),
  row("kimi-k3-1-pro", "Kimi K3.1 Pro", 47, "2026-10-23"),
  row("glm-5-4", "GLM-5.4", 42, "2026-12-02"),
  row("claude-opus-5-5", "Claude Opus 5.5 (max)", 59, "2026-09-22"),
  row("claude-haiku-5-5", "Claude Haiku 5.5", 37, "2026-10-07"),
  { slug: "no-score", name: "x" },
] };

test("live scores: headline row per model, an alias resolves through its catalog label, asymmetric band", () => {
  const rows = parseScores(aa);
  assert.equal(rows.length, 10);
  setScoreTable(rows);
  setModelLabeler((id) => ({ "syn:large:vision": "Synthetic large (Kimi K3.1 Pro)" })[id] || null);
  assert.equal(scoreOf("gemini-4-hydrogen"), 54);
  assert.equal(scoreOf("claude-2:sonnet"), 55, "the alias takes the newest Sonnet's headline row, like hydrogen's");
  assert.equal(scoreOf("syn:large:vision"), 47, "Synthetic's alias is Kimi K3.1 Pro");
  // Hydrogen 54 ~ Sonnet 55 (the owner's question), both ways.
  assert.ok(equivalentModel("gemini-4-hydrogen", "sonnet"));
  assert.ok(equivalentModel("sonnet", "gemini-4-hydrogen"));
  // Kimi 47 hits its Synthetic limit: Sonnet 55 and Hydrogen 54 take it, GLM-5.4 (42), Haiku (37) are weaker, Opus (59) too heavy.
  assert.ok(equivalentModel("syn:large:vision", "sonnet"));
  assert.ok(equivalentModel("syn:large:vision", "gemini-4-hydrogen"));
  assert.ok(!equivalentModel("syn:large:vision", "glm-5.4"));
  assert.ok(!equivalentModel("syn:large:vision", "haiku"));
  assert.ok(!equivalentModel("syn:large:vision", "opus"));
  assert.ok(!equivalentModel("sonnet", "opus"), "Opus is heavier than Sonnet: never an automatic target");
  assert.equal(equivalentModel("auto", "sonnet"), false);
  setScoreTable([]);
  setModelLabeler(null);
  assert.equal(scoreOf("sonnet"), null);
  assert.ok(equivalentModel("gemini-4-hydrogen", "sonnet"), "no table: the name-pattern tiers");
});

test("refreshScores: fetched with the key, kept in kv, reused inside the TTL, old table kept on failure", async () => {
  const kv = new Map();
  const store = { getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v) };
  let calls = 0;
  const ok = async (url, o) => { calls += 1; assert.equal(o.headers["x-api-key"], "K"); return { ok: true, json: async () => ({ ...aa, pagination: { has_more: !/page=2/.test(url) && false } }) }; };
  assert.equal((await refreshScores({ store, key: "K", fetchImpl: ok, now: 1000 })).length, 10);
  assert.equal((await refreshScores({ store, key: "K", fetchImpl: ok, now: 2000 })).length, 10);
  assert.equal(calls, 1);
  const bad = async () => ({ ok: false, status: 500 });
  let err = null;
  assert.equal((await refreshScores({ store, key: "K", fetchImpl: bad, now: 1000 + 25 * 3600_000, onError: (e) => (err = e) })).length, 10);
  assert.ok(err);
  assert.deepEqual(await refreshScores({ store: { getKv: () => null, setKv() {} }, key: "", fetchImpl: ok }), []);
});

test("fetchScores walks every page", async () => {
  const { fetchScores } = await import("../src/model-scores.mjs");
  const pages = [
    { data: [row("claude-sonnet-5-5", "Sonnet 5.5", 55), row("claude-sonnet-5-5-medium", "Sonnet 5.5 (medium)", 31)], pagination: { has_more: true } },
    { data: [row("gemini-4-hydrogen", "Gemini 4 Hydrogen", 54)], pagination: { has_more: false } },
  ];
  const seen = [];
  const rows = await fetchScores({ key: "K", fetchImpl: async (url) => { seen.push(url); return { ok: true, json: async () => pages[seen.length - 1] }; } });
  assert.equal(rows.length, 3);
  assert.ok(/page=1/.test(seen[0]) && /page=2/.test(seen[1]));
});

import { scopeSwitch } from "../src/plan-fallback.mjs";

test("scopeSwitch keeps every auto-enabled account regardless of kind, never an account with auto off", () => {
  const list = [
    { provider: "claude-2", model: "sonnet" },
    { provider: "claude", model: "sonnet" },
    { provider: "antigravity2", model: "gemini-4-hydrogen" },
    { provider: "zai", model: "glm-5.4" },
  ];
  const open = scopeSwitch(list, { home: list[0], auto: () => true });
  assert.deepEqual(open.map((c) => c.provider), ["claude-2", "claude", "antigravity2", "zai"]);
  const noAuto = scopeSwitch(list, { home: list[0], auto: (id) => id !== "antigravity2" });
  assert.ok(!noAuto.some((c) => c.provider === "antigravity2"), "an account with auto off is still never switched to");
});

test("isBigStepDown and nearestTwins: Opus → DeepSeek Flash is big, Opus → Sonnet/Hydrogen is not", () => {
  setScoreTable(parseScores({
    data: [
      row("claude-opus-5-5", "Claude Opus 5.5", 59),
      row("claude-sonnet-5-5", "Claude Sonnet 5.5", 55),
      row("gemini-4-hydrogen", "Gemini 4 Hydrogen", 54),
      row("kimi-k3-1-pro", "Kimi K3.1 Pro", 47),
      row("deepseek-flash", "DeepSeek Flash", 24),
    ],
  }));
  assert.equal(isBigStepDown("opus", "deepseek-flash"), true);
  assert.equal(isBigStepDown("opus", "sonnet"), false);
  assert.equal(isBigStepDown("opus", "gemini-4-hydrogen"), false);
  assert.equal(isBigStepDown("sonnet", "kimi-k3-1-pro"), false);
  assert.equal(isBigStepDown("sonnet", "deepseek-flash"), true);
  assert.equal(isBigStepDown("deepseek-flash", "opus"), false);

  // nearestTwins puts antigravity's stronger catalog model ahead of its flash default
  const list = [
    { provider: "claude-2", model: "opus" },
    { provider: "antigravity", model: "gemini-3-flash" },
    { provider: "kilofree", model: "deepseek-flash" },
  ];
  const withNearest = nearestTwins(list, {
    lists: (id) => (id === "antigravity" ? [{ id: "gemini-3-flash" }, { id: "gemini-4-hydrogen" }] : []),
  });
  assert.equal(withNearest[1].provider, "antigravity");
  assert.equal(withNearest[1].model, "gemini-4-hydrogen");

  // Fallback to modelTier when score table is empty
  setScoreTable([]);
  assert.equal(isBigStepDown("opus", "deepseek-flash"), true);
  assert.equal(isBigStepDown("opus", "haiku"), true);
  assert.equal(isBigStepDown("opus", "sonnet"), false);
  assert.equal(isBigStepDown("sonnet", "deepseek-flash"), true);
  assert.ok(compareModelDistance(modelDistance("opus", "sonnet"), modelDistance("opus", "deepseek-flash")) < 0);
});

test("effort: the score is read at the chat's effort (Sonnet 5.5 medium 31, headline 55), on both sides", () => {
  setScoreTable(parseScores({ data: [
    row("claude-sonnet-5-5", "Claude Sonnet 5.5", 55, "2026-09-28"), row("claude-sonnet-5-5-medium", "Sonnet 5.5 (medium)", 31, "2026-09-28"), row("claude-sonnet-5-5-high", "Sonnet 5.5 (high)", 41, "2026-09-28"),
    row("gemini-4-hydrogen", "Gemini 4 Hydrogen", 54, "2026-11-12"), row("gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (medium)", 41, "2026-11-12"), row("gemini-4-hydrogen-high", "Gemini 4 Hydrogen (high)", 51, "2026-11-12"),
    row("kimi-k3-1-pro", "Kimi K3.1 Pro", 47),
  ] }));
  assert.equal(scoreOf("sonnet"), 55);
  assert.equal(scoreOf("sonnet", "medium"), 31);
  assert.equal(scoreOf("sonnet", "high"), 41);
  assert.equal(scoreOf("sonnet", "max"), 55, "max = the headline row");
  assert.equal(scoreOf("kimi-k3.1-pro", "medium"), 47, "no variants: the headline row");
  // medium: hydrogen 41 vs Sonnet 31 is 10 stronger (inside +10); the other way round Sonnet is 10 weaker (outside -3)
  assert.ok(equivalentModel("sonnet", "gemini-4-hydrogen", "medium"));
  assert.ok(!equivalentModel("gemini-4-hydrogen", "sonnet", "medium"));
  // high: 51 vs 41 — same story; headline: 54 vs 55 equal both ways
  assert.ok(equivalentModel("gemini-4-hydrogen", "sonnet") && equivalentModel("sonnet", "gemini-4-hydrogen"));
  setScoreTable([]);
});

import { fetchSharedScores } from "../src/model-scores.mjs";
test("shared scores: an install without a key reads another Griffin's public table, validated and cached", async () => {
  const body = { source: "Artificial Analysis Intelligence Index", rows: [{ slug: "claude-sonnet-5-5", name: "Sonnet", score: 55, released: "2026-09-28" }, { slug: "bad", score: "x" }, null] };
  const rows = await fetchSharedScores({ url: "https://x/y", fetchImpl: async () => ({ ok: true, json: async () => body }) });
  assert.equal(rows.length, 1);
  await assert.rejects(fetchSharedScores({ fetchImpl: async () => ({ ok: true, json: async () => ({ rows: [] }) }) }), /no rows/);
  await assert.rejects(fetchSharedScores({ fetchImpl: async () => ({ ok: false, status: 502 }) }), /502/);
  const kv = new Map();
  const store = { getKv: (k) => kv.get(k), setKv: (k, v) => kv.set(k, v) };
  const got = await refreshScores({ store, key: "", sharedUrl: "https://x/y", fetchImpl: async () => ({ ok: true, json: async () => body }), now: 5 });
  assert.equal(got.length, 1);
  assert.equal(kv.get("model-scores").from, "shared");
  assert.deepEqual(await refreshScores({ store: { getKv: () => null, setKv() {} }, key: "", sharedUrl: null }), []);
});

test("resolveScore: models lacking a requested high effort fall back to their own highest; mid-gaps step down cleanly", () => {
  setScoreTable(parseScores({ data: [
    row("claude-sonnet-5-5", "Claude Sonnet 5.5 (Max, Default Fallback)", 55, "2026-09-28"),
    row("claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)", 26, "2026-09-28"),
    row("claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)", 31, "2026-09-28"),
    row("claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)", 41, "2026-09-28"),
    row("claude-sonnet-5-5-xhigh", "Claude Sonnet 5.5 (Xhigh)", 50, "2026-09-28"),
    row("gemini-4-neon", "Gemini 4 Neon (Xhigh)", 62, "2026-11-18"),
    row("gemini-4-neon-low", "Gemini 4 Neon (Low)", 44, "2026-11-18"),
    row("gemini-4-neon-medium", "Gemini 4 Neon (Medium)", 55, "2026-11-18"),
    row("gemini-4-neon-high", "Gemini 4 Neon (High)", 60, "2026-11-18"),
    row("glm-5-4", "GLM-5.4 (Max)", 42, "2026-10-01"),
    row("glm-5-4-low", "GLM-5.4 (Low)", 31, "2026-10-01"),
    row("glm-5-4-high", "GLM-5.4 (High)", 36, "2026-10-01"),
    row("kimi-k3-1-pro", "Kimi K3.1 Pro", 47, "2026-10-01"),
  ] }));
  assert.equal(scoreCeiling(), 62);
  const neonMax = resolveScore("gemini-4-neon", "max");
  assert.equal(neonMax.score, 62);
  assert.equal(neonMax.resolvedEffort, "xhigh");
  assert.equal(neonMax.cappedAtMax, true);
  assert.deepEqual(neonMax.scores, { low: 44, medium: 55, high: 60, xhigh: 62 });

  const glmMed = resolveScore("glm-5.4", "medium");
  assert.equal(glmMed.score, 31, "missing medium steps down to low, never jumps to max");
  assert.equal(glmMed.resolvedEffort, "low");
  assert.equal(glmMed.cappedAtMax, false);

  const kimiMax = resolveScore("kimi-k3.1-pro", "max");
  assert.equal(kimiMax.score, 47);
  assert.equal(kimiMax.resolvedEffort, "fixed");
  assert.deepEqual(kimiMax.scores, { fixed: 47 });
  setScoreTable([]);
});

test("fixed-score models (no effort breakdown) are compared at headline so Kimi K3.1 Pro (47) never substitutes for Opus (59, medium 48)", () => {
  setModelLabeler((id) => (id === "syn:large:vision" ? "Synthetic large (Kimi K3.1 Pro)" : null));
  setScoreTable(parseScores({ data: [
    row("claude-opus-5-5", "Claude Opus 5.5 (Max)", 59, "2026-09-22"),
    row("claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)", 48, "2026-09-22"),
    row("claude-opus-5-5-high", "Claude Opus 5.5 (High)", 52, "2026-09-22"),
    row("gemini-4-carbon", "Gemini 4 Carbon (Max)", 60, "2026-11-18"),
    row("gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)", 58, "2026-11-18"),
    row("kimi-k3-1-pro", "Kimi K3.1 Pro", 47, "2026-10-23"),
  ] }));
  assert.equal(equivalentModel("opus", "syn:large:vision", "medium"), false, "fixed 47 is compared against Opus headline 59, never throttled medium 48");
  assert.equal(equivalentModel("opus", "gemini-4-carbon", "medium"), true, "Carbon medium 58 is a real frontier twin of Opus medium 48");
  setModelLabeler(null);
  setScoreTable([]);
});

