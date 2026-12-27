import assert from "node:assert/strict";
import { test } from "node:test";
import { NODES, RING_R, inkOf } from "../src/stage-mark.js";

test("the three points sit on the ring, the same distance apart", () => {
  const far = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);
  const [a, b, c] = NODES;
  for (const n of NODES) assert.ok(Math.abs(far(n, [32, 32]) - RING_R) < 0.02);
  assert.ok(Math.abs(far(a, b) - far(b, c)) < 0.02 && Math.abs(far(b, c) - far(c, a)) < 0.02);
});

test("a palette's ink recolours every part", () => {
  assert.equal(inkOf(null).nodes.length, 3);
  assert.deepEqual(inkOf({ bg: "b", main: "m", light: "l", alt: "a" }), { main: "m", core: ["l", "m"], nodes: ["l", "m", "a"] });
});
