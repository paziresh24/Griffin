import test from "node:test";
import assert from "node:assert/strict";
import { REGEN_MINUTES, lockDecision, minutesToFull, parseSyntheticQuota, syntheticQuotaFetch } from "../src/synthetic-usage.mjs";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

test("parseSyntheticQuota reads the weekly row and says when it is fully back (2% per 202 min)", () => {
  const q = parseSyntheticQuota({ subscription: { limit: 135, requests: 27, renewsAt: "2026-12-05T00:00:00Z" } }, NOW);
  assert.equal(q.available, true);
  const [row] = q.rows;
  assert.equal(row.id, "weekly");
  assert.equal(row.percent, 20);
  assert.equal(row.remaining, 108);
  assert.equal(row.resetsAt, null);
  assert.equal(row.regen.fullAt, new Date(NOW + 10 * REGEN_MINUTES * 60_000).toISOString());
  assert.equal(row.regen.nextTickAt, new Date(NOW + REGEN_MINUTES * 60_000).toISOString());
});

test("a fresh account has nothing to regenerate; a full one is back after exactly one week", () => {
  assert.equal(parseSyntheticQuota({ subscription: { limit: 100, requests: 0 } }, NOW).rows[0].regen.fullAt, null);
  assert.equal(minutesToFull(100), 50 * REGEN_MINUTES);
  assert.ok(Math.abs(minutesToFull(100) - 7 * 24 * 60) < 60);
});

test("parseSyntheticQuota drops answers without a usable total", () => {
  for (const raw of [null, {}, { subscription: {} }, { subscription: { limit: 0, requests: 1 } }]) assert.equal(parseSyntheticQuota(raw).available, false);
});

test("syntheticQuotaFetch sends the key as Bearer to /v2/quotas and fails plainly", async () => {
  let seen;
  const ok = await syntheticQuotaFetch({ key: "k", fetchImpl: async (url, init) => ((seen = { url, auth: init.headers.Authorization }), { status: 200, json: async () => ({ subscription: { limit: 1, requests: 0 } }) }) });
  assert.equal(seen.url, "https://api.synthetic.new/v2/quotas");
  assert.equal(seen.auth, "Bearer k");
  assert.equal(ok.subscription.limit, 1);
  await assert.rejects(syntheticQuotaFetch({ key: "" }), /no Synthetic key/);
  await assert.rejects(syntheticQuotaFetch({ key: "k", fetchImpl: async () => ({ status: 401 }) }), /HTTP 401/);
});

test("lockDecision: spent → lock a full regeneration; stays locked above 0%; opens at 0% or when it elapses", async () => {
  const { lockDecision } = await import("../src/synthetic-usage.mjs");
  const q = (used) => parseSyntheticQuota({ subscription: { limit: 100, requests: used } }, NOW);
  const lock = lockDecision(q(100), { now: NOW });
  assert.equal(lock.action, "lock");
  assert.equal(lock.until, NOW + minutesToFull(100) * 60_000);
  // 40% regenerated: still locked (no use before it is back to 0% used)
  assert.equal(lockDecision(q(60), { lockUntil: lock.until, now: NOW + 1000 }).action, "keep");
  assert.equal(lockDecision(q(0), { lockUntil: lock.until, now: NOW + 1000 }).action, "release");
  // not spent, no lock: nothing to do; an elapsed lock with usage left is not re-locked
  assert.equal(lockDecision(q(50), { now: NOW }).action, "keep");
  assert.equal(lockDecision(q(50), { lockUntil: NOW - 1, now: NOW }).action, "keep");
  assert.equal(lockDecision({ available: false }, { lockUntil: lock.until, now: NOW }).action, "keep");
});

// The live shape (measured 2026-12-01): the weekly plan is a percentage, and `subscription` is only a
// per-202-min request counter that renews four times an hour. Reading the counter as the plan made a
// spent account look idle, and a plan that only offered a percentage parsed as «no quota at all».
const LIVE = {
  subscription: { limit: 500, requests: 0, renewsAt: "2026-12-02T00:09:16.913Z" },
  search: { hourly: { limit: 250, requests: 0, renewsAt: "2026-12-01T20:09:16.914Z" } },
  planWeeklyLimit: { nextRegenAt: "2026-12-01T21:18:43.000Z", percentRemaining: 88.82035257142857, nextRegenPercent: 2 },
};

test("a live answer is read from planWeeklyLimit (percentage), not the per-window request counter", () => {
  const q = parseSyntheticQuota(LIVE, NOW);
  assert.equal(q.available, true);
  assert.equal(q.percentBased, true);
  const [row] = q.rows;
  assert.equal(row.total, 100);
  assert.equal(row.percent, 11);
  assert.equal(row.used, 12); // rounded up: 11.18% spent
  assert.equal(row.remaining, 88);
  assert.equal(row.regen.percent, 2);
  assert.equal(row.regen.nextTickAt, "2026-12-01T21:18:43.000Z");
  assert.equal(row.regen.fullAt, new Date(NOW + minutesToFull(11.18) * 60_000).toISOString());
});

test("a spent weekly plan is spent, whatever the request counter says", () => {
  const q = parseSyntheticQuota({ ...LIVE, planWeeklyLimit: { percentRemaining: 0, nextRegenPercent: 2 } }, NOW);
  assert.equal(q.rows[0].used, 100);
  assert.equal(lockDecision(q, { now: NOW }).action, "lock");
  // 1.4% left is a spent account too (used rounds up), and the lock is a whole regeneration.
  const nearly = parseSyntheticQuota({ ...LIVE, planWeeklyLimit: { percentRemaining: 1.4 } }, NOW);
  assert.equal(nearly.rows[0].used, 99);
});

test("a fully regenerated account carries no regeneration times", () => {
  const q = parseSyntheticQuota({ ...LIVE, planWeeklyLimit: { percentRemaining: 100, nextRegenPercent: 2 } }, NOW);
  assert.equal(q.rows[0].used, 0);
  assert.equal(q.rows[0].regen.fullAt, null);
});

test("syntheticQuota hands the panel one «هفتگی» row", async () => {
  const { syntheticQuota } = await import("../src/providers/claude-endpoint.mjs");
  const out = await syntheticQuota("k", { fetchImpl: async () => ({ status: 200, json: async () => LIVE }), now: NOW });
  assert.equal(out.ok, true);
  assert.equal(out.windows.length, 1);
  const [w] = out.windows;
  assert.equal(w.label, "هفتگی");
  assert.equal(w.percentage, 11);
  assert.equal(w.used, 12);
  assert.equal(w.limit, 100);
  assert.equal(w.regen.percent, 2);
});
