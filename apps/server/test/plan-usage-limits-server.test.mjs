// End to end on the real server (demo mode, temp data dir): a plan reading with a window at 100% (kv planusage:<id>,
// readPlanUsage) closes the account until that window resets, a model's own bucket at 100% does not, the reading is
// what the Engines card and the model picker read, a plan with no reader shows this install's own estimate, and the
// reading goes with the account.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { freePort } from "./host-update-rig.mjs";

const SRC = new URL("../src/index.mjs", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;

test("plan usage: a 100% window limits the account until its reset; pools, estimate and purge", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-plan-usage-"));
  const now = Date.now();
  const reset = now + 3 * HOUR;
  const seed = openStore(path.join(dir, "griffin.sqlite"));
  seed.setKv("engines", JSON.stringify([
    { id: "openai-codex", kind: "openai", enabled: true },
    { id: "openai-codex2", kind: "openai", enabled: true },
    { id: "openai-kimicode", kind: "openai", enabled: true },
  ]));
  seed.setKv("provider:openai-codex", JSON.stringify({ plan: "codex" }));
  seed.setKv("provider:openai-codex2", JSON.stringify({ plan: "codex" }));
  seed.setKv("provider:openai-kimicode", JSON.stringify({ plan: "acp", acpAgent: "kimi-code" }));
  seed.setKv("planusage:openai-codex", { at: now - 60_000, login: "", windows: [
    { label: "5 ساعته", percentage: 100, resetAt: new Date(reset).toISOString() },
    { label: "هفتگی", percentage: 40, resetAt: new Date(now + 100 * HOUR).toISOString() },
  ] });
  // Only one model's bucket is spent: the account's other models still run.
  seed.setKv("planusage:openai-codex2", { at: now - 60_000, login: "", windows: [
    { label: "5 ساعته", percentage: 20, resetAt: null },
    { label: "Spark · 5 ساعته", percentage: 100, resetAt: new Date(reset).toISOString(), pool: "codex-spark" },
  ] });
  seed.setKv("limitseen:openai-kimicode", { at: now - HOUR, until: now + HOUR });
  seed.close();

  const port = await freePort();
  const log = fs.openSync(path.join(dir, "server.log"), "w");
  const env = { ...process.env, GRIFFIN_DEMO: "1", GRIFFIN_DATA: dir, GRIFFIN_WORKSPACE: path.join(dir, "ws"), GRIFFIN_BROKER_SOCKET: path.join(dir, "broker.sock"), GRIFFIN_CLAUDE_CODE: "off", PORT: String(port), HOST: "127.0.0.1", GRIFFIN_HOST: "127.0.0.1", GRIFFIN_AUTH: "off", HOME: dir, TZ: "UTC" };
  for (const k of Object.keys(env)) if (/^GRIFFIN_(PLAN_FALLBACK|ACCOUNT_BALANCE|CLAUDE_BACKGROUND_OFF)/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SRC], { env, stdio: ["ignore", log, log] });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      const hard = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(hard);
    }
    fs.closeSync(log);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {}
    if (i > 250 || child.exitCode !== null) throw new Error(`server did not start:\n${fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-2000)}`);
    await sleep(100);
  }

  const byId = Object.fromEntries((await (await fetch(`${base}/api/providers`)).json()).providers.map((p) => [p.id, p]));
  const spent = byId["openai-codex"];
  assert.equal(spent.limitedUntil, reset, "a spent window closes the account until it resets");
  assert.deepEqual(spent.usage.rows.map((r) => [r.label, r.percent]), [["5 ساعته", 100], ["هفتگی", 40]], "the card's bars come from the reading");
  assert.equal(spent.usage.rows[0].resetsAt, new Date(reset).toISOString());

  const pool = byId["openai-codex2"];
  assert.equal(pool.limitedUntil, null, "a model's own bucket leaves the account open");
  assert.equal(pool.usage.rows[1].pool, "codex-spark");

  const kimi = byId["openai-kimicode"];
  assert.equal(kimi.usage.estimated, true, "no reading yet: this install's own estimate");
  assert.deepEqual(kimi.usage.last5h, { requests: 0, tokens: 0 });
  assert.equal(kimi.usage.lastLimit.until, now + HOUR);

  // Removing the account takes its reading (and with it the limit) along.
  const del = await fetch(`${base}/api/providers/openai-codex`, { method: "DELETE" });
  assert.equal(del.status, 200, await del.text());
  const store = openStore(path.join(dir, "griffin.sqlite"));
  try {
    assert.equal(store.getKv("planusage:openai-codex"), null);
    assert.ok(store.getKv("planusage:openai-codex2"), "the other account's reading stays");
  } finally {
    store.close();
  }
});
