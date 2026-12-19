import test from "node:test";
import assert from "node:assert/strict";
import { createVerifier } from "../src/verify.mjs";

// The maker/checker pass: the finished run's read-only probes are re-executed outside the model
// and compared by signature. These tests drive it with a scripted store/runner/tool — no broker,
// no endpoint (fresh-context checker means deterministic checker).

function sdkResult(raw) {
  return { status: "success", value: { content: [{ type: "text", text: JSON.stringify(raw) }] } };
}

function harness({ caller = "peer:x", events = [], fresh = {} } = {}) {
  const appended = [];
  const sent = [];
  const calls = [];
  const store = {
    getChat: (id) => (id === "c1" ? { id, caller } : null),
    lastEventId: () => events.length,
    eventsAfter: (_chatId, after, limit) => events.slice(Math.max(0, after), Math.max(0, after) + limit),
    appendEvent: (chatId, runId, type, data) => appended.push({ chatId, runId, type, data }),
  };
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, msg }) };
  const callTool = async (name, args) => {
    calls.push({ name, args });
    const key = `${name}:${args?.url || args?.name || ""}`;
    if (!(key in fresh)) throw new Error(`no fresh result for ${key}`);
    return fresh[key];
  };
  const verifier = createVerifier({ store, callTool, runner, log: { error() {} } });
  return { verifier, appended, sent, calls };
}

const RUN = { type: "run.started", runId: "r1", data: {} };
const probe = (name, args, raw) => ({ type: "tool.done", runId: "r1", data: { name, args, result: sdkResult(raw) } });

test("verify: matching probes are re-checked silently — event only, no chat message", async () => {
  const h = harness({
    events: [RUN, probe("http_check", { url: "https://x.example/api/healthz" }, { status: 200 })],
    fresh: { "http_check:https://x.example/api/healthz": { status: 200, ms: 12 } },
  });
  const out = await h.verifier.verifyFinishedRun("c1");
  assert.deepEqual(out, { checks: 1, mismatches: 0 });
  assert.equal(h.sent.length, 0, "agreement never messages anyone");
  assert.equal(h.appended.at(-1).data.phase, "verified");
});

test("verify: a drifted claim is corrected in-chat for the requester to see", async () => {
  const h = harness({
    events: [RUN, probe("http_check", { url: "https://x.example/" }, { status: 200 })],
    fresh: { "http_check:https://x.example/": { status: 523 } },
  });
  const out = await h.verifier.verifyFinishedRun("c1");
  assert.deepEqual(out, { checks: 1, mismatches: 1 });
  assert.equal(h.sent.length, 1, "the mismatch reaches the chat as a system line");
  assert.match(h.sent[0].msg.text, /راستی‌آزمایی خودکار/);
  assert.match(h.sent[0].msg.text, /200/);
  assert.match(h.sent[0].msg.text, /523/);
  assert.equal(h.sent[0].msg.intent, "queue");
  assert.equal(h.appended.at(-1).data.phase, "verify-mismatch");
});

test("verify: DNS answers compare as a set — reordering is not drift", async () => {
  const h = harness({
    events: [RUN, probe("dns_lookup", { name: "x.example" }, { records: ["1.1.1.1", "2.2.2.2"] })],
    fresh: { "dns_lookup:x.example": { records: ["2.2.2.2", "1.1.1.1"], ms: 3 } },
  });
  assert.deepEqual(await h.verifier.verifyFinishedRun("c1"), { checks: 1, mismatches: 0 });
});

test("verify: only the LAST run's probes count, last occurrence per call wins", async () => {
  const events = [
    { type: "run.started", runId: "r0", data: {} },
    probe("http_check", { url: "https://old.example/" }, { status: 500 }), // previous run — ignored
    RUN,
    probe("http_check", { url: "https://x.example/" }, { status: 200 }),
    probe("http_check", { url: "https://x.example/" }, { status: 200 }), // same call repeated — deduped
  ];
  const h = harness({ events, fresh: { "http_check:https://x.example/": { status: 200 } } });
  assert.deepEqual(await h.verifier.verifyFinishedRun("c1"), { checks: 1, mismatches: 0 });
  assert.deepEqual(h.calls.map((c) => c.args.url), ["https://x.example/"], "the previous run's probe is never re-checked");
});

test("verify: owner chats and chats without probes are skipped untouched", async () => {
  const owner = harness({ caller: "owner", events: [RUN, probe("http_check", { url: "https://x/" }, { status: 200 })] });
  assert.deepEqual(await owner.verifier.verifyFinishedRun("c1"), { skipped: "caller" });
  assert.equal(owner.calls.length, 0);

  const none = harness({ events: [RUN] });
  assert.deepEqual(await none.verifier.verifyFinishedRun("c1"), { skipped: "no-probes" });
});

test("verify: a delegated subtask inherits trust from its ROOT chat and reports drift there (2026-10-03 live gap)", async () => {
  const appended = [];
  const sent = [];
  const events = [
    { type: "run.started", runId: "r9", data: {} },
    probe("http_check", { url: "https://x.example/" }, { status: 200 }),
  ];
  const store = {
    // the subtask carries caller "griffin"; its root is a peer chat that received the report
    getChat: (id) => (id === "sub9" ? { id, caller: "griffin" } : id === "peer-root" ? { id, caller: "peer:jane-doe" } : null),
    rootChatId: (id) => (id === "sub9" ? "peer-root" : id),
    lastEventId: () => events.length,
    eventsAfter: () => events,
    appendEvent: (chatId, runId, type, data) => appended.push({ chatId, runId, type, data }),
  };
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, msg }) };
  const verifier = createVerifier({ store, callTool: async () => ({ status: 523 }), runner, log: { error() {} } });
  const out = await verifier.verifyFinishedRun("sub9");
  assert.deepEqual(out, { checks: 1, mismatches: 1 }, "subtask of a peer root IS verified");
  assert.equal(appended.at(-1).chatId, "sub9", "the verify event stays in the subtask chat");
  assert.equal(appended.at(-1).data.phase, "verify-mismatch");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "peer-root", "the correction goes where the claim was consumed");
  assert.match(sent[0].msg.text, /523/);
});

// Audit 2026-12: a subtask finishing while its root still works was skipped; only the first five
// probes were checked; an archived chat was woken; a rotating DNS answer looped forever.
test("verify: a finished subtask is checked while its root is still busy", async () => {
  const events = [{ type: "run.started", runId: "r9", data: {} }, probe("http_check", { url: "https://x.example/" }, { status: 200 })];
  const sent = [];
  const store = {
    getChat: (id) => (id === "sub9" ? { id, caller: "griffin" } : { id, caller: "peer:x" }),
    rootChatId: (id) => (id === "sub9" ? "peer-root" : id),
    lastEventId: () => events.length,
    eventsAfter: () => events,
    appendEvent: () => {},
  };
  const runner = { isActive: (id) => id === "peer-root", send: async (chatId, msg) => sent.push({ chatId, msg }) };
  const out = await createVerifier({ store, callTool: async () => ({ status: 523 }), runner, log: { error() {} } }).verifyFinishedRun("sub9");
  assert.deepEqual(out, { checks: 1, mismatches: 1 });
  assert.equal(sent[0].chatId, "peer-root", "queued into the busy root");
});

test("verify: every probe of the run is checked, not the first five", async () => {
  const urls = Array.from({ length: 8 }, (_, i) => `https://x${i}.example/`);
  const h = harness({
    events: [RUN, ...urls.map((url) => probe("http_check", { url }, { status: 200 }))],
    fresh: Object.fromEntries(urls.map((url, i) => [`http_check:${url}`, { status: i === 7 ? 502 : 200 }])),
  });
  const out = await h.verifier.verifyFinishedRun("c1");
  assert.deepEqual(out, { checks: 8, mismatches: 1 }, "the eighth probe's drift is found");
});

test("verify: an archived chat is never woken, and one correction per conversation an hour", async () => {
  const events = [RUN, probe("http_check", { url: "https://x.example/" }, { status: 200 })];
  const kv = new Map();
  const sent = [];
  let archived = true;
  const store = {
    getChat: (id) => ({ id, caller: "peer:x", archived }),
    lastEventId: () => events.length,
    eventsAfter: () => events,
    appendEvent: () => {},
    getKv: (k) => kv.get(k),
    setKv: (k, v) => kv.set(k, v),
  };
  const verifier = createVerifier({ store, callTool: async () => ({ status: 523 }), runner: { isActive: () => false, send: async (chatId) => sent.push(chatId) }, log: { error() {} } });
  assert.equal((await verifier.verifyFinishedRun("c1")).sent, false);
  assert.equal(sent.length, 0);
  archived = false;
  await verifier.verifyFinishedRun("c1");
  await verifier.verifyFinishedRun("c1");
  assert.equal(sent.length, 1, "the second drift within the hour is not sent again");
});

test("verify: a rotating DNS answer is volatile, not drift; a run answering a correction is not re-verified", async () => {
  let n = 0;
  const pools = [["1.1.1.1", "2.2.2.2"], ["3.3.3.3"], ["4.4.4.4"]];
  const events = [RUN, probe("dns_lookup", { name: "rr.example" }, { records: ["9.9.9.9"] })];
  const sent = [];
  const store = { getChat: (id) => ({ id, caller: "peer:x" }), lastEventId: () => events.length, eventsAfter: () => events, appendEvent: () => {} };
  const verifier = createVerifier({ store, callTool: async () => ({ records: pools[n++ % pools.length] }), runner: { isActive: () => false, send: async (chatId) => sent.push(chatId) }, log: { error() {} } });
  const out = await verifier.verifyFinishedRun("c1");
  assert.deepEqual(out, { checks: 1, mismatches: 0 });
  assert.equal(sent.length, 0);
  const answering = [{ type: "user", data: { text: "[راستی‌آزمایی خودکار — این پیام را سیستم فرستاده، نه Owner]\n…" } }, RUN, probe("http_check", { url: "https://x.example/" }, { status: 200 })];
  const store2 = { getChat: (id) => ({ id, caller: "peer:x" }), lastEventId: () => answering.length, eventsAfter: () => answering, appendEvent: () => {} };
  const v2 = createVerifier({ store: store2, callTool: async () => assert.fail("must not re-probe"), runner: { isActive: () => false, send: async () => {} }, log: { error() {} } });
  assert.deepEqual(await v2.verifyFinishedRun("c1"), { skipped: "verify-answer" });
});

test("verify: a busy chat is left alone (verifying a moving target is noise), and the kill switch works", async () => {
  const { createVerifier } = await import("../src/verify.mjs");
  const busyVerifier = createVerifier({
    store: { getChat: () => ({ caller: "team" }), lastEventId: () => 1, eventsAfter: () => [RUN], appendEvent: () => {} },
    callTool: async () => assert.fail("must not call"),
    runner: { isActive: () => true, send: async () => {} },
    log: { error() {} },
  });
  assert.deepEqual(await busyVerifier.verifyFinishedRun("c1"), { skipped: "active" });

  const off = createVerifier({
    store: { getChat: () => ({ caller: "team" }) },
    callTool: async () => assert.fail("must not call"),
    runner: { isActive: () => false, send: async () => {} },
    enabled: () => false,
  });
  assert.deepEqual(await off.verifyFinishedRun("c1"), { skipped: "off" });
});
