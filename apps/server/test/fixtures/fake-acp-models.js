// A stand-in for an ACP agent that lists its models in the session/new answer (Kimi Code's shape).
import fs from "node:fs";
import readline from "node:readline";

// FAKE_ACP_AGY: agy's shape — families in «model», a «thought_level» option, the real levels as variants.
const agy = () => ({
  sessionId: "s1",
  models: {
    currentModelId: "gemini-4-neon-high",
    availableModels: ["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-high", "gemini-4-neon-xhigh", "gemini-4-carbon-low", "gemini-4-carbon-high"].map((modelId) => ({ modelId, name: modelId })),
  },
  configOptions: [
    { type: "select", id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }, { value: "gemini-4-carbon", name: "Gemini Carbon" }, { value: "gemini-pro-orchestrator", name: "Orchestrator" }] },
    { type: "select", id: "thought_level", category: "thought_level", currentValue: "high", options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })) },
  ],
});

const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const upd = (sessionId, update) => out({ method: "session/update", params: { sessionId, update } });

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const ok = (result) => out({ id: m.id, result });
  const no = (message) => out({ id: m.id, error: { code: -32000, message } });
  switch (m.method) {
    case "initialize":
      return ok({ protocolVersion: 1, agentInfo: { name: "fake", version: "1.0.0" }, authMethods: [], agentCapabilities: {} });
    case "authenticate":
      return ok({});
    case "session/new":
      if (process.env.FAKE_ACP_AUTH_REQUIRED) return no("Authentication required");
      if (process.env.FAKE_ACP_AGY) return ok(agy());
      return ok({
        sessionId: "s1",
        configOptions: [
          { type: "select", id: "mode", name: "Mode", category: "mode", currentValue: "agent", options: [{ value: "agent", name: "Agent" }] },
          {
            type: "select",
            id: "model",
            name: "Model",
            category: "model",
            currentValue: "kimi-k3.1-pro",
            options: [
              { value: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
              { value: "kimi-k3", name: "Kimi K3" },
            ],
          },
        ],
      });
    case "session/set_config_option":
      if (process.env.FAKE_ACP_LOG) fs.appendFileSync(process.env.FAKE_ACP_LOG, `${m.params.configId}=${m.params.value}\n`);
      return ok({});
    case "session/close":
    case "session/resume":
    case "session/set_model":
      return ok({});
    case "session/prompt":
      upd(m.params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } });
      return ok({ stopReason: "end_turn" });
    default:
      return no(`unknown ${m.method}`);
  }
});
