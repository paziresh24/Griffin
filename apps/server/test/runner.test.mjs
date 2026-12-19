import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createRunner } from "../src/runner.mjs";

const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("timeout");
};

function makeAgent(agentId, { busyOnce = false, sends } = {}) {
  let busy = busyOnce;
  return {
    agentId,
    async send(message, options) {
      sends.push({ agentId, message });
      if (busy) {
        busy = false;
        const err = new Error(`Agent ${agentId} already has active run`);
        err.name = "AgentBusyError";
        throw err;
      }
      const run = {
        id: `sdk-${sends.length}`,
        supports: () => true,
        async cancel() {},
        async wait() {
          await options.onDelta?.({ update: { type: "text-delta", text: "ok" } });
          return { id: run.id, status: "finished" };
        },
      };
      return run;
    },
    close() {},
  };
}

test("a resumed bridge gets the current chat grants after a tool is revoked", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-refresh-tools-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  const grants = (customTools) => Object.keys(customTools);
  const sdk = {
    refreshToolsPerTurn: true,
    async create(options) {
      sent.push({ session: "new", tools: grants(options.customTools) });
      const agent = makeAgent("starting-session", { sends: [] });
      return {
        ...agent,
        send(message, sendOptions) {
          sendOptions.onSessionId("native-session");
          return agent.send(message, sendOptions);
        },
      };
    },
    async resume(id, options) {
      sent.push({ session: id, tools: grants(options.customTools) });
      return makeAgent(id, { sends: [] });
    },
  };
  let customTools = { repo_read: {}, repo_write: {} };
  const runner = createRunner({ store, sdk, agentOptions: () => ({ customTools }), log: {} });
  const chat = store.createChat({ title: "t", caller: "peer:test" });
  const send = async (text) => {
    const { runId } = await runner.send(chat.id, { text });
    await until(() => store.eventsAfter(chat.id).some((event) => event.type === "run.finished" && event.runId === runId) && !runner.isActive(chat.id));
  };
  await send("first");
  assert.equal(store.getChat(chat.id).agent_id, "native-session");
  customTools = { repo_read: {} };
  await send("second");
  assert.deepEqual(sent, [
    { session: "new", tools: ["repo_read", "repo_write"] },
    { session: "native-session", tools: ["repo_read"] },
  ]);
});

test("AgentBusyError clears stuck run then retries; falls back to fresh agent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-busy-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const cleared = [];
  let creates = 0;
  const sdk = {
    async create() {
      creates += 1;
      return makeAgent(`agent-fresh-${creates}`, { sends });
    },
    async resume(id) {
      return makeAgent(id, { busyOnce: true, sends });
    },
    async clearStuck(agentId) {
      cleared.push(agentId);
      // Still busy after clear → forces mint path on second send failure... 
      // First retry after clearStuck uses same agent without busyOnce again.
      return { cancelled: 1 };
    },
  };
  // resume returns agent that is busy once; after clearStuck, agentFor returns cached agent
  // which still has busy=false after first throw. So retry on same agent succeeds.
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  store.setAgentId(chat.id, "agent-old");

  const { runId } = await runner.send(chat.id, { text: "ادامه بده" });
  await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId));

  assert.deepEqual(cleared, ["agent-old"]);
  assert.equal(sends.length, 2, "first send busy, second after clearStuck succeeds");
  assert.equal(creates, 0, "no fresh agent when clearStuck unblocks");
  const finished = store.eventsAfter(chat.id).filter((e) => e.type === "run.finished").at(-1);
  assert.equal(finished.data.status, "finished");

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("AgentBusyError without successful clearStuck mints a fresh agent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-busy2-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let creates = 0;
  const sdk = {
    async create() {
      creates += 1;
      return makeAgent(`agent-new-${creates}`, { sends });
    },
    async resume(id) {
      // Always busy — clearStuck "succeeds" but resume cache still busy on every send
      return {
        agentId: id,
        async send() {
          sends.push({ agentId: id, failed: true });
          const err = new Error(`Agent ${id} already has active run`);
          err.name = "AgentBusyError";
          throw err;
        },
        close() {},
      };
    },
    async clearStuck() {
      return { cancelled: 0 };
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  store.setAgentId(chat.id, "agent-stuck");

  const { runId } = await runner.send(chat.id, { text: "ادامه" });
  await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId));

  assert.ok(creates >= 1);
  assert.equal(store.getChat(chat.id).agent_id, "agent-new-1");
  const finished = store.eventsAfter(chat.id).filter((e) => e.type === "run.finished").at(-1);
  assert.equal(finished.data.status, "finished");

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("shutdown cancels active runs before exit", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-shutdown-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let cancelled = false;
  let release;
  const gate = new Promise((r) => (release = r));
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send() {
          return {
            id: "r1",
            supports: () => true,
            async cancel() {
              cancelled = true;
              release();
            },
            async wait() {
              await gate;
              return { status: "cancelled" };
            },
          };
        },
        close() {},
      };
    },
    async resume() {
      throw new Error("not used");
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: {} });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "long" });
  await until(() => runner.isActive(chat.id));

  const result = await runner.shutdown({ timeoutMs: 2000 });
  assert.equal(cancelled, true);
  assert.equal(result.stillActive, 0);
  await until(() => !runner.isActive(chat.id));

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sweepStale cancels a run that produced no event for staleMs (e.g. a hung native `task` subagent call)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stale-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let cancelCalls = 0;
  let waiting = false; // true once run.wait() has actually been entered (entry.run is set by then)
  let release;
  const gate = new Promise((r) => (release = r));
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send() {
          return {
            id: "r1",
            supports: () => true,
            async cancel() {
              cancelCalls += 1;
              release(); // the SDK confirms the cancel — wait() can now return
            },
            async wait() {
              waiting = true;
              await gate; // hangs until cancelled, like a stuck native subagent tool call
              return { status: "cancelled" };
            },
          };
        },
        close() {},
      };
    },
    async resume() {
      throw new Error("not used");
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: {} });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "کار طولانی" });
  // isActive() flips true as soon as the run is registered, before the SDK handle (entry.run) is
  // attached — wait for wait() itself to start so sweepStale's cancel actually reaches the SDK.
  await until(() => waiting);

  const acted = await runner.sweepStale({ staleMs: -1 }); // -1: any elapsed time counts as stale
  assert.deepEqual(acted, [{ chatId: chat.id, action: "cancelled", minutes: acted[0]?.minutes }]);
  assert.equal(cancelCalls, 1, "the SDK run was asked to cancel");

  await until(() => !runner.isActive(chat.id));
  const events = store.eventsAfter(chat.id);
  assert.ok(events.some((e) => e.type === "run.phase" && e.data.phase === "stale"), "a stale marker was recorded");
  const finished = events.filter((e) => e.type === "run.finished").at(-1);
  assert.equal(finished.data.status, "cancelled");

  // Idle chats (no run) and freshly-active ones (an event just happened) are left alone.
  assert.deepEqual(await runner.sweepStale({ staleMs: -1 }), [], "no active run left to sweep");

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sweepStale finalizes the run locally when the SDK never confirms a cancel, so activeRuns cannot stay stuck forever", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stale-force-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let waiting = false;
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send() {
          return {
            id: "r1",
            supports: () => true,
            async cancel() {
              /* accepted, but the underlying connection is wedged: wait() never returns */
            },
            async wait() {
              waiting = true;
              return new Promise(() => {}); // never settles
            },
          };
        },
        close() {},
      };
    },
    async resume() {
      throw new Error("not used");
    },
  };
  const cancelled = [];
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), onCancel: (id) => cancelled.push(id), log: {} });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "کار گیرکرده" });
  await until(() => waiting); // connected: a cancel now reaches the run

  // First pass: requests the cancel, but forceMs has not elapsed yet — still active.
  const first = await runner.sweepStale({ staleMs: -1, forceMs: 999_999 });
  assert.deepEqual(first, [{ chatId: chat.id, action: "cancelled", minutes: first[0]?.minutes }]);
  assert.equal(runner.isActive(chat.id), true, "cancel requested but the SDK never confirmed it");
  assert.deepEqual(cancelled, [chat.id]);

  // Second pass: the unconfirmed cancel is now older than forceMs — finalize locally.
  const second = await runner.sweepStale({ staleMs: -1, forceMs: -1 });
  assert.deepEqual(second, [{ chatId: chat.id, action: "forced" }]);
  assert.equal(runner.isActive(chat.id), false);
  const finished = store.eventsAfter(chat.id).filter((e) => e.type === "run.finished").at(-1);
  assert.equal(finished.data.status, "cancelled");
  assert.match(finished.data.error, /SDK جواب نداد/);
  assert.deepEqual(cancelled, [chat.id, chat.id], "onCancel runs once at the request and once at the forced finalize");

  // A third sweep must not touch the now-inactive chat again.
  assert.deepEqual(await runner.sweepStale({ staleMs: -1, forceMs: -1 }), []);

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// A run parked on an open question must survive the stale sweeper: the owner answers when they
// see it, minutes or hours later, and cancelling would throw away work they are about to approve.
test("sweepStale leaves a run that is waiting for an answer alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stale-blocked-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send() {
          return { id: "r1", supports: () => true, async cancel() {}, async wait() { return new Promise(() => {}); } };
        },
        close() {},
      };
    },
    async resume() {
      throw new Error("not used");
    },
  };
  let waiting = true;
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), isBlocked: () => waiting, log: {} });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "سؤال از Owner" });
  await until(() => runner.isActive(chat.id));

  assert.deepEqual(await runner.sweepStale({ staleMs: -1 }), [], "an open question is not staleness");
  assert.ok(runner.isActive(chat.id));

  waiting = false;
  const after = await runner.sweepStale({ staleMs: -1, forceMs: 999_999 });
  assert.equal(after[0]?.action, "cancelled", "once nothing is waiting, silence is stuck again");
  // The wedged cancel keeps writing after this point; leave the store open and just drop the dir.
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sweepStale: a run blocked on a question past blockedMs ends; a nudge does not restart the silence clock", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stale-ttl-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let nudges = 0;
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send() {
          return { id: "r1", supports: () => true, async cancel() {}, nudge() { nudges += 1; }, async wait() { return new Promise(() => {}); } };
        },
        close() {},
      };
    },
    async resume() {
      throw new Error("not used");
    },
  };
  let waiting = true;
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), isBlocked: () => waiting, log: {} });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "سؤال" });
  await until(() => runner.isActive(chat.id));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await runner.sweepStale({ staleMs: -1, blockedMs: 60_000 }), [], "within the TTL the question holds the run");
  const ttl = await runner.sweepStale({ staleMs: -1, blockedMs: -1, forceMs: 999_999 });
  assert.equal(ttl[0]?.action, "cancelled-blocked");

  // A second chat: silent, nudged once, then cancelled after the short grace — not after a whole new window.
  waiting = false;
  const other = store.createChat({ title: "t2" });
  await runner.send(other.id, { text: "کار" });
  await until(() => runner.isActive(other.id));
  await new Promise((r) => setTimeout(r, 20));
  const first = await runner.sweepStale({ staleMs: 1, forceMs: 999_999 });
  assert.ok(first.some((a) => a.chatId === other.id && a.action === "nudged"));
  assert.equal(nudges, 1);
  await new Promise((r) => setTimeout(r, 20));
  const second = await runner.sweepStale({ staleMs: 1, forceMs: 999_999 });
  assert.ok(second.some((a) => a.chatId === other.id && a.action === "cancelled"), "grace = staleMs/3, measured from the nudge");
  fs.rmSync(dir, { recursive: true, force: true });
});

// run.started carries the model and provider the run really uses (the UI badge showed "auto").
test("run.started is labelled with the resolved provider and model", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-label-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sdk = {
    async create() {
      return { agentId: "a", async send() { return { id: "r", supports: () => false, async cancel() {}, wait: async () => ({ status: "finished" }) }; } };
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), runLabel: () => ({ provider: "openai", model: "glm-5.3-flash" }), log: {} });
  const chat = store.createChat({ title: "t", agent: "griffin" });
  await runner.send(chat.id, { text: "hi", images: [] });
  const started = store.allEvents(chat.id).find((e) => e.type === "run.started");
  assert.equal(started.data.model, "glm-5.3-flash");
  assert.equal(started.data.provider, "openai");
});

test("messages queued during a run go in as one merged turn", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-queue-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const agent = {
    agentId: "a1",
    async send(message) {
      sends.push(message);
      const first = sends.length === 1;
      return { id: `r${sends.length}`, supports: () => true, async cancel() {}, async wait() { if (first) await gate; return { status: "finished" }; } };
    },
    close() {},
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });

  await runner.send(chat.id, { text: "اول" });
  await until(() => sends.length === 1);
  await runner.send(chat.id, { text: "دوم", intent: "queue" });
  await runner.send(chat.id, { text: "سوم", intent: "queue" });
  release();
  await until(() => sends.length === 2);
  await until(() => !runner.isActive(chat.id));
  assert.equal(sends.length, 2, "one turn for both queued messages");
  assert.equal(sends[1], "دوم\n\nسوم");

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("plan limit: the run is retried once on the fallback provider with the same message", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-limit-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let limited = true;
  const sdk = {
    async create() {
      return {
        agentId: `a-${sends.length}`,
        async send(message) {
          sends.push(message);
          const hit = limited;
          limited = false;
          return { id: "r", supports: () => true, async cancel() {}, wait: async () => (hit ? { status: "error", error: { message: "You've hit your limit", code: "plan_limit" } } : { status: "finished" }) };
        },
      };
    },
    async resume() {
      return this.create();
    },
  };
  const calls = [];
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, onPlanLimit: (chat) => (calls.push(chat.id), true) });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => store.listRuns?.(chat.id)?.length === 2 || sends.length === 2);
    await until(() => !store.runningRuns().length);
    assert.deepEqual(sends.map((m) => (typeof m === "string" ? m : m.text)), ["سلام", "سلام"]);
    assert.equal(calls.length, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-18: the owner moved the agents to the API-key account while a run on the subscription
// was out; its weekly limit came back and marked the API-key account, so every chat stalled. The
// limit marks the account the run was on (runLabel at its start), not the route at error time.
test("a plan limit marks the account the run was on, not the route at error time", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-limit-acct-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let route = "claude-2";
  let first = true;
  const sdk = {
    async create() {
      return {
        agentId: "a",
        async send() {
          const hit = first;
          first = false;
          return { id: "r", supports: () => true, async cancel() {}, wait: async () => { if (hit) route = "claude-3"; return hit ? { status: "error", error: { message: "You've hit your weekly limit", code: "plan_limit" } } : { status: "finished" }; } };
        },
      };
    },
    async resume() { return this.create(); },
  };
  const marked = [];
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, runLabel: () => ({ provider: route, model: "sonnet" }), onPlanLimit: (_chat, _error, used) => (marked.push(used), true) });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => !store.runningRuns().length && marked.length === 1);
    assert.deepEqual(marked, ["claude-2"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-10: a colleague thread died on every message — Claude resumes lazily, so a session it no
// longer has fails at send ("No conversation found"). The runner retries once on a fresh session.
test("a session lost at send time is retried once on a fresh one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-gone-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const made = [];
  const agent = (agentId) => ({
    agentId,
    async send(message) {
      sends.push(agentId);
      const gone = agentId === "stale";
      return { id: "r", supports: () => true, async cancel() {}, wait: async () => (gone ? { status: "error", error: { message: "No conversation found with session ID: stale", code: "agent_not_found" } } : { status: "finished" }) };
    },
  });
  const sdk = {
    async create() { made.push("new"); return agent("fresh"); },
    async resume(id) { return agent(id); },
  };
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {} });
  try {
    const chat = store.createChat({ title: "t" });
    store.setAgentId(chat.id, "stale");
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => sends.length === 2);
    await until(() => !store.runningRuns().length);
    assert.deepEqual(sends, ["stale", "fresh"]);
    assert.equal(store.getChat(chat.id).agent_id, "fresh");
    // The retried run says so, so turn-end readers (delegates, push, Telegram) wait for the final one.
    const ends = store.eventsAfter(chat.id).filter((e) => e.type === "run.finished").map((e) => [e.data.status, Boolean(e.data.retrying)]);
    assert.deepEqual(ends, [["error", true], ["finished", false]]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a Claude session made on one account is never resumed on another: a fresh session starts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-owner-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const calls = [];
  const agent = (agentId) => ({
    agentId,
    async send() {
      return { id: "r", supports: () => true, async cancel() {}, wait: async () => ({ status: "finished" }) };
    },
  });
  const sdk = {
    kind: "claude",
    async create() { calls.push("create"); return agent("fresh"); },
    async resume(id) { calls.push(`resume:${id}`); return agent(id); },
  };
  let account = "claude-b";
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), runLabel: () => ({ provider: account, model: "sonnet" }), log: {} });
  try {
    const chat = store.createChat({ title: "t" });
    store.setAgentId(chat.id, "s-a");
    store.setKv(`session-owner:${chat.id}`, { agentId: "s-a", provider: "claude-a" });
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => !store.runningRuns().length && calls.length);
    assert.deepEqual(calls, ["create"], "account B never resumes account A's session");
    assert.deepEqual(store.getKv(`session-owner:${chat.id}`), { agentId: "fresh", provider: "claude-b" });
    // Same account next time: the session resumes.
    calls.length = 0;
    account = "claude-b";
    await new Promise((r) => setTimeout(r, 20));
    await runner.send(chat.id, { text: "باز", images: [] });
    await new Promise((r) => setTimeout(r, 50));
    await until(() => !store.runningRuns().length);
    assert.ok(!calls.includes("create"), "same account: the session goes on");
    // Cross-kind switch (e.g. claude-b -> openai-antigravity2): never passes Claude's session UUID to ACP resume!
    calls.length = 0;
    sdk.kind = "openai";
    account = "openai-antigravity2";
    await runner.send(chat.id, { text: "سوییچ", images: [] });
    await until(() => !store.runningRuns().length && calls.length);
    assert.deepEqual(calls, ["create"], "non-Claude engine never resumes a Claude session UUID");
    assert.deepEqual(store.getKv(`session-owner:${chat.id}`), { agentId: "fresh", provider: "openai-antigravity2" });
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-20: the engine answered "success" with no text, no tool and no output token. The runner
// sends the same message once more on the SAME session; a second empty answer is kept as an error.
test("an empty engine answer is retried once on the same session, then kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-empty-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let empties = 1;
  const agent = {
    agentId: "same",
    async send() {
      sends.push("same");
      const empty = empties-- > 0;
      return { id: "r", supports: () => true, async cancel() {}, wait: async () => (empty ? { status: "error", error: { message: "x", code: "no_answer" } } : { status: "finished" }) };
    },
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {} });
  try {
    const chat = store.createChat({ title: "t" });
    store.setAgentId(chat.id, "same");
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => sends.length === 2);
    await until(() => !store.runningRuns().length);
    assert.equal(store.getChat(chat.id).agent_id, "same");
    assert.deepEqual(store.getKv(`kept:${chat.id}`) || [], []);
    // Both attempts empty: nothing more is sent on its own and the message is kept.
    empties = 2;
    await runner.send(chat.id, { text: "دوباره", images: [] });
    await until(() => sends.length === 4);
    await until(() => !store.runningRuns().length);
    assert.deepEqual((store.getKv(`kept:${chat.id}`) || []).map((k) => k.message), ["دوباره"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-21: an account that answers nothing twice in a row rests 15 minutes and the turn moves on.
test("empty twice: the account rests like a plan limit and the turn goes to another account", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-empty2-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let empties = 2;
  const agent = {
    agentId: "same",
    async send() {
      sends.push("s");
      const empty = empties-- > 0;
      return { id: "r", supports: () => true, async cancel() {}, wait: async () => (empty ? { status: "error", error: { message: "x", code: "no_answer" } } : { status: "finished" }) };
    },
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const limits = [];
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, onPlanLimit: (chat, error) => (limits.push(error), true) });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => sends.length === 3);
    await until(() => !store.runningRuns().length);
    assert.equal(limits.length, 1);
    assert.ok(limits[0].resetsAt > Date.now() + 10 * 60_000);
    assert.deepEqual(store.getKv(`kept:${chat.id}`) || [], []);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-11: a colleague thread routed GLM → Claude kept its agent_id; the runner returned the cached
// GLM agent and Z.ai answered "Unknown Model" for "opus". A cached agent belongs to one provider.
test("a chat whose provider changed does not reuse the other provider's cached agent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-switch-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const engine = (id) => ({
    id,
    async create() { return { agentId: "same", async send() { sends.push(id); return { id: "r", supports: () => true, async cancel() {}, wait: async () => ({ status: "finished" }) }; } }; },
    async resume() { return this.create(); },
  });
  const engines = { openai: engine("openai"), claude: engine("claude") };
  let current = "openai";
  const runner = createRunner({ store, providerFor: () => engines[current], agentOptions: () => ({}), log: {} });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "a", images: [] });
    await until(() => !store.runningRuns().length && sends.length === 1);
    current = "claude";
    await runner.send(chat.id, { text: "b", images: [] });
    await until(() => !store.runningRuns().length && sends.length === 2);
    assert.deepEqual(sends, ["openai", "claude"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-10-13: a new Claude key was saved (the provider rebuilt), yet chats that had run once kept
// failing with «Invalid API key» — their cached agent still carried the old key.
test("a rebuilt provider (a new key) is used even where an agent was cached", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-rekey-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const engine = (key) => ({
    id: "claude",
    async create() { return { agentId: "same", async send() { sends.push(key); return { id: "r", supports: () => true, async cancel() {}, wait: async () => ({ status: "finished" }) }; } }; },
    async resume() { return this.create(); },
  });
  let provider = engine("old-key");
  const runner = createRunner({ store, providerFor: () => provider, agentOptions: () => ({}), log: {} });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "a", images: [] });
    await until(() => !store.runningRuns().length && sends.length === 1);
    provider = engine("new-key");
    await runner.send(chat.id, { text: "b", images: [] });
    await until(() => !store.runningRuns().length && sends.length === 2);
    assert.deepEqual(sends, ["old-key", "new-key"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kept messages: a run that fails before anything reached the owner keeps the message; FIFO, retry, delete", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-kept-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sent = [];
  let failing = true;
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send(message, options) {
          sent.push(typeof message === "string" ? message : message.text);
          return {
            id: `sdk-${sent.length}`,
            supports: () => true,
            async cancel() {},
            async wait() {
              if (failing) return { status: "error", error: { message: "429 rate limit" } };
              await options.onDelta?.({ update: { type: "text-delta", text: "ok" } });
              return { status: "finished" };
            },
          };
        },
        close() {},
      };
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {}, info() {} } });
  const chat = store.createChat({ title: "t" });
  const finished = () => store.eventsAfter(chat.id).filter((e) => e.type === "run.finished");
  const kept = () => store.getKv(`kept:${chat.id}`) || [];

  await runner.send(chat.id, { text: "اول" });
  await until(() => finished().length === 1 && !runner.isActive(chat.id));
  assert.equal(finished()[0].data.undelivered, true);
  assert.deepEqual(kept().map((k) => k.message), ["اول"]);

  // A newer message does not jump it: the kept one is retried first, both stay kept on failure.
  await runner.send(chat.id, { text: "دوم" });
  await until(() => finished().length === 2 && !runner.isActive(chat.id));
  assert.deepEqual(sent, ["اول", "اول"]);
  assert.deepEqual(kept().map((k) => [k.message, k.fails]), [["اول", 1], ["دوم", 0]]);

  // «ارسال دوباره» gets through: the head is delivered and the next kept message follows by itself.
  failing = false;
  runner.retry(chat.id);
  await until(() => finished().length === 4 && !runner.isActive(chat.id));
  assert.deepEqual(sent.slice(2), ["اول", "دوم"]);
  assert.deepEqual(kept(), []);

  // «حذف» drops a kept message by id without sending it.
  failing = true;
  await runner.send(chat.id, { text: "سوم" });
  await until(() => finished().length === 5 && !runner.isActive(chat.id));
  assert.equal(runner.dropKept(chat.id, kept()[0].id), true);
  assert.deepEqual(kept(), []);
});

test("«فوری»: an engine that cannot steer has its turn interrupted, and the forced message runs next", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-force-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  let cancels = 0;
  const agent = {
    agentId: "a1",
    async send(message) {
      sends.push(message);
      const first = sends.length === 1;
      return { id: `r${sends.length}`, supports: () => true, async cancel() { cancels += 1; release(); }, async wait() { if (first) await gate; return { status: first && cancels ? "cancelled" : "finished" }; } };
    },
    close() {},
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });

  await runner.send(chat.id, { text: "اول" });
  await until(() => sends.length === 1);
  await runner.send(chat.id, { text: "صفِ عادی", intent: "queue" });
  const out = await runner.send(chat.id, { text: "فوری", intent: "force" });
  assert.equal(out.delivered, "forced");
  await until(() => sends.length === 2);
  await until(() => !runner.isActive(chat.id));
  assert.equal(cancels, 1, "the running turn is interrupted");
  assert.equal(sends[1], "صفِ عادی\n\nفوری", "what queued goes with it, nothing is dropped");
  assert.ok(store.eventsAfter(chat.id).some((e) => e.type === "note" && /فوری/.test(e.data.text)));

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a chat moved to another repo gets a new agent (same session) instead of the one made for the old tree", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-repo-move-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const made = [];
  const sdk = {
    async create() {
      made.push("create");
      return makeAgent("agent-1", { sends });
    },
    async resume(id) {
      made.push(`resume:${id}`);
      return makeAgent(id, { sends });
    },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  store.updateChat(chat.id, { repo: "platform-gitops" });
  const turn = async (text) => {
    const { runId } = await runner.send(chat.id, { text });
    await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId));
  };

  await turn("یک");
  await turn("دو");
  assert.deepEqual(made, ["create"], "same repo: the cached agent is reused");
  store.updateChat(chat.id, { repo: "griffin-private" });
  await turn("سه");
  assert.deepEqual(made, ["create", "resume:agent-1"], "new repo: the session resumes in a new agent");
  assert.equal(sends.length, 3);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 2026-10-28 (a colleague's job): two processes renewed one account's token at once and the turn died
// with «refreshing it or exited mid-refresh». It waits, then the same turn goes once more on the same session.
test("a token renewal race is retried once on the same session after the wait", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-refresh-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let busy = 1;
  const agent = {
    agentId: "same",
    async send(message, options) {
      sends.push(Date.now());
      const failed = busy-- > 0;
      // What Claude Code says on the way out of such a turn: a session checkpoint, no output.
      await options?.onDelta?.({ update: { type: "checkpoint", lastMessageId: "m1", sessionId: "same" } });
      return { id: "r", supports: () => true, async cancel() {}, wait: async () => (failed ? { status: "error", error: { message: "x", code: "oauth_refresh_busy" } } : { status: "finished" }) };
    },
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, oauthRefreshWaitMs: 150 });
  try {
    const chat = store.createChat({ title: "t" });
    store.setAgentId(chat.id, "same");
    await runner.send(chat.id, { text: "سلام", images: [] });
    await until(() => sends.length === 2);
    await until(() => !store.runningRuns().length);
    assert.ok(sends[1] - sends[0] >= 140, "the retry waited for the renewal");
    assert.equal(store.getChat(chat.id).agent_id, "same");
    assert.deepEqual(store.getKv(`kept:${chat.id}`) || [], []);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// a colleague 2026-10-29: an account whose OAuth login had expired took six runs of one chat in a row.
// A refused login marks the account the run was on and the turn is tried once more elsewhere.
test("a refused login marks its account and retries the turn once on another", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-auth-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  let route = "claude-5";
  const sends = [];
  const sdk = {
    async create() {
      return {
        agentId: "a",
        async send() {
          const on = route;
          sends.push(on);
          return { id: "r", supports: () => true, async cancel() {}, wait: async () => (on === "claude-5" ? { status: "error", error: { message: "OAuth session expired and could not be refreshed", code: "auth_failed" } } : { status: "finished" }) };
        },
      };
    },
    async resume() { return this.create(); },
  };
  const marked = [];
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, explainEgress: (e) => e, runLabel: () => ({ provider: route, model: "opus" }), onAuthFailed: (_chat, _error, used) => (marked.push(used), (route = "claude-6"), true) });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "سلام", images: [] });
    // Two turns back to back: 2 s ran out on a busy CI runner (MRs !506, !507), never locally.
    await until(() => !store.runningRuns().length && sends.length === 2, 25_000);
    assert.deepEqual(marked, ["claude-5"]);
    assert.deepEqual(sends, ["claude-5", "claude-6"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a kept agent is remade when someone else's words close the shell, and again on his yes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-shell-held-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const made = [];
  const sdk = {
    async create() {
      made.push("create");
      return makeAgent("agent-1", { sends });
    },
    async resume(id) {
      made.push(`resume:${id}`);
      return makeAgent(id, { sends });
    },
  };
  let held = false;
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), shellHeld: () => held, log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  const turn = async (text) => {
    const { runId } = await runner.send(chat.id, { text });
    await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId));
  };
  await turn("یک");
  await turn("دو");
  assert.deepEqual(made, ["create"]);
  held = true;
  await turn("سه");
  assert.deepEqual(made, ["create", "resume:agent-1"], "closed: it does not keep the old shell");
  held = false;
  await turn("چهار");
  assert.deepEqual(made, ["create", "resume:agent-1", "resume:agent-1"], "his yes: the next turn has the shell");
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("plan-limit hops across multiple exhausted accounts in a pool until a usable account runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-multihop-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const pool = ["antigravity3", "antigravity4", "antigravity5", "antigravity6"];
  const limited = new Set();
  const calls = [];
  const nextUsable = () => pool.find((id) => !limited.has(id)) || pool[0];
  const sdk = {
    async create(opts) {
      const p = opts.provider;
      return {
        agentId: `ag-${p}`,
        async send() {
          calls.push(p);
          return {
            id: `run-${p}`,
            supports: () => true,
            async cancel() {},
            wait: async () => (p === "antigravity6" ? { status: "finished" } : { status: "error", error: { code: "plan_limit", message: `Quota exceeded on ${p}` } }),
          };
        },
      };
    },
    async resume(_id, opts) { return this.create(opts); },
  };
  const runner = createRunner({
    store,
    sdk,
    agentOptions: () => ({ provider: nextUsable() }),
    runLabel: () => ({ provider: nextUsable(), model: "gemini-4-hydrogen" }),
    onPlanLimit: (_chat, _err, used) => {
      limited.add(used || nextUsable());
      return pool.some((id) => !limited.has(id));
    },
    log: { error() {} },
  });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "تست سوییچ چندتایی" });
    await until(() => calls.includes("antigravity6") && !store.runningRuns().length);
    assert.deepEqual(calls, ["antigravity3", "antigravity4", "antigravity5", "antigravity6"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("«فوری» and Stop act while the engine is still connecting (no run to cancel yet)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-connecting-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  const late = [];
  let release;
  const hang = new Promise((r) => { release = r; });
  const agent = {
    agentId: "a1",
    async send(message) {
      sends.push(message);
      if (sends.length === 1 || sends.length === 3) {
        await hang; // connecting never answers until released
        const run = { id: `late${sends.length}`, supports: () => true, async cancel() { late.push(run.id); }, async wait() { return { status: "cancelled" }; } };
        return run;
      }
      return { id: `r${sends.length}`, supports: () => true, async cancel() {}, async wait() { return { status: "finished" }; } };
    },
    close() {},
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });

  await runner.send(chat.id, { text: "اول" });
  await until(() => sends.length === 1);
  const out = await runner.send(chat.id, { text: "فوری", intent: "force" });
  assert.equal(out.delivered, "forced");
  await until(() => sends.length === 2, 1000); // the forced message starts without waiting for the first connect
  await until(() => !runner.isActive(chat.id));

  // Stop during connecting ends the turn at once too.
  await runner.send(chat.id, { text: "سوم" });
  await until(() => sends.length === 3);
  await runner.cancel(chat.id);
  await until(() => !runner.isActive(chat.id), 1000);

  release();
  await until(() => late.length === 2); // what connected late is cancelled, never run
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("«فوری» interrupts the running turn even on an engine that can steer", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-force-steer-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sends = [];
  let steered = 0;
  let cancels = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const agent = {
    agentId: "a1",
    async send(message) {
      sends.push(message);
      const first = sends.length === 1;
      return {
        id: `r${sends.length}`,
        supports: () => true,
        async steer() { steered += 1; return "complete_delivered"; },
        async cancel() { if (first) { cancels += 1; release(); } },
        async wait() { if (first) await gate; return { status: first ? "cancelled" : "finished" }; },
      };
    },
    close() {},
  };
  const sdk = { async create() { return agent; }, async resume() { return agent; } };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} } });
  const chat = store.createChat({ title: "t" });
  await runner.send(chat.id, { text: "اول" });
  await until(() => sends.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  const out = await runner.send(chat.id, { text: "فوری", intent: "force" });
  assert.equal(out.delivered, "forced");
  assert.equal(steered, 0, "force is not steered into the turn it should cut");
  await until(() => sends.length === 2);
  assert.equal(cancels, 1);
  await until(() => !runner.isActive(chat.id));
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 2026-12-02: after a restart the route said claude-8/sonnet at the label, and by the time the agent existed it
// said openai-codex/gpt-6.2-astra — the send carried «sonnet» to Codex. The model is read again once the agent exists.
test("the model sent follows the route at send time, not the label taken before the agent was ready", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-relabel-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const sent = [];
  let route = { provider: "claude-8", model: "sonnet" };
  const sdk = {
    async create() {
      route = { provider: "openai-codex", model: "gpt-6.2-astra" }; // the sign-in probe finished while the agent was made
      return {
        agentId: "a1",
        async send(message, options) {
          sent.push(options.model?.id);
          return { id: "r1", supports: () => true, async cancel() {}, async wait() { return { id: "r1", status: "finished" }; } };
        },
        close() {},
      };
    },
    async resume() { throw new Error("none"); },
  };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), log: { error() {} }, runLabel: () => route });
  const chat = store.createChat({ title: "t" });
  const { runId } = await runner.send(chat.id, { text: "سلام" });
  await until(() => store.eventsAfter(chat.id).some((e) => e.type === "run.finished" && e.runId === runId));
  assert.deepEqual(sent, ["gpt-6.2-astra"]);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("auth failures hop across multiple blocked/refused accounts in a pool until a usable account runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-auth-multihop-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const pool = ["openai-antigravity", "openai-antigravity3", "openai-antigravity6"];
  const refused = new Set();
  const calls = [];
  const nextUsable = () => pool.find((id) => !refused.has(id)) || pool[0];
  const sdk = {
    async create(opts) {
      const p = opts.provider;
      return {
        agentId: `ag-${p}`,
        async send() {
          calls.push(p);
          return {
            id: `run-${p}`,
            supports: () => true,
            async cancel() {},
            wait: async () => (p === "openai-antigravity6"
              ? { status: "finished" }
              : { status: "error", error: { code: p === "openai-antigravity" ? "license_required" : "auth", message: `blocked on ${p}` } }),
          };
        },
      };
    },
    async resume(_id, opts) { return this.create(opts); },
  };
  const runner = createRunner({
    store,
    sdk,
    agentOptions: () => ({ provider: nextUsable() }),
    runLabel: () => ({ provider: nextUsable(), model: "gemini-4-hydrogen" }),
    explainEgress: (e) => e,
    onAuthFailed: (_chat, _err, used) => {
      refused.add(used || nextUsable());
      return pool.some((id) => !refused.has(id));
    },
    log: { error() {} },
  });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "تست سوییچ چند اکانت مسدود" });
    await until(() => calls.includes("openai-antigravity6") && !store.runningRuns().length);
    assert.deepEqual(calls, ["openai-antigravity", "openai-antigravity3", "openai-antigravity6"]);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a pinned model of another engine does not ride along when the run moved off its account", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const seen = [];
  const sdk = {
    async create() {
      return { agentId: "a", async send(_m, options) { seen.push(options?.model?.id ?? null); return { id: "r", supports: () => false, async cancel() {}, wait: async () => ({ status: "finished" }) }; } };
    },
  };
  let label = { provider: "cursor", model: null };
  const runner = createRunner({ store, sdk, agentOptions: async () => ({}), runLabel: () => label, log: {} });
  const chat = store.createChat({ title: "t", agent: "griffin", model: "openai-kimicode:kimi-code/k3.1-pro" });
  await runner.send(chat.id, { text: "one", images: [] });
  await until(() => seen.length === 1);
  assert.equal(seen[0], null, "Cursor gets no Kimi model string");
  label = { provider: "openai-kimicode", model: null };
  await until(() => !runner.isRunning?.(chat.id), 3000).catch(() => {});
  await runner.send(chat.id, { text: "two", images: [] });
  await until(() => seen.length === 2);
  assert.equal(seen[1], "openai-kimicode:kimi-code/k3.1-pro", "its own account still gets the pinned model");
});
