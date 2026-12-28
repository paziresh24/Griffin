import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createRunner } from "../src/runner.mjs";

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("timeout");
};

const agent = (agentId, log) => ({
  agentId,
  async send(message, options) {
    log.push({ agentId, message });
    const run = { id: `sdk-${log.length}`, supports: () => true, async cancel() {}, async wait() {
      await options.onDelta?.({ update: { type: "text-delta", text: "ok" } });
      return { id: run.id, status: "finished" };
    } };
    return run;
  },
  close() {},
});

// A summary that queued behind the account's other turns held the owner's turn for 11 minutes (2026-12-28).
test("a turn waits only a short while for its chat's summary; the summary serves the next turn", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-compact-hold-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const log = [];
  let creates = 0;
  const sdk = {
    async create() {
      creates += 1;
      return agent(`fresh-${creates}`, log);
    },
    async resume(id) {
      return agent(id, log);
    },
  };
  let finishSummary;
  const summary = new Promise((resolve) => (finishSummary = resolve));
  let compactCalls = 0;
  const runner = createRunner({
    store, sdk, agentOptions: async () => ({}), log: { error() {} },
    compactDue: () => true,
    compactChat: () => (compactCalls += 1, summary),
    compactWaitMs: 50,
  });
  const chat = store.createChat({ title: "long" });
  store.setAgentId(chat.id, "old-session");
  store.setKv(`ctx:${chat.id}`, { tokens: 900_000 });
  const send = async (text) => {
    const { runId } = await runner.send(chat.id, { text });
    await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId) && !runner.isActive(chat.id));
  };
  const started = Date.now();
  await send("first");
  assert.ok(Date.now() - started < 2000, "the turn did not wait for the summary");
  assert.equal(log.at(-1).agentId, "old-session", "it went on in its session");
  finishSummary(true);
  store.setKv(`ctx:${chat.id}`, { tokens: 900_000 });
  await send("second");
  assert.equal(compactCalls, 1, "the summary was written once");
  assert.equal(log.at(-1).agentId, "fresh-1", "the next turn starts from it");
});
