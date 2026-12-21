// The one notice list (notices.js): what a fresh install shows, the order on a normal day, and how
// ✕ / «بعداً» keep a notice away.
import test from "node:test";
import assert from "node:assert/strict";
import { TRANSIENT_GRACE_MS, buildNotices, closeEntry, transientChanges, visibleNotices } from "../src/notices.js";

const NOW = Date.parse("2026-12-21T09:00:00Z");
const ids = (list) => list.map((n) => n.id);

test("a fresh install: only the connect-a-model step — no 2FA, push or duplicate «no engine» stacked on it", () => {
  const list = buildNotices({
    setup: { needsEngine: true },
    engines: { usable: false, engines: [] },
    twoStep: { enabled: false },
    push: true,
    nudge: { rule: "r", title: "x", section: "chat" },
  });
  assert.deepEqual(ids(list), ["engine"]);
  assert.equal(list[0].severity, "blocking");
  assert.equal(list[0].action.href, "#/setup/engine");
  // Real trouble still shows beside it.
  const disk = buildNotices({ setup: { needsEngine: true }, host: { cpu: { percent: 1 }, memory: { percent: 1 }, disk: { percent: 99 } } });
  assert.deepEqual(ids(disk), ["engine", "host:disk"]);
});

test("a normal day: trouble first (red before orange), then news; a member sees only their own", () => {
  const sources = {
    setup: { needsEngine: false },
    engines: { usable: true, engines: [{ id: "c", name: "C", state: "limited", until: NOW + 3600_000 }] },
    host: { cpu: { percent: 1 }, memory: { percent: 1 }, disk: { percent: 98 } },
    integrations: [{ id: "tg", kind: "telegram_bot", enabled: true, status: { state: "error" } }, { id: "ok", kind: "bale_bot", enabled: true, status: { state: "running" } }],
    update: { available: { commit: "abc", changes: [{}, {}] } },
    twoStep: { enabled: false },
    push: true,
  };
  const list = buildNotices(sources);
  assert.deepEqual(ids(list), ["host:disk", "engine:engine:c", "integration:tg", "update", "2fa", "push"]);
  for (const n of list) assert.ok(n.title.split(/\s+/).length <= 6, `short title: ${n.title}`);
  assert.match(list[1].body, /^C · ساعت .* دوباره کار می‌کند$/, "a limit says only when it is back");
  assert.deepEqual(ids(buildNotices({ ...sources, member: true })), ["2fa", "push"]);
  assert.deepEqual(ids(buildNotices({ ...sources, twoStep: { enabled: true }, push: false, update: { available: { commit: "abc" }, requested: true } })).slice(-1), ["integration:tg"]);
});

test("✕ closes a notice for its version, «بعداً» until a time; the blocking one never hides", () => {
  const list = buildNotices({ setup: { needsEngine: true }, update: { available: { commit: "v2" } }, host: { cpu: { percent: 1 }, memory: { percent: 1 }, disk: { percent: 90 } } });
  const update = buildNotices({ update: { available: { commit: "v2" } } })[0];
  assert.deepEqual(ids(visibleNotices([update], { update: closeEntry(update) })), []);
  assert.deepEqual(ids(visibleNotices([update], { update: { v: "v1" } })), ["update"], "a new release comes back");
  assert.deepEqual(ids(visibleNotices([update], { update: { until: NOW + 1000 } }, NOW)), []);
  assert.deepEqual(ids(visibleNotices([update], { update: { until: NOW - 1 } }, NOW)), ["update"]);
  assert.deepEqual(ids(visibleNotices(list, { engine: { v: "1" } })), ["engine", "host:disk"]);
});

test("a transient notice stays closed while its condition lasts and comes back the next time", () => {
  const limited = (until) => buildNotices({ engines: { usable: true, engines: [{ id: "c", name: "C", state: "limited", until }] } });
  const [n] = limited(NOW + 3600_000);
  const dismissed = { [n.id]: closeEntry(n, NOW) };
  // A re-estimated reset time is the same notice.
  assert.deepEqual(visibleNotices(limited(NOW + 3900_000), dismissed), []);
  // Still active: its mark moves forward now and then, not on every look.
  assert.deepEqual(transientChanges(limited(NOW), dismissed, NOW + 60_000), []);
  assert.deepEqual(transientChanges(limited(NOW), dismissed, NOW + 11 * 60_000), [{ id: n.id, v: n.v, t: NOW + 11 * 60_000 }]);
  // Over for a moment: kept; over for a while: forgotten, so the next limit shows.
  assert.deepEqual(transientChanges([], dismissed, NOW + 5 * 60_000), []);
  assert.deepEqual(transientChanges([], dismissed, NOW + TRANSIENT_GRACE_MS + 1), [{ id: n.id, forget: true }]);
  // An expired login holds for a day.
  const [auth] = buildNotices({ engines: { usable: true, engines: [{ id: "c", name: "C", state: "auth" }] } });
  assert.deepEqual(transientChanges([], { [auth.id]: closeEntry(auth, NOW) }, NOW + TRANSIENT_GRACE_MS + 1), []);
  // Not transient (✕ on a release): never touched.
  assert.deepEqual(transientChanges([], { update: { v: "abc" } }, NOW + 9e9), []);
});
