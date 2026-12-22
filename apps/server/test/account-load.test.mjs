import test from "node:test";
import assert from "node:assert/strict";
import { planLoad, createAccountLoads } from "../src/account-load.mjs";
import { roomiestAccount } from "../src/account-balance.mjs";

const NOW = Date.parse("2026-11-04T08:00:00Z");
const later = "2026-11-04T12:00:00Z";
const raw = (five, week, opus = 0) => ({ subscription_type: "max", rate_limits: { five_hour: { utilization: five, resets_at: later }, seven_day: { utilization: week, resets_at: later }, seven_day_opus: { utilization: opus, resets_at: later } } });

test("planLoad is the fuller shared window; a per-model window does not count", () => {
  assert.equal(planLoad(raw(20, 61, 99), NOW), 61);
});

test("planLoad: a window already reset is empty; no plan answer is unknown", () => {
  const past = { rate_limits: { five_hour: { utilization: 90, resets_at: "2026-11-04T07:00:00Z" }, seven_day: { utilization: 30, resets_at: later } } };
  assert.equal(planLoad(past, NOW), 30);
  assert.equal(planLoad({ rate_limits_available: false }, NOW), null);
  assert.equal(planLoad(null, NOW), null);
});

test("after a refresh every account is known, and the newer of plan and run readings wins", async () => {
  let t = NOW;
  const run = { a: { load: 10, at: NOW - 60_000 }, b: { load: 70, at: NOW + 60_000 } };
  const loads = createAccountLoads({
    ids: () => ["a", "b", "c"],
    fetchUsage: async (id) => ({ a: raw(40, 50), b: raw(5, 5), c: raw(80, 20) })[id],
    runLoad: (id) => run[id]?.load ?? null,
    runAt: (id) => run[id]?.at ?? 0,
    now: () => t,
    sleep: async () => {},
    log: () => {},
  });
  assert.equal(loads.loadOf("c"), null);
  await loads.refresh();
  assert.equal(loads.loadOf("a"), 50); // plan read after the run
  assert.equal(loads.loadOf("b"), 70); // a run after the plan read
  assert.equal(loads.loadOf("c"), 80);
});

test("one account failing to answer does not stop the others", async () => {
  const loads = createAccountLoads({
    ids: () => ["a", "b"],
    fetchUsage: async (id) => {
      if (id === "a") throw new Error("boom");
      return raw(12, 3);
    },
    runLoad: () => null,
    now: () => NOW,
    sleep: async () => {},
    log: () => {},
  });
  await loads.refresh();
  assert.equal(loads.loadOf("a"), null);
  // A cool 5-hour window (12%) does not count; the week (3%) does.
  assert.equal(loads.loadOf("b"), 3);
});

test("roomiestAccount: least used usable account; ties keep order; none usable is null", () => {
  const load = { a: 60, b: 20, c: 5 };
  assert.equal(roomiestAccount(["a", "b", "c"], { usable: (id) => id !== "c", loadOf: (id) => load[id] }), "b");
  assert.equal(roomiestAccount(["a", "b"], { usable: () => true, loadOf: () => null }), "a");
  assert.equal(roomiestAccount(["a"], { usable: () => false, loadOf: () => 0 }), null);
});

test("planLoad: a 5-hour window below 70% does not count against the week", () => {
  assert.equal(planLoad(raw(35, 7), NOW), 7);
  assert.equal(planLoad(raw(85, 7), NOW), 85);
});

test("a failed read says why and keeps the last good rows; a later read with an early reset replaces the 100%", async () => {
  let t = NOW;
  let answer = { subscription_type: "team", rate_limits_available: true, rate_limits: { seven_day: { utilization: 100, resets_at: later } } };
  const loads = createAccountLoads({ ids: () => ["a"], fetchUsage: async () => answer, runLoad: () => null, now: () => t, sleep: async () => {}, log: () => {} });
  answer = { subscription_type: "team", rate_limits_available: true, rate_limits: null };
  await loads.refreshOne("a");
  assert.deepEqual(loads.usageOf("a").rows, []);
  assert.match(loads.usageOf("a").error, /could not read/);
  answer = { subscription_type: "team", rate_limits_available: true, rate_limits: { seven_day: { utilization: 100, resets_at: later } } };
  await loads.refreshOne("a");
  assert.equal(loads.usageOf("a").rows[0].percent, 100);
  answer = { subscription_type: "team", rate_limits_available: true, rate_limits: null };
  t += 60_000;
  await loads.refreshOne("a");
  assert.equal(loads.usageOf("a").rows[0].percent, 100, "a failed read does not blank the card");
  // Anthropic resets the week early: the next read shows it although resetsAt is still ahead.
  answer = { subscription_type: "team", rate_limits_available: true, rate_limits: { seven_day: { utilization: 0, resets_at: "2026-11-11T08:00:00Z" } } };
  t += 60_000;
  await loads.refreshOne("a");
  assert.equal(loads.usageOf("a").rows[0].percent, 0);
  assert.equal(loads.usageOf("a").source, "plan");
});

test("run-reported windows (the read's fallback) keep the run's time, not the read's", async () => {
  const seen = "2026-11-04T07:30:00.000Z";
  const loads = createAccountLoads({ ids: () => ["a"], fetchUsage: async () => ({ subscription_type: "team", rate_limits: { seven_day: { utilization: 40, resets_at: later } }, seen_at: seen }), runLoad: () => null, now: () => NOW, sleep: async () => {}, log: () => {} });
  await loads.refreshOne("a");
  assert.equal(loads.usageOf("a").updatedAt, Date.parse(seen));
  assert.equal(loads.usageOf("a").source, "run");
});

test("ensure: reads an unknown account once per period, and a limited one again when its reading is old", async () => {
  let t = NOW;
  let reads = 0;
  const loads = createAccountLoads({ ids: () => [], fetchUsage: async () => (reads++, raw(10, 100)), runLoad: () => null, now: () => t, refreshMs: 60_000, sleep: async () => {}, log: () => {} });
  loads.ensure("a");
  await new Promise((r) => setImmediate(r));
  assert.equal(reads, 1);
  loads.ensure("a");
  loads.ensure("a", { limited: true });
  assert.equal(reads, 1, "known and fresh: no read");
  t += 61_000;
  loads.ensure("a");
  assert.equal(reads, 1, "known, not limited: the reading stands");
  loads.ensure("a", { limited: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(reads, 2, "limited and old: read again");
});

test("a fresh read with every shared window below 100% clears the limit mark; a failed read, run windows or a full shared window do not", async () => {
  let answer;
  const limited = new Set();
  const loads = createAccountLoads({ ids: () => [], fetchUsage: async () => answer, runLoad: () => null, onOpen: (id) => limited.delete(id), now: () => NOW, sleep: async () => {}, log: () => {} });
  const team = (rate_limits, extra = {}) => ({ subscription_type: "team", rate_limits_available: true, rate_limits, ...extra });
  limited.add("a");
  answer = team(null); // Claude Code could not read
  await loads.refreshOne("a");
  assert.ok(limited.has("a"), "failed read: still limited");
  answer = team({ seven_day: { utilization: 0, resets_at: later } }, { seen_at: "2026-11-04T07:00:00.000Z" }); // a run's old windows
  await loads.refreshOne("a");
  assert.ok(limited.has("a"), "run-fallback rows: still limited");
  answer = team({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 100, resets_at: later } });
  await loads.refreshOne("a");
  assert.ok(limited.has("a"), "the week still full: still limited");
  answer = team({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 0, resets_at: later } });
  await loads.refreshOne("a");
  assert.ok(!limited.has("a"), "early reset read fresh: not limited");
  limited.add("b");
  answer = team({ five_hour: { utilization: 3, resets_at: null }, seven_day: { utilization: 40, resets_at: later }, model_scoped: [{ display_name: "Fable", utilization: 100, resets_at: later }] });
  await loads.refreshOne("b");
  assert.ok(!limited.has("b"), "a full per-model pool alone does not keep the account limited");
});
