import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createRunner } from "../src/runner.mjs";
import { DESIGN_GATE_ROUNDS, designGateNudge, designOpen, isUiPath, mergeDesign, newDesignState, nextDesignRound, observeDesign, touchedPaths } from "../src/design-gate.mjs";

// The design gate (owner 2026-12-21): a turn that changed UI is not done until design_check passed and
// design_critique ran after the last change; at most three rounds, then an honest report.
const done = (name, args, result = null) => ({ type: "tool.done", data: { name, args, result } });
const CHECK = (fail) => ({ content: [{ type: "text", text: JSON.stringify({ report: `design_check: ${fail} FAIL, 2 WARN, 0 INFO — http://x` }) }] });
const CRITIQUE = { content: [{ type: "text", text: JSON.stringify({ report: "design_critique: 0 blocking, 1 major, 2 minor — reviewer: GLM (another vendor)" }) }] };

test("touchedPaths and isUiPath: every engine's file tools, UI files only", () => {
  assert.deepEqual(touchedPaths("Edit", { file_path: "/w/src/App.tsx" }), ["/w/src/App.tsx"]);
  assert.deepEqual(touchedPaths("repo_write", { path: "src/a.css", content: "" }), ["src/a.css"]);
  assert.deepEqual(touchedPaths("apply_patch", { input: "*** Begin Patch\n*** Update File: web/page.vue\n@@\n*** Add File: web/x.ts\n" }), ["web/page.vue", "web/x.ts"]);
  assert.deepEqual(touchedPaths("apply_patch", { changes: [{ path: "/w/src/Card.tsx", kind: "update" }, { path: "/w/x.py" }] }), ["/w/src/Card.tsx", "/w/x.py"], "Codex fileChange");
  assert.deepEqual(touchedPaths("Bash", { command: "sed -i s/a/b/ App.tsx" }), [], "shell edits are not seen (ponytail ceiling)");
  assert.deepEqual(["a.jsx", "b.tsx", "c.vue", "d.svelte", "e.css", "f.scss", "g.html", "tailwind.config.ts", "h.ts", "README.md"].filter(isUiPath), ["a.jsx", "b.tsx", "c.vue", "d.svelte", "e.css", "f.scss", "g.html", "tailwind.config.ts"]);
});

test("observeDesign: a passing check and a critique after the last UI edit close it", () => {
  const s = newDesignState();
  observeDesign(s, done("Edit", { file_path: "/w/App.tsx" }), 1);
  assert.equal(designOpen(s), true);
  observeDesign(s, done("design_check", {}, CHECK(2)), 2);
  assert.equal(designOpen(s), true, "a check with FAILs does not pass");
  observeDesign(s, done("design_check", {}, CHECK(0)), 3);
  assert.equal(designOpen(s), true, "no critique yet");
  observeDesign(s, done("mcp__griffin__design_critique", {}, CRITIQUE), 4);
  assert.equal(designOpen(s), false);
  observeDesign(s, done("Write", { file_path: "/w/App.css" }), 5);
  assert.equal(designOpen(s), true, "an edit after the review opens it again");
  assert.deepEqual(s.files, ["/w/App.tsx", "/w/App.css"]);
  // A lint-only run is no check; an unavailable browser cannot be demanded.
  const t = observeDesign(newDesignState(), done("Edit", { file_path: "a.tsx" }), 1);
  observeDesign(t, done("design_check", {}, { report: "design_check (lint only): 0 FAIL, 0 WARN, 0 INFO — files" }), 2);
  assert.equal(t.pass, 0);
  observeDesign(t, done("design_check", {}, { report: "design_check: unavailable — no Chromium" }), 3);
  assert.equal(t.pass, 3);
  assert.equal(designOpen(observeDesign(newDesignState(), done("Edit", { file_path: "a.ts" }), 1)), false, "not a UI file");
});

test("mergeDesign and nextDesignRound: three fix rounds, then one to report, then nothing", () => {
  const a = { edit: 5, pass: 0, critique: 0, files: ["a.tsx"] };
  const merged = mergeDesign(a, { edit: 0, pass: 6, critique: 7, files: [] });
  assert.equal(designOpen(merged), false);
  assert.deepEqual(nextDesignRound(a, 0), { round: 1, last: false });
  assert.deepEqual(nextDesignRound(a, DESIGN_GATE_ROUNDS - 1), { round: DESIGN_GATE_ROUNDS, last: false });
  assert.deepEqual(nextDesignRound(a, DESIGN_GATE_ROUNDS), { round: DESIGN_GATE_ROUNDS + 1, last: true });
  assert.equal(nextDesignRound(a, DESIGN_GATE_ROUNDS + 1), null);
  assert.equal(nextDesignRound(merged, 0), null);
  assert.match(designGateNudge({ round: 1, last: false, files: ["a.tsx"] }), /تذکر سیستمی.*design_check.*design_critique.*دور 1 از 3/s);
  assert.match(designGateNudge({ round: 4, last: true }), /صادقانه/);
});

// --- in the runner ---------------------------------------------------------------------------------
const until = async (cond, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const tmpStore = () => openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-dg-")), "db.sqlite"));
const events = (store, chatId, type) => store.eventsAfter(chatId).filter((e) => e.type === type);
// A fake engine: each send plays the next script of tool calls (name, args, result), then a closing text.
function scriptedSdk(scripts) {
  const sends = [];
  const agent = {
    agentId: "a1",
    async send(message, options) {
      sends.push(typeof message === "string" ? message : message?.text);
      const calls = scripts[Math.min(sends.length - 1, scripts.length - 1)];
      return {
        id: `r${sends.length}`,
        supports: () => true,
        async cancel() {},
        async wait() {
          for (const [i, [type, args, result]] of calls.entries()) {
            await options.onDelta?.({ update: { type: "tool-call-started", callId: `c${sends.length}-${i}`, toolCall: { type, args } } });
            await options.onDelta?.({ update: { type: "tool-call-completed", callId: `c${sends.length}-${i}`, toolCall: { type, args, result } } });
          }
          await options.onDelta?.({ update: { type: "text-delta", text: "انجام شد." } });
          return { status: "finished" };
        },
      };
    },
    close() {},
  };
  return { sdk: { kind: "openai", create: async () => agent, resume: async () => agent }, sends };
}
const EDIT = ["Edit", { file_path: "/w/src/App.tsx" }, { ok: true }];

test("runner: a UI edit with no check is sent on; a passing check + critique ends it", async () => {
  const store = tmpStore();
  const { sdk, sends } = scriptedSdk([[EDIT], [["design_check", {}, CHECK(0)], ["design_critique", {}, CRITIQUE]]]);
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), designGate: () => true, log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "صفحه را بساز", ownerText: true });
  await until(() => events(store, chat.id, "run.finished").length === 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sends.length, 2);
  assert.match(sends[1], /design_check/);
  assert.equal(events(store, chat.id, "run.finished")[0].data.continues, true);
  assert.equal(events(store, chat.id, "run.finished")[1].data.continues, undefined);
  assert.ok(events(store, chat.id, "note").some((e) => /دور [1۱] از [3۳]|round 1 of 3/.test(e.data.text)));
});

test("runner: a gate that never passes stops after three rounds and one honest report", async () => {
  const store = tmpStore();
  const { sdk, sends } = scriptedSdk([[EDIT, ["design_check", {}, CHECK(3)]]]);
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), designGate: () => true, log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "بساز", ownerText: true });
  await until(() => events(store, chat.id, "run.finished").length === DESIGN_GATE_ROUNDS + 2);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(sends.length, DESIGN_GATE_ROUNDS + 2, "the owner's turn, three fix rounds, one report");
  assert.match(sends.at(-1), /صادقانه/);
  // A report or reminder that is no one's typed message does not reset the count.
  await runner.send(chat.id, { text: "گزارش زیرکار", intent: "queue" });
  await until(() => sends.length === DESIGN_GATE_ROUNDS + 3);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(sends.length, DESIGN_GATE_ROUNDS + 3, "no new rounds after the report");
  // The owner's next message starts a fresh count.
  await runner.send(chat.id, { text: "دوباره", ownerText: true });
  await until(() => sends.length === DESIGN_GATE_ROUNDS * 2 + 5);
});

test("runner: no gate when it is off or the turn edited no UI file", async () => {
  for (const [label, scripts, opts] of [["off", [[EDIT]], { designGate: () => false }], ["no ui", [[["Edit", { file_path: "/w/a.py" }, {}]]], { designGate: () => true }]]) {
    const store = tmpStore();
    const { sdk, sends } = scriptedSdk(scripts);
    const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} }, ...opts });
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "بساز", ownerText: true });
    await until(() => events(store, chat.id, "run.finished").length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sends.length, 1, label);
  }
});
