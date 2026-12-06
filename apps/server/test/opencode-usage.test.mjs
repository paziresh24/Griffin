import test from "node:test";
import assert from "node:assert/strict";
import { goLoad, goUsageFetch, parseGoUsage } from "../src/opencode-usage.mjs";

const raw = { usage: { rolling: { percent: 38, resetsAt: "2026-12-02T10:00:00Z" }, weekly: { percent: 12, resetsAt: "2026-12-07T00:00:00Z" }, monthly: { percent: 5, resetsAt: "2027-01-01T00:00:00Z" } } };

test("Go usage: three windows, monthly rides along", () => {
  const parsed = parseGoUsage(raw);
  assert.deepEqual(parsed.rows.map((r) => [r.id, r.percent]).sort(), [["five_hour", 38], ["monthly", 5], ["seven_day", 12]].sort());
});

test("Go usage: unusable answers are null; load is the fullest live window", () => {
  assert.equal(parseGoUsage({}), null);
  assert.equal(goLoad(raw, Date.parse("2026-12-02T09:00:00Z")), 38);
  assert.equal(goLoad(raw, Date.parse("2026-12-02T11:00:00Z")), 12);
});

test("Go usage fetch sends key and client headers; http error carries status", async () => {
  let seen;
  const ok = await goUsageFetch({ baseUrl: "https://x/v1/", key: "k", headers: { "x-opencode-session": "s" }, fetchImpl: async (url, init) => ((seen = { url, init }), { ok: true, json: async () => raw }) });
  assert.equal(ok, raw);
  assert.equal(seen.url, "https://x/v1/usage");
  assert.equal(seen.init.headers["x-opencode-session"], "s");
  await assert.rejects(goUsageFetch({ baseUrl: "https://x", key: "k", fetchImpl: async () => ({ ok: false, status: 401 }) }), { status: 401 });
});
