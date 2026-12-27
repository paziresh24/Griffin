import assert from "node:assert/strict";
import { test } from "node:test";
import { RING, REST, SATELLITES, easeOut, easeOutBack, project, ringBand, ringDepth, sway } from "../src/logo3d.js";

test("flat on, the logo keeps the flat mark's shape", () => {
  for (const s of SATELLITES) {
    const p = project([s.x, s.y, 0], 0, 0);
    assert.ok(Math.abs(p.x - s.x) < 1e-9 && Math.abs(p.y - s.y) < 1e-9 && p.s === 1);
    assert.ok(Math.abs(Math.hypot(s.x, s.y) - RING) < 1e-9); // the ring runs through the satellites
  }
  assert.equal(ringDepth(0, 0).lean, 0);
});

test("nearer is larger, and the ring's front end is the near one", () => {
  const right = project([10, 0, 0], 0, -0.6);
  const left = project([-10, 0, 0], 0, -0.6);
  assert.ok(right.z > 0 && left.z < 0 && right.s > 1 && left.s < 1);
  const d = ringDepth(REST.rx, REST.ry);
  assert.ok(d.front.z > 0 && d.back.z < 0 && d.lean > 0.3 && d.lean < 0.7);
});

test("every path is drawable at any angle, edge-on too", () => {
  for (const ry of [0, 0.7, Math.PI / 2, Math.PI, 5]) assert.doesNotMatch(ringBand(-0.2, ry, 1), /NaN|Infinity/);
});

test("the way in starts at nothing and lands on the resting size", () => {
  assert.ok(Math.abs(easeOutBack(0)) < 1e-9);
  assert.equal(easeOutBack(1), 1);
  assert.equal(easeOutBack(9), 1);
  assert.equal(easeOut(2), 1);
});

test("the idle sway stays a small lean", () => {
  for (let t = 0; t < 120; t += 0.5) assert.ok(Math.abs(sway(t).rx) < 0.4 && Math.abs(sway(t).ry) <= 0.5);
});
