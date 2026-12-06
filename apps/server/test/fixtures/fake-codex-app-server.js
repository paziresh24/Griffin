// A stand-in for `codex app-server` (JSON-RPC on stdio) with just the methods codex-cli.mjs uses.
import readline from "node:readline";
const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
let signedIn = false;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const ok = (result) => out({ id: m.id, result });
  switch (m.method) {
    case "initialize": return process.env.FAKE_ALREADY_INIT === "1" ? out({ id: m.id, error: { code: -32600, message: "Already initialized" } }) : ok({ userAgent: "fake", codexHome: process.env.CODEX_HOME });
    case "account/read": return ok({ account: signedIn ? { type: "chatgpt", email: "a@b.c", planType: "plus" } : null, requiresOpenaiAuth: !signedIn });
    case "account/login/start":
      ok({ type: "chatgptDeviceCode", loginId: "L1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" });
      return setTimeout(() => { signedIn = true; out({ method: "account/login/completed", params: { loginId: "L1", success: true, error: null } }); }, 30);
    case "model/list": return ok({ data: [{ id: "gpt-x", displayName: "GPT X", hidden: false }] });
    case "thread/start": case "thread/resume":
      if (process.env.FAKE_WEDGE === "1") return; // never answers: a wedged app-server
      if (m.method === "thread/resume" && m.params.threadId === "gone") return out({ id: m.id, error: { code: -32600, message: "thread not found: gone" } });
      if (m.method === "thread/resume" && m.params.threadId === "busy") return out({ id: m.id, error: { code: -32600, message: "thread busy: this thread already has an active writer" } });
      process.stderr.write(`CFG ${JSON.stringify({ sandbox: m.params.sandbox, approvalPolicy: m.params.approvalPolicy, mcp: Boolean(m.params.config?.mcp_servers?.griffin), model: m.params.model })}\n`);
      if (process.env.FAKE_CHECK_CONFIG === "1" && !(m.params.config?.["features.concurrent_reasoning_summaries"] === true && m.params.config?.mcp_optional_startup_grace_ms === 10000)) return out({ id: m.id, error: { code: -32602, message: "thread config missing T3 settings" } });
      return ok({ thread: { id: m.params.threadId || "t1" } });
    case "turn/start": {
      const threadId = "t1";
      ok({ turn: { id: "u1", status: "inProgress", items: [] } });
      const text = m.params.input[0].text;
      const note = (method, params) => out({ method, params: { threadId, turnId: "u1", ...params } });
      setTimeout(() => {
        if (text === "FAIL") {
          note("error", { error: { message: "limit", codexErrorInfo: "usageLimitExceeded" }, willRetry: false });
          return note("turn/completed", { turn: { id: "u1", status: "failed", error: { message: "limit", codexErrorInfo: "usageLimitExceeded" }, items: [] } });
        }
        note("item/agentMessage/delta", { itemId: "a", delta: "hel" });
        note("item/agentMessage/delta", { itemId: "a", delta: "lo" });
        note("item/started", { item: { id: "c1", type: "mcpToolCall", server: "griffin", tool: "echo", arguments: { x: 1 }, status: "inProgress" } });
        note("item/completed", { item: { id: "c1", type: "mcpToolCall", server: "griffin", tool: "echo", arguments: { x: 1 }, status: "completed", result: { content: [{ type: "text", text: "hi" }] } } });
        note("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 7, reasoningOutputTokens: 0, totalTokens: 107 }, last: {} } });
        note("turn/completed", { turn: { id: "u1", status: "completed", items: [] } });
      }, 10);
      return;
    }
    case "account/logout": signedIn = false; return ok({});
    default: return out({ id: m.id, error: { code: -32601, message: `unknown ${m.method}` } });
  }
});
