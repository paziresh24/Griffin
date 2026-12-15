import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createPeers, workerMessage, RUN_WORKERS_TOOL } from "../src/peers.mjs";
import { WORKER_NOTE_KEY } from "../src/worker-tools.mjs";
import { RECEIPT_TOKENS } from "../src/dag-lanes.mjs";
import { estimateTextTokens } from "../src/token-estimate.mjs";

function setup({ workerChoice } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-workers-"));
  const store = openStore(path.join(dir, "t.sqlite"));
  const active = new Map();
  const sent = [];
  const scripts = new Map();
  const runner = {
    isActive: (id) => active.has(id),
    async send(chatId, { text, intent = "send" }) {
      sent.push({ chatId, text, intent });
      store.appendEvent(chatId, null, "user", { text });
      const runId = store.startRun(chatId);
      active.set(chatId, runId);
      const emit = (type, data = {}) => store.appendEvent(chatId, runId, type, data);
      emit("run.started", {});
      const script = scripts.get(chatId) || (async (e) => { e("text", { text: "پیدا شد: apps/server/src/index.mjs:120" }); });
      Promise.resolve().then(() => script(emit)).then((status = "finished") => {
        active.delete(chatId);
        emit("run.finished", { status });
        store.finishRun(chatId, runId, status);
      });
      return { runId, delivered: "run" };
    },
    async cancel() {
      return { status: "cancelling" };
    },
  };
  const peers = createPeers({ store, runner, wakeDelayMs: 20, log: { error() {} }, workerChoice });
  return { store, peers, sent, scripts };
}
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
};
const json = (result) => JSON.parse(result.content[0].text);
const LIGHT = () => ({ provider: "claude-2", model: "haiku", effort: "low", via: "same-family-light" });
const parentOf = (store) => store.createChat({ title: "orchestrator", agent: "griffin", model: "claude-2:sonnet", provider: "claude-2" });

test("a plan starts its first wave on the light model with low effort; each worker is marked read-only", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const out = json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "a", request: "کدام فایل X را تعریف می‌کند؟" }, { id: "b", request: "لاگ را بخوان" }] }));
  assert.equal(out.started.length, 2);
  assert.equal(out.via, "same-family-light");
  assert.equal(out.model, "claude-2:haiku");
  assert.equal(out.effort, "low");
  assert.deepEqual(out.deferred, []);
  for (const { subtask } of out.started) {
    const child = store.getChat(subtask);
    assert.equal(child.model, "claude-2:haiku");
    assert.equal(child.effort, "low");
    assert.equal(child.parent_chat_id, parent.id);
    assert.equal(child.agent, "griffin");
    assert.equal(store.getKv(`${WORKER_NOTE_KEY}${subtask}`).parent, parent.id);
  }
  assert.equal(peers.pendingDelegates(parent.id), 2);
});

test("only the first wave starts; the rest is returned deferred, and done unlocks it", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const tool = peers.workersTool(parent.id);
  const tasks = [{ id: "a", request: "یک" }, { id: "b", request: "دو", deps: ["a"] }, { id: "c", request: "سه", deps: ["b"] }];
  const first = json(await tool.execute({ tasks }));
  assert.deepEqual(first.started.map((s) => s.id), ["a"]);
  assert.deepEqual(first.deferred, [["b"], ["c"]]);
  const second = json(await tool.execute({ tasks: tasks.slice(1), done: ["a"] }));
  assert.deepEqual(second.started.map((s) => s.id), ["b"]);
  assert.deepEqual(second.deferred, [["c"]]);
});

test("a parallel cap spills the overflow of a wave into deferred", async () => {
  const prev = process.env.GRIFFIN_WORKERS_MAX;
  process.env.GRIFFIN_WORKERS_MAX = "2";
  try {
    const { store, peers } = setup({ workerChoice: LIGHT });
    const parent = parentOf(store);
    const out = json(await peers.workersTool(parent.id).execute({ tasks: ["a", "b", "c"].map((id) => ({ id, request: id })) }));
    assert.equal(out.started.length, 2);
    assert.deepEqual(out.deferred, [["c"]]);
  } finally {
    if (prev === undefined) delete process.env.GRIFFIN_WORKERS_MAX;
    else process.env.GRIFFIN_WORKERS_MAX = prev;
  }
});

test("a cyclic, unknown-dependency or empty plan is refused and starts nothing", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const tool = peers.workersTool(parent.id);
  for (const args of [
    { tasks: [{ id: "a", request: "x", deps: ["b"] }, { id: "b", request: "y", deps: ["a"] }] },
    { tasks: [{ id: "a", request: "x", deps: ["nope"] }] },
    { tasks: [] },
    { tasks: [{ id: "a", request: "  " }] },
  ]) {
    const out = await tool.execute(args);
    assert.equal(out.isError, true, JSON.stringify(args));
  }
  assert.equal(peers.pendingDelegates(parent.id), 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM chats WHERE parent_chat_id = ?").get(parent.id).n, 0);
});

test("a worker cannot start workers", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const out = json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "a", request: "x" }] }));
  const worker = out.started[0].subtask;
  const again = await peers.workersTool(worker).execute({ tasks: [{ id: "z", request: "y" }] });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /cannot start workers/);
});

test("the parent is woken once with a bounded receipt per worker whose tool list comes from the run's events", async () => {
  const { store, peers, sent, scripts } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const origCreate = store.createChat.bind(store);
  store.createChat = (opts) => {
    const chat = origCreate(opts);
    scripts.set(chat.id, async (emit) => {
      emit("tool.done", { name: "repo_search", args: { q: "x" }, result: { ok: true } });
      emit("tool.done", { name: "kube_get", args: { name: "pods" }, result: { isError: true, content: [{ type: "text", text: "forbidden" }] } });
      emit("text", { text: "نتیجه: ".concat("طولانی ".repeat(900)) });
    });
    return chat;
  };
  json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "scan", request: "جست‌وجو کن" }] }));
  assert.ok(await until(() => sent.some((s) => s.chatId === parent.id)));
  const wake = sent.find((s) => s.chatId === parent.id).text;
  assert.match(wake, /رسید کارگر scan — finished/);
  assert.match(wake, /repo_search, kube_get/);
  assert.match(wake, /خطای ابزار \(1\)/);
  const receipt = wake.slice(wake.indexOf("[رسید کارگر"), wake.indexOf("این نتیجه‌ها"));
  assert.ok(estimateTextTokens(receipt) <= RECEIPT_TOKENS + 30, `receipt ${estimateTextTokens(receipt)} tokens`);
  assert.doesNotMatch(wake, /طولانی (طولانی ){400}/);
});

test("without a pick the worker keeps the parent's model on low effort", async () => {
  const { store, peers } = setup({ workerChoice: () => null });
  const parent = parentOf(store);
  const out = json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "a", request: "x" }] }));
  assert.equal(out.via, "same-model-low");
  assert.equal(store.getChat(out.started[0].subtask).model, "claude-2:sonnet");
  assert.equal(store.getChat(out.started[0].subtask).effort, "low");
});

test("the worker's message is the same bytes for every task up to the request, and says read-only and BLOCKED", () => {
  const a = workerMessage("اولی");
  const b = workerMessage("دومی");
  const head = (m) => m.slice(0, m.indexOf("\n\n"));
  assert.equal(head(a), head(b));
  assert.match(a, /فقط می‌خوانی/);
  assert.match(a, /BLOCKED/);
  assert.ok(a.endsWith("اولی"));
});

test("run_workers is wired into the server behind GRIFFIN_ORCHESTRATOR, kept away from workers, with a read-only filter and a static note", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.equal(RUN_WORKERS_TOOL, "run_workers");
  assert.match(index, /orchestratorOn\(\) && !store\.getKv\(`\$\{WORKER_NOTE_KEY\}\$\{chat\.id\}`\)/);
  assert.match(index, /if \(workerChat\) filtered = readOnlyWorkerTools\(filtered\)/);
  assert.match(index, /RUN_WORKERS_TOOL in filtered \? ORCHESTRATOR_NOTE/);
  assert.match(index, /workerChoice: \(parent\) =>/);
});
