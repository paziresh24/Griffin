// The way to the status page (apps/status) from the web: when it shows, and the address back.
import test from "node:test";
import assert from "node:assert/strict";
import { bannerState, outageState, statusHref } from "../src/status-banner.js";

test("the status banner: only with a status page, after 20 s down or 2 minutes installing", () => {
  const now = 1_000_000;
  assert.equal(bannerState({ statusUrl: null, downSince: 0, now }), null, "no status page on this install");
  assert.equal(bannerState({ statusUrl: "/_status/", downSince: now - 10_000, now }), null);
  assert.equal(bannerState({ statusUrl: "/_status/", downSince: now - 20_000, now }), "down");
  assert.equal(bannerState({ statusUrl: "/_status/", installingSince: now - 60_000, now }), null);
  assert.equal(bannerState({ statusUrl: "/_status/", installingSince: now - 121_000, now }), "updating");
});

test("the address back: a path on the same origin, the full address for a status page elsewhere", () => {
  const loc = { pathname: "/", search: "", hash: "#/c/12", href: "https://griffin.example.com/#/c/12" };
  assert.equal(statusHref("/_status/", loc), "/_status/?return=%2F%23%2Fc%2F12");
  assert.equal(statusHref("https://status.example.com/", loc), "https://status.example.com/?return=https%3A%2F%2Fgriffin.example.com%2F%23%2Fc%2F12");
  assert.equal(statusHref(null, loc), null);
});

test("the outage overlay uses a recent sidecar state and never guesses a restart", () => {
  const now = 120_000;
  for (const state of ["updating", "restarting", "down", "disk-full", "slow", "rebooted"]) {
    assert.equal(outageState({ checkedAt: now, state }, false, now), state);
  }
  assert.equal(outageState({ checkedAt: now, state: "restarting" }, true, now), "offline");
  assert.equal(outageState({ checkedAt: now - 61_000, state: "updating" }, false, now), "unknown");
  assert.equal(outageState({ checkedAt: now, state: "ok" }, false, now), "unknown");
  assert.equal(outageState(null, false, now), "unknown");
});
