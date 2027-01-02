import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agyExhausted, agyFamilyOf, agyOpen, agyUsageError, agyUsageRows, agyUsageWindows, parseAgyQuotaSummary, parseAgyUsage, readAgyUsage } from "../src/agy-quota.mjs";
import { agyDirs, agyPoolOfBanner, createAgyAcpProvider } from "../src/providers/agy-acp.mjs";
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

describe("an account's usage on its card", () => {
  it("gives the Claude card's rows for both pools, and the pool a quota banner names", () => {
    const rows = agyUsageRows(parseAgyUsage(SAMPLE));
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => r.family), ["gemini", "gemini", "claude", "claude"]);
    const spent = rows.find((r) => r.family === "gemini" && r.percent === 100);
    assert.equal(spent.resetsAt, "2026-12-20T10:30:48.000Z");
    assert.equal(rows.find((r) => r.family === "claude").resetsAt, null, "1970 = window not started");
    assert.equal(agyPoolOfBanner("⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 142h6m47s."), "claude");
    assert.equal(agyPoolOfBanner("⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h7m1s."), "gemini");
  });

  it("reads usage only for the Google login the card holds now, never a removed or earlier one", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-"));
    const env = { ...process.env, GRIFFIN_DATA: dataDir };
    const id = "openai-antigravity9";
    const tokenFile = path.join(agyDirs(id, env).home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const signIn = (email) => {
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
      fs.writeFileSync(tokenFile, JSON.stringify({ id_token_email: email }));
    };
    let calls = 0;
    const runUsage = (_b, _a, _o, cb) => { calls += 1; cb(null, SAMPLE, ""); return {}; };
    const p = createAgyAcpProvider({ id, dataDir, env, runUsage });
    try {
      assert.equal((await p.usage()).quotaUnavailable, true, "not signed in: nothing to read");
      assert.equal(calls, 0, "…and agy is not even run");
      signIn("old@example.com");
      const first = await p.usage({ fresh: true });
      assert.equal(first.rows.length, 4);
      assert.equal((await p.usage({ peek: true })).rows.length, 4, "peek answers from the last reading");
      assert.equal(calls, 1, "…without running agy");
      // Another Google account signs in on the same card: the old reading is not its reading.
      signIn("new@example.com");
      assert.equal((await p.usage({ peek: true })).quotaUnavailable, true);
      // Removed (forgetUsage) and made again with the first login: it starts with no reading.
      p.forgetUsage();
      signIn("old@example.com");
      assert.equal((await p.usage({ peek: true })).quotaUnavailable, true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// Shape recorded from agy 1.5.21 on 2026-12-22 (RetrieveUserQuotaSummary), numbers shortened.
const SUMMARY = JSON.stringify({
  response: {
    groups: [
      { displayName: "Gemini Models", buckets: [
        { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5253976, resetTime: "2026-12-28T19:22:29Z" },
        { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.59, resetTime: "2026-12-22T21:40:42Z" },
      ] },
      { displayName: "Claude and GPT models", buckets: [
        { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0, resetTime: "2026-12-27T04:35:37Z" },
        { bucketId: "3p-5h", window: "5h", remainingFraction: 1, disabled: true },
      ] },
    ],
  },
});
const REFUSAL = "error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.\n";
const refused = (_b, _a, _o, cb) => { cb(Object.assign(new Error("Command failed"), { code: 1 }), "", REFUSAL); return {}; };

describe("an account Google refuses the one-shot read for", () => {
  it("parses the ACP server's quota summary into the same pools, leaving a disabled window out", () => {
    const u = parseAgyQuotaSummary(SUMMARY);
    assert.ok(Math.abs(u.gemini.weekly.remaining - 52.53976) < 1e-9);
    assert.equal(u.gemini.fiveHour.resetsAt, Date.parse("2026-12-22T21:40:42Z"));
    assert.deepEqual(Object.keys(u.claude), ["weekly"]);
    assert.deepEqual(agyExhausted(u, Date.parse("2026-12-22T17:00:00Z")), { claude: Date.parse("2026-12-27T04:35:37Z") });
    assert.equal(parseAgyQuotaSummary("not json"), null);
    assert.equal(parseAgyQuotaSummary("{}"), null);
  });

  it("asks the fallback only on an eligibility refusal", async () => {
    let asked = 0;
    const fallback = async () => { asked += 1; return parseAgyQuotaSummary(SUMMARY); };
    const other = (_b, _a, _o, cb) => { cb(new Error("x"), "", "error: not signed in"); return {}; };
    assert.equal(await readAgyUsage({ bin: "agy", run: other, fallback }), null);
    assert.equal(asked, 0);
    assert.ok((await readAgyUsage({ bin: "agy", run: refused, fallback, key: "t-acp" })).gemini);
    assert.equal(asked, 1);
    assert.equal(agyUsageError("t-acp"), null);
    // the fallback failing too keeps agy's own line
    assert.equal(await readAgyUsage({ bin: "agy", run: refused, fallback: async () => { throw new Error("no"); }, key: "t-acp2" }), null);
    assert.match(agyUsageError("t-acp2"), /Eligibility check failed/);
  });

  it("reads the pools from the language server of its own `agy acp`", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-acp-"));
    const env = { ...process.env, GRIFFIN_DATA: dataDir };
    const id = "openai-antigravity8";
    const tokenFile = path.join(agyDirs(id, env).home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    fs.writeFileSync(tokenFile, JSON.stringify({ id_token_email: "a@example.com" }));
    const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
    const spawnImpl = (_bin, args, opts) => spawn(process.execPath, [fake, ...args], { ...opts, env: { ...opts.env, FAKE_SIGNED_IN: "1", FAKE_QUOTA: SUMMARY } });
    try {
      const u = await createAgyAcpProvider({ id, dataDir, env, runUsage: refused, spawnImpl }).usage({ fresh: true });
      assert.equal(u.rows.length, 3);
      assert.equal(u.rows.find((r) => r.family === "claude").percent, 100);
      assert.deepEqual(u.windows.filter((w) => w.family === "gemini").map((w) => w.percentage), [41, 47.5]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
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

it("agyOpen: a pool open in every window reopens; a spent or unread pool does not", () => {
  const u = parseAgyUsage([
    "Gemini Models\tFive Hour Limit Remaining\t100%\t2027-01-02T13:58:27Z",
    "Gemini Models\tWeekly Limit Remaining\t100%\t2027-01-04T19:22:29Z",
    "Claude and GPT models\tWeekly Limit Remaining\t0%\t2027-01-03T09:15:57Z",
  ].join("\n"));
  assert.deepEqual(agyOpen(u), ["gemini"]);
  assert.deepEqual(agyOpen(null), []);
});
