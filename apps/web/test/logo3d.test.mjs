import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CORE_R, DEPTH, ICON_INK, NODES, NODE_R, easeOut, easeOutBack, inkOf, steps, sway } from "../src/logo3d.js";

test("the 3D logo keeps the app icon's shapes and colours", () => {
  const icon = readFileSync(new URL("../public/icon.svg", import.meta.url), "utf8");
  NODES.forEach(([x, y], i) => assert.ok(icon.includes(`<circle cx="${x}" cy="${y}" r="${NODE_R}" fill="${ICON_INK.nodes[i]}"/>`)));
  assert.ok(icon.includes(`r="${CORE_R}" fill="url(#hub)"`) && ICON_INK.core.every((c) => icon.includes(c)) && icon.includes(`fill="${ICON_INK.bg}"`));
});

test("a palette's ink recolours every part", () => {
  assert.equal(inkOf(null), ICON_INK);
  assert.deepEqual(inkOf({ bg: "b", main: "m", light: "l", alt: "a" }), { bg: "b", main: "m", core: ["l", "m"], nodes: ["l", "m", "a"] });
});

test("the edge under a part stays below its top, and the core floats highest", () => {
  const edge = steps(DEPTH.core, DEPTH.rim, 5);
  assert.equal(edge.length, 5);
  assert.ok(edge[0] === DEPTH.core - DEPTH.rim && Math.max(...edge) < DEPTH.core);
  assert.ok(DEPTH.core > DEPTH.nodes && DEPTH.nodes > DEPTH.rods && DEPTH.rods > DEPTH.ring);
});

test("the way in starts at nothing and lands on the resting size", () => {
  assert.ok(Math.abs(easeOutBack(0)) < 1e-9);
  assert.equal(easeOutBack(9), 1);
  assert.equal(easeOut(2), 1);
});

test("the idle sway stays a small lean", () => {
  for (let t = 0; t < 120; t += 0.5) assert.ok(Math.abs(sway(t).rx) < 0.3 && Math.abs(sway(t).ry) <= 0.35);
});
