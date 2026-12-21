import { test } from "node:test";
import assert from "node:assert/strict";
import { hostText, loadLevel } from "../src/host-health.js";

test("gauges take status colours by load, not the palette", () => {
  assert.equal(loadLevel(30), "ok");
  assert.equal(loadLevel(74), "warn");
  assert.equal(loadLevel(85), "danger");
});

// Which reading is worth a notice is the server's (apps/server/test/notices.test.mjs); the page says it.
test("a host notice is said plainly: the disk by name, CPU and memory as load", () => {
  assert.match(hostText({ key: "disk", percent: 91.4 }).detail, /۹۱٪/);
  assert.equal(hostText({ key: "cpu", percent: 95 }).text, hostText({ key: "memory", percent: 96 }).text);
  assert.ok(hostText({ key: "down" }).text);
});
