import test from "node:test";
import assert from "node:assert/strict";
import { arrowHead, drawAll, fitSize, makeShape, markedName, strokeFor } from "../src/annotate.js";

test("a click is not a shape; a drag is, and an unknown tool is refused", () => {
  assert.equal(makeShape("rect", { x: 5, y: 5 }, { x: 6, y: 6 }, "#f00", 3), null);
  assert.equal(makeShape("star", { x: 0, y: 0 }, { x: 50, y: 50 }, "#f00", 3), null);
  assert.deepEqual(makeShape("arrow", { x: 0, y: 0 }, { x: 30, y: 40 }, "#f00", 3), { tool: "arrow", x1: 0, y1: 0, x2: 30, y2: 40, color: "#f00", size: 3 });
});

test("arrow head wings sit behind the tip, equally far from it", () => {
  const [a, b] = arrowHead(0, 0, 100, 0, 3);
  assert.ok(a.x < 100 && b.x < 100);
  assert.ok(Math.abs(a.y + b.y) < 1e-9, "symmetric around the shaft");
  assert.ok(Math.abs(Math.hypot(a.x - 100, a.y) - Math.hypot(b.x - 100, b.y)) < 1e-9);
});

test("fitSize keeps ratio and only shrinks", () => {
  assert.deepEqual(fitSize(1000, 500), { width: 1000, height: 500 });
  assert.deepEqual(fitSize(4800, 2400), { width: 2400, height: 1200 });
});

test("stroke width scales with the picture", () => {
  assert.equal(strokeFor(300, 200), 3);
  assert.equal(strokeFor(2400, 1000), 10);
});

test("marked file name is a png next to the original name", () => {
  assert.equal(markedName("shot.jpg"), "shot-marked.png");
  assert.equal(markedName("a/b/shot.final.webp"), "shot.final-marked.png");
  assert.equal(markedName(""), "image-marked.png");
});

test("drawAll draws each shape with its own colour and the right path calls", () => {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, k) => (k === "save" || k === "restore" ? () => calls.push(k) : (...a) => calls.push([k, ...a])),
    set: (_, k, v) => { calls.push([`set:${k}`, v]); return true; },
  });
  drawAll(ctx, [
    { tool: "rect", x1: 10, y1: 20, x2: 0, y2: 0, color: "#f00", size: 3 },
    { tool: "circle", x1: 0, y1: 0, x2: 10, y2: 20, color: "#0f0", size: 3 },
    { tool: "arrow", x1: 0, y1: 0, x2: 50, y2: 0, color: "#00f", size: 3 },
  ]);
  assert.deepEqual(calls.find((c) => c[0] === "rect"), ["rect", 0, 0, 10, 20]);
  assert.deepEqual(calls.find((c) => c[0] === "ellipse"), ["ellipse", 5, 10, 5, 10, 0, 0, Math.PI * 2]);
  assert.equal(calls.filter((c) => c[0] === "lineTo").length, 3, "shaft + two wings");
  assert.equal(calls.filter((c) => c[0] === "stroke").length, 3);
});
