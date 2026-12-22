// The status sidecar's logic: probes → state and reason, incidents, hung.json, history, log redaction, sign-in.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addEvent, addToHistory, bars, derive, hungFile, summary, trackIncidents, updateWindow, waiting } from "../src/state.mjs";
import { readHost, redact, tailLog } from "../src/sources.mjs";
import { createAuth, cookieValue } from "../src/auth.mjs";
import { clientIp, safeReturn } from "../src/server.mjs";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ok = (secAgo, ms = 40, health = { commit: "abc123def456", activeRuns: 1, workingRuns: 1 }) => ({ at: NOW - secAgo * 1000, ok: true, ms, health });
const fail = (secAgo, error = "timeout") => ({ at: NOW - secAgo * 1000, ok: false, ms: null, error });
const host = (over = {}) => ({ uptimeSec: 86_400, disks: [{ label: "data", total: 100e9, free: 50e9, usedPct: 50 }], ...over });
/** probes every 10 s from `from` seconds ago to now, made by fn(secAgo). */
const series = (from, fn) => Array.from({ length: from / 10 + 1 }, (_, i) => fn(from - i * 10));

test("no probe yet: checking", () => {
  assert.equal(derive({ now: NOW }).state, "checking");
});

test("answering quickly: ok", () => {
  const d = derive({ now: NOW, probes: series(120, (s) => ok(s)), host: host() });
  assert.equal(d.state, "ok");
  assert.equal(d.latencyMs, 40);
  assert.equal(d.health.commit, "abc123def456");
});

test("one missed probe is not «down»; twenty seconds of misses are, since the first miss", () => {
  assert.equal(derive({ now: NOW, probes: [...series(60, (s) => ok(s)).slice(0, -1), fail(0)], host: host() }).state, "ok");
  const d = derive({ now: NOW, probes: [...series(120, (s) => ok(s)).slice(0, -4), fail(30), fail(20), fail(10), fail(0, "econnrefused")], host: host() });
  assert.equal(d.state, "down");
  assert.equal(d.since, NOW - 30_000);
  assert.equal(d.error, "econnrefused");
  assert.equal(d.hung, null, "not yet hung");
});

test("five minutes of no answer is a hang; hung.json is written, and cleared once it answers", () => {
  const probes = [ok(400), ...series(310, (s) => fail(s))];
  const d = derive({ now: NOW, probes, host: host() });
  assert.equal(d.state, "down");
  assert.ok(d.hung, "hung after 5 minutes");
  const h = hungFile(d, NOW);
  assert.equal(h.write.since, new Date(NOW - 310_000).toISOString());
  assert.equal(h.write.reason, "timeout");
  assert.deepEqual(hungFile(derive({ now: NOW, probes: [...probes, ok(0)], host: host() }), NOW), { clear: true });
  assert.equal(derive({ now: NOW, probes, host: host(), hungMin: 10 }).hung, null, "the threshold is a setting");
});

test("an install in progress explains the outage: «updating», not down, and no hang", () => {
  const probes = series(600, (s) => fail(s));
  const status = { state: "installing", commit: "fedcba987654", at: new Date(NOW - 90_000).toISOString() };
  const d = derive({ now: NOW, probes, host: host(), update: { status } });
  assert.equal(d.state, "updating");
  assert.equal(d.to, "fedcba987654");
  assert.equal(d.since, NOW - 90_000);
  assert.equal(d.hung, null);
  // The public installer's own file says the same.
  const u = derive({ now: NOW, probes, host: host(), update: { updater: { state: "installing", target: "griffin:latest", since: new Date(NOW - 60_000).toISOString() } } });
  assert.equal(u.state, "updating");
  // An «installing» left behind for an hour is not believed.
  const stale = derive({ now: NOW, probes, host: host(), update: { status: { ...status, at: new Date(NOW - 3_600_000).toISOString() } } });
  assert.equal(stale.state, "down");
});

test("a container the host reports restarting: «restarting»", () => {
  const containers = { at: new Date(NOW - 30_000).toISOString(), containers: [{ role: "app", state: "restarting", restarts: 4 }] };
  assert.equal(derive({ now: NOW, probes: [fail(10), fail(0)], host: host(), containers }).state, "restarting");
  // The same file a day old says nothing.
  assert.equal(derive({ now: NOW, probes: series(60, (s) => fail(s)), host: host(), containers: { ...containers, at: "2026-12-21T00:00:00Z" } }).state, "down");
});

test("slow: median latency over two seconds, with the latency in the summary", () => {
  const d = derive({ now: NOW, probes: series(110, (s) => ok(s, 3200)), host: host() });
  assert.equal(d.state, "slow");
  assert.equal(summary(d).latencyMs, 3200);
  assert.equal(derive({ now: NOW, probes: [...series(110, (s) => ok(s)).slice(0, 8), fail(30), ok(20), fail(10), ok(0)], host: host() }).state, "slow", "answers that come and go");
});

test("a full disk is the headline while it answers, and a note while it is down", () => {
  const full = host({ disks: [{ label: "data", total: 100e9, free: 0.3e9, usedPct: 99.7 }] });
  assert.equal(derive({ now: NOW, probes: series(60, (s) => ok(s)), host: full }).state, "disk-full");
  const down = derive({ now: NOW, probes: series(60, (s) => fail(s)), host: full });
  assert.equal(down.state, "down");
  assert.deepEqual(down.notes.map((n) => n.key), ["disk-full"]);
});

test("a server that just rebooted says so, and the reboot lands in the timeline once", () => {
  const d = derive({ now: NOW, probes: series(60, (s) => ok(s)), host: host({ uptimeSec: 300 }) });
  assert.equal(d.state, "rebooted");
  assert.equal(d.since, NOW - 300_000);
  let list = trackIncidents([], d, NOW);
  list = trackIncidents(list, { ...d, bootAt: d.bootAt + 1500 }, NOW + 10_000);
  assert.equal(list.filter((x) => x.kind === "reboot").length, 1);
});

test("why an install waits: chats working, and the time it is installed anyway", () => {
  const update = { available: { commit: "fedcba987654" }, request: { commit: "fedcba987654", at: new Date(NOW - 600_000).toISOString() } };
  const d = derive({ now: NOW, probes: [ok(0, 40, { workingRuns: 3, activeRuns: 4 })], host: host(), update, capSec: 7200 });
  assert.deepEqual(d.wait, { since: NOW - 600_000, working: 3, deadline: NOW - 600_000 + 7_200_000 });
  assert.deepEqual(summary(d).wait, { since: NOW - 600_000, deadline: NOW - 600_000 + 7_200_000 }, "the public part has no chat count");
  // The public installer writes its own wait (its cap wins).
  const w = waiting({ updater: { state: "waiting", since: new Date(NOW - 60_000).toISOString(), working: 2, capSec: 3600 } }, null, 7200, NOW);
  assert.deepEqual(w, { since: NOW - 60_000, working: 2, deadline: NOW - 60_000 + 3_600_000 });
  assert.equal(waiting({ ...update, status: { state: "installing", at: new Date(NOW).toISOString() } }, null, 7200, NOW), null, "not while installing");
});

test("incidents open, change and close with the state", () => {
  const down = { state: "down", since: NOW - 60_000, error: "timeout", notes: [], bootAt: null };
  let list = trackIncidents([], down, NOW);
  assert.deepEqual(list, [{ kind: "down", start: NOW - 60_000, end: null, error: "timeout" }]);
  list = trackIncidents(list, down, NOW + 10_000);
  assert.equal(list.length, 1, "the same state keeps the same incident");
  list = trackIncidents(list, { state: "updating", since: NOW + 15_000, to: "fedcba987654", notes: [], bootAt: null }, NOW + 20_000);
  assert.equal(list[1].end, NOW + 20_000);
  assert.equal(list[0].kind, "updating");
  list = trackIncidents(list, { state: "ok", notes: [], bootAt: null }, NOW + 90_000);
  assert.equal(list[0].end, NOW + 90_000);
  assert.deepEqual(summary({ state: "ok", notes: [], wait: null }, list).incidents[0], { kind: "updating", start: NOW + 15_000, end: NOW + 90_000 }, "the public list has no versions or errors");
});

test("history: one bucket a minute, 24 h kept, and the strip shows the share that answered", () => {
  let b = [];
  b = addToHistory(b, ok(0, 100));
  b = addToHistory(b, fail(0));
  assert.deepEqual(b, [{ t: Math.floor(NOW / 60_000) * 60_000, n: 2, ok: 1, ms: 100 }]);
  for (let m = 1; m <= 1500; m++) b = addToHistory(b, { at: NOW + m * 60_000, ok: true, ms: 50 });
  assert.equal(b.length, 1440);
  const strip = bars(b, NOW + 1500 * 60_000);
  assert.equal(strip.length, 96);
  assert.equal(strip.at(-1).up, 1);
});

test("log lines lose secrets, addresses and identities; commits and words stay", () => {
  const line = "2026-12-22T10:40:49Z pulled 9f960af8a951 from CI via https://ci:glpat-AbCdEf1234567890xyz@gitlab.example.com token=s3cr3tvalue Authorization: Bearer abc.def from 192.168.1.20:3100 by someone@example.com chat 1234567890";
  const out = redact(line);
  assert.match(out, /pulled 9f960af8a951 from CI/);
  for (const leaked of ["glpat", "s3cr3tvalue", "abc.def", "192.168.1.20", "someone@example.com", "1234567890"]) assert.ok(!out.includes(leaked), `${leaked} is masked: ${out}`);
  assert.equal(redact("published 0736eb8cc703 (40: 0736eb8cc703aaaabbbbccccddddeeeeffff0000)"), "published 0736eb8cc703 (40: 0736eb8cc703aaaabbbbccccddddeeeeffff0000)");
  assert.ok(!redact("key sk-ant-api03-ZZZZZZZZZZZZZZZZZZZZ").includes("ZZZZ"));
  assert.equal(redact("waits (token=abc123)"), "waits (token=***)", "the bracket stays");
});

test("tailLog: the last lines of a long log, redacted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-log-"));
  const file = path.join(dir, "log");
  fs.writeFileSync(file, Array.from({ length: 5000 }, (_, i) => `line ${i} from 10.0.0.${i % 250}`).join("\n") + "\n");
  const tail = tailLog(file, 3);
  assert.deepEqual(tail, ["line 4997 from x.x.x.x", "line 4998 from x.x.x.x", "line 4999 from x.x.x.x"]);
  assert.deepEqual(tailLog(path.join(dir, "missing")), []);
});

test("host figures from a /proc folder", () => {
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), "status-proc-"));
  fs.writeFileSync(path.join(proc, "uptime"), "3600.42 7000.00\n");
  fs.writeFileSync(path.join(proc, "loadavg"), "0.50 1.25 2.00 1/300 1234\n");
  fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       8000000 kB\nMemFree:         100000 kB\nMemAvailable:    2000000 kB\nSwapTotal: 0 kB\n");
  fs.writeFileSync(path.join(proc, "stat"), "cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0\ncpu1 50 0 50 400 0 0 0\nbtime 1\n");
  const a = readHost(proc, [{ label: "data", path: proc }]);
  assert.equal(a.uptimeSec, 3600);
  assert.deepEqual(a.load, [0.5, 1.25, 2]);
  assert.equal(a.cpus, 2);
  assert.equal(a.mem.usedPct, 75);
  assert.equal(a.disks[0].label, "data");
  fs.writeFileSync(path.join(proc, "stat"), "cpu  200 0 200 900 0 0 0 0 0 0\ncpu0 1\ncpu1 1\n");
  assert.equal(readHost(proc, [], a.cpuTimes).cpuPct, 67, "busy share between two readings");
});

test("sign-in: the owner token against owner.sha256, rate-limited, and a cookie that dies with the token", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-auth-"));
  const hashFile = path.join(dir, "owner.sha256");
  let now = NOW;
  const auth = createAuth({ hashFile, now: () => now });
  assert.equal(auth.login("anything", "1.1.1.1").error, "not-ready", "no hash yet");
  fs.writeFileSync(hashFile, crypto.createHash("sha256").update("the-owner-token").digest("hex") + "\n");
  const good = auth.login("the-owner-token\n", "1.1.1.1");
  assert.ok(good.cookie);
  assert.equal(auth.valid(good.cookie), true);
  assert.equal(auth.valid(good.cookie.replace(/.$/, "x")), false, "a forged signature");
  for (let i = 0; i < 5; i++) assert.equal(auth.login("wrong", "2.2.2.2").status, 401);
  const locked = auth.login("the-owner-token", "2.2.2.2");
  assert.equal(locked.status, 429, "five misses from one address lock it, even for the right token");
  assert.ok(locked.retryAfter > 0);
  assert.ok(auth.login("the-owner-token", "3.3.3.3").cookie, "another address still signs in");
  // A new owner token in Griffin: every status cookie stops working.
  fs.writeFileSync(hashFile, crypto.createHash("sha256").update("a-new-token").digest("hex"));
  assert.equal(auth.valid(good.cookie), false);
  // And a cookie past its time.
  const fresh = auth.login("a-new-token", "4.4.4.4").cookie;
  now += 13 * 3_600_000;
  assert.equal(auth.valid(fresh), false);
  // Thirty misses from anywhere close it for everyone for a while.
  const g = createAuth({ hashFile, now: () => NOW });
  for (let i = 0; i < 30; i++) g.login("wrong", `10.1.${i}.1`);
  assert.equal(g.login("a-new-token", "9.9.9.9").status, 429);
  assert.equal(cookieValue("a=1; griffin_status=x.y; b=2", "griffin_status"), "x.y");
});

test("return addresses: own paths and the app's origin only", () => {
  assert.equal(safeReturn("/#/c/12", "/"), "/#/c/12");
  assert.equal(safeReturn("//evil.example/x", "/"), null);
  assert.equal(safeReturn("https://evil.example/", "https://griffin.example.com"), null);
  assert.equal(safeReturn("https://griffin.example.com/#/c/1", "https://griffin.example.com"), "https://griffin.example.com/#/c/1");
  assert.equal(safeReturn("javascript:alert(1)", "https://griffin.example.com"), null);
});

test("client address: X-Forwarded-For only from a proxy on a private address", () => {
  assert.equal(clientIp({ socket: { remoteAddress: "172.18.0.3" }, headers: { "x-forwarded-for": "5.6.7.8, 9.9.9.9" } }), "9.9.9.9");
  assert.equal(clientIp({ socket: { remoteAddress: "5.6.7.8" }, headers: { "x-forwarded-for": "1.2.3.4" } }), "5.6.7.8");
});

test("daytime update window: open only with no run working, no browser for idleMin minutes and a calm host", () => {
  const wd = (over = {}) => ({ workingRuns: 0, web: { lastAt: NOW - 11 * 60_000, openPages: 1 }, update: { available: "fedcba987654" }, ...over });
  const calm = { load: [0.5, 0.5, 0.5], cpus: 4 };
  const up = { state: "ok" };
  const w = updateWindow({ wd: wd(), host: calm, derived: up, now: NOW });
  assert.equal(w.ok, true);
  assert.equal(w.since, NOW);
  assert.equal(w.available, "fedcba987654");
  assert.equal(w.webIdleSec, 660);
  assert.equal(updateWindow({ wd: wd(), host: calm, derived: up, now: NOW + 10_000, prevSince: NOW }).since, NOW, "open since the first moment");
  assert.equal(updateWindow({ wd: wd({ workingRuns: 1 }), host: calm, derived: up, now: NOW }).ok, false, "a run working (a Telegram turn too)");
  assert.equal(updateWindow({ wd: wd({ web: { lastAt: NOW - 3 * 60_000 } }), host: calm, derived: up, now: NOW }).checks.webIdle, false, "someone used a page 3 minutes ago");
  assert.equal(updateWindow({ wd: wd({ web: { lastAt: null } }), host: calm, derived: up, now: NOW }).ok, true, "no page since the boot");
  assert.equal(updateWindow({ wd: wd(), host: { load: [9, 9, 9], cpus: 4 }, derived: up, now: NOW }).checks.lowLoad, false);
  assert.equal(updateWindow({ wd: wd(), host: { load: [9, 9, 9], cpus: 4 }, derived: up, now: NOW, maxLoad: 0 }).ok, true, "the load check is a setting");
  assert.equal(updateWindow({ wd: null, host: calm, derived: up, now: NOW }).ok, false, "the app did not answer the watchdog");
  assert.equal(updateWindow({ wd: wd(), host: calm, derived: { state: "down" }, now: NOW }).ok, false);
  assert.equal(updateWindow({ wd: wd(), host: calm, derived: up, now: NOW, enabled: false }).ok, false);
  assert.equal(updateWindow({ wd: wd(), host: { ...calm, disks: [{ label: "data", total: 100e9, free: 1e8, usedPct: 99.9 }] }, derived: up, now: NOW }).checks.diskOk, false, "not on a full disk");
  assert.equal(updateWindow({ wd: wd(), host: calm, derived: up, now: NOW, idleMin: 15 }).ok, false);
});

test("point events (chats resumed, processes ended) go to the head of the timeline", () => {
  const list = addEvent([{ kind: "down", start: NOW - 1000, end: NOW - 500 }], { kind: "resumed", start: NOW, end: NOW, count: 2 });
  assert.equal(list[0].kind, "resumed");
  assert.equal(trackIncidents(list, { state: "ok", notes: [], bootAt: null }, NOW + 1)[0].kind, "resumed", "a point event is never «open»");
});
