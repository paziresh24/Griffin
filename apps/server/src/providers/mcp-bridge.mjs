import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { redactForModel } from "./isolation.mjs";
import { maskText } from "../redact.mjs";

// A resuming agent may keep its original argv. The lease path stays bound to its session;
// its port and token live only as long as one turn.
export const MCP_BRIDGE_SOURCE = `import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
// Only a session-bound lease is valid. Old account-wide paths and port arguments must fail closed.
const [stateFile] = process.argv.slice(2);
const bound = stateFile && path.dirname(stateFile) === path.join(path.dirname(process.argv[1]), "mcp-sessions") && /^[0-9a-f-]{36}\\.lease$/.test(path.basename(stateFile));
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  let port, token;
  try {
    if (!bound) throw new Error("this tool connection must be rebound to its chat session");
    ({ port, token } = JSON.parse(fs.readFileSync(stateFile, "utf8")));
  } catch (error) {
    if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "mcp bridge state unreadable: " + String(error?.message || error) } }) + "\\n");
    return;
  }
  const endpoint = \`http://127.0.0.1:\${port}/mcp\`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: \`Bearer \${token}\` },
      body: JSON.stringify(msg),
    });
    if (res.status === 202 || msg.id === undefined) return;
    if (!res.ok) throw new Error("Griffin tool connection is closed (" + res.status + ")");
    const text = await res.text();
    if (text) process.stdout.write(text.trim() + "\\n");
  } catch (error) {
    if (msg.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(error?.message || error) } }) + "\\n");
    }
  }
});
`;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

// Proxy exposure (ported from T3 Code's «deferred-proxy»): an agent that freezes its tool list per turn
// (Antigravity) gets a small fixed core plus tool_search and tool_call instead of every tool, so a hundred
// tools do not ride along in every prompt. tool_search lists matching tools with their schemas; tool_call runs one.
export const PROXY_TOOL_SEARCH = "tool_search";
export const PROXY_TOOL_CALL = "tool_call";
export const PROXY_CORE_TOOLS = ["repo_read", "repo_list", "repo_search", "repo_edit", "repo_write", "repo_git", "knowledge_list", "ask_owner"];

export function searchTools(entries, query, limit = 8) {
  const words = String(query || "").toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
  const scored = entries.map(([name, def]) => {
    const hay = `${name} ${def.description || ""}`.toLowerCase();
    return [words.length ? words.filter((w) => hay.includes(w)).length : 1, name, def];
  });
  return scored.filter(([n]) => n > 0).sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1])).slice(0, limit).map(([, name, def]) => ({ name, description: def.description || name, inputSchema: def.inputSchema || { type: "object", properties: {} } }));
}

export async function startIsolatedMcpServer(isolatedTools, { proxy = null } = {}) {
  const token = randomBytes(24).toString("hex");
  let active = true;
  const toolEntries = Object.entries(isolatedTools || {}).filter(([, def]) => def && typeof def.execute === "function");
  const core = proxy ? new Set((proxy.core || PROXY_CORE_TOOLS).filter((n) => isolatedTools?.[n])) : null;
  const text = (t, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text", text: t }] });
  // One tool run, redacted: the direct call and tool_call share it.
  const runTool = async (rawName, args) => {
    const def = isolatedTools?.[rawName] || isolatedTools?.[rawName.replace(/^griffin_/, "")];
    if (!def || typeof def.execute !== "function") return text(`Unknown or withheld tool: ${rawName}`, true);
    try {
      const redacted = redactForModel(await def.execute(args || {}), maskText);
      if (redacted && typeof redacted === "object" && Array.isArray(redacted.content)) return redacted;
      return text(typeof redacted === "string" ? redacted : JSON.stringify(redacted ?? ""));
    } catch (error) {
      return text(maskText(String(error?.message || error)), true);
    }
  };
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (!active || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    let msg;
    try {
      msg = await readJsonBody(req);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!active) {
      res.writeHead(401).end();
      return;
    }
    const reply = (payload) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }));
    };
    if (msg.method === "notifications/initialized" || msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (msg.method === "initialize") {
      return reply({
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "griffin", version: "1.0.0" },
        },
      });
    }
    if (msg.method === "tools/list") {
      const listed = core ? toolEntries.filter(([name]) => core.has(name)) : toolEntries;
      const tools = listed.map(([name, def]) => ({ name, description: def.description || name, inputSchema: def.inputSchema || { type: "object", properties: {} } }));
      if (core) {
        tools.push(
          { name: PROXY_TOOL_SEARCH, description: "Find other tools by what they do. Returns their names, descriptions and input schemas; run one with tool_call.", inputSchema: { type: "object", properties: { query: { type: "string", description: "words about what you need" } } } },
          { name: PROXY_TOOL_CALL, description: "Run a tool found with tool_search by its exact name.", inputSchema: { type: "object", properties: { name: { type: "string" }, arguments: { type: "object" } }, required: ["name"] } },
        );
      }
      return reply({ result: { tools } });
    }
    if (msg.method === "tools/call") {
      const rawName = String(msg.params?.name || "");
      const args = msg.params?.arguments || {};
      if (core && rawName === PROXY_TOOL_SEARCH) return reply({ result: text(JSON.stringify(searchTools(toolEntries, args.query), null, 1)) });
      if (core && rawName === PROXY_TOOL_CALL) return reply({ result: await runTool(String(args.name || ""), args.arguments) });
      return reply({ result: await runTool(rawName, args) });
    }
    return reply({ result: {} });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  return {
    port: addr.port,
    token,
    close: () => {
      active = false;
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const activeLeases = new Set();
const digest = (value) => createHash("sha256").update(String(value)).digest("hex");
const bindingPath = (directory, sessionId) => path.join(directory, `${digest(sessionId)}.binding`);

function readBinding(file, owner) {
  let binding;
  try {
    binding = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  if (binding.owner !== owner || !/^[0-9a-f-]{36}$/.test(binding.id)) {
    throw new Error("Griffin MCP session belongs to another chat or its binding is invalid");
  }
  return binding;
}

function writeBinding(file, binding) {
  try {
    fs.writeFileSync(file, JSON.stringify(binding), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if (readBinding(file, binding.owner)?.id !== binding.id) {
      throw new Error("Griffin MCP session already has another binding");
    }
  }
}

export async function openMcpTurn({ root, chatId, sessionId, tools, proxy = null, restartLegacy = false }) {
  root = path.resolve(root);
  const directory = path.join(root, "mcp-sessions");
  const bridge = path.join(root, "mcp-bridge.mjs");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Old sessions can remember the account-wide path or legacy [port, token] argv.
  fs.rmSync(path.join(root, "mcp-bridge.json"), { force: true });
  const temporary = `${bridge}.${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, MCP_BRIDGE_SOURCE, { mode: 0o600 });
    fs.renameSync(temporary, bridge);
  } finally {
    fs.rmSync(temporary, { force: true });
  }

  const owner = digest(chatId || "");
  const file = sessionId ? bindingPath(directory, sessionId) : null;
  const previous = file && readBinding(file, owner);
  const newSession = Boolean(file && !previous && restartLegacy);
  const binding = previous || { owner, id: randomUUID() };
  if (file && !newSession) writeBinding(file, binding);
  const state = path.join(directory, `${binding.id}.lease`);
  if (activeLeases.has(state)) throw new Error("Griffin MCP session already has an active turn");
  activeLeases.add(state);
  let server = null;
  let closing;
  const close = () => {
    if (closing) return closing;
    closing = server?.close() || Promise.resolve();
    try {
      fs.rmSync(state, { force: true });
    } finally {
      activeLeases.delete(state);
    }
    return closing;
  };
  try {
    // Clear a stale lease left by a previous process even when this turn has zero tools.
    fs.rmSync(state, { force: true });
    if (Object.values(tools).some((tool) => typeof tool?.execute === "function")) {
      server = await startIsolatedMcpServer(tools, { proxy });
      fs.writeFileSync(state, JSON.stringify({ port: server.port, token: server.token }), { flag: "wx", mode: 0o600 });
    }
    return {
      command: server ? [process.execPath, bridge, state] : null,
      newSession,
      remember: (nativeId) => { if (nativeId) writeBinding(bindingPath(directory, nativeId), binding); },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
