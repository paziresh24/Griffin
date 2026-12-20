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
import { ORCHESTRATOR_NOTE } from "../src/prompt.mjs";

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
  assert.deepEqual(out.queued, []);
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

test("later waves start by themselves, each task gets its deps' receipts, and the parent is woken once at the end", async () => {
  const { store, peers, sent } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const tool = peers.workersTool(parent.id);
  const tasks = [{ id: "a", request: "یک" }, { id: "b", request: "دو", deps: ["a"] }, { id: "c", request: "سه", deps: ["b"] }];
  const first = json(await tool.execute({ tasks }));
  assert.deepEqual(first.started.map((s) => s.id), ["a"]);
  assert.deepEqual(first.queued, [["b"], ["c"]]);
  assert.ok(first.plan);
  assert.ok(await until(() => sent.some((s) => s.chatId === parent.id)), "parent woken");
  const workerTexts = sent.filter((s) => s.chatId !== parent.id).map((s) => s.text);
  assert.equal(workerTexts.length, 3, "all three waves ran without the orchestrator resubmitting");
  assert.match(workerTexts[1], /رسید کارگر a — finished/, "b got a's receipt");
  assert.ok(workerTexts[1].endsWith("دو"));
  const wakes = sent.filter((s) => s.chatId === parent.id);
  assert.equal(wakes.length, 1, "one wake for the whole plan");
  for (const id of ["a", "b", "c"]) assert.match(wakes[0].text, new RegExp(`رسید کارگر ${id} — finished`));
  assert.equal(store.getKv(`workplan:${first.plan}`).status, "finished");
});

test("done still resubmits the rest of an earlier plan", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const tasks = [{ id: "b", request: "دو", deps: ["a"] }, { id: "c", request: "سه", deps: ["b"] }];
  const second = json(await peers.workersTool(parent.id).execute({ tasks, done: ["a"] }));
  assert.deepEqual(second.started.map((s) => s.id), ["b"]);
  assert.deepEqual(second.queued, [["c"]]);
});

test("a failed task stops its plan: what depends on it never starts, and the wake names it", async () => {
  const { store, peers, sent, scripts } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const origCreate = store.createChat.bind(store);
  store.createChat = (opts) => {
    const chat = origCreate(opts);
    if (String(opts.title).includes("a:")) scripts.set(chat.id, async () => "error");
    return chat;
  };
  const out = json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "a", request: "یک" }, { id: "b", request: "دو", deps: ["a"] }] }));
  assert.ok(await until(() => sent.some((s) => s.chatId === parent.id)));
  assert.equal(sent.filter((s) => s.chatId !== parent.id).length, 1, "b never started");
  assert.match(sent.find((s) => s.chatId === parent.id).text, /اجرانشده: b/);
  assert.equal(store.getKv(`workplan:${out.plan}`).status, "failed");
});

test("write lanes run one at a time beside read lanes; a write worker is marked as such", async () => {
  const { store, peers } = setup({ workerChoice: LIGHT });
  const parent = parentOf(store);
  const out = json(await peers.workersTool(parent.id).execute({ tasks: [{ id: "w1", request: "x را عوض کن", writes: ["src/a.mjs"] }, { id: "w2", request: "y را عوض کن", write: true }, { id: "r", request: "بخوان" }] }));
  assert.deepEqual(out.started.map((s) => s.id), ["w1", "r"]);
  assert.deepEqual(out.queued, [["w2"]]);
  const w1 = out.started.find((s) => s.id === "w1");
  assert.equal(w1.write, true);
  assert.equal(store.getKv(`${WORKER_NOTE_KEY}${w1.subtask}`).write, true);
  assert.equal(store.getKv(`${WORKER_NOTE_KEY}${out.started.find((s) => s.id === "r").subtask}`).write, undefined);
  assert.match(workerMessage("x", { write: true }), /کارگر نویسنده/);
});

test("each task asks workerChoice for its own tier/model; a model that runs nowhere refuses the task", async () => {
  const asked = [];
  const choice = (parent, opts) => {
    asked.push(opts);
    if (opts.model === "nope") return { error: "no usable engine account runs model \"nope\" now" };
    return opts.tier === "strong" ? { provider: "claude-2", model: "sonnet", effort: "medium", via: "strong-parent" } : LIGHT();
  };
  const { store, peers } = setup({ workerChoice: choice });
  const parent = parentOf(store);
  const out = json(await peers.workersTool(parent.id).execute({ tier: "cheap", tasks: [{ id: "a", request: "x" }, { id: "b", request: "y", tier: "strong" }] }));
  assert.deepEqual(asked, [{ tier: "cheap", model: undefined }, { tier: "strong", model: undefined }]);
  assert.equal(store.getChat(out.started[1].subtask).model, "claude-2:sonnet");
  assert.equal(store.getChat(out.started[1].subtask).effort, "medium");
  const refused = await peers.workersTool(parent.id).execute({ tasks: [{ id: "z", request: "x", model: "nope" }] });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /nope/);
});

test("a parallel cap spills the overflow of a wave into the next one", async () => {
  const prev = process.env.GRIFFIN_WORKERS_MAX;
  process.env.GRIFFIN_WORKERS_MAX = "2";
  try {
    const { store, peers } = setup({ workerChoice: LIGHT });
    const parent = parentOf(store);
    const out = json(await peers.workersTool(parent.id).execute({ tasks: ["a", "b", "c"].map((id) => ({ id, request: id })) }));
    assert.equal(out.started.length, 2);
    assert.deepEqual(out.queued, [["c"]]);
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

test("run_workers is wired into the server behind GRIFFIN_ORCHESTRATOR, kept away from workers, inheriting the chat's tools and a static note", () => {
  const index = fs.readFileSync(new URL("../src/index.mjs", import.meta.url), "utf8");
  assert.equal(RUN_WORKERS_TOOL, "run_workers");
  assert.match(index, /orchestratorOn\(\) && !store\.getKv\(`\$\{WORKER_NOTE_KEY\}\$\{chat\.id\}`\)/);
  assert.match(index, /if \(workerChat\) for \(const name of WORKER_WITHHELD\) delete filtered\[name\]/);
  assert.match(index, /readOnlySide = sideIsReadOnly\(store, chat\) \|\| consultChat/);
  assert.ok(!index.includes("readOnlyWorkerTools(filtered)"), "a worker inherits the asking chat's tools, not a name-based read-only list");
  assert.match(index, /RUN_WORKERS_TOOL in filtered \? ORCHESTRATOR_NOTE/);
  assert.match(index, /workerChoice: \(parent, \{ tier, model \} = \{\}\) =>/);
  assert.match(index, /engines: workerEngineList\(\)/, "workers pick from every account that runs a chat, plan accounts included");
  assert.match(ORCHESTRATOR_NOTE, /each wave starts by itself/);
  assert.match(ORCHESTRATOR_NOTE, /Workers default to the cheap tier/);
  assert.match(ORCHESTRATOR_NOTE, /write tasks run one at a time/);
});
