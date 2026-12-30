// A stand-in for `codex app-server` (JSON-RPC on stdio) with just the methods codex-cli.mjs uses.
import readline from "node:readline";
const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
let signedIn = process.env.FAKE_CODEX_SIGNED_IN === "1";
let lastConfig = null;
const waiting = new Map(); // server request id -> fn(result)
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method && waiting.has(m.id)) {
    const fn = waiting.get(m.id);
    waiting.delete(m.id);
    return fn(m.result);
  }
  if (m.id === undefined) return;
  const ok = (result) => out({ id: m.id, result });
  switch (m.method) {
    case "initialize": return process.env.FAKE_ALREADY_INIT === "1" ? out({ id: m.id, error: { code: -32600, message: "Already initialized" } }) : ok({ userAgent: "fake", codexHome: process.env.CODEX_HOME });
    case "account/read": return ok({ account: signedIn ? { type: "chatgpt", email: "a@b.c", planType: "plus" } : null, requiresOpenaiAuth: !signedIn });
    case "account/login/start":
      // Browser sign-in: the real codex then waits for the redirect on 127.0.0.1:1455; the test plays that part.
      if (m.params?.type === "chatgpt") return ok({ type: "chatgpt", loginId: "L2", authUrl: `https://auth.openai.com/oauth/authorize?state=s1&redirect_uri=${encodeURIComponent(process.env.FAKE_CALLBACK || "http://127.0.0.1:1455/auth/callback")}` });
      ok({ type: "chatgptDeviceCode", loginId: "L1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" });
      // The sign-in lands but codex never sends «login completed».
      if (process.env.FAKE_SILENT_LOGIN === "1") return setTimeout(() => { signedIn = true; }, 30);
      return setTimeout(() => { signedIn = true; out({ method: "account/login/completed", params: { loginId: "L1", success: true, error: null } }); }, 30);
    case "model/list": return ok({ data: [{ id: "gpt-x", displayName: "GPT X", hidden: false }] });
    case "thread/start": case "thread/resume":
      if (process.env.FAKE_GUARDED && (m.params.sandbox !== "read-only" || m.params.config?.["features.shell_tool"] !== false || !m.params.config?.mcp_servers?.griffin))
        return out({ id: m.id, error: { code: -32602, message: "missing guarded MCP access" } });
      if (process.env.FAKE_WEDGE === "1") return; // never answers: a wedged app-server
      if (process.env.FAKE_EXPECT_SANDBOX && m.params.sandbox !== process.env.FAKE_EXPECT_SANDBOX) return out({ id: m.id, error: { code: -32600, message: `sandbox ${m.params.sandbox}, expected ${process.env.FAKE_EXPECT_SANDBOX}` } });
      if (m.method === "thread/resume" && m.params.threadId === "gone") return out({ id: m.id, error: { code: -32600, message: "thread not found: gone" } });
      if (m.method === "thread/resume" && m.params.threadId === "busy") return out({ id: m.id, error: { code: -32600, message: "thread busy: this thread already has an active writer" } });
      process.stderr.write(`CFG ${JSON.stringify({ sandbox: m.params.sandbox, approvalPolicy: m.params.approvalPolicy, mcp: Boolean(m.params.config?.mcp_servers?.griffin), model: m.params.model })}\n`);
      if (process.env.FAKE_CHECK_CONFIG === "1" && !(m.params.config?.["features.concurrent_reasoning_summaries"] === true && m.params.config?.mcp_optional_startup_grace_ms === 10000)) return out({ id: m.id, error: { code: -32602, message: "thread config missing T3 settings" } });
      lastConfig = m.params.config || null;
      return ok({ thread: { id: m.params.threadId || "t1" } });
    case "turn/start": {
      const threadId = "t1";
      ok({ turn: { id: "u1", status: "inProgress", items: [] } });
      const text = m.params.input[0].text;
      const note = (method, params) => out({ method, params: { threadId, turnId: "u1", ...params } });
      const say = (delta) => {
        note("item/agentMessage/delta", { itemId: "a", delta });
        note("turn/completed", { turn: { id: "u1", status: "completed", items: [] } });
      };
      if (text.startsWith("INPUT")) return setTimeout(() => say(JSON.stringify(m.params.input.map((i) => (i.type === "image" ? { type: i.type, url: i.url.slice(0, 23) } : { type: i.type, text: i.text })))), 10);
      if (text === "SHOWCFG") return setTimeout(() => say(JSON.stringify(lastConfig?.["shell_environment_policy.set"] || null)), 10);
      if (text.startsWith("APPROVE:")) {
        // Codex's MCP tool approval: the item starts, then a request_user_input question with Allow / Cancel.
        const tool = text.slice(8);
        return setTimeout(() => {
          note("item/started", { item: { id: "c9", type: "mcpToolCall", server: "griffin", tool, arguments: {}, status: "inProgress" } });
          const rid = `srv-${tool}`;
          waiting.set(rid, (result) => say(`ANS:${JSON.stringify(result)}`));
          out({ id: rid, method: "item/tool/requestUserInput", params: { threadId, turnId: "u1", itemId: "c9", autoResolutionMs: null, questions: [{ id: "q1", header: "Approve", question: `Allow ${tool}?`, isOther: false, isSecret: false, options: [{ label: "Allow", description: "Run the tool and continue." }, { label: "Allow for this session", description: "" }, { label: "Cancel", description: "" }] }] } });
        }, 10);
      }
      setTimeout(() => {
        if (text === "LIMITTEXT") {
          note("error", { error: { message: "You’ve hit your usage limit. Upgrade to Pro or try again at 5:20 PM." }, willRetry: false });
          return note("turn/completed", { turn: { id: "u1", status: "failed", error: { message: "You’ve hit your usage limit. Upgrade to Pro or try again at 5:20 PM." }, items: [] } });
        }
        if (text === "FAIL") {
          note("error", { error: { message: "limit", codexErrorInfo: "usageLimitExceeded" }, willRetry: false });
          return note("turn/completed", { turn: { id: "u1", status: "failed", error: { message: "limit", codexErrorInfo: "usageLimitExceeded" }, items: [] } });
        }
        if (text === "SECOND_TURN") {
          // A turn on a thread that already used 900k: two requests of 120k context each, as Codex reports them
          // (the thread's running total, and the last request).
          note("item/agentMessage/delta", { itemId: "a", delta: "ok" });
          note("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 1_020_000, cachedInputTokens: 900_000, outputTokens: 5_100, totalTokens: 1_025_100 }, last: { inputTokens: 120_000, cachedInputTokens: 100_000, outputTokens: 100, totalTokens: 120_100 }, modelContextWindow: 272000 } });
          note("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 1_140_000, cachedInputTokens: 1_010_000, outputTokens: 5_300, totalTokens: 1_145_300 }, last: { inputTokens: 120_000, cachedInputTokens: 110_000, outputTokens: 200, totalTokens: 120_200 }, modelContextWindow: 272000 } });
          return note("turn/completed", { turn: { id: "u1", status: "completed", items: [] } });
        }
        note("item/agentMessage/delta", { itemId: "a", delta: "hel" });
        note("item/agentMessage/delta", { itemId: "a", delta: "lo" });
        note("item/started", { item: { id: "c1", type: "mcpToolCall", server: "griffin", tool: "echo", arguments: { x: 1 }, status: "inProgress" } });
        note("item/completed", { item: { id: "c1", type: "mcpToolCall", server: "griffin", tool: "echo", arguments: { x: 1 }, status: "completed", result: { content: [{ type: "text", text: "hi" }] } } });
        note("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 7, reasoningOutputTokens: 0, totalTokens: 107 }, last: {}, modelContextWindow: 272000 } });
        note("turn/completed", { turn: { id: "u1", status: "completed", items: [] } });
      }, 10);
      return;
    }
    case "account/logout": signedIn = false; return ok({});
    default: return out({ id: m.id, error: { code: -32601, message: `unknown ${m.method}` } });
  }
});
