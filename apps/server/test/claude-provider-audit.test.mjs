import test from "node:test";
import assert from "node:assert/strict";
import { createClaudeEventBridge } from "../src/providers/claude-events.mjs";
import { claimSession, createClaudeProvider, foreignSession, isOutput, sessionAccount } from "../src/providers/claude.mjs";

// Audit 2026-12 (report «بخش ۳», Claude): duplicate tool.started, un-streamed text dropped, subagent
// frames, cross-account resume, and the empty first turn of a cold-resumed session.

const toolUse = { type: "tool_use", id: "t1", name: "mcp__griffin__kube_get", input: { kind: "pod" } };

test("bridge: a tool_use streamed as a block and repeated in the assistant message starts once", () => {
  const b = createClaudeEventBridge();
  const out = [
    ...b.consume({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } }),
    ...b.consume({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { ...toolUse, input: {} } } }),
    ...b.consume({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"kind":"pod"}' } } }),
    ...b.consume({ type: "assistant", message: { id: "m1", content: [toolUse] } }),
  ];
  assert.equal(out.filter((u) => u.type === "tool-call-started").length, 1);
});

test("bridge: final arguments differing from the streamed ones come as an update, not a second start", () => {
  const b = createClaudeEventBridge();
  b.consume({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { ...toolUse, input: {} } } });
  const out = b.consume({ type: "assistant", message: { id: "m1", content: [toolUse] } });
  assert.deepEqual(out.map((u) => u.type), ["partial-tool-call"]);
});

test("bridge: text that never streamed is shown from the assistant message; streamed text is not doubled", () => {
  const b = createClaudeEventBridge();
  const plain = b.consume({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "سلام" }] } });
  assert.deepEqual(plain, [{ type: "text-delta", text: "سلام" }]);
  assert.deepEqual(b.consume({ type: "result", subtype: "success", result: "سلام" }).filter((u) => u.type === "text-delta"), []);

  const s = createClaudeEventBridge();
  s.consume({ type: "stream_event", event: { type: "message_start", message: { id: "m2" } } });
  assert.equal(s.consume({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } } }).length, 1);
  assert.deepEqual(s.consume({ type: "assistant", message: { id: "m2", content: [{ type: "text", text: "hi" }] } }), []);
});

test("bridge: a successful result whose text never showed is the answer; an error result's text never is", () => {
  const b = createClaudeEventBridge();
  assert.deepEqual(b.consume({ type: "result", subtype: "success", is_error: false, result: "done" }).filter((u) => u.type === "text-delta"), [{ type: "text-delta", text: "done" }]);
  const e = createClaudeEventBridge();
  assert.deepEqual(e.consume({ type: "result", subtype: "success", is_error: true, result: "403 Terms of Service" }).filter((u) => u.type === "text-delta"), []);
});

test("bridge: subagent frames keep their tool calls, tagged with the Agent call; their text is not the answer", () => {
  const b = createClaudeEventBridge();
  const sub = { parent_tool_use_id: "agent-1" };
  assert.deepEqual(b.consume({ ...sub, type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "inner" } } }), []);
  const started = b.consume({ ...sub, type: "assistant", uuid: "sub-u", message: { id: "s1", content: [{ type: "text", text: "inner" }, toolUse] } });
  assert.deepEqual(started.map((u) => [u.type, u.parentCallId]), [["tool-call-started", "agent-1"]]);
  const done = b.consume({ ...sub, type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
  assert.equal(done[0].parentCallId, "agent-1");
  // A fork point is never inside a subagent.
  assert.equal(b.consume({ type: "result", subtype: "success", result: "" }).find((u) => u.type === "checkpoint"), undefined);
});

test("a compaction or a closed thinking block alone is no output", () => {
  assert.equal(isOutput({ type: "summary-started" }), false);
  assert.equal(isOutput({ type: "thinking-completed" }), false);
  assert.equal(isOutput({ type: "text-delta" }), true);
});

// A one-shot fake Claude Code: each process answers its prompt with what `answers` says.
function fakeClaude(answers) {
  const processes = [];
  const queryImpl = ({ prompt, options }) => {
    const id = options.resume || options.sessionId;
    const proc = { id, options, prompts: [] };
    processes.push(proc);
    return (async function* () {
      for await (const m of typeof prompt === "string" ? [prompt] : prompt) {
        proc.prompts.push(m);
        const n = processes.length;
        yield { type: "system", subtype: "init", session_id: id, mcp_servers: [] };
        const answer = answers(n, m);
        if (answer) yield { type: "assistant", message: { id: `m${n}`, content: [{ type: "text", text: answer }] }, session_id: id };
        yield { type: "result", subtype: "success", is_error: false, result: answer || "", usage: { input_tokens: 10, output_tokens: answer ? 5 : 0 }, session_id: id, ...(m?.uuid ? { user_message_uuid: m.uuid } : {}) };
      }
    })();
  };
  return { queryImpl, processes };
}

test("a session opened on account A is never resumed under account B", async () => {
  const a = sessionAccount({ apiKey: "sk-ant-oat-A" });
  const b = sessionAccount({ apiKey: "sk-ant-oat-B" });
  claimSession("sess-A", a);
  assert.equal(foreignSession("sess-A", a), false);
  assert.equal(foreignSession("sess-A", b), true);
  assert.equal(foreignSession("never-seen", b), false);

  const fake = fakeClaude(() => "hi");
  const agent = createClaudeProvider({ apiKey: "sk-ant-oat-B", queryImpl: fake.queryImpl }).resume("sess-A", { cwd: "/tmp" });
  const result = await (await agent.send("سلام")).wait();
  assert.equal(result.status, "error");
  assert.equal(result.error.code, "agent_not_found");
  assert.equal(fake.processes.length, 0, "Claude Code is never started with the other account's session");
});

test("sessions a run sees are claimed for its account", async () => {
  const fake = fakeClaude(() => "hi");
  const agent = createClaudeProvider({ apiKey: "sk-ant-oat-C", queryImpl: fake.queryImpl }).create({ cwd: "/tmp" });
  assert.equal((await (await agent.send("x")).wait()).status, "finished");
  assert.equal(foreignSession(agent.agentId, sessionAccount({ apiKey: "sk-ant-oat-D" })), true);
});

test("the empty first answer of a cold-resumed session is sent once more before it fails", async () => {
  const fake = fakeClaude((n) => (n === 1 ? "" : "جواب"));
  const agent = createClaudeProvider({ apiKey: "sk-ant-oat-E", queryImpl: fake.queryImpl }).resume("sess-E", { cwd: "/tmp" });
  const texts = [];
  const result = await (await agent.send("[ادامه پس از ری‌استارت سرور]", { onDelta: ({ update }) => update.type === "text-delta" && texts.push(update.text) })).wait();
  assert.equal(result.status, "finished");
  assert.equal(fake.processes.length, 2);
  assert.equal(fake.processes[1].options.resume, "sess-E");
  assert.deepEqual(texts, ["جواب"]);
});

test("an empty answer outside a cold resume still fails at once (the runner decides)", async () => {
  const fake = fakeClaude(() => "");
  const fresh = createClaudeProvider({ apiKey: "sk-ant-oat-F", queryImpl: fake.queryImpl }).create({ cwd: "/tmp" });
  const r1 = await (await fresh.send("x")).wait();
  assert.equal(r1.error?.code, "no_answer");
  assert.equal(fake.processes.length, 1);

  const fake2 = fakeClaude(() => "");
  const resumed = createClaudeProvider({ apiKey: "sk-ant-oat-G", queryImpl: fake2.queryImpl }).resume("sess-G", { cwd: "/tmp" });
  const r2 = await (await resumed.send("x")).wait();
  assert.equal(r2.error?.code, "no_answer", "still empty after the one resend");
  assert.equal(fake2.processes.length, 2);
  const r3 = await (await resumed.send("y")).wait();
  assert.equal(r3.error?.code, "no_answer");
  assert.equal(fake2.processes.length, 3, "later turns get no quiet resend");
});

test("kept process (background tasks): the empty first answer of a cold resume is pushed once more under a new id", async () => {
  let turns = 0;
  const fake = fakeClaude(() => (turns++ === 0 ? "" : "جواب"));
  const agent = createClaudeProvider({ apiKey: "sk-ant-oat-K", queryImpl: fake.queryImpl }).resume("sess-K", {
    cwd: "/tmp", fileAccess: { read: ["/tmp"], write: ["/tmp"], deny: [] }, claudeCode: true, backgroundTasks: true, idleCloseMs: 30, cliTurnQuietMs: 50,
  });
  const result = await (await agent.send("ادامه", { userMessageId: "11111111-1111-4111-8111-111111111111" })).wait();
  assert.equal(result.status, "finished");
  assert.equal(fake.processes.length, 1, "same process");
  const ids = fake.processes[0].prompts.map((m) => m.uuid);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  agent.close();
});

test("options.subagentModel names the model of Claude Code's own subagents; unset adds nothing", async () => {
  // The harness itself may carry this variable: an unset option must not inherit it in the provider's process env.
  const inherited = process.env.CLAUDE_CODE_SUBAGENT_MODEL;
  delete process.env.CLAUDE_CODE_SUBAGENT_MODEL;
  try {
    const fake = fakeClaude(() => "hi");
    const p = createClaudeProvider({ apiKey: "sk-ant-oat-H", queryImpl: fake.queryImpl });
    await (await p.create({ cwd: "/tmp", subagentModel: "haiku" }).send("x")).wait();
    await (await p.create({ cwd: "/tmp" }).send("x")).wait();
    assert.match(String(fake.processes[0].options.env.CLAUDE_CODE_SUBAGENT_MODEL), /haiku/);
    assert.equal(fake.processes[1].options.env.CLAUDE_CODE_SUBAGENT_MODEL, undefined);
  } finally {
    if (inherited === undefined) delete process.env.CLAUDE_CODE_SUBAGENT_MODEL;
    else process.env.CLAUDE_CODE_SUBAGENT_MODEL = inherited;
  }
});
