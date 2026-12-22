// A job pinned on an engine whose plan is spent for days (2026-12-22: OpenCode Go «usage limit reached
// (monthly, resets in 11d 20h)», 21 of 24 job runs failed) runs on the next usable engine, with one line
// in its run chat; the owner's own pinned chat still waits / asks instead of switching by itself.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createJobs } from "../src/jobs/index.mjs";
import { createRunner } from "../src/runner.mjs";
import { pickRoute, resetFromText } from "../src/plan-fallback.mjs";
import { rankByState } from "../src/engine-state.mjs";
import { seedExampleAgents } from "./fixture-agents.mjs";

const OPENCODE_GO = "OpenCode Go usage limit reached (monthly, resets in 11d 20h). To keep going now, an owner or admin can turn on Use balance.";

test("the OpenCode Go limit message names its reset: the account is limited for 11d 20h, not an hour", () => {
  const now = Date.UTC(2026, 11, 22, 8);
  assert.equal(resetFromText(OPENCODE_GO, now), now + (11 * 24 + 20) * 3_600_000);
  assert.equal(resetFromText("weekly limit reached, resets in 2d 3h 15m", now), now + ((2 * 24 + 3) * 60 + 15) * 60_000);
});

test("pinned on a spent account: a background run moves to the next usable engine, the owner's chat does not", () => {
  const until = Date.now() + 11 * 86_400_000;
  const stateOf = (id) => (id === "openai-opencodego" ? { state: "limited", until } : { state: "ok" });
  const list = rankByState(
    [
      { provider: "openai-opencodego", model: "deepseek-v4.1-flash" },
      { provider: "claude-2", model: "claude-sonnet-5-5" },
      { provider: "zai", model: "glm-5.3" },
    ],
    stateOf,
  );
  const opts = { usable: (id) => stateOf(id).state === "ok", enabled: () => true, pinnedModel: "deepseek-v4.1-flash" };
  assert.equal(pickRoute(list, opts).provider, "openai-opencodego", "owner's pinned chat: keeps the chosen model and waits / asks");
  const moved = pickRoute(list, { ...opts, moveOn: true });
  assert.equal(moved.provider, "claude-2", "job / side chat: the next usable engine in its own order");
  // A free account of the same tier still comes first; with nothing usable it still waits on the pin.
  assert.equal(pickRoute(list, { ...opts, moveOn: true, equivalent: (c) => c.provider === "zai" }).provider, "zai");
  assert.equal(pickRoute(list, { ...opts, moveOn: true, usable: () => false }).provider, "openai-opencodego");
});

test("a scheduled run whose pinned engine is spent gets one note and still goes out, run after run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-jobs-spent-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  seedExampleAgents(store);
  let sent = 0;
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send(_message, options) {
          sent += 1;
          return {
            id: "r",
            supports: () => true,
            async cancel() {},
            async wait() {
              await options.onDelta({ update: { type: "text-delta", text: "دیسک‌ها سالم‌اند." } });
              return { status: "finished" };
            },
          };
        },
      };
    },
    resume: (_id, options) => sdk.create(options),
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const seen = [];
  const jobs = createJobs({
    store,
    runner,
    log: { error() {}, warn() {}, info() {} },
    runChoice: () => ({ model: "openai-opencodego:deepseek-v4.1-flash" }),
    spentNote: (chat) => {
      seen.push(chat);
      return chat.job_id && chat.model === "openai-opencodego:deepseek-v4.1-flash" ? "موتور OpenCode Go تا ۱۳ دی سهمیه ندارد؛ این اجرا با Claude انجام شد." : null;
    },
  });
  const job = jobs.create({ name: "دیسک", prompt: "دیسک‌ها را ببین.", triggerType: "schedule", trigger: { every: "30m" } });
  for (const round of [1, 2]) {
    const run = await jobs.run(job.id, "schedule");
    assert.equal(run.status, "finished", `run ${round}`);
    const notes = store.eventsAfter(run.chatId).filter((e) => e.type === "note").map((e) => e.data.text);
    assert.deepEqual(notes, ["موتور OpenCode Go تا ۱۳ دی سهمیه ندارد؛ این اجرا با Claude انجام شد."]);
  }
  assert.equal(sent, 2, "each scheduled run is its own chat: no give-up carries over");
  assert.equal(seen[0].caller, "scheduler");
});
