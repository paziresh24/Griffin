import test from "node:test";
import assert from "node:assert/strict";
import { LANES, cleanEffort, effortAtMost, quickLaneOn, auxEffort, laneEffort, laneOf } from "../src/work-lanes.mjs";

test("cleanEffort keeps the five real efforts and drops the rest", () => {
  assert.equal(cleanEffort(" High "), "high");
  assert.equal(cleanEffort("xhigh"), "xhigh");
  assert.equal(cleanEffort("max"), "max");
  assert.equal(cleanEffort("ultra"), "");
  assert.equal(cleanEffort(null), "");
  assert.equal(cleanEffort(undefined), "");
});

test("effortAtMost: xhigh and max sit on the same step as each other, above high", () => {
  assert.equal(effortAtMost("low", "medium"), true);
  assert.equal(effortAtMost("medium", "low"), false);
  assert.equal(effortAtMost("xhigh", "max"), true);
  assert.equal(effortAtMost("max", "xhigh"), true);
  assert.equal(effortAtMost("max", "high"), false);
  assert.equal(effortAtMost("", "low"), false); // "" reads as medium, so it is above low
});

test("laneOf: an explicit lane wins; a helper step is auxiliary; everything else is standard", () => {
  assert.equal(laneOf({ lane: "auxiliary" }).lane, "auxiliary");
  // The new-chat page routes with no chat at all (/api/commands): null is the default lane, not a crash.
  assert.equal(laneOf(null).lane, "standard");
  assert.equal(laneOf(undefined).lane, "standard");
  assert.equal(laneOf({ lane: "auxiliary" }).reason, "explicit");
  assert.equal(laneOf({ lane: "quick" }).lane, "quick");
  assert.equal(laneOf({ lane: "heavy" }).lane, "heavy");
  assert.equal(laneOf({ lane: "bogus" }).lane, "standard");
  assert.equal(laneOf({ lane: "bogus" }).reason, "default");
  assert.equal(laneOf({ aux: true }).lane, "auxiliary");
  assert.equal(laneOf({ aux: true }).reason, "helper");
  assert.equal(laneOf({}).lane, "standard");
  assert.equal(laneOf().lane, "standard");
  for (const lane of LANES) assert.equal(laneOf({ lane }).lane, lane);
});

test("laneEffort: standard and heavy never change what routing resolved", () => {
  assert.deepEqual(
    ["standard", "heavy", "bogus", null, undefined].map((lane) => laneEffort(lane, { effort: "high" }).effort ?? laneEffort(lane, { effort: "high" })),
    ["high", "high", "high", "high", "high"],
  );
  assert.equal(laneEffort("standard", { effort: "medium" }), "medium");
  assert.equal(laneEffort("heavy", { effort: "xhigh" }), "xhigh");
  assert.equal(laneEffort("standard", {}), "medium"); // nothing resolved = the policy default
  assert.equal(laneEffort("standard", { effort: "ultra" }), "medium");
});

test("laneEffort: auxiliary lowers medium to the lane's own effort and keeps a lighter one", () => {
  assert.equal(laneEffort("auxiliary", { effort: "medium" }), auxEffort());
  assert.equal(laneEffort("auxiliary", { effort: "high" }), auxEffort());
  assert.equal(laneEffort("auxiliary", { effort: "xhigh" }), auxEffort());
  assert.equal(laneEffort("auxiliary", { effort: "low" }), "low");
  assert.equal(laneEffort("auxiliary", {}), auxEffort());
});

test("laneEffort: an effort handed to the lane on purpose is kept when it fits the lane", () => {
  assert.equal(laneEffort("auxiliary", { explicit: "medium", effort: "medium" }), "medium");
  assert.equal(laneEffort("auxiliary", { explicit: "low", effort: "low" }), "low");
  assert.equal(laneEffort("standard", { effort: "medium" }), "medium");
  assert.equal(laneEffort("heavy", { effort: "high" }), "high");
});

test("the quick lane is off by default and only lowers to low when switched on", (t) => {
  const prev = process.env.GRIFFIN_WORK_LANES_QUICK;
  delete process.env.GRIFFIN_WORK_LANES_QUICK;
  t.after(() => {
    if (prev === undefined) delete process.env.GRIFFIN_WORK_LANES_QUICK;
    else process.env.GRIFFIN_WORK_LANES_QUICK = prev;
  });
  assert.equal(quickLaneOn(), false);
  assert.equal(laneEffort("quick", { effort: "medium" }), "medium");
  process.env.GRIFFIN_WORK_LANES_QUICK = "on";
  assert.equal(quickLaneOn(), true);
  assert.equal(laneEffort("quick", { effort: "medium" }), "low");
  assert.equal(laneEffort("quick", { effort: "high" }), "low");
  process.env.GRIFFIN_WORK_LANES_QUICK = "off";
  assert.equal(quickLaneOn(), false);
});

test("WORK_LANES_AUX_EFFORT=medium keeps the auxiliary lane on medium", (t) => {
  const prev = process.env.GRIFFIN_WORK_LANES_AUX_EFFORT;
  t.after(() => {
    if (prev === undefined) delete process.env.GRIFFIN_WORK_LANES_AUX_EFFORT;
    else process.env.GRIFFIN_WORK_LANES_AUX_EFFORT = prev;
  });
  delete process.env.GRIFFIN_WORK_LANES_AUX_EFFORT;
  assert.equal(auxEffort(), "low");
  process.env.GRIFFIN_WORK_LANES_AUX_EFFORT = "medium";
  assert.equal(auxEffort(), "medium");
  assert.equal(laneEffort("auxiliary", { effort: "high" }), "medium");
  process.env.GRIFFIN_WORK_LANES_AUX_EFFORT = "nonsense";
  assert.equal(auxEffort(), "low");
});

test("laneOf reads a chat row: a plain chat is standard and is never given a lane object", () => {
  const { lane } = laneOf({ id: "c1", model: "sonnet", mode: "default" });
  assert.equal(lane, "standard");
  assert.equal(typeof lane, "string");
});

test("the lane is wired where routing builds candidates and where run.started is emitted", async () => {
  const { readFile } = await import("node:fs/promises");
  const here = new URL("../src/", import.meta.url);
  const index = await readFile(new URL("index.mjs", here), "utf8");
  const runner = await readFile(new URL("runner.mjs", here), "utf8");
  const claude = await readFile(new URL("providers/claude.mjs", here), "utf8");
  assert.match(index, /import \{ laneOf \} from "\.\/work-lanes\.mjs"/);
  assert.match(index, /const \{ lane \} = laneOf\(chat\)/); // destructured: laneOf returns { lane, reason }
  assert.match(index, /call: \(prompt, model, effort = "low"(?:, timeoutMs(?:, images = \[\])?)?\) => claudeOneShot\(\{[^}]*effort/);
  assert.match(runner, /label\.lane && label\.lane !== "standard"/);
  assert.match(claude, /\.\.\.\(effort \? \{ effort \} : \{\}\)/);
});
