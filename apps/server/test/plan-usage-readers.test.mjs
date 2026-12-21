// The plan-quota readers of the subscription engines other than Claude and Antigravity (owner 2026-12-21: «کیمی کد و
// کدکس دارم ولی مصرفشو نمیشه دید»). Every fixture is synthetic, shaped like the real answers read on 2026-12-21.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexCliWindows, copilotTransport, copilotWindows, geminiQuotaWindows, kimiTransport, kimiWindows } from "../src/providers/plan-transports.mjs";
import { readKimiUsage } from "../src/providers/kimi-acp.mjs";

const RESET_5H = 1_900_000_000; // unix seconds

describe("Codex (codex app-server account/rateLimits/read)", () => {
  it("reads every metered limit; only a model's own bucket carries a pool", () => {
    const w = codexCliWindows({
      rateLimits: { limitId: "codex", primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1 } },
      rateLimitsByLimitId: {
        codex: { limitId: "codex", primary: { usedPercent: 88, windowDurationMins: 300, resetsAt: RESET_5H }, secondary: { usedPercent: 69, windowDurationMins: 10080, resetsAt: RESET_5H + 86_400 } },
        "codex-spark": { limitId: "codex-spark", limitName: "Spark", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: RESET_5H } },
      },
    });
    assert.deepEqual(w, [
      { label: "5 ساعته", percentage: 88, resetAt: new Date(RESET_5H * 1000).toISOString() },
      { label: "هفتگی", percentage: 69, resetAt: new Date((RESET_5H + 86_400) * 1000).toISOString() },
      { label: "Spark · 5 ساعته", percentage: 100, resetAt: new Date(RESET_5H * 1000).toISOString(), pool: "codex-spark" },
    ]);
  });
  it("falls back to the single snapshot of an older codex, and to nothing", () => {
    assert.deepEqual(codexCliWindows({ rateLimits: { primary: { usedPercent: 12.4, windowDurationMins: 300, resetsAt: null }, secondary: null } }), [{ label: "5 ساعته", percentage: 12, resetAt: null }]);
    assert.deepEqual(codexCliWindows(null), []);
  });
});

describe("Kimi Code (<coding base>/usages)", () => {
  const body = {
    limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "13" } }],
    usages: {
      limit_5h: { used_ratio: 0.126, reset_time: "2026-12-21T12:18:43Z" },
      limit_month_total: { used_ratio: 1, reset_time: "2027-01-03T00:00:00Z" },
      limit_month_code: { used_ratio: 0.48, reset_time: "2027-01-03T00:00:00Z" },
    },
  };
  it("five-hour, weekly when present, and the month's total (its code share is part of it)", () => {
    assert.deepEqual(kimiWindows(body), [
      { label: "5 ساعته", percentage: 13, resetAt: "2026-12-21T12:18:43Z" },
      { label: "ماهانه", percentage: 100, resetAt: "2027-01-03T00:00:00Z" },
    ]);
    assert.deepEqual(kimiWindows({}), []);
  });

  const home = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-kimi-usage-"));
    fs.mkdirSync(path.join(dir, ".kimi-code", "credentials"), { recursive: true });
    return dir;
  };
  const sign = (dir, expiresAt) => fs.writeFileSync(path.join(dir, ".kimi-code", "credentials", "kimi-code.json"), JSON.stringify({ access_token: "test-access", refresh_token: "test-refresh", expires_at: expiresAt }));
  const fetchOk = (calls) => async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return { ok: true, json: async () => body };
  };

  it("an ACP account reads with its own fresh token, never refreshing it", async () => {
    const dir = home();
    const now = 1_800_000_000_000;
    sign(dir, now / 1000 + 600);
    const credFile = path.join(dir, ".kimi-code", "credentials", "kimi-code.json");
    const before = fs.readFileSync(credFile, "utf8");
    const calls = [];
    const got = await readKimiUsage({ home: dir, now, fetchImpl: fetchOk(calls) });
    assert.equal(got.windows.length, 2);
    assert.deepEqual(calls, [{ url: "https://api.kimi.com/coding/v1/usages", auth: "Bearer test-access" }]);
    assert.equal(fs.readFileSync(credFile, "utf8"), before, "the grant is Kimi's: never written here");
    sign(dir, now / 1000 + 10); // about to expire: no call, the next turn's reading fills in
    assert.deepEqual(await readKimiUsage({ home: dir, now, fetchImpl: fetchOk(calls) }), { error: "token_expired" });
    assert.equal(calls.length, 1);
    assert.deepEqual(await readKimiUsage({ home: fs.mkdtempSync(path.join(os.tmpdir(), "griffin-kimi-none-")), fetchImpl: fetchOk(calls) }), { error: "not signed in" });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("the token goes only to Kimi's own hosts, whatever the agent's config names", async () => {
    const dir = home();
    const now = 1_800_000_000_000;
    sign(dir, now / 1000 + 600);
    const config = (base) => fs.writeFileSync(path.join(dir, ".kimi-code", "config.toml"), `default_model = "x"\n\n[providers."managed:kimi-code"]\ntype = "kimi"\nbase_url = "${base}"\n`);
    const calls = [];
    config("https://api.kimi.ai/coding/v1");
    await readKimiUsage({ home: dir, now, fetchImpl: fetchOk(calls) });
    config("https://evil.example/coding/v1");
    await readKimiUsage({ home: dir, now, fetchImpl: fetchOk(calls) });
    assert.deepEqual(calls.map((c) => c.url), ["https://api.kimi.ai/coding/v1/usages", "https://api.kimi.com/coding/v1/usages"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a Kimi Coding Plan sign-in (plan transport) reads the same endpoint", async () => {
    let seen = null;
    const w = await kimiTransport.usage({ access: "test-access", deviceId: "d" }, { baseUrl: "https://api.kimi.com/coding/v1", fetchImpl: async (url, init) => ((seen = { url, auth: init.headers.authorization }), { ok: true, json: async () => body }) });
    assert.equal(seen.url, "https://api.kimi.com/coding/v1/usages");
    assert.equal(seen.auth, "Bearer test-access");
    assert.equal(w[0].percentage, 13);
  });
});

describe("GitHub Copilot (copilot_internal/user)", () => {
  it("one window per metered kind; unlimited kinds are left out", async () => {
    const body = {
      quota_reset_date: "2027-01-01",
      quota_snapshots: {
        premium_interactions: { entitlement: 300, remaining: 75, percent_remaining: 25, unlimited: false },
        chat: { unlimited: true, percent_remaining: 100 },
      },
    };
    assert.deepEqual(copilotWindows(body), [{ label: "Premium", percentage: 75, resetAt: "2027-01-01T00:00:00.000Z" }]);
    let auth = null;
    const w = await copilotTransport.usage({ access: "copilot-token", refresh: "github-token" }, { fetchImpl: async (url, init) => ((auth = [url, init.headers.authorization]), { ok: true, json: async () => body }) });
    assert.deepEqual(auth, ["https://api.github.com/copilot_internal/user", "token github-token"]);
    assert.equal(w.length, 1);
  });
});

describe("Gemini CLI (v1internal:retrieveUserQuota)", () => {
  it("one window per model from its fullest bucket, each its own pool", () => {
    const w = geminiQuotaWindows({
      buckets: [
        { modelId: "gemini-2.5-pro", tokenType: "REQUESTS", remainingFraction: 0.4, resetTime: "2026-12-22T00:00:00Z" },
        { modelId: "gemini-2.5-pro", tokenType: "TOKENS", remainingFraction: 0.1, resetTime: "2026-12-22T00:00:00Z" },
        { modelId: "gemini-2.5-flash", remainingFraction: 1 },
        { tokenType: "REQUESTS", remainingFraction: 0 },
      ],
    });
    assert.deepEqual(w, [
      { label: "gemini-2.5-pro", percentage: 90, resetAt: "2026-12-22T00:00:00Z", pool: "gemini-2.5-pro" },
      { label: "gemini-2.5-flash", percentage: 0, resetAt: null, pool: "gemini-2.5-flash" },
    ]);
  });
});
