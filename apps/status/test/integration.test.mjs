// The sidecar end to end: a fake app (answers, hangs, comes back), a fake /proc, fake update files and
// the real HTTP server. The clock is ours (10 s a probe), so five minutes of a hang take a moment.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { configFrom, createStatus } from "../src/server.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

test("sidecar: healthy → details after sign-in → hang (hung.json) → install → back", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "status-int-"));
  const proc = path.join(root, "proc");
  const data = path.join(root, "data");
  const update = path.join(root, "update");
  for (const d of [proc, data, update]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(proc, "uptime"), "90000.00 1.00\n");
  fs.writeFileSync(path.join(proc, "loadavg"), "0.20 0.30 0.40 1/100 1\n");
  fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal: 4000000 kB\nMemAvailable: 3000000 kB\n");
  fs.writeFileSync(path.join(proc, "stat"), "cpu  1 0 1 8 0 0 0\ncpu0 1\n");
  fs.writeFileSync(path.join(update, "available.json"), JSON.stringify({ commit: "fedcba987654", at: "2026-12-22T11:00:00Z", changes: [] }));
  fs.writeFileSync(path.join(data, "updater.log"), "2026-12-22T11:51:20Z pulled 0736eb8cc703 from CI\n2026-12-22T11:52:00Z notify 10.0.0.7 token=hunter2\n");
  fs.writeFileSync(path.join(data, "owner.sha256"), crypto.createHash("sha256").update("owner-token-for-test").digest("hex"));

  let mode = "ok";
  const hanging = new Set();
  const asked = [];
  fs.writeFileSync(path.join(data, "watchdog.key"), "wd-key-for-test-0123456789\n");
  const app = http.createServer((req, res) => {
    if (mode === "hang") return hanging.add(res); // accepted, never answered: a stalled event loop
    if (req.url.startsWith("/api/internal/watchdog")) {
      if (req.headers.authorization !== "Bearer wd-key-for-test-0123456789") return res.writeHead(401).end();
      asked.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url.endsWith("/resume")) return res.end(JSON.stringify({ resumed: ["c2"], skipped: [] }));
      if (req.url.endsWith("/reap")) return res.end(JSON.stringify({ killed: 1, rssKb: 204800, pids: [{ pid: 30, comm: "chrome", ageSec: 900 }] }));
      return res.end(JSON.stringify({ at: now, workingRuns: 0, activeRuns: 0, web: { lastAt: now - 20 * 60_000, openPages: 0 }, interrupted: [{ chatId: "c2", cont: true, ageSec: 900, title: "deploy" }], staleRuns: 0, container: true, procs: { count: 4, rssKb: 900000, zombies: [], orphans: [{ pid: 30, comm: "chrome", ageSec: 900, rssKb: 204800 }] }, update: { available: "fedcba987654" } }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, version: "0.3.0", commit: "0736eb8cc703", activeRuns: 2, workingRuns: 1, quietSec: 0 }));
  });
  const appPort = await listen(app);

  let now = Date.parse("2026-12-22T12:00:00Z");
  const cfg = configFrom({ STATUS_DATA: data, STATUS_UPDATE_DIR: update, STATUS_PROC: proc, STATUS_DISKS: `data=${data}`, STATUS_APP_URL: `http://127.0.0.1:${appPort}`, STATUS_PROBE_TIMEOUT_MS: "150", STATUS_BRAND_CSS: path.join(data, "brand.css") });
  fs.writeFileSync(path.join(data, "brand.css"), ":root{--primary:oklch(0.58 0.18 295)}</style><script>x</script>");
  const s = createStatus(cfg, { now: () => now, log: { warn() {}, error() {} } });
  const port = await listen(s.server);
  t.after(() => {
    for (const res of hanging) res.destroy();
    s.server.close();
    app.close();
  });
  const base = `http://127.0.0.1:${port}`;
  const get = async (p, headers = {}) => {
    const res = await fetch(base + p, { headers });
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text(), headers: res.headers };
  };
  const ticks = async (n) => {
    for (let i = 0; i < n; i++) {
      now += 10_000;
      await s.tick();
    }
  };

  await ticks(3);
  let r = await get("/api/summary");
  assert.equal(r.body.state, "ok");
  // The watchdog: a chat a restart left waiting is continued, an orphan ended, the window opens.
  assert.deepEqual(asked.slice(0, 3), ["GET /api/internal/watchdog", "POST /api/internal/watchdog/resume", "POST /api/internal/watchdog/reap"]);
  assert.deepEqual(r.body.incidents.slice(0, 2).map((x) => x.kind).sort(), ["reaped", "resumed"]);
  const win = JSON.parse(fs.readFileSync(path.join(data, "window.json"), "utf8"));
  assert.equal(win.ok, true);
  assert.equal(win.available, "fedcba987654");
  assert.equal(r.body.health, undefined, "no internals in the public summary");
  assert.equal((await get("/_status/api/summary")).body.state, "ok", "the same under the proxy's /_status/ prefix");

  const pageRes = await get("/_status/?return=%2F%23%2Fc%2F7");
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get("content-security-policy"), /script-src 'nonce-/);
  assert.equal(pageRes.headers.get("cache-control"), "no-store");
  const boot = JSON.parse(/const BOOT = (.*);\n/.exec(pageRes.body)[1]);
  assert.equal(boot.base, "/_status/");
  assert.equal(boot.returnTo, "/#/c/7");
  assert.ok(pageRes.body.includes(":root{--primary:oklch(0.58 0.18 295)}"), "the install's brand.css");
  assert.ok(!pageRes.body.includes("<script>x"), "and nothing that leaves its <style>");
  assert.equal(boot.authed, false);
  assert.equal((await get("/?return=https%3A%2F%2Fevil.example%2F")).body.includes('"returnTo":null'), true);

  // Details need the owner token.
  assert.equal((await get("/api/details")).status, 401);
  const login = (token) => fetch(`${base}/_status/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  assert.equal((await login("nope")).status, 401);
  const form = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "token=owner-token-for-test" });
  assert.equal(form.status, 415, "a cross-site form post is refused");
  const okLogin = await login("owner-token-for-test");
  assert.equal(okLogin.status, 200);
  const cookie = okLogin.headers.get("set-cookie");
  assert.match(cookie, /^griffin_status=[^;]+; Path=\/_status; Max-Age=\d+; HttpOnly; SameSite=Strict/);
  const auth = { cookie: cookie.split(";")[0] };
  r = await get("/_status/api/details", auth);
  assert.equal(r.status, 200);
  assert.equal(r.body.app.health.commit, "0736eb8cc703");
  assert.equal(r.body.host.uptimeSec, 90000);
  assert.equal(r.body.host.mem.usedPct, 25);
  assert.equal(r.body.update.available.commit, "fedcba987654");
  assert.equal(r.body.update.current, "0736eb8cc703");
  assert.equal(r.body.watchdog.interrupted[0].title, "deploy");
  assert.equal(r.body.update.window.ok, true);
  assert.ok(r.body.log.some((l) => l.includes("pulled 0736eb8cc703")));
  assert.ok(!r.body.log.join("\n").includes("hunter2") && !r.body.log.join("\n").includes("10.0.0.7"), "log lines are redacted");

  // The app hangs: down after 20 s, hung.json after five minutes.
  mode = "hang";
  await ticks(3);
  r = await get("/api/summary");
  assert.equal(r.body.state, "down");
  assert.equal(fs.existsSync(path.join(data, "hung.json")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, "window.json"), "utf8")).ok, false, "no update window while it does not answer");
  await ticks(30);
  const hung = JSON.parse(fs.readFileSync(path.join(data, "hung.json"), "utf8"));
  assert.equal(hung.reason, "timeout");
  assert.ok(Date.parse(hung.since) < now - 5 * 60_000);

  // The host starts an install (status.json): «updating», and hung.json goes.
  fs.writeFileSync(path.join(update, "status.json"), JSON.stringify({ state: "installing", commit: "fedcba987654", at: new Date(now).toISOString() }));
  await ticks(1);
  r = await get("/api/summary");
  assert.equal(r.body.state, "updating");
  assert.equal(r.body.to, "fedcba9");
  assert.equal(fs.existsSync(path.join(data, "hung.json")), false);

  // Back up on the new version.
  fs.rmSync(path.join(update, "status.json"));
  mode = "ok";
  await ticks(1);
  r = await get("/api/summary");
  assert.equal(r.body.state, "ok");
  assert.deepEqual(r.body.incidents.filter((x) => !["resumed", "reaped"].includes(x.kind)).slice(0, 2).map((x) => x.kind), ["updating", "down"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, "window.json"), "utf8")).ok, true, "open again once it answers");
  assert.ok(r.body.incidents.every((x) => x.end != null || x.kind === "reboot"), "all closed");
  const fallback = await get("/_status/?fallback=1");
  assert.match(fallback.body, /"fallback":true/);
  assert.equal((await get("/nothing")).status, 404);
  assert.ok(fs.existsSync(path.join(data, "history.json")), "history is saved in the sidecar's own folder");
});
