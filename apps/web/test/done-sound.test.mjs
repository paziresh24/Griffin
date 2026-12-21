// «نوا»: the chime when a chat's run ends (done-sound.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { endedRuns } from "../src/done-sound.js";

test("only a run seen running and then ended chimes; first load, jobs and colleagues stay quiet", () => {
  const seen = new Map();
  assert.deepEqual(endedRuns(seen, [{ id: "a", runStatus: "finished" }, { id: "b", runStatus: "running" }, { id: "j", source: "job", runStatus: "running" }, { id: "p", source: "peer", runStatus: "running" }]), []);
  assert.deepEqual(endedRuns(seen, [{ id: "a", runStatus: "finished" }, { id: "b", runStatus: "running" }, { id: "j", source: "job", runStatus: "finished" }, { id: "p", source: "peer", runStatus: "error" }]), []);
  assert.deepEqual(endedRuns(seen, [{ id: "b", runStatus: "finished" }]), [{ id: "b", status: "finished" }]);
  assert.deepEqual(endedRuns(seen, [{ id: "b", runStatus: "finished" }]), []);
  endedRuns(seen, [{ id: "c", runStatus: "running" }]);
  assert.deepEqual(endedRuns(seen, [{ id: "c", runStatus: "error" }]), [{ id: "c", status: "error" }]);
});

test("the app plays it only under Nova with the doneSound flag on", () => {
  const app = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /endedRuns\(/);
  assert.match(app, /nova && doneSound/);
  const flags = fs.readFileSync(new URL("../src/ui-flags.js", import.meta.url), "utf8");
  assert.match(flags, /key: "doneSound"/);
});

test("the finished chat's sidebar row gets the ring class, and loses it after", async () => {
  const { flashDone } = await import("../src/done-sound.js");
  const classes = new Set();
  const row = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, offsetWidth: 1 };
  const asked = [];
  const doc = { querySelector: (sel) => (asked.push(sel), { closest: (s) => (s === ".g-chat-row" ? row : null) }) };
  flashDone(["c9"], doc);
  assert.deepEqual(asked, ['a[href="#/c/c9"]']);
  assert.ok(classes.has("g-just-done"));
  const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.g-chat-row\.g-just-done/);
  assert.match(css, /NOVA MOTION[\s\S]*prefers-reduced-motion: no-preference/);
});

test("the done sound is one short, quiet, filtered note — not a loud bell", async () => {
  const made = [];
  const param = () => ({ value: 0, peak: 0, setValueAtTime() {}, exponentialRampToValueAtTime(v) { this.peak = Math.max(this.peak, v); } });
  const node = (kind) => { const n = { kind, connect: (next) => next, start() {}, stop() {} }; made.push(n); return n; };
  globalThis.AudioContext = class { constructor() { this.state = "running"; this.currentTime = 0; this.destination = {}; }
    createOscillator() { const o = node("osc"); o.frequency = param(); return o; }
    createBiquadFilter() { const f = node("filter"); f.frequency = param(); return f; }
    createGain() { const g = node("gain"); g.gain = param(); return g; } };
  const { playDone } = await import("../src/done-sound.js");
  playDone(true);
  assert.equal(made.filter((n) => n.kind === "osc").length, 1);
  assert.ok(made.some((n) => n.kind === "filter"));
  assert.ok(made.find((n) => n.kind === "gain").gain.peak <= 0.06);
  delete globalThis.AudioContext;
});

test("nova: the mascot above the box never swallows clicks (feedback 1796721599120)", () => {
  const thread = ["Thread.jsx", "Home.jsx"].map((f) => fs.readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8")).join("\n");
  for (const cls of ["g-nova-done-buddy", "g-nova-composer-buddy"]) {
    const line = thread.split("\n").find((l) => l.includes(`className="${cls} `));
    assert.ok(line, cls);
    assert.match(line, /pointer-events-none/);
    assert.doesNotMatch(line, /pointer-events-auto/);
  }
});

test("nova: the mascot cheers once above a chat's box when its run ends", () => {
  const thread = fs.readFileSync(new URL("../src/components/Thread.jsx", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(thread, /function NovaDoneBuddy/);
  assert.match(thread, /<NovaDoneBuddy /);
  assert.match(thread, /else if \(prev\.running\) setCheer/);
  const block = css.slice(css.indexOf("the mascot's «done» cheer"));
  assert.ok(block.length > 100);
  assert.doesNotMatch(block.slice(0, block.indexOf(".g-nova-mascot.is-celebrate.is-hop")), /nova-done-[a-z]+ [^,;]*infinite/);
  assert.match(block, /prefers-reduced-motion/);
});
