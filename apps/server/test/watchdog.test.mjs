// watchdog.mjs: the status sidecar's door into the app — shared files, browser activity, leftover processes.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createActivity, leftovers, reap, registerWatchdog, scanProcs, startStatusFiles } from "../src/watchdog.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** A fake /proc: pid → { ppid, state, comm, start (ticks), rss (kB) }. */
function fakeProc(procs, uptime = 10_000) {
  const dir = tmp("wd-proc-");
  fs.writeFileSync(path.join(dir, "uptime"), `${uptime}.00 1.00\n`);
  for (const [pid, p] of Object.entries(procs)) {
    fs.mkdirSync(path.join(dir, pid));
    const fields = [p.state, p.ppid, ...Array(17).fill(0), p.start];
    fs.writeFileSync(path.join(dir, pid, "stat"), `${pid} (${p.comm}) ${fields.join(" ")} 0 0\n`);
    fs.writeFileSync(path.join(dir, pid, "status"), `Name:\t${p.comm}\nVmRSS:\t${p.rss || 0} kB\n`);
    fs.writeFileSync(path.join(dir, pid, "cmdline"), `${p.comm}\0--flag\0`);
  }
  if (procs[1]) fs.writeFileSync(path.join(dir, "1", "comm"), `${procs[1].comm}\n`);
  return dir;
}

test("status files: owner.sha256 follows the token, watchdog.key is made once", async () => {
  const data = tmp("wd-data-");
  const dir = path.join(data, "status");
  const tokenFile = path.join(data, "owner.token");
  fs.writeFileSync(tokenFile, "tok-1\n");
  const a = startStatusFiles({ dir, tokenFile, watchMs: 20, log: { warn() {} } });
  const key = a.key();
  assert.ok(key && key.length > 30);
  assert.equal(fs.readFileSync(path.join(dir, "owner.sha256"), "utf8").trim(), crypto.createHash("sha256").update("tok-1").digest("hex"));
  assert.equal((fs.statSync(path.join(dir, "watchdog.key")).mode & 0o777), 0o600);
  fs.writeFileSync(tokenFile, "tok-2\n");
  const want = crypto.createHash("sha256").update("tok-2").digest("hex");
  for (let i = 0; i < 100 && fs.readFileSync(path.join(dir, "owner.sha256"), "utf8").trim() !== want; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(fs.readFileSync(path.join(dir, "owner.sha256"), "utf8").trim(), want, "a reset token is followed");
  a.stop();
  const b = startStatusFiles({ dir, tokenFile, log: { warn() {} } });
  assert.equal(b.key(), key, "the key survives a restart");
  b.stop();
});

test("leftovers: orphans only inside a container, never PID 1, the app, docker exec or the young", () => {
  const proc = fakeProc({
    1: { ppid: 0, state: "S", comm: "tini", start: 0 },
    7: { ppid: 1, state: "S", comm: "node", start: 100, rss: 300_000 }, // the app
    20: { ppid: 7, state: "S", comm: "claude", start: 50_000, rss: 200_000 }, // a live run's engine
    30: { ppid: 1, state: "S", comm: "chrome", start: 100_000, rss: 500_000 }, // orphan, old
    31: { ppid: 1, state: "S", comm: "opencode", start: 990_000, rss: 50_000 }, // orphan, 100 s old
    40: { ppid: 7, state: "Z", comm: "codex", start: 200_000 }, // zombie
    50: { ppid: 0, state: "S", comm: "sh", start: 900_000 }, // docker exec
  });
  const procs = scanProcs(proc);
  assert.equal(procs.find((p) => p.pid === 30).ageSec, 9000);
  const l = leftovers(procs, { selfPid: 7, container: true, minAgeSec: 600 });
  assert.deepEqual(l.orphans.map((p) => p.pid), [30]);
  assert.deepEqual(l.zombies.map((p) => p.pid), [40]);
  assert.equal(l.count, 5);
  assert.deepEqual(leftovers(procs, { selfPid: 7, container: false }).orphans, [], "a host install calls nothing an orphan");
});

test("reap: TERM, then KILL for what is still there", async () => {
  const proc = fakeProc({ 1: { ppid: 0, state: "S", comm: "tini", start: 0 }, 7: { ppid: 1, state: "S", comm: "node", start: 1 }, 30: { ppid: 1, state: "S", comm: "chrome", start: 1, rss: 1024 } });
  const sent = [];
  const out = await reap(proc, { selfPid: 7, container: true, minAgeSec: 60 }, { kill: (pid, sig) => sent.push([pid, sig]), graceMs: 1 });
  assert.equal(out.killed, 1);
  assert.equal(out.rssKb, 1024);
  assert.deepEqual(sent, [[30, "SIGTERM"], [30, "SIGKILL"]]);
});

test("routes: the bearer is watchdog.key; GET reports, resume and reap act", async () => {
  const proc = fakeProc({ 1: { ppid: 0, state: "S", comm: "tini", start: 0 }, [process.pid]: { ppid: 1, state: "S", comm: "node", start: 1 } });
  const app = new Hono();
  const activity = createActivity(() => 1000);
  app.use("/api/*", activity.middleware);
  const calls = [];
  const runner = {
    workingCount: () => 1,
    activeCount: () => 2,
    activeChatIds: () => ["c1"],
    interrupted: () => [{ chatId: "c2", cont: true, since: Date.now() - 700_000 }],
    resumeStale: async (ms) => (calls.push(ms), [{ chatId: "c2", resumed: true }]),
  };
  const store = { getChat: (id) => ({ id, title: `chat ${id}` }), runningRuns: () => [{ chat_id: "c1" }, { chat_id: "c9" }] };
  registerWatchdog(app, { key: () => "k".repeat(40), runner, store, activity, procDir: proc, log: { info() {}, warn() {} } });
  app.get("/api/chats", (c) => c.json([]));

  assert.equal((await app.request("/api/internal/watchdog")).status, 401);
  assert.equal((await app.request("/api/internal/watchdog", { headers: { authorization: "Bearer wrong" } })).status, 401);
  await app.request("/api/chats", { headers: { cookie: "griffin_session=x" } });
  const auth = { authorization: `Bearer ${"k".repeat(40)}` };
  const r = await (await app.request("/api/internal/watchdog", { headers: auth })).json();
  assert.equal(r.workingRuns, 1);
  assert.equal(r.staleRuns, 1, "a run row marked running with no live run");
  assert.equal(r.interrupted[0].chatId, "c2");
  assert.ok(r.interrupted[0].ageSec >= 700);
  assert.equal(r.web.lastAt, 1000, "a browser request counts; the watchdog's own does not");
  assert.equal(r.container, true);
  const res = await (await app.request("/api/internal/watchdog/resume", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ minAgeSec: 300 }) })).json();
  assert.deepEqual(res, { resumed: ["c2"], skipped: [] });
  assert.deepEqual(calls, [300_000]);
  const reaped = await (await app.request("/api/internal/watchdog/reap", { method: "POST", headers: auth })).json();
  assert.equal(reaped.killed, 0);
});
