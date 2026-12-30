import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { redactForModel } from "./isolation.mjs";
import { maskText } from "../redact.mjs";
import { toolReadOnly } from "../worker-tools.mjs";
import { BASH_BACKGROUND_HINT } from "./local-tools.mjs";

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
export const PROXY_CORE_TOOLS = ["repo_read", "repo_list", "repo_search", "repo_edit", "repo_write", "repo_git", "knowledge_list", "ask_owner", "tool_output_read"];

export function searchTools(entries, query, limit = 8) {
  const raw = String(query || "").trim();
  const selectMatch = /^select\s*:\s*(.+)$/i.exec(raw);
  if (selectMatch) {
    const wanted = selectMatch[1]
      .split(",")
      .map((item) => item.trim().toLowerCase().replace(/^mcp__[^_]+__/, ""))
      .filter(Boolean);
    if (wanted.length) {
      const exact = [];
      const seen = new Set();
      for (const w of wanted) {
        const bare = w.replace(/^griffin_/, "");
        for (const [name, def] of entries) {
          const key = name.toLowerCase();
          if (key === w || key === bare) {
            if (!seen.has(name)) {
              seen.add(name);
              exact.push({ name, description: def.description || name, inputSchema: def.inputSchema || { type: "object", properties: {} } });
            }
          }
        }
      }
      if (exact.length) return exact.slice(0, Math.max(limit, wanted.length));
    }
  }
  const words = raw.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  const scored = entries.map(([name, def]) => {
    const hay = `${name} ${def.description || ""}`.toLowerCase();
    return [words.length ? words.filter((w) => hay.includes(w)).length : 1, name, def];
  });
  return scored.filter(([n]) => n > 0).sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1])).slice(0, limit).map(([, name, def]) => ({ name, description: def.description || name, inputSchema: def.inputSchema || { type: "object", properties: {} } }));
}

/** MCP annotations from the tool catalog (worker-tools.mjs toolReadOnly), never a guess from the name. */
export function toolAnnotations(name, def) {
  if (def?.annotations && typeof def.annotations === "object") return def.annotations;
  return toolReadOnly(name, def) ? { readOnlyHint: true, destructiveHint: false, openWorldHint: false } : { readOnlyHint: false };
}

/**
 * A JSON schema Gemini's function declarations accept (Antigravity crashed the whole turn on
 * mikrotik_print.where's `enum: [""]` and jobs_create.deliverTo's union): no empty/null enum values,
 * one type instead of a type list, the first non-null branch of anyOf/oneOf, no allOf/const/$schema.
 */
export function geminiSafeSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiSafeSchema);
  if (!schema || typeof schema !== "object") return schema;
  const union = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (union) {
    const { anyOf, oneOf, ...rest } = schema;
    const branch = union.find((s) => s && typeof s === "object" && s.type !== "null") || { type: "string" };
    return geminiSafeSchema({ ...branch, ...rest, ...(rest.description || branch.description ? { description: rest.description || branch.description } : {}) });
  }
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "$schema" || k === "const" || k === "allOf" || k === "$ref" || k === "definitions" || k === "$defs") continue;
    if (k === "type" && Array.isArray(v)) out.type = v.find((t) => t !== "null") || "string";
    else if (k === "enum") {
      const values = (Array.isArray(v) ? v : []).filter((x) => x != null && String(x) !== "");
      if (values.length) out.enum = values;
    } else if (k === "properties" && v && typeof v === "object") out.properties = Object.fromEntries(Object.entries(v).map(([n, s]) => [n, geminiSafeSchema(s)]));
    else if (k === "items") out.items = geminiSafeSchema(Array.isArray(v) ? v[0] : v);
    else if (k === "additionalProperties" && v && typeof v === "object") out.additionalProperties = geminiSafeSchema(v);
    else out[k] = v;
  }
  // Gemini takes enum only on strings.
  if (out.enum) {
    out.enum = out.enum.map(String);
    out.type = "string";
  }
  if (Array.isArray(out.required) && out.properties) out.required = out.required.filter((n) => n in out.properties);
  return out;
}

const PERSON_WAIT_TOOLS = new Set(["ask_owner", "ask_requester", "request_full_access"]);
// Tools that wait for another agent's answer: cut the same way, and the answer handed over the same way.
const AGENT_WAIT_TOOLS = new Set(["ask_agent", "consult"]);
export const stillRunning = (name, ms) =>
  `${name} is still running after ${Math.round(ms / 1000)} s, and this engine ends a tool call before it can finish, so its result will not reach you. It keeps running: check what it changes before you run it again.`;
export const PERSON_WAIT_EARLY =
  "The question is shown to the person and stays open. Their answer will come to you as the next message in this chat. Do not ask it again: say in one line what you are waiting for and end this turn now.";
export const AGENT_WAIT_EARLY =
  "The other agent is still working on it. Its answer will come to you as the next message in this chat. Do not ask it again: finish what does not depend on it, then say in one line what you are waiting for and end this turn.";

export async function startIsolatedMcpServer(isolatedTools, { proxy = null, schema = null, waitLimitMs = 0, redact = true } = {}) {
  const shapeSchema = schema === "gemini" ? geminiSafeSchema : (s) => s;
  // An agent whose MCP client cuts a call at a fixed time (Kimi: 60 s) answered a third of its Bash calls
  // with a bare «MCP error -32001: Request timed out» (90/270, 2026-12-21): Bash's own limit is 120 s and
  // the agent was told so. There Bash stops before the cut and says why, and its listing names the limit.
  const bashCapMs = waitLimitMs > 0 ? Math.max(1_000, waitLimitMs - 5_000) : 0;
  const listedDef = (name, def) => {
    if (!bashCapMs || name.replace(/^griffin_/, "") !== "Bash") return def;
    const inputSchema = def.inputSchema || { type: "object", properties: {} };
    const timeout = { type: "integer", description: `Timeout in milliseconds (at most ${bashCapMs} on this engine)` };
    return {
      ...def,
      description: `${def.description || name} On this engine a command stops after ${bashCapMs / 1000} s: ${BASH_BACKGROUND_HINT}`,
      inputSchema: { ...inputSchema, properties: { ...inputSchema.properties, timeout } },
    };
  };
  const waits = []; // calls waiting for a person or another agent, answered early: { name, question, answer: Promise }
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
      const name = rawName.replace(/^griffin_/, "");
      if (bashCapMs && name === "Bash") args = { ...args, timeout: Math.min(Number(args?.timeout) || bashCapMs, bashCapMs) };
      const call = Promise.resolve(def.execute(args || {}));
      let running = call;
      // An agent whose own MCP client kills a call after a fixed time (Kimi: 60 s) never sees a person's
      // answer to ask_owner: the call is cut and the answer lands in a dead call. Answer it before then; the
      // question stays open (the run stays blocked on it) and the provider hands the answer to the agent as
      // its next prompt once its turn is over (takeWaits, acp-core.mjs).
      if (waitLimitMs > 0 && (PERSON_WAIT_TOOLS.has(name) || AGENT_WAIT_TOOLS.has(name))) {
        let timer;
        let early = false;
        const cut = new Promise((resolve) => (timer = setTimeout(() => {
          early = true;
          resolve(PERSON_WAIT_TOOLS.has(name) ? PERSON_WAIT_EARLY : AGENT_WAIT_EARLY);
        }, waitLimitMs)));
        running = Promise.race([call, cut]).finally(() => clearTimeout(timer));
        running.then(() => {
          if (early) waits.push({ name, question: String(args?.question || args?.request || args?.why || args?.reason || "").slice(0, 300), answer: call.catch((error) => ({ error: String(error?.message || error) })) });
        }, () => {});
      } else if (waitLimitMs > 0) {
        // Any other tool still running near the cut: say so, instead of the client's bare timeout.
        let timer;
        const cut = new Promise((resolve) => (timer = setTimeout(() => resolve(text(stillRunning(name, waitLimitMs), true)), waitLimitMs)));
        running = Promise.race([call, cut]).finally(() => clearTimeout(timer));
      }
      // redact: false on a trusted engine, which gets what Claude's in-process tools give (2026-12-29: on
      // Gemini/agy infisical_get answered «***», so a non-Claude chat could not use any secret). An isolated
      // engine keeps the mask (and its tools are masked by applyIsolatedToolPolicy as well).
      const result = await running;
      const redacted = redact ? redactForModel(result, maskText) : result;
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
      const listed = (core ? toolEntries.filter(([name]) => core.has(name)) : toolEntries).map(([name, def]) => [name, listedDef(name, def)]);
      const tools = listed.map(([name, def]) => ({
        name,
        description: def.description || name,
        inputSchema: shapeSchema(def.inputSchema || { type: "object", properties: {} }),
        annotations: toolAnnotations(name, def),
      }));
      if (core) {
        // The names of every tool behind the proxy ride in tool_search's description: the agent knows what
        // exists without a search that might miss (a Persian query, a synonym) and hiding it for good.
        const hidden = toolEntries.map(([name]) => name).filter((name) => !core.has(name));
        const searchHelp = `Find other tools by what they do. Returns their names, descriptions and input schemas; run one with tool_call.${hidden.length ? ` Tools available this way: ${hidden.join(", ")}.` : ""}`;
        tools.push(
          { name: PROXY_TOOL_SEARCH, description: searchHelp, inputSchema: { type: "object", properties: { query: { type: "string", description: "words about what you need, or a tool's exact name" } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
          { name: PROXY_TOOL_CALL, description: "Run a tool found with tool_search by its exact name.", inputSchema: { type: "object", properties: { name: { type: "string" }, arguments: { type: "object" } }, required: ["name"] }, annotations: { readOnlyHint: false } },
        );
      }
      return reply({ result: { tools } });
    }
    if (msg.method === "tools/call") {
      const rawName = String(msg.params?.name || "");
      const args = msg.params?.arguments || {};
      if (core && rawName === PROXY_TOOL_SEARCH) {
        const found = searchTools(toolEntries, args.query).map((t) => ({ ...t, inputSchema: shapeSchema(t.inputSchema) }));
        return reply({ result: text(JSON.stringify(found, null, 1)) });
      }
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
    /** The person-waiting calls answered early, handed over once (each: { name, question, answer: Promise }). */
    takeWaits: () => waits.splice(0, waits.length),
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

export async function openMcpTurn({ root, chatId, sessionId, tools, proxy = null, restartLegacy = false, schema = null, waitLimitMs = 0, redact = true }) {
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
      server = await startIsolatedMcpServer(tools, { proxy, schema, waitLimitMs, redact });
      fs.writeFileSync(state, JSON.stringify({ port: server.port, token: server.token }), { flag: "wx", mode: 0o600 });
    }
    return {
      command: server ? [process.execPath, bridge, state] : null,
      newSession,
      takeWaits: () => server?.takeWaits() || [],
      remember: (nativeId) => { if (nativeId) writeBinding(bindingPath(directory, nativeId), binding); },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
