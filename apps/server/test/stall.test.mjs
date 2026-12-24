import test from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../src/stall.mjs";

test("a profile reads as time per stack, with the nearest frame of our own code", () => {
  const f = (id, functionName, url = "", children = []) => ({ id, callFrame: { functionName, url, lineNumber: 9 }, children });
  const profile = {
    nodes: [f(1, "(root)", "", [2, 5]), f(2, "handler", "file:///app/apps/server/src/app.mjs", [3]), f(3, "stringify", "", [4]), f(4, "serialize", ""), f(5, "(idle)")],
    samples: [4, 4, 5, 3],
    timeDeltas: [2000, 3000, 9000, 1000],
  };
  assert.deepEqual(summarize(profile), [
    { ms: 9, stack: "(idle)" },
    { ms: 5, stack: "serialize < stringify < handler src/app.mjs:10" },
    { ms: 1, stack: "stringify < handler src/app.mjs:10" },
  ]);
});

test("a slow query names who read it, not the timer around every statement", () => {
  const f = (id, functionName, url = "", children = []) => ({ id, callFrame: { functionName, url, lineNumber: 9 }, children });
  const src = "file:///app/apps/server/src";
  const profile = { nodes: [f(1, "(root)", "", [2]), f(2, "loadAll", `${src}/db.mjs`, [3]), f(3, "timed", `${src}/stall.mjs`, [4]), f(4, "all")], samples: [4], timeDeltas: [5000] };
  assert.deepEqual(summarize(profile), [{ ms: 5, stack: "all < loadAll src/db.mjs:10" }]);
});

test("bootProfile: a start that never turned the loop names where it went; a quick one says nothing", async () => {
  const { bootProfile } = await import("../src/stall.mjs");
  const run = (overMs) => {
    const lines = [];
    const done = bootProfile({ overMs, log: { error: (l) => lines.push(l) } });
    const until = performance.now() + 300;
    (function slowStartStep() { while (performance.now() < until) JSON.stringify(process.versions); })();
    done();
    return lines;
  };
  const [line] = run(100);
  assert.match(line, /^\[boot\] \d+ms before listening:/);
  assert.match(line, /slowStartStep/);
  assert.deepEqual(run(60_000), []);
});
