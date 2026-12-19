import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openStore } from "../src/db.mjs";
import { createAsks } from "../src/asks.mjs";
import { createPeerAuth } from "../src/peer-auth.mjs";
import { createPeerTasks } from "../src/peer-tasks.mjs";
import { createMcpHandler } from "../src/mcp.mjs";
import { seedExampleAgents } from "./fixture-agents.mjs";
import { questionFromEvent } from "../src/integrations/manager.mjs";

// Fake runner: each send runs `script(chatId, emit)`; emit appends chat events like the real one.
function setup(script, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-tasks-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  seedExampleAgents(store);
  const asks = createAsks({ store });
  const active = new Set();
  const runner = {
    isActive: (id) => active.has(id),
    async send(chatId, { text }) {
      store.appendEvent(chatId, null, "user", { text });
      active.add(chatId);
      const runId = store.startRun(chatId);
      const emit = (type, data = {}) => store.appendEvent(chatId, runId, type, data);
      emit("run.started", {});
      Promise.resolve()
        .then(() => script(chatId, emit, { asks }))
        .then((status = "finished") => {
          active.delete(chatId);
          emit("run.finished", { status });
          store.finishRun(chatId, runId, status);
        });
      return { runId, delivered: "run" };
    },
    async cancel(chatId) {
      active.delete(chatId);
      return { status: "cancelling" };
    },
  };
  const auth = createPeerAuth({ store });
  auth.createUser({ id: "ali-ahmadi", label: "آقای احمدی" });
  auth.createUser({ id: "someone-else" });
  const peer = { userId: "ali-ahmadi", clientId: "c1", caller: "peer:ali-ahmadi", label: "آقای احمدی" };
  const tasks = createPeerTasks({ store, runner, asks, ...extra });
  return { store, tasks, peer, auth, runner, asks };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

test("quick task finishes inline; peer sees answer and tool names, not args", async () => {
  const { tasks, peer } = setup(async (_id, emit) => {
    emit("tool.started", { name: "kube_df", args: { secret: "x" } });
    emit("text", { text: "۸٫۶G " });
    emit("text", { text: "آزاد" });
  });
  const r = await tasks.send(peer, { message: "دیسک ۱ S3 پروداکشن؟", waitSec: 2 });
  assert.equal(r.state, "completed");
  assert.equal(r.answer, "۸٫۶G آزاد");
  assert.ok(r.progress.some((p) => p.kind === "tool" && p.tool === "kube_df"));
  assert.ok(!JSON.stringify(r).includes("secret"));
  assert.equal(r.selfServe, undefined, "no kit unless GRIFFIN_PEER_SELF_SERVE is set");
});

test("the self-serve kit rides once on a colleague's answer and reaches Griffin's prompt", async () => {
  process.env.GRIFFIN_PEER_SELF_SERVE = "kubeconfig in project {user}";
  try {
    let seen = "";
    const { tasks, peer, runner } = setup(async (_id, emit) => { emit("text", { text: "ok" }); });
    const send = runner.send.bind(runner);
    runner.send = (chatId, msg) => { seen = msg.text; return send(chatId, msg); };
    const r = await tasks.send(peer, { message: "لاگ اپ من؟", waitSec: 2 });
    assert.equal(r.selfServe, `kubeconfig in project ${peer.userId}`);
    assert.match(seen, new RegExp(`kubeconfig in project ${peer.userId}`), "Griffin knows what the colleague can run");
    const again = await tasks.send(peer, { message: "دوباره؟", waitSec: 2 });
    assert.equal(again.selfServe, undefined, "once per colleague");
  } finally {
    delete process.env.GRIFFIN_PEER_SELF_SERVE;
  }
});

test("a superseding note removes the rejected first answer from the peer reply", async () => {
  const { tasks, peer } = setup(async (_id, emit) => {
    emit("text", { text: "پاسخ اشتباه" });
    emit("note", { text: "پاسخ اصلاح شد", supersedes: true });
    emit("text", { text: "پاسخ نهایی" });
  });
  const r = await tasks.send(peer, { message: "جواب بده", waitSec: 2 });
  assert.equal(r.state, "completed");
  assert.equal(r.answer, "پاسخ نهایی");
});

test("long task returns working quickly and streams progress through wait", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { tasks, peer } = setup(async (_id, emit) => {
    emit("text", { text: "شروع کردم" });
    await gate;
    emit("text", { text: " — تمام" });
  });
  const started = await tasks.send(peer, { message: "کار طولانی", waitSec: 0 });
  assert.equal(started.state, "working");
  const first = await tasks.wait(peer, { taskId: started.taskId, afterSeq: 0, waitSec: 2 });
  assert.equal(first.state, "working");
  assert.ok(!JSON.stringify(first).includes("شروع کردم"), "text is the answer: nothing of it reaches the requester before the task ends");
  release();
  let last = first;
  for (let i = 0; i < 5 && last.state !== "completed"; i += 1) {
    last = await tasks.wait(peer, { taskId: started.taskId, afterSeq: last.seq, waitSec: 2 });
  }
  assert.equal(last.state, "completed");
  assert.equal(last.answer, "شروع کردم — تمام");
});

// Plenty of real work needs a word with the requester — ask_requester is that conversation, and
// unlike ask_owner it is theirs to answer.
test("ask_requester -> input-required -> reply -> completed", async () => {
  const { tasks, peer } = setup(async (chatId, emit, { asks }) => {
    const ask = asks.requesterTool(chatId);
    emit("tool.started", { name: "ask_requester", args: { question: "کدام کلاستر؟", options: [{ label: "prod" }, { label: "dr" }] } });
    const res = await ask.execute({ question: "کدام کلاستر؟" });
    const answer = JSON.parse(res.content[0].text).answer;
    emit("text", { text: `باشه، ${answer}` });
  });
  const r = await tasks.send(peer, { message: "لاگ درگاه", waitSec: 2 });
  assert.equal(r.state, "input-required");
  assert.equal(r.question.text, "کدام کلاستر؟");
  assert.deepEqual(r.question.options, ["prod", "dr"]);
  const done = await tasks.reply(peer, { taskId: r.taskId, answer: "dr", waitSec: 2 });
  assert.equal(done.state, "completed");
  assert.match(done.answer, /dr/);
  const again = await tasks.reply(peer, { taskId: r.taskId, answer: "prod" });
  assert.ok(again.error);
});

test("messageId dedupes; other users cannot see the task; busy context is refused", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { tasks, peer } = setup(async () => {
    await gate;
  });
  const a = await tasks.send(peer, { message: "x", messageId: "m-1", waitSec: 0 });
  const b = await tasks.send(peer, { message: "x", messageId: "m-1", waitSec: 0 });
  assert.equal(b.duplicate, true);
  assert.equal(b.taskId, a.taskId);
  const other = { userId: "someone-else", caller: "peer:someone-else" };
  assert.ok((await tasks.wait(other, { taskId: a.taskId, waitSec: 0 })).error);
  assert.ok((await tasks.send(other, { message: "y", contextId: a.contextId })).error);
  const busy = await tasks.send(peer, { message: "دومی", contextId: a.contextId, waitSec: 0 });
  assert.match(busy.error, /busy/);
  release();
  await tick(20);
  const follow = await tasks.send(peer, { message: "دومی", contextId: a.contextId, waitSec: 1 });
  assert.equal(follow.state, "completed");
  // A finished context is continued in a chat of its own that carries it (one chat = one task).
  assert.notEqual(follow.contextId, a.contextId);
  assert.equal(follow.continuedFrom, a.contextId);
  assert.equal(tasks.list(peer).tasks.length, 2);
});

test("an agent without a row for this peer still takes the request", async () => {
  const { tasks, store } = setup(async () => {});
  store.updateAgentProfile("griffin", { meta: { callers: {} } });
  const r = await tasks.send({ userId: "ali-ahmadi", caller: "peer:ali-ahmadi" }, { message: "hi" });
  assert.equal(r.error, undefined);
});

test("MCP over HTTP: initialize, tools/list, tools/call, auth required", async () => {
  const { tasks, auth } = setup(async (_id, emit) => {
    emit("text", { text: "pong" });
  });
  const { token } = auth.issueClient("ali-ahmadi", { label: "laptop" });
  const mcp = createMcpHandler({ tasks });
  const app = new Hono();
  app.post("/mcp", auth.middleware(), mcp.post);
  app.get("/mcp", mcp.notAllowed);
  const call = (body, headers = { authorization: `Bearer ${token}` }) =>
    app.request("/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {})).status, 401);
  const init = await (await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const list = await (await call({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), ["griffin_send", "griffin_wait", "griffin_reply", "griffin_cancel", "griffin_limits", "griffin_tasks"]);
  const sent = await (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "griffin_send", arguments: { message: "ping", waitSec: 2 } } })).json();
  assert.equal(sent.result.structuredContent.state, "completed");
  assert.equal(sent.result.structuredContent.answer, "pong");
  assert.equal((await app.request("/mcp")).status, 405);
});

test("MCP answers as SSE when the client accepts it (for waits longer than the edge timeout)", async () => {
  const { tasks, auth } = setup(async (_id, emit) => {
    emit("text", { text: "ok" });
  });
  const { token } = auth.issueClient("ali-ahmadi");
  const mcp = createMcpHandler({ tasks });
  const app = new Hono();
  app.post("/mcp", auth.middleware(), mcp.post);
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "griffin_send", arguments: { message: "x", waitSec: 2 } } }),
  });
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const text = await res.text();
  const data = text.split("\n").find((l) => l.startsWith("data: "));
  const reply = JSON.parse(data.slice(6));
  assert.equal(reply.id, 7);
  assert.equal(reply.result.structuredContent.state, "completed");
});

test("every MCP call is recorded: handshake-only clients, bad tool names and malformed arguments", async () => {
  const { tasks, auth, store } = setup(async (_id, emit) => {
    emit("text", { text: "ok" });
  });
  const { token } = auth.issueClient("ali-ahmadi", { label: "laptop" });
  const mcp = createMcpHandler({ tasks, record: (call) => store.recordPeerCall(call), log: { log() {}, error() {} } });
  const app = new Hono();
  app.post("/mcp", auth.middleware(), mcp.post);
  const call = (body) =>
    app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const unknown = await (await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "griffin_do", arguments: {} } })).json();
  assert.match(unknown.error.message, /unknown tool: griffin_do — this server offers griffin_send/);
  const bad = await (await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "griffin_send", arguments: { body: "PRIVATE-REQUEST-TEXT" } } })).json();
  assert.match(bad.result.structuredContent.error, /message is required.*received: body/);

  const calls = store.listPeerCalls("ali-ahmadi");
  assert.deepEqual(
    calls.map((c) => [c.method, c.tool, c.outcome]).reverse(),
    [
      ["initialize", null, "ok"],
      ["tools/list", null, "ok"],
      ["tools/call", "griffin_do", "error"],
      ["tools/call", "griffin_send", "error"],
    ],
  );
  assert.equal(calls.at(0).arg_keys, "body");
  assert.ok(calls.every((c) => !JSON.stringify(c).includes("PRIVATE-REQUEST-TEXT")), "argument values are never stored");
});

test("a namespaced tool name from a hand-rolled client still reaches the tool", async () => {
  const { tasks, peer, store } = setup(async (_id, emit) => {
    emit("text", { text: "pong" });
  });
  const mcp = createMcpHandler({ tasks, record: (call) => store.recordPeerCall(call), log: { log() {}, error() {} } });
  const app = new Hono();
  app.post("/mcp", (c) => {
    c.set("peer", peer);
    return mcp.post(c);
  });
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "mcp__griffin__griffin_send", arguments: { prompt: "ping", waitSec: 2 } },
    }),
  });
  const reply = await res.json();
  assert.equal(reply.result.structuredContent.state, "completed");
  assert.equal(reply.result.structuredContent.answer, "pong");
  assert.equal(store.listPeerCalls("ali-ahmadi").at(0).tool, "griffin_send");
});

// The requester must never approve its own request: an ask_owner with no explicit audience belongs
// to the owner, so the task reports auth-required, griffin_reply bounces, and only an owner answer
// (web UI or their Telegram) moves it on.
test("permission question -> auth-required: the peer cannot answer, the owner can", async () => {
  const { tasks, peer, asks } = setup(async (chatId, emit) => {
    const ask = asks.tool(chatId);
    emit("tool.started", { name: "ask_owner", args: { question: "دسترسی VPN صادر شود؟", options: [{ label: "بله" }, { label: "نه" }] } });
    const res = await ask.execute({ question: "دسترسی VPN صادر شود؟" });
    emit("text", { text: `Owner گفت: ${JSON.parse(res.content[0].text).answer}` });
  });
  const r = await tasks.send(peer, { message: "برای همکار جدید VPN بساز", waitSec: 2 });
  assert.equal(r.state, "auth-required");
  assert.equal(r.waitingFor, "owner");
  assert.ok(!r.question, "a question the peer may not answer is not handed to it");

  const refused = await tasks.reply(peer, { taskId: r.taskId, answer: "بله" });
  assert.match(refused.error, /owner/);
  assert.equal(asks.answer(r.contextId, { answer: "بله", selected: ["بله"], by: "requester" }), false);

  assert.equal(asks.answer(r.contextId, { answer: "بله", selected: ["بله"] }), true);
  let last = { seq: r.seq, state: r.state };
  for (let i = 0; i < 10 && last.state !== "completed"; i += 1) {
    last = await tasks.wait(peer, { taskId: r.taskId, afterSeq: last.seq, waitSec: 2 });
  }
  assert.equal(last.state, "completed");
  assert.match(last.answer, /Owner گفت: بله/);
});

// 2026-11-05: the owner asked to see a payslip first; what the agent had written still went to the requester.
test("what the agent wrote before its question to the owner never reaches the requester; detail stays with the owner", async () => {
  let toolResult;
  const { store, tasks, peer, asks } = setup(async (chatId, emit) => {
    emit("text", { text: "جدول فیش: ۱۲۳" });
    const args = { question: "فیش را بدهم؟", detail: "جدول فیش: ۴۵۶" };
    emit("tool.started", { name: "ask_owner", args });
    const res = await asks.tool(chatId).execute(args);
    toolResult = JSON.parse(res.content[0].text);
    emit("text", { text: toolResult.answer === "نه" ? "مالک اجازه نداد" : "فیش: ۴۵۶" });
  });
  const r = await tasks.send(peer, { message: "فیش را بده", waitSec: 2 });
  assert.equal(r.state, "auth-required");
  assert.ok(!JSON.stringify(r).includes("فیش:"), "neither the draft nor the detail goes to the requester");
  const pending = store.eventsAfter(r.contextId, 0, 100).find((e) => e.type === "ask.pending");
  assert.equal(pending.data.detail, "جدول فیش: ۴۵۶");
  assert.match(questionFromEvent(pending).question, /۴۵۶/, "the owner sees it on Telegram too");

  assert.equal(asks.answer(r.contextId, { answer: "نه", selected: ["نه"] }), true);
  let last = r;
  for (let i = 0; i < 10 && last.state !== "completed"; i += 1) last = await tasks.wait(peer, { taskId: r.taskId, afterSeq: last.seq, waitSec: 2 });
  assert.equal(last.answer, "مالک اجازه نداد");
  assert.match(toolResult.note, /detail/);
});

test("a question carrying what the owner asked to see is not refused as a repeat", async () => {
  const { store, asks } = setup(async () => {});
  const chat = store.createChat({ title: "t", caller: "peer:team-a" });
  const first = asks.tool(chat.id).execute({ question: "فیش حقوقی را به آیریس بدهم؟" });
  await tick();
  asks.answer(chat.id, { answer: "اول نشانم بده", selected: ["اول نشانم بده"] });
  await first;
  const again = asks.tool(chat.id).execute({ question: "فیش حقوقی را به آیریس بدهم؟", detail: "جدول" });
  await tick();
  assert.ok(asks.isWaiting(chat.id), "it waits for the owner");
  asks.answer(chat.id, { answer: "بده", selected: ["بده"] });
  assert.equal(JSON.parse((await again).content[0].text).answer, "بده");
});

// Griffin hands work to a specialist and ends its turn while the child is still waiting on the
// owner. That question must stay open: it is the child's, not the parent's.
test("a parent finishing its turn does not cancel the question its child is waiting on", async () => {
  const { store, asks } = setup(async () => {});
  const parent = store.createChat({ title: "parent", caller: "peer:ali-ahmadi" });
  const child = store.createChat({ title: "child", caller: "griffin", parentChatId: parent.id });

  let childAnswer = null;
  const pending = asks.tool(child.id).execute({ question: "ابزار قفل را باز کنم؟" }).then((r) => {
    childAnswer = JSON.parse(r.content[0].text);
  });
  await tick(20);
  assert.ok(asks.isWaiting(child.id));

  asks.cancel(parent.id); // the parent's run ends normally
  await tick(20);
  assert.equal(childAnswer, null, "the child's question survives the parent's turn");
  assert.ok(asks.isWaiting(child.id));

  assert.equal(asks.answer(parent.id, { answer: "بله", selected: ["بله"] }), true, "the owner can still answer it");
  await pending;
  assert.equal(childAnswer.answer, "بله");
});

test("a task silent past 5 minutes gets a factual status line and the model is told to report its blocker", async () => {
  let release;
  const { store, tasks, peer, runner } = setup(async (_id, emit) => {
    emit("tool.started", { name: "kube_get", args: {} });
    emit("text", { text: "زمان ری‌استارت پیدا شد" });
    await new Promise((r) => { release = r; });
  });
  const notes = [];
  runner.note = async (chatId, text) => notes.push({ chatId, text });
  const r = await tasks.send(peer, { message: "تست exec", waitSec: 0 });
  assert.equal(r.state, "working");
  // Clock: 6 minutes after the task was created.
  const created = Date.parse(store.getTask(r.taskId).created_at);
  const late = createPeerTasks({ store, runner, asks: { isWaiting: () => false }, now: () => created + 6 * 60_000 });
  await late.checkpoint();
  await late.checkpoint(); // idempotent until the next 5-minute mark
  const snap = await late.wait(peer, { taskId: r.taskId, waitSec: 0 });
  const status = snap.progress.filter((p) => p.kind === "status");
  assert.equal(status.length, 1);
  assert.match(status[0].text, /دقیقه گذشته/);
  assert.match(status[0].text, /kube_get/);
  assert.match(status[0].text, /زمان ری‌استارت پیدا شد/);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /مانع/);
  release();
});

test("a new request carries the colleague's recent tasks so a repeat resumes instead of restarting", async () => {
  const { store, tasks, peer } = setup(async (_chatId, emit) => { emit("text", { text: "ok" }); });
  await tasks.send(peer, { message: "قفل ایمیج chat-ui", waitSec: 2 });
  const second = await tasks.send(peer, { message: "دوباره قفل ایمیج", waitSec: 2 });
  const sent = store.eventsAfter(second.contextId, 0).find((e) => e.type === "user").data.text;
  assert.match(sent, /کارهای ۲۴ ساعت اخیرِ همین همکار/);
  assert.match(sent, /قفل ایمیج chat-ui/);
  assert.match(sent, /completed/);
});

// Dispatch (owner 2026-10-20): «اصلاحیه / تکمیل / لغو درخواست قبلی» without a contextId used to open
// a chat of its own, cut off from the work. A follow-up of a running request joins that run; a
// follow-up of a finished one opens its own chat that carries the earlier one (agent + summary).
test("a follow-up of a finished request opens a chat that continues it; a new request opens a plain one", async () => {
  const prompts = [];
  let verdict = "1";
  const { tasks, peer, store } = setup(async (_id, emit) => { emit("text", { text: "انجام شد" }); }, {
    classify: async (prompt) => {
      prompts.push(prompt);
      return verdict;
    },
  });
  const first = await tasks.send(peer, { message: "دیسک نود east3 را چک کن", waitSec: 2 });
  assert.equal(first.state, "completed");
  assert.equal(prompts.length, 0, "nothing to compare the first request with");
  const follow = await tasks.send(peer, { message: "اصلاحیه: east2 هم ببین", waitSec: 2 });
  assert.notEqual(follow.contextId, first.contextId, "one chat holds one task");
  assert.equal(follow.continuedFrom, first.contextId);
  assert.equal(follow.followUp, true);
  assert.equal(follow.state, "completed");
  assert.doesNotMatch(follow.note, /answered there/);
  assert.match(prompts[0], /دیسک نود east3/, "the classifier sees the earlier request");
  assert.match(prompts[0], /اصلاحیه: east2/);
  const sent = store.eventsAfter(follow.contextId, 0).find((e) => e.type === "user").data.text;
  assert.match(sent, /<previous_context>[\s\S]*دیسک نود east3[\s\S]*انجام شد[\s\S]*<\/previous_context>/, "the new chat carries a summary of the old one");
  assert.match(sent, /<peer_request>\nاصلاحیه: east2 هم ببین\n<\/peer_request>$/);
  assert.equal(store.getChat(follow.contextId).agent, store.getChat(first.contextId).agent);
  verdict = "0";
  const other = await tasks.send(peer, { message: "یک سؤال جدا", waitSec: 2 });
  assert.notEqual(other.contextId, first.contextId);
  assert.equal(other.followUp, undefined);
  assert.equal(other.continuedFrom, undefined);
  const before = prompts.length;
  verdict = "1";
  const fresh = await tasks.send(peer, { message: "این هم جداست", fresh: true, waitSec: 2 });
  assert.equal(prompts.length, before, "fresh skips the dispatcher");
  assert.notEqual(fresh.contextId, first.contextId);
  assert.equal(fresh.continuedFrom, undefined);
  assert.equal(store.listChats({ archived: false }).filter((c) => c.caller === peer.caller).length, 4);
});

test("a finished contextId continues on the same agent, not the default one", async () => {
  const { tasks, peer, store } = setup(async (_id, emit) => { emit("text", { text: "ok" }); });
  store.upsertAgentProfile({ id: "ws2-cdn", label: "CDN", provider: "claude" });
  const first = await tasks.send(peer, { message: "کش را پاک کن", agent: "ws2-cdn", waitSec: 2 });
  assert.equal(first.error, undefined);
  const next = await tasks.send(peer, { message: "دوباره", contextId: first.contextId, waitSec: 2 });
  assert.equal(next.continuedFrom, first.contextId);
  assert.equal(store.getChat(next.contextId).agent, "ws2-cdn");
});

test("a follow-up of a request still running joins that run and answers on the same task", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { tasks, peer, runner } = setup(async (_id, emit) => {
    emit("text", { text: "در حال بررسی" });
    await gate;
    emit("text", { text: " — تمام" });
  }, { classify: async () => "1" });
  const queued = [];
  const send = runner.send.bind(runner);
  runner.send = async (chatId, args) => {
    if (args.intent === "queue" && runner.isActive(chatId)) {
      queued.push({ chatId, ...args });
      return { delivered: "queued" };
    }
    return send(chatId, args);
  };
  const first = await tasks.send(peer, { message: "لاگ سرویس tambo را ببین", waitSec: 0 });
  assert.equal(first.state, "working");
  const follow = await tasks.send(peer, { message: "لغو درخواست قبلی", waitSec: 0 });
  assert.equal(follow.taskId, first.taskId);
  assert.equal(follow.followUp, true);
  assert.match(follow.note, new RegExp(first.taskId));
  assert.equal(queued.length, 1);
  assert.equal(queued[0].chatId, first.contextId);
  assert.match(queued[0].text, /<peer_request>\nلغو درخواست قبلی\n<\/peer_request>/);
  release();
  await tick(30);
});

test("a separate request while another task is running opens a parallel chat", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { tasks, peer } = setup(async (_id, emit) => {
    emit("text", { text: "در حال بررسی" });
    await gate;
  }, { classify: async () => "0" });
  const first = await tasks.send(peer, { message: "لاگ سرویس tambo را ببین", waitSec: 0 });
  const second = await tasks.send(peer, { message: "بررسی دیسک یزد", waitSec: 0 });
  assert.notEqual(second.taskId, first.taskId);
  assert.notEqual(second.contextId, first.contextId);
  release();
  await tick(30);
});

test("the dispatcher's silence or failure opens a new chat as before", async () => {
  const { tasks, peer } = setup(async (_id, emit) => { emit("text", { text: "ok" }); }, { classify: async () => { throw new Error("down"); } });
  const a = await tasks.send(peer, { message: "اول", waitSec: 2 });
  const b = await tasks.send(peer, { message: "دوم", waitSec: 2 });
  assert.notEqual(a.contextId, b.contextId);
});

test("a new colleague chat is titled by its request, not the agent's name", async () => {
  const { tasks, peer, store } = setup(async (_id, emit) => { emit("text", { text: "ok" }); });
  const r = await tasks.send(peer, { message: "سلام. لطفاً وضعیت دیپلوی سرویس tambo (owner: sara-jafari) را بررسی کن و بگو چرا بالا نیامده", waitSec: 2 });
  const title = store.getChat(r.contextId).title;
  assert.ok(!title.startsWith("آقای رضایی"), title);
  assert.ok(title.startsWith("سلام. لطفاً وضعیت دیپلوی"));
  assert.ok(title.endsWith("…") && title.length <= 61);
});

test("background:true archives the chat once the task ends; a normal request stays listed", async () => {
  const { tasks, peer, store } = setup(async (_id, emit) => {
    emit("text", { text: "متن کارت" });
  });
  const bg = await tasks.send(peer, { message: "این متن را قالب بزن", background: true, fresh: true, waitSec: 2 });
  assert.equal(bg.state, "completed");
  assert.equal(store.getChat(bg.contextId).archived, 1);
  const plain = await tasks.send(peer, { message: "دیسک شرق چقدر جا دارد؟", fresh: true, waitSec: 2 });
  assert.equal(plain.state, "completed");
  assert.equal(store.getChat(plain.contextId).archived, 0);
});

// Another install's agent asking one of this install's members' assistants (network card "u-<name>"):
// the chat is that member's (user_id), the caller stays the peer, and an unknown address is refused.
test("a request naming a member's assistant opens that member's chat under the peer's caller", async () => {
  const holder = {};
  const scoped = setup(async (_id, emit) => { emit("text", { text: "از دستیار مریم" }); }, { memberFor: (id) => (id === "u-maryam" ? holder.row : null) });
  holder.row = scoped.store.createAppUser({ username: "maryam", displayName: "مریم", tokenHash: "h", role: "member" });
  const r = await scoped.tasks.send(scoped.peer, { message: "سلام", member: "u-maryam", waitSec: 2 });
  assert.equal(r.state, "completed", JSON.stringify(r));
  const chat = scoped.store.getChat(r.contextId);
  assert.equal(chat.user_id, holder.row.id);
  assert.equal(chat.caller, "peer:ali-ahmadi");
  assert.match(String((await scoped.tasks.send(scoped.peer, { message: "x", member: "u-nobody" })).error), /unknown member/);
  // Its conversation is not continued as the owner's assistant, nor the owner's as hers.
  assert.match(String((await scoped.tasks.send(scoped.peer, { message: "ادامه", contextId: r.contextId })).error), /unknown contextId/);
  const own = await scoped.tasks.send(scoped.peer, { message: "سلام صاحب", fresh: true, waitSec: 2 });
  assert.match(String((await scoped.tasks.send(scoped.peer, { message: "ادامه", contextId: own.contextId, member: "u-maryam" })).error), /unknown contextId/);
  const again = await scoped.tasks.send(scoped.peer, { message: "ادامه", contextId: r.contextId, member: "u-maryam", waitSec: 2 });
  assert.equal(again.state, "completed");
});

test("the owner's own «do it yourself» text (PEER_SELF_SERVE) is the kit, with {user} filled in; unset means none", async () => {
  const { selfServeKit } = await import("../src/peer-tasks.mjs");
  assert.equal(selfServeKit("ali", "  kubeconfig در پروژهٔ {user} است  "), "kubeconfig در پروژهٔ ali است");
  assert.equal(selfServeKit("ali", ""), "");
});

test("an open task tells the client when to look again, longer the older it is", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let clock = Date.now();
  const { tasks, peer } = setup(async () => { await gate; }, { now: () => clock });
  const r = await tasks.send(peer, { message: "کار طولانی", waitSec: 0 });
  assert.equal(r.pollAfterSec, 10);
  clock += 15 * 60_000;
  const w = await tasks.wait(peer, { taskId: r.taskId, waitSec: 0 });
  assert.equal(w.pollAfterSec, 90);
  release();
  await tick(20);
  clock = Date.now();
  const done = await tasks.wait(peer, { taskId: r.taskId, waitSec: 1 });
  assert.equal(done.pollAfterSec, undefined);
});
