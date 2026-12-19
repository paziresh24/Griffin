import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compactCut, createOpenAIProvider, roundShape } from "../src/providers/openai.mjs";

const quiet = { error() {}, warn() {} };

function tempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-openai-guard-"));
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "TEST RULES");
  return dir;
}

function sse(res, events) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.end("data: [DONE]\n\n");
}

const toolCall = (id, name, args) => [
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] } }] },
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
];
const text = (t) => [
  { choices: [{ index: 0, delta: { content: t } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
];

async function runSend(agent, message, sendOpts = {}) {
  const run = await agent.send(message, { ...sendOpts, onDelta: () => {} });
  return run.wait();
}

describe("roundShape", () => {
  it("folds timestamps, counters, volatile keys and whitespace; keeps real differences", () => {
    const a = roundShape([{ name: "kube_logs", args: { pod: "api-1", since: "2026-12-18T10:00:00Z", tail: 50 } }]);
    const b = roundShape([{ name: "kube_logs", args: { pod: "api-2", since: "2026-12-18T10:05:00Z", tail: 80 } }]);
    const c = roundShape([{ name: "kube_logs", args: { pod: "web-1", tail: 50 } }]);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.equal(roundShape([{ name: "x", args: { q: "a  b" } }]), roundShape([{ name: "x", args: { q: " a b " } }]));
    assert.notEqual(roundShape([{ name: "x", args: {} }]), roundShape([{ name: "y", args: {} }]));
    assert.equal(roundShape([]), null);
  });
});

describe("compactCut", () => {
  const sys = { role: "user", content: "task" };
  const call = (id) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "echo", arguments: "{}" } }] });
  const result = (id) => ({ role: "tool", tool_call_id: id, content: "r" });

  it("keeps an open trailing tool round verbatim instead of summarizing it away (kept=[])", () => {
    const msgs = [sys, { role: "assistant", content: "a" }, { role: "user", content: "b" }, { role: "assistant", content: "c" }, call("t1"), result("t1"), result("t1b")];
    const cut = compactCut(msgs, 2);
    assert.ok(cut > 1 && cut < msgs.length);
    assert.equal(msgs[cut].tool_calls?.length, 1, "the tail starts at the assistant turn that made the calls");
  });

  it("never starts the tail on an orphan tool result", () => {
    const msgs = [sys, { role: "user", content: "x" }, call("a"), result("a"), call("b"), result("b"), { role: "assistant", content: "done" }];
    for (let keep = 2; keep < msgs.length; keep += 1) {
      const cut = compactCut(msgs, keep);
      if (cut > 1) {
        assert.notEqual(msgs[cut].role, "tool");
        assert.ok(!msgs[cut - 1].tool_calls?.length);
      }
    }
  });

  it("answers no cut when the whole tail is one round", () => {
    assert.ok(compactCut([sys, call("a"), result("a"), result("a2")], 2) <= 1);
  });
});

describe("openai provider loop guards", () => {
  let server;
  let baseUrl;
  let handler = () => {};
  before(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => handler(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"), res));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  });
  after(() => new Promise((r) => server.close(r)));

  const tools = (calls) => ({
    echo: { description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } }, execute: async (a) => { calls?.push(["echo", a]); return { ok: true }; } },
    telegram_send: { description: "send", inputSchema: { type: "object", properties: {} }, execute: async (a) => { calls?.push(["telegram_send", a]); return { ok: true }; } },
  });

  it("stops a near-identical loop (args differ only by a timestamp) long before the runaway cap", async () => {
    let n = 0;
    handler = (_body, res) => {
      n += 1;
      sse(res, toolCall(`c${n}`, "echo", { text: "status", since: `2026-12-18T10:${String(n).padStart(2, "0")}:00Z`, attempt: n }));
    };
    const provider = createOpenAIProvider({ apiKey: "k", baseUrl, runawayRounds: 100, smallCmdAfter: 100, silentAfter: 100, log: quiet });
    const result = await runSend(provider.create({ cwd: tempWorkspace(), customTools: tools() }), "poll");
    assert.equal(result.status, "error");
    assert.match(result.error.message, /stuck: .*near-identical/);
    assert.match(result.error.message, /حلقه متوقف شد/);
    assert.ok(n >= 12 && n < 20, `stopped after the nudge and a second streak, got ${n}`);
  });

  it("a thinking-only end is never saved as finished: it retries, then fails as no_answer", async () => {
    let n = 0;
    handler = (_body, res) => {
      n += 1;
      sse(res, [{ choices: [{ index: 0, delta: { reasoning_content: "فکر…" } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
    };
    const provider = createOpenAIProvider({ apiKey: "k", baseUrl, log: quiet });
    const result = await runSend(provider.create({ cwd: tempWorkspace(), customTools: tools() }), "hi");
    assert.equal(result.status, "error");
    assert.equal(result.error.code, "no_answer");
    assert.equal(n, 3);
  });

  it("plan mode from sendOptions refuses a write tool but lets a read tool run", async () => {
    const calls = [];
    let n = 0;
    handler = (body, res) => {
      n += 1;
      if (n === 1) return sse(res, toolCall("c1", "echo", { text: "a" }));
      if (n === 2) return sse(res, toolCall("c2", "telegram_send", { text: "hi" }));
      const last = body.messages.at(-1);
      assert.equal(last.role, "tool");
      assert.match(String(last.content), /Plan mode/);
      return sse(res, text("ok"));
    };
    const provider = createOpenAIProvider({ apiKey: "k", baseUrl, log: quiet });
    const result = await runSend(provider.create({ cwd: tempWorkspace(), customTools: tools(calls) }), "plan it", { mode: "plan" });
    assert.equal(result.status, "finished");
    assert.deepEqual(calls.map((c) => c[0]), ["echo"]);
  });
});

describe("probe on a plan transport", () => {
  const sseResponse = (events) =>
    new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

  it("reads planResponse's { response } and reports a live account as ok", async () => {
    const provider = createOpenAIProvider({
      baseUrl: "https://plan.example/backend-api/codex",
      plan: "codex",
      credentials: async () => ({ access: "t" }),
      defaultModel: "gpt-5",
      fetchImpl: async () => sseResponse([{ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } }]),
      log: quiet,
    });
    const out = await provider.probe({ timeoutMs: 5_000 });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.status, 200);
  });

  it("reports an http refusal with its status and text", async () => {
    const provider = createOpenAIProvider({
      baseUrl: "https://plan.example/backend-api/codex",
      plan: "codex",
      credentials: async () => ({ access: "t" }),
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: "usage limit reached" } }), { status: 429 }),
      log: quiet,
    });
    const out = await provider.probe({ timeoutMs: 5_000 });
    assert.equal(out.ok, false);
    assert.equal(out.status, 429);
    assert.match(out.detail, /usage limit/);
  });

  it("catches a failed generation inside a 200 stream", async () => {
    const provider = createOpenAIProvider({
      baseUrl: "https://plan.example/backend-api/codex",
      plan: "codex",
      credentials: async () => ({ access: "t" }),
      fetchImpl: async () => sseResponse([{ type: "response.failed", response: { error: { message: "account disabled" } } }]),
      log: quiet,
    });
    const out = await provider.probe({ timeoutMs: 5_000 });
    assert.equal(out.ok, false);
    assert.match(out.detail, /account disabled/);
  });
});

import { isTextRepeatLoop } from "../src/providers/openai.mjs";

it("isTextRepeatLoop: detects one sentence repeated, ignores normal long text", () => {
  const sentence = "من نتوانستم secret را بخوانم. کلاستر خواندنش را رد کرد (403). ";
  assert.equal(isTextRepeatLoop(sentence.repeat(200)), true);
  const normal = Array.from({ length: 300 }, (_, i) => `بند شمارهٔ ${i}: توضیح متفاوت برای مورد ${i * 7} در سامانه.`).join("\n");
  assert.equal(isTextRepeatLoop(normal), false);
  assert.equal(isTextRepeatLoop("کوتاه"), false);
});
