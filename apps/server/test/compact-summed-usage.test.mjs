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

const agentWith = (usageOf) => ({
  agentId: "s1",
  async send(message, options) {
    const run = { id: "r", supports: () => true, async cancel() {}, async wait() {
      await options.onDelta?.({ update: { type: "text-delta", text: "ok" } });
      await options.onDelta?.({ update: { type: "turn-ended", usage: usageOf() } });
      return { id: run.id, status: "finished" };
    } };
    return run;
  },
  close() {},
});

// An Antigravity turn of 20 requests reported 555k (their sum) and every next turn compacted first (2026-12-29).
test("a turn's summed usage is no context size; a per-request one is", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-summed-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let usage;
  const sdk = { async create() { return agentWith(() => usage); }, async resume() { return agentWith(() => usage); } };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "c" });
  const send = async () => {
    const { runId } = await runner.send(chat.id, { text: "x" });
    await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId) && !runner.isActive(chat.id));
  };
  usage = { input: 96_855, cacheRead: 458_530, output: 6_613, summed: true };
  await send();
  assert.equal(store.getKv(`ctx:${chat.id}`), null, "a summed total is not kept as the context");
  usage = { prompt_tokens: 420_000, completion_tokens: 10 };
  await send();
  assert.equal(store.getKv(`ctx:${chat.id}`)?.tokens, 420_000, "one request's prompt is");
});
