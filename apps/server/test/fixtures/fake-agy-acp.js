// A stand-in for `agy acp`: just the ACP methods agy-acp.mjs uses.
import fs from "node:fs";
import http from "node:http";
import readline from "node:readline";
const argv = process.argv.slice(2);
const licenseError = "You do not have a valid license of this product. Please contact your administrator to request a license. (#3501)";
const defaultModels = [{ value: "new-flash", name: "New Flash" }, { value: "new-pro", name: "New Pro" }];
const models = process.env.FAKE_MODEL_OPTIONS ? JSON.parse(process.env.FAKE_MODEL_OPTIONS) : defaultModels;

if (argv.includes("--login") && process.env.FAKE_ALREADY_IN) {
  console.log("Logged in to managed:kimi-code.");
  process.exit(0);
} else if (argv.includes("--login")) {
  console.log("Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?x=1\n\nThen paste the authorization code:");
  readline.createInterface({ input: process.stdin }).once("line", (l) => process.exit(l.trim() === "good-code" ? 0 : (console.error("bad code"), 1)));
} else {
  const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  let signedIn = process.env.FAKE_SIGNED_IN === "1";
  const upd = (sessionId, update) => out({ method: "session/update", params: { sessionId, update } });
// agy hands out a fresh id per session; a fixed one would collide in the per-session MCP binding.
let sessions = 0;
  // The language server inside `agy acp`: a random port named in --log-file, answering the quota summary.
  const logAt = argv.indexOf("--log-file");
  if (logAt >= 0 && process.env.FAKE_QUOTA) {
    const server = http.createServer((req, res) => {
      const known = req.method === "POST" && req.url === "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary";
      res.writeHead(known ? 200 : 404, { "content-type": "application/json" });
      res.end(known ? process.env.FAKE_QUOTA : "");
    });
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      fs.writeFileSync(argv[logAt + 1], `I1222 server.go:1360] Language server listening on random port at 1 for HTTPS (gRPC)\nI1222 server.go:1368] Language server listening on random port at ${port} for HTTP\n`);
      start();
    });
    process.stdin.on("end", () => process.exit(0));
  } else start();
  function start() {
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.id === undefined) return;
    const ok = (result) => out({ id: m.id, result });
    const no = (message, code = -32000) => out({ id: m.id, error: { code, message } });
    switch (m.method) {
      case "initialize": return ok({ protocolVersion: 1, agentInfo: { name: "fake", version: process.env.FAKE_VERSION || "1.5.21" }, authMethods: process.env.FAKE_TERMINAL_AUTH ? [{ id: "login", name: "Log in", type: "terminal", args: ["--login"] }] : [], agentCapabilities: { ...(process.env.FAKE_NO_IMAGES ? {} : { promptCapabilities: { image: true, embeddedContext: true } }), _meta: { antigravity: { systemPrompt: { append: true } } } } });
      case "authenticate": return process.env.FAKE_LICENSE_AT === "authenticate" ? no(licenseError) : signedIn ? ok({}) : no("Authentication required");
      case "session/new": if (process.env.FAKE_NEW_NEEDS_AUTH && !signedIn) return no("Authentication required"); process.stderr.write(`NEW ${JSON.stringify({ mcp: m.params.mcpServers.map((s) => s.name), append: m.params._meta?.antigravity?.systemPrompt?.append })}\n`); return ok({ sessionId: `s1-${process.pid}-${++sessions}`, ...(process.env.FAKE_LIVE_MODELS ? { configOptions: [{ id: "model", category: "model", currentValue: models[0].value, options: models }] } : {}) });
      case "session/close": return ok({});
      case "session/resume":
        return process.env.FAKE_MISSING_SESSION ? no(`Session not found: ${m.params.sessionId}`) : ok({});
      case "session/load": return no("Method not found", -32601);
      case "session/set_model": return process.env.FAKE_LIVE_MODELS ? no("Use the model config option") : ok({});
      case "session/set_config_option":
        if (m.params.configId !== "model" || !models.some((model) => model.value === m.params.value)) return no("Unknown model choice");
        return ok({});
      case "session/prompt": {
        const sid = m.params.sessionId;
        const text = m.params.prompt[0].text;
        if (process.env.FAKE_LICENSE_AT === "prompt") return no(licenseError);
        if (text.startsWith("PICTURE")) {
          // Says what reached it: the content blocks' types (and mime types), and the text's tail.
          if (process.env.FAKE_REFUSE_PDF && m.params.prompt.some((b) => b.type === "resource")) return no("Invalid params: unsupported resource");
          const got = m.params.prompt.map((b) => (b.type === "image" ? `image:${b.mimeType}:${b.data}` : b.type === "resource" ? `pdf:${b.resource.mimeType}:${b.resource.blob}` : `text:${b.text.includes("cannot see pictures") || b.text.includes("cannot read them") ? "told" : "plain"}`)).join(",");
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: got } });
          return ok({ stopReason: "end_turn" });
        }
        if (process.env.FAKE_BLOCKED) return no("This service has been disabled in this account for violation of Terms of Service");
        if (process.env.FAKE_BLOCKED_TEXT) {
          upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n" } });
          return ok({ stopReason: "end_turn" });
        }
        if (process.env.FAKE_NO_EXECUTOR) {
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n" } });
          return ok({ stopReason: "end_turn" });
        }
        if (process.env.FAKE_CONTENT_BLOCKED) {
          upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Planning the answer." } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ agent executor error: generating and executing: A response attempt was blocked by content safety filters\nOutput retries exhausted after 4 attempts\n" } });
          return ok({ stopReason: "end_turn" });
        }
        if (process.env.FAKE_LICENSE_TEXT) {
          upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n⚠ ${licenseError}\n` } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "QUOTED_BLOCK") {
          upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "explaining error" } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The account error you quoted is: ⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product." } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "REPLYTHENSILENT") {
          // A whole answer, then the turn is never closed (agy 2026-12-28 after ask_owner).
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The merge request is open and its tests passed; waiting for your approval to merge." } });
          return;
        }
        if (process.env.FAKE_STALL_FILE) {
          // The first process takes the prompt and never answers (a cut model stream); the restarted one answers.
          if (!fs.existsSync(process.env.FAKE_STALL_FILE)) { fs.writeFileSync(process.env.FAKE_STALL_FILE, "1"); return; }
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `continued after: ${text.slice(0, 20)}` } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "BUSYONCE") {          // The agent still holds the previous turn for the first try; after session/cancel the next goes through.
          globalThis.__busy = (globalThis.__busy || 0) + 1;
          if (globalThis.__busy === 1) return no("Invalid request: another turn is already in progress");
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "second try" } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "BUSYWEDGED") {
          // The first session never lets go of its turn (Kimi after a restart: cancel does nothing); a new session answers.
          if (sessions <= 1) return no("Invalid request: another turn is already in progress");
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "fresh session" } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "BUSYALWAYS") return no("Invalid request: another turn is already in progress");
        if (text.includes("ECHOPROMPT")) {
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "IGNORECANCEL") return; // a turn session/cancel never ends (Kimi)
        if (text === "BAREPROXY") {
          // agy names the proxy row first and sends the real tool's arguments in a later update.
          upd(sid, { sessionUpdate: "tool_call", toolCallId: "p1", title: "Run mcp_griffin_tool_call", kind: "other", status: "pending", rawInput: {} });
          upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "p1", status: "in_progress", rawInput: { name: "http_check", arguments: { url: "https://x" } } });
          upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "p1", status: "completed", content: [] });
          upd(sid, { sessionUpdate: "usage_update", used: 1234, size: 262144, cost: { amount: 0.01, currency: "USD" } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "QUOTA") return no("RESOURCE_EXHAUSTED: quota exceeded");
        if (text === "FREE_LIMIT") return no("Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.", -32603);
        // Recorded 2026-12-21 (owner's chat): agy ends a long turn with its quota banner as one more message chunk.
        if (text === "BANNER_AFTER_TOOLS") {
          upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "checking" } });
          upd(sid, { sessionUpdate: "tool_call", toolCallId: "b1", title: "griffin echo", kind: "other", status: "in_progress", rawInput: {} });
          upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "b1", status: "completed", content: [] });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The build is still running." } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 142h6m47s.\n" } });
          return ok({ stopReason: "end_turn" });
        }
        // Recorded 2026-12-24: Google drops one model request in the middle of a turn; the next prompt in the same session works.
        if (text === "UPSTREAM" || text === "UPSTREAM_ALWAYS" || (/^\(سیستم\) درخواست مدل/.test(text) && globalThis.dropping)) {
          globalThis.dropping = text !== "UPSTREAM" && "always";
          upd(sid, { sessionUpdate: "tool_call", toolCallId: `u${Math.random()}`, title: "griffin echo", kind: "other", status: "completed", rawInput: {} });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n" } });
          return ok({ stopReason: "end_turn" });
        }
        if (/^\(سیستم\) درخواست مدل/.test(text)) {
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "carried on" } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "BANNER_INLINE") {
          upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Half an answer.\n\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h7m1s." } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "WARN_IN_ANSWER") {
          upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Steps:\n⚠ back up first" } });
          upd(sid, { sessionUpdate: "tool_call", toolCallId: "w1", title: "griffin echo", kind: "other", status: "completed", rawInput: {} });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ The rate limit of your API is 10 req/s; stay under it." } });
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " Then deploy." } });
          return ok({ stopReason: "end_turn" });
        }
        if (text === "LATE") {
          // agy settles session/prompt early: the reply and a running tool finish afterwards.
          upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "start " } });
          upd(sid, { sessionUpdate: "tool_call", toolCallId: "bg1", title: "run build", kind: "execute", status: "in_progress" });
          setTimeout(() => upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "bg1", status: "completed", content: [] }), 250);
          setTimeout(() => upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } }), 300);
          setTimeout(() => upd(sid, { sessionUpdate: "usage_update", used: 10, size: 100 }), 350);
          return ok({ stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 60, thoughtTokens: 5, totalTokens: 180 } });
        }
        if (text === "MCPNAME") {
          // Kimi-style names: the ACP agent prefixes a bridged tool with its MCP server.
          upd(sid, { sessionUpdate: "tool_call", toolCallId: "n1", title: "mcp__griffin__http_check", kind: "other", status: "in_progress", rawInput: { url: "https://x" } });
          upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "n1", status: "completed", content: [] });
          return ok({ stopReason: "end_turn" });
        }
        upd(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
        upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hel" } });
        upd(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } });
        upd(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "griffin echo", kind: "other", status: "in_progress", rawInput: { x: 1 } });
        upd(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hi" } }] });
        return ok({ stopReason: "end_turn" });
      }
      default: return no(`unknown ${m.method}`);
    }
  });
  }
}
