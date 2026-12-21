// End to end on the real server (demo mode, temp data dir): Antigravity limits are kept per quota pool and
// shown where a person picks (owner 2026-12-21: «روی هر سه اکانت گذاشتم ولی لیمیت بودن ولی در منوی انتخاب
// هیچکدوم لیمیت نبودن»), and a removed account leaves no limit behind for a card made again under its id
// («یوزیج لیمیت یه اکانتی رو نشون میده که اصلا تو گریفینم نیست»).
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

test("Antigravity: per-pool limits drive the account state, the picker's data and are purged with the account", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-agy-limits-"));
  const now = Date.now();
  const seed = openStore(path.join(dir, "griffin.sqlite"));
  seed.setKv("engines", JSON.stringify([
    { id: "openai-antigravity", kind: "openai", enabled: true },
    { id: "openai-antigravity2", kind: "openai", enabled: true },
  ]));
  seed.setKv("provider:openai-antigravity", JSON.stringify({ plan: "antigravity" }));
  seed.setKv("provider:openai-antigravity2", JSON.stringify({ plan: "antigravity" }));
  // Account 1: both pools spent (the five-hour Gemini window opens first). Account 2: only Claude and GPT.
  seed.setKv("limited:openai-antigravity:gemini", now + 2 * HOUR);
  seed.setKv("limited:openai-antigravity:claude", now + 140 * HOUR);
  seed.setKv("limited:openai-antigravity2:claude", now + 5 * HOUR);
  seed.setKv("limitseen:openai-antigravity2", { at: now, until: now + 5 * HOUR, pool: "claude" });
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
  const get = async (url, init) => (await fetch(base + url, init)).json();
  for (let i = 0; ; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {}
    if (i > 250 || child.exitCode !== null) throw new Error(`server did not start:\n${fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-2000)}`);
    await sleep(100);
  }

  const byId = Object.fromEntries((await get("/api/providers")).providers.map((p) => [p.id, p]));
  const one = byId["openai-antigravity"];
  const two = byId["openai-antigravity2"];
  assert.equal(one.state, "limited", "every pool spent: the account is out, not «ok»");
  assert.equal(one.limitedUntil, now + 2 * HOUR, "…until its first pool opens");
  assert.deepEqual(Object.keys(one.limitedPools).sort(), ["claude", "gemini"]);
  assert.equal(two.state, "ok", "one pool spent: the account still runs the other pool's models");
  assert.equal(two.limitedUntil, null);
  assert.deepEqual(two.limitedPools, { claude: now + 5 * HOUR });

  // The picker reads a model's limit from its pool (Controls.jsx limitUntil): every Antigravity model row names it.
  const rows = (await get("/api/models?provider=all")).models.filter((m) => String(m.provider).startsWith("openai-antigravity"));
  assert.ok(rows.length, "demo lists Antigravity models");
  for (const m of rows) assert.ok(["gemini", "claude"].includes(m.pool), JSON.stringify(m));

  // Removing an account takes its limits and last limit with it.
  const del = await fetch(`${base}/api/providers/openai-antigravity2`, { method: "DELETE" });
  assert.equal(del.status, 200, await del.text());
  const store = openStore(path.join(dir, "griffin.sqlite"));
  try {
    assert.equal(store.getKv("limited:openai-antigravity2:claude"), null);
    assert.equal(store.getKv("limitseen:openai-antigravity2"), null);
    assert.ok(Number(store.getKv("limited:openai-antigravity:claude")) > now, "the other account's marks stay");
  } finally {
    store.close();
  }
});
