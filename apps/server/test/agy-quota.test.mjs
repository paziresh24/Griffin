import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agyExhausted, agyFamilyOf, agyUsageError, agyUsageWindows, parseAgyUsage, readAgyUsage } from "../src/agy-quota.mjs";
import { pickRoute } from "../src/plan-fallback.mjs";

const SAMPLE = [
  "Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-27T05:30:48Z",
  "Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-20T10:30:48Z",
  "Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z",
  "Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z",
  "",
].join("\n");

describe("agy quota pools", () => {
  it("puts Claude and GPT models in their own pool, everything else with Gemini", () => {
    assert.equal(agyFamilyOf("claude-opus-5-5-high"), "claude");
    assert.equal(agyFamilyOf("openai-antigravity3:claude-sonnet-5-5"), "claude");
    assert.equal(agyFamilyOf("gpt-oss-120b"), "claude");
    assert.equal(agyFamilyOf("gemini-4-neon-high"), "gemini");
    assert.equal(agyFamilyOf("gemini-pro-orchestrator"), "gemini");
    assert.equal(agyFamilyOf("auto"), "gemini");
    assert.equal(agyFamilyOf(""), "gemini");
  });

  it("parses `agy -p /usage` and treats the 1970 reset as «window not started»", () => {
    const u = parseAgyUsage(SAMPLE);
    assert.equal(u.gemini.fiveHour.remaining, 0);
    assert.equal(u.gemini.fiveHour.resetsAt, Date.parse("2026-12-20T10:30:48Z"));
    assert.equal(u.claude.weekly.resetsAt, null);
    assert.equal(parseAgyUsage("nothing useful\nhere"), null);
  });

  it("lists used percent per pool and finds only the spent pool, until its latest spent window", () => {
    const u = parseAgyUsage(SAMPLE);
    const rows = agyUsageWindows(u);
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.find((r) => r.family === "gemini" && /۵/.test(r.label)).percentage, 100);
    assert.equal(rows.find((r) => r.family === "claude" && /۵/.test(r.label)).percentage, 0);
    const now = Date.parse("2026-12-20T06:00:00Z");
    assert.deepEqual(agyExhausted(u, now), { gemini: Date.parse("2026-12-20T10:30:48Z") });
    // a spent window with no usable reset still closes the pool for an hour
    const noReset = parseAgyUsage("Gemini Models\tWeekly Limit Remaining\t0%\t1970-01-01T00:00:00Z");
    assert.equal(agyExhausted(noReset, now).gemini, now + 3_600_000);
  });

  it("runs the binary once per cache window", async () => {
    let calls = 0;
    const run = (bin, args, _opts, cb) => { calls += 1; assert.deepEqual(args, ["-p", "/usage"]); cb(null, SAMPLE); return { stdin: { end() {} } }; };
    const a = await readAgyUsage({ bin: "agy", run, key: "t-cache" });
    const b = await readAgyUsage({ bin: "agy", run, key: "t-cache" });
    assert.deepEqual(a, b);
    assert.equal(calls, 1);
    await readAgyUsage({ bin: "agy", run, key: "t-cache", cacheMs: 0 });
    assert.equal(calls, 2);
    assert.equal(await readAgyUsage({ bin: "agy", run: (_b, _a, _o, cb) => { cb(new Error("x"), ""); return {}; } }), null);
  });

  it("keeps the last good reading and remembers agy's own line when a read fails", async () => {
    const ok = (_b, _a, _o, cb) => { cb(null, SAMPLE, ""); return {}; };
    const bad = (_b, _a, _o, cb) => { cb(null, "error: Eligibility check failed: not available in your location.\n", ""); return {}; };
    await readAgyUsage({ bin: "agy", run: ok, key: "t-fail", cacheMs: 0 });
    assert.equal(await readAgyUsage({ bin: "agy", run: bad, key: "t-fail", cacheMs: 0 }), null);
    assert.match(agyUsageError("t-fail"), /Eligibility check failed/);
    assert.ok(await readAgyUsage({ bin: "agy", run: bad, key: "t-fail" })); // inside the cache window the good reading answers
  });
});

describe("routing with a spent pool", () => {
  // usable(id, cand): the Gemini pool of account A is spent, its Claude pool is not.
  const list = [
    { provider: "agy-a", model: "gemini-4-neon" },
    { provider: "agy-a", model: "claude-opus-5-5" },
  ];
  const usable = (_id, cand) => agyFamilyOf(cand?.model) !== "gemini";
  const common = { usable, enabled: () => true, keyed: () => true };

  it("a chat pinned to a Claude model keeps running on the account whose Gemini pool is spent", () => {
    const picked = pickRoute(list, { ...common, pinnedModel: "claude-opus-5-5" });
    assert.equal(picked.model, "claude-opus-5-5");
  });

  it("a chat pinned to the spent Gemini model waits on it, never silently taking the other pool's model", () => {
    const picked = pickRoute(list, { ...common, pinnedModel: "gemini-4-neon" });
    assert.equal(picked.model, "gemini-4-neon");
  });
});
