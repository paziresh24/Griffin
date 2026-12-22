// The notices, composed on the server (owner 2026-12-21: «این نوتیفیکیشن ها رو سرور سایدشون کن، انگار یه
// دمویی هست برای هر 19 تا نصب همه نوتیفای یکسان اومده… تو یه تب میبندیم تو یه تب دیگه بازه»): each
// nudge only with a reason, trouble only while true, a close shared by every tab, members only their own.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createApp } from "../src/app.mjs";
import { openStore } from "../src/db.mjs";
import { ANNOUNCEMENT_MAX_MS, CPU_SUSTAIN, TRANSIENT_GRACE_MS, createNotices, hiddenBy, hostAlerts, installNotices, internetFacing, personalNotices } from "../src/notices.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-21T09:00:00Z");
const ids = (list) => list.map((n) => n.id);
const json = (app, url, body = {}) => app.request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function setup(sources = {}, { clock = { t: NOW } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-notices-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const notices = createNotices({ store, now: () => clock.t, sources: { setup: () => ({ needsEngine: false }), ...sources } });
  const as = (user) => {
    const app = new Hono();
    app.use("*", async (c, next) => (user && c.set("authUser", user), next()));
    notices.routes(app);
    return app;
  };
  return { store, notices, clock, as, done: () => (store.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

test("2FA: only for the owner and admins, only on an install the internet reaches, only after three days", () => {
  const base = { twoStep: false, internet: true, since: NOW - 4 * DAY };
  assert.deepEqual(ids(personalNotices({ ...base, role: "owner" }, NOW)), ["2fa"]);
  assert.deepEqual(ids(personalNotices({ ...base, role: "admin" }, NOW)), ["2fa"]);
  assert.deepEqual(ids(personalNotices({ ...base, role: "member" }, NOW)), [], "a member: nothing generic");
  assert.deepEqual(ids(personalNotices({ ...base, role: "owner", internet: false }, NOW)), [], "a LAN install");
  assert.deepEqual(ids(personalNotices({ ...base, role: "owner", since: NOW - DAY }, NOW)), [], "a new account");
  assert.deepEqual(ids(personalNotices({ ...base, role: "owner", twoStep: true }, NOW)), []);
  assert.deepEqual(ids(personalNotices({ ...base, role: "owner", twoStep: null }, NOW)), [], "no sign-in on this install");
  for (const url of ["http://localhost:3000", "http://127.0.0.1", "http://192.168.1.4:8080", "http://10.0.0.2", "http://172.20.1.1", "http://100.80.1.1", "http://griffin.local", "http://griffin", "http://[::1]:3000", ""]) assert.equal(internetFacing(url), false, url);
  for (const url of ["https://griffin.example.com", "http://203.0.113.9:3100"]) assert.equal(internetFacing(url), true, url);
});

test("push: only after a long run ended with every tab hidden, on a device that could take it", () => {
  assert.deepEqual(ids(personalNotices({ role: "owner", pushMissed: false, devicePush: true }, NOW)), []);
  assert.deepEqual(ids(personalNotices({ role: "owner", pushMissed: true, devicePush: false }, NOW)), []);
  assert.deepEqual(ids(personalNotices({ role: "owner", pushMissed: true, devicePush: true }, NOW)), ["push"]);
  assert.deepEqual(ids(personalNotices({ role: "member", pushMissed: true, devicePush: true }, NOW)), []);
});

test("push: a long run that ends while no tab is on screen turns the offer on; a short one or a watched one does not", async () => {
  const clock = { t: NOW };
  const { store, notices, as, done } = setup({}, { clock });
  const stop = notices.attach();
  try {
    const chat = store.createChat({ title: "x", mode: "agent" });
    const run = (minutes, id) => {
      store.bus.emit("event", chat.id, { type: "run.started", runId: id });
      clock.t += minutes * 60_000;
      store.bus.emit("event", chat.id, { type: "run.finished", runId: id, data: { status: "done" } });
    };
    const owner = as(null);
    await json(owner, "/api/notices/presence", { tab: "a", visible: true });
    run(5, 1);
    assert.equal(store.getKv("notices:push-missed"), null, "the tab was on screen");
    clock.t += 60_000;
    run(1, 2);
    assert.equal(store.getKv("notices:push-missed"), null, "a short run");
    await json(owner, "/api/notices/presence", { tab: "a", visible: false });
    run(3, 3);
    assert.ok(store.getKv("notices:push-missed"));
    const d = await (await owner.request("/api/notices?push=1")).json();
    assert.deepEqual(ids(d.items), ["push"]);
    assert.deepEqual(ids((await (await owner.request("/api/notices")).json()).items), [], "a device already subscribed is not asked");
  } finally {
    stop();
    done();
  }
});

test("tips: the owner's, one at a time, and closing one tells settings-nudges", async () => {
  const closed = [];
  const tip = { rule: "limit", title: "ادامهٔ خودکار", valueLabel: "روشن", section: "chat", focus: "AUTO_CONTINUE" };
  const { as, done } = setup({ nudge: () => tip, closeTip: (rule) => closed.push(rule) });
  try {
    const owner = as(null);
    const d = await (await owner.request("/api/notices")).json();
    assert.deepEqual(ids(d.items), ["tip:limit"]);
    assert.equal(d.items[0].href, "#/settings/chat/AUTO_CONTINUE");
    assert.deepEqual(ids((await (await as({ id: "u1", role: "admin" }).request("/api/notices")).json()).items), []);
    assert.deepEqual(ids((await (await json(owner, "/api/notices/tip:limit/dismiss")).json()).items), []);
    assert.deepEqual(closed, ["limit"]);
  } finally {
    done();
  }
});

test("an announcement: once per id, gone after its end or two weeks", () => {
  const a = { id: "abcd1234", text: "سرور امشب\nده دقیقه قطع است", level: "warn", at: new Date(NOW - DAY).toISOString(), until: null };
  const [n] = installNotices({ announcement: a }, NOW);
  assert.equal(n.id, "announcement");
  assert.equal(n.v, "abcd1234");
  assert.equal(n.tone, "warn");
  assert.deepEqual(installNotices({ announcement: a }, Date.parse(a.at) + ANNOUNCEMENT_MAX_MS + 1), [], "an endless one stops after two weeks");
  assert.deepEqual(installNotices({ announcement: { ...a, until: new Date(NOW - 1).toISOString() } }, NOW), []);
  assert.equal(hiddenBy(n, { v: "abcd1234" }), true, "closed once");
  assert.equal(hiddenBy(n, { v: "older1" }), false, "a new one shows");
});

test("trouble: only while true, ✕ holds until it changes or comes back after a real gap", async () => {
  let engines = { usable: true, meanwhile: "B", engines: [{ id: "a", name: "A", state: "limited", until: NOW + 3600_000 }] };
  let host = { cpu: { percent: 5 }, memory: { percent: 5 }, disk: { percent: 99 } };
  const clock = { t: NOW };
  const { notices, as, done } = setup({ engines: () => engines, host: async () => host }, { clock });
  try {
    await notices.poll();
    const owner = as(null);
    const list = async () => ids((await (await owner.request("/api/notices")).json()).items);
    assert.deepEqual(await list(), ["host:disk", "engine:engine:a"], "red before orange");
    await json(owner, "/api/notices/engine:engine:a/dismiss");
    assert.deepEqual(await list(), ["host:disk"]);
    // The same limit, re-estimated: still closed. Over for a moment and back: still closed.
    engines = { ...engines, engines: [{ ...engines.engines[0], until: NOW + 3900_000 }] };
    const blip = engines;
    engines = { usable: true, engines: [] };
    clock.t += 5 * 60_000;
    await notices.poll();
    assert.deepEqual(await list(), ["host:disk"], "resolved: gone by itself");
    engines = blip;
    clock.t += 60_000;
    await notices.poll();
    assert.deepEqual(await list(), ["host:disk"], "a blip is the same limit");
    // Over for longer than the grace, then back: a new occurrence shows.
    engines = { usable: true, engines: [] };
    await notices.poll();
    clock.t += TRANSIENT_GRACE_MS + 60_000;
    await notices.poll();
    engines = blip;
    await notices.poll();
    assert.deepEqual(await list(), ["host:disk", "engine:engine:a"]);
    // Another state of the same account (its credit ran out): another signature, shown.
    await json(owner, "/api/notices/engine:engine:a/dismiss");
    engines = { usable: true, engines: [{ id: "a", name: "A", state: "credit" }] };
    assert.deepEqual(await list(), ["host:disk", "engine:engine:a"]);
    // A disk closed while filling (90٪) stays closed at 92٪, and comes back once it is nearly full.
    host = { ...host, disk: { percent: 90 } };
    await notices.poll();
    await json(owner, "/api/notices/host:disk/dismiss");
    host = { ...host, disk: { percent: 92 } };
    await notices.poll();
    assert.ok(!(await list()).includes("host:disk"));
    host = { ...host, disk: { percent: 98 } };
    await notices.poll();
    assert.ok((await list()).includes("host:disk"));
  } finally {
    done();
  }
});

test("the host: CPU only once it lasts, memory and disk at once", () => {
  const busy = { cpu: { percent: 95 }, memory: { percent: 40 }, disk: { percent: 50 } };
  assert.deepEqual(hostAlerts(busy, 1), []);
  assert.equal(hostAlerts(busy, CPU_SUSTAIN)[0].key, "cpu");
  assert.deepEqual(hostAlerts({ cpu: { percent: 10 }, memory: { percent: 96 }, disk: { percent: 91 } }).map((a) => a.sig), ["memory:warn", "disk:warn"]);
  assert.equal(hostAlerts({ available: false })[0].key, "down");
});

test("a fresh install: only the connect-a-model step, nothing stacked on it, never closable", async () => {
  const { as, done } = setup({ setup: () => ({ needsEngine: true }), engines: () => ({ usable: false, engines: [] }), nudge: () => ({ rule: "r", section: "chat" }) });
  try {
    const owner = as(null);
    const d = await (await owner.request("/api/notices")).json();
    assert.deepEqual(ids(d.items), ["engine"]);
    assert.equal(d.items[0].severity, "blocking");
    assert.equal((await json(owner, "/api/notices/engine/dismiss")).status, 400);
  } finally {
    done();
  }
});

test("roles: a member gets none of the install's items; an admin gets them; each keeps their own closes", async () => {
  const sources = {
    engines: () => ({ usable: true, engines: [{ id: "a", name: "A", state: "credit" }] }),
    integrations: () => [{ id: "tg", kind: "telegram_bot", enabled: true, status: { state: "error" } }],
    update: () => ({ available: { commit: "abc", changes: [{}, {}] } }),
  };
  const { as, done } = setup(sources);
  try {
    const owner = as(null);
    const admin = as({ id: "u2", role: "admin" });
    const member = as({ id: "u1", role: "member" });
    const read = async (app) => (await app.request("/api/notices")).json();
    assert.deepEqual(ids((await read(owner)).items), ["engine:engine:a", "integration:tg"]);
    assert.equal((await read(owner)).update.v, "abc", "the release is drawn apart");
    assert.deepEqual(ids((await read(admin)).items), ["engine:engine:a", "integration:tg"]);
    const m = await read(member);
    assert.deepEqual(ids(m.items), []);
    assert.equal(m.update, null);
    // «بعداً» on the release (two hours), ✕ on a messenger: the owner's only.
    await json(owner, "/api/notices/update/later");
    await json(owner, "/api/notices/integration:tg/dismiss");
    assert.equal((await read(owner)).update, null);
    assert.deepEqual(ids((await read(owner)).items), ["engine:engine:a"]);
    assert.deepEqual(ids((await read(admin)).items), ["engine:engine:a", "integration:tg"]);
    assert.equal((await json(member, "/api/notices/update/later")).status, 200);
    assert.equal((await json(owner, "/api/notices/bad id!/dismiss")).status, 400);
  } finally {
    done();
  }
});

test("closes made before (same ids and versions) still hold", async () => {
  const { store, as, done } = setup({ update: () => ({ available: { commit: "abc" } }), integrations: () => [{ id: "tg", kind: "bale_bot", enabled: true, status: { state: "stopped" } }] });
  try {
    store.setKv("notices:ui-prefs", { update: { v: "abc" }, "integration:tg": { v: "down", t: NOW - 60_000 } });
    const d = await (await as(null).request("/api/notices")).json();
    assert.equal(d.update, null);
    assert.deepEqual(ids(d.items), []);
  } finally {
    done();
  }
});

test("a close in one tab reaches every other open page at once (/api/stream «notices»)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-notices-sse-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const notices = createNotices({ store, sources: { setup: () => ({ needsEngine: false }), integrations: () => [{ id: "tg", kind: "telegram_bot", enabled: true, status: { state: "error" } }] } });
  const app = createApp({ store, runner: { isActive: () => false, activeCount: () => 0 }, extraRoutes: (api) => notices.routes(api) });
  const ac = new AbortController();
  try {
    const other = await app.request("/api/stream", { signal: ac.signal });
    const reader = other.body.getReader();
    const heard = (async () => {
      let text = "";
      while (!text.includes("event: notices")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      return text;
    })();
    await new Promise((r) => setTimeout(r, 50));
    const events = [];
    store.bus.on("notices", (e) => events.push(e));
    const d = await (await json(app, "/api/notices/integration:tg/dismiss")).json();
    assert.deepEqual(ids(d.items), []);
    assert.deepEqual(events, [{ user: null }], "the owner's list changed");
    const text = await Promise.race([heard, new Promise((_, no) => setTimeout(() => no(new Error("no event on the stream")), 3000))]);
    assert.match(text, /event: notices/);
  } finally {
    ac.abort();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the release's ✕ hides it for two hours (every tab), then it comes back while it still waits", async () => {
  const clock = { t: NOW };
  const { as, done } = setup({ update: () => ({ available: { commit: "abc" } }) }, { clock });
  try {
    const owner = as(null);
    const read = async () => (await owner.request("/api/notices")).json();
    const closed = await (await json(owner, "/api/notices/update/dismiss")).json();
    assert.equal(closed.update, null);
    assert.equal(closed.dismissed.update.until, NOW + 2 * 60 * 60_000, "the answer carries when it comes back");
    clock.t = NOW + 2 * 60 * 60_000 - 1;
    assert.equal((await read()).update, null, "still hidden just before two hours");
    clock.t = NOW + 2 * 60 * 60_000 + 1;
    assert.equal((await read()).update?.v, "abc", "back after two hours");
  } finally {
    done();
  }
});
