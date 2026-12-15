import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { PROVIDER_OPENAI, SECURITY_TRUSTED } from "./ids.mjs";
import { openMcpTurn } from "./mcp-bridge.mjs";
import { applyIsolatedToolPolicy } from "./isolation.mjs";
import { genv } from "../env.mjs";
import { hardenedEnv } from "../claude-safety.mjs";
import { accountEgressEnv } from "../account-egress.mjs";
import { maskText } from "../redact.mjs";
import { createTurnGate, gateAgent, maxTurnsFromEnv } from "./turn-gate.mjs";

// The chat so far as plain text for a fresh session (same shape as the Claude provider's seed).
const ACP_SEED_MAX = 24_000;
export function acpSeedPrompt(turns, text) {
  const lines = (Array.isArray(turns) ? turns : [])
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .map((t) => `${t.role === "user" ? "User" : "You"}: ${t.content.trim()}`);
  let out = "";
  for (let i = lines.length - 1; i >= 0 && out.length + lines[i].length < ACP_SEED_MAX; i -= 1) out = `${lines[i]}\n\n${out}`;
  if (!out.trim()) return text;
  return `[This conversation started earlier; its session was lost, so here is the conversation so far. Continue from it — do not start over or say nothing has been asked.]\n${out.trim()}\n[End of earlier conversation. The new message follows.]\n\n${text}`;
}

// One Agent Client Protocol core for every agent that speaks ACP (JSON-RPC on the agent's stdio), the way
// T3 Code (pingdotgg/t3code, packages/provider-acp) has one adapter and a small «flavor» per agent. The
// agent's own program signs in, refreshes and talks to its backend; Griffin supplies prompts and its tools
// (an MCP bridge). A flavor (providers/agy-acp.mjs, providers/acp-agents.mjs) is a plain object:
//   key, label, plan, mode        names: «agy», «Antigravity», the account plan, the provider mode
//   stateDir                      <data>/<stateDir>/<id>/home is the account's HOME (one identity per account)
//   binary {env, name, fallbacks} how to find the program; installHint says how to get it
//   args(extra)                   argv of the ACP server («acp», plus --login for sign-in)
//   minVersion                    older runtimes are refused (agy serves other clients from 1.5.1)
//   authMethodId                  the ACP authenticate method that uses the cached sign-in
//   models, defaultModel          the picker's list (ACP does not always list them)
//   login {linkRe, ...}           terminal sign-in: a link on stdout, the pasted code on stdin
//   settle, proxyMinTools         when a turn is over, and when tools go through tool_search / tool_call
//   usage(u)                      PromptResponse.usage → {input, output, cacheRead, cacheWrite}
//   sessionMeta(rules, info)      the agent's own way to append a system prompt, if it has one
//   limitText, authText           how its errors read: a plan limit, a missing sign-in
//   watchPromptOutcome(ctx)       optional: an agent that hides a failed turn behind end_turn (Kimi's wire.jsonl)
//   normalizeUpdate(u)            optional: reshape one session/update of an agent that deviates

export const ACP_SETTLE = { debounceMs: 3_000, quietLimitMs: 120_000, unlearnedLimitMs: 15_000, pollMs: 100, now: () => Date.now() };
const REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_LIMIT_TEXT = /quota|rate.?limit|RESOURCE_EXHAUSTED|\b429\b|exhausted/i;
const DEFAULT_AUTH_TEXT = /authentication required|not signed in|unauthenticated|\b401\b|login/i;

/** Where the flavor's account `id` keeps its state: <data>/<stateDir>/<id>/home (the agent's HOME). */
export const acpDirs = (flavor, id, env = process.env) => {
  const root = path.join(genv("DATA", "/data", env), flavor.stateDir, String(id));
  return { root, home: path.join(root, "home") };
};
const ensureDirs = (flavor, id, env) => {
  const d = acpDirs(flavor, id, env);
  for (const dir of [d.root, d.home]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
};

export function resolveAcpBinary(flavor, { customBin = "", env = process.env } = {}) {
  const b = flavor.binary || {};
  for (const candidate of [customBin, b.env ? env?.[b.env] : "", ...(b.fallbacks || [])]) if (candidate && fs.existsSync(candidate)) return candidate;
  return b.name || flavor.key;
}

// Per-account HOME, pinned exit and clock, telemetry off.
export function acpEnv(flavor, id, egress = null, env = process.env) {
  const d = acpDirs(flavor, id, env);
  return hardenedEnv(accountEgressEnv({ ...env, HOME: d.home, ...(flavor.env || {}) }, egress), { telemetry: false });
}

export const versionAtLeast = (version, min) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(version || ""));
  if (!m || !min) return true; // unknown: let the runtime answer
  for (let i = 0; i < 3; i++) if (Number(m[i + 1]) !== min[i]) return Number(m[i + 1]) > min[i];
  return true;
};

const notSignedIn = (flavor) => flavor.notSignedIn || `این حساب هنوز وارد نشده؛ «ورود» ${flavor.label} را بزنید.`;
const authError = (flavor) => Object.assign(new Error(notSignedIn(flavor)), { code: "auth" });

/** JSON-RPC over the stdio of one ACP agent; restarts on the next call after it exits. */
export function createAcpConnection({ flavor, bin, env, args, prepare = () => {}, spawnImpl = nodeSpawn, requestTimeoutMs = REQUEST_TIMEOUT_MS, onRequest }) {
  let child = null;
  let ready = null;
  let nextId = 0;
  let agentInfo = null;
  let authMethods = [];
  let stderrTail = "";
  const pending = new Map();
  const listeners = new Set();
  const write = (msg) => child?.stdin.write(`${JSON.stringify(msg)}\n`);

  function start(runEnv) {
    const proc = spawnImpl(bin, args, { env: runEnv, stdio: ["pipe", "pipe", "pipe"] });
    child = proc;
    proc.stderr?.on("data", (c) => (stderrTail = (stderrTail + String(c || "")).slice(-4_000)));
    readline.createInterface({ input: proc.stdout, crlfDelay: Infinity }).on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id !== undefined && !msg.method) {
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(String(msg.error.message || `${flavor.key} error`)), { rpc: msg.error }));
        else p.resolve(msg.result);
      } else if (msg.id !== undefined && msg.method) {
        Promise.resolve(onRequest ? onRequest(msg) : {})
          .catch((e) => ({ __error: String(e?.message || e) }))
          .then((result) => (result?.__error ? write({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: result.__error } }) : write({ jsonrpc: "2.0", id: msg.id, result })));
      } else if (msg.method) {
        for (const fn of listeners) fn(msg);
      }
    });
    const gone = (error) => {
      if (child !== proc) return;
      child = null;
      ready = null;
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    };
    proc.once("error", (e) => gone(e?.code === "ENOENT" ? Object.assign(new Error(`باینری ${flavor.binary?.name || flavor.key} نصب نیست؛ ${flavor.installHint || "آن را نصب کنید"}`), { code: "engine_unavailable" }) : e));
    proc.once("close", (code) => gone(new Error(`${flavor.key} acp exited (${code})${stderrTail ? `: ${stderrTail.trim().slice(-300)}` : ""}`)));
  }

  function request(method, params, timeoutMs = requestTimeoutMs) {
    if (!child) return Promise.reject(new Error(`${flavor.key} acp is not running`));
    const rid = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => (pending.delete(rid), reject(new Error(`${flavor.key} ${method} did not answer in ${Math.round(timeoutMs / 1000)}s`))), timeoutMs) : null;
      timer?.unref?.();
      pending.set(rid, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      write({ jsonrpc: "2.0", id: rid, method, params });
    });
  }

  async function ensure() {
    if (!ready) {
      prepare();
      start(env);
      ready = request("initialize", {
        protocolVersion: 1,
        // The agent keeps its own file and terminal tools: advertising writes would swap its diff edits for whole-file client edits.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "griffin", title: "Griffin", version: "1" },
      })
        .then((r) => {
          agentInfo = r?.agentInfo || null;
          authMethods = Array.isArray(r?.authMethods) ? r.authMethods : [];
          if (!versionAtLeast(agentInfo?.version, flavor.minVersion)) throw Object.assign(new Error(`${flavor.key} ${agentInfo?.version} is too old; ${flavor.minVersion.join(".")} or newer is needed`), { code: "engine_unavailable" });
          return r;
        })
        .catch((e) => {
          ready = null;
          try { child?.kill("SIGKILL"); } catch {}
          child = null;
          throw e;
        });
    }
    return ready;
  }

  return {
    ensure,
    request: async (method, params, timeoutMs) => (await ensure(), request(method, params, timeoutMs)),
    notify: (method, params) => write({ jsonrpc: "2.0", method, params }),
    onNotification(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stop() {
      const proc = child;
      child = null;
      ready = null;
      try { proc?.kill("SIGTERM"); } catch {}
    },
    get agentInfo() {
      return agentInfo;
    },
    // What the agent offers at initialize: {id, name, type?: "terminal"|"env_var"|undefined (agent-managed), …}.
    get authMethods() {
      return authMethods;
    },
  };
}

// The ACP authenticate method that uses the sign-in the agent already holds: the flavor's own, else the
// agent's first agent-managed one. None = the agent needs no authenticate call (its terminal or env sign-in,
// or no sign-in at all, shows up as an error at session/new).
export const authMethodOf = (flavor, conn) => flavor.authMethodId || conn.authMethods.find((m) => !m.type || m.type === "agent")?.id || "";

// ------------------------------------------------------------ permissions

// An ACP permission request lists options ({optionId, kind: allow_once|allow_always|reject_once|reject_always}).
// A trusted engine may use the agent's own tools like Claude Code does; an isolated one only Griffin's bridge.
export function permissionOutcome(req, { trusted }) {
  const options = req?.params?.options || [];
  const call = req?.params?.toolCall || {};
  const ours = /griffin/i.test(`${call.title || ""} ${call.kind || ""} ${JSON.stringify(call.rawInput || {}).slice(0, 200)} ${call._meta ? JSON.stringify(call._meta).slice(0, 200) : ""}`);
  const wantAllow = trusted || ours;
  const pick = (kinds) => options.find((o) => kinds.includes(o.kind));
  const chosen = wantAllow ? pick(["allow_once", "allow_always"]) : pick(["reject_once", "reject_always"]);
  return chosen ? { outcome: { outcome: "selected", optionId: chosen.optionId } } : { outcome: { outcome: "cancelled" } };
}

const connections = new Map(); // "<flavor>/<id>" -> { fingerprint, conn }
export function connectionFor(flavor, id, { bin, egress = null, spawnImpl, env = process.env, trusted = true } = {}) {
  const key = `${flavor.key}/${id}`;
  const fingerprint = JSON.stringify([bin, acpDirs(flavor, id, env).root, egress?.proxyUrl || "", egress?.timezone || "", trusted]);
  const cur = connections.get(key);
  if (cur && cur.fingerprint === fingerprint) return cur.conn;
  cur?.conn.stop();
  const conn = createAcpConnection({
    flavor,
    bin,
    env: acpEnv(flavor, id, egress, env),
    args: flavor.args([]),
    prepare: () => ensureDirs(flavor, id, env),
    spawnImpl,
    onRequest: (req) => (req.method === "session/request_permission" ? permissionOutcome(req, { trusted }) : {}),
  });
  connections.set(key, { fingerprint, conn });
  return conn;
}
export const stopConnection = (flavor, id) => {
  const key = `${typeof flavor === "string" ? flavor : flavor.key}/${id}`;
  connections.get(key)?.conn.stop();
  connections.delete(key);
};
/**
 * Drop one account's whole state folder (its HOME holds the agent's sign-in). Removing an engine must do
 * this, or an account made again under the same id silently inherits the old login (owner 2026-12-03: he
 * deleted his Kimi accounts, made one, and it was already «signed in»).
 */
export function removeAcpState(flavor, id, env = process.env) {
  stopConnection(flavor, id);
  fs.rmSync(acpDirs(flavor, id, env).root, { recursive: true, force: true });
}

// ------------------------------------------------------------ when a turn is over
// Ported from T3 Code (provider-acp adapter, the Antigravity flavor): an agent may settle session/prompt
// early. Its replies end with a usage_update, and a tool it started may run on past the prompt and report
// by itself. The turn is over after a short quiet (3 s); while a reply is open or a tool is running, only
// after a long one (2 min), so a command that never reports cannot hold it forever.

export function newSettleWatch(now = () => Date.now()) {
  let lastAt = now();
  let replyOpen = false;
  let sawUsageUpdate = false;
  const running = new Set();
  return {
    seen(u) {
      lastAt = now();
      switch (u?.sessionUpdate) {
        case "agent_message_chunk":
        case "agent_thought_chunk":
          replyOpen = true;
          break;
        case "usage_update":
          replyOpen = false;
          sawUsageUpdate = true;
          break;
        case "tool_call":
          if (u.status !== "completed" && u.status !== "failed") running.add(u.toolCallId);
          break;
        case "tool_call_update":
          if (u.status === "completed" || u.status === "failed") running.delete(u.toolCallId);
          break;
      }
    },
    // Until a usage_update has been seen on this session, an «open reply» is only a guess: wait a shorter time.
    holdMs: ({ debounceMs, quietLimitMs, unlearnedLimitMs }) => (running.size ? quietLimitMs : replyOpen ? (sawUsageUpdate ? quietLimitMs : unlearnedLimitMs) : debounceMs),
    quietFor: () => now() - lastAt,
    async settled(opts = {}) {
      const o = { ...ACP_SETTLE, ...opts };
      while (!o.cancelled?.() && this.quietFor() < this.holdMs(o)) await new Promise((r) => setTimeout(r, o.pollMs));
    },
  };
}

// The default reading of PromptResponse.usage: inputTokens leave out cachedReadTokens, outputTokens include
// thoughts (agy 1.5+, T3's geminiPromptUsage). A flavor with another reading sets its own usage(u).
export function promptUsage(u) {
  if (!u || typeof u !== "object") return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const usage = { input: n(u.inputTokens), output: n(u.outputTokens), cacheRead: n(u.cachedReadTokens), cacheWrite: 0 };
  return usage.input || usage.output || usage.cacheRead ? usage : null;
}

// ------------------------------------------------------------ sign-in (a terminal login)

/**
 * `<program> acp --login`-style sign-in: the program prints a link, the person signs in elsewhere and
 * pastes the code (or the page address) back, the program exits 0. flavor.login = { linkRe, name?, hint? }.
 */
export function createAcpAuth(flavor, { dataDir = "", binary = "", egressOf = () => null, spawnImpl = nodeSpawn, env = process.env, now = () => Date.now(), onConnected = () => {}, memory = null } = {}) {
  // memory = { get(id) -> truthy|null, set(id, signedIn: boolean) }: the last answer survives a restart. Without it
  // every restart (installs restart this server several times a day) began «not signed in» until the first probe
  // finished ~10 s later, and a chat pinned on Kimi Code was sent to another engine meanwhile («Kimi Code کلید ندارد»).
  const flows = new Map(); // id -> { status, url, error, proc, expiresAt }
  const runEnv = { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) };
  const signedIn = new Map(); // id -> { value, at }
  const bin = () => resolveAcpBinary(flavor, { customBin: binary, env });
  const missing = `باینری ${flavor.binary?.name || flavor.key} نصب نیست؛ ${flavor.installHint || "آن را نصب کنید"}`;
  const readExtra = (id) => {
    try {
      const info = flavor.readIdentity?.(id, runEnv);
      return info && typeof info === "object" ? info : null;
    } catch {
      return null;
    }
  };

  async function probe(id) {
    const conn = connectionFor(flavor, id, { bin: bin(), egress: egressOf(id), spawnImpl, env: runEnv });
    try {
      await conn.ensure();
      const methodId = authMethodOf(flavor, conn);
      if (methodId) await conn.request("authenticate", { methodId });
      else {
        // An agent with only a terminal sign-in (Kimi Code) cannot be asked to authenticate: opening a session
        // is the check — «Authentication required» (-32000) means not signed in.
        try {
          const made = await conn.request("session/new", { cwd: os.tmpdir(), mcpServers: [] });
          if (made?.sessionId) conn.request("session/close", { sessionId: made.sessionId }).catch(() => {});
        } catch (error) {
          if (error?.rpc?.code === -32000 || /authentication required|not (logged|signed) in|log ?in/i.test(String(error?.message || ""))) throw error;
        }
      }
      const extra = readExtra(id);
      signedIn.set(id, { value: { email: extra?.email || null, plan: extra?.plan || null, method: flavor.mode }, at: now() });
      memory?.set(id, true);
    } catch (error) {
      // Only a refusal to sign in is a sign-out. A timeout or a failed start of the agent says nothing about the
      // login: keep what was known, and ask again at the next check.
      const refused = error?.rpc?.code === -32000 || /authentication required|not (logged|signed) in|log ?in|unauthor/i.test(String(error?.message || ""));
      const before = signedIn.get(id)?.value || null;
      signedIn.set(id, { value: refused ? null : before, at: now() });
      if (refused) memory?.set(id, false);
    }
    return signedIn.get(id).value;
  }

  const end = (flow, patch) => {
    Object.assign(flow, patch);
    try { flow.proc?.kill("SIGTERM"); } catch {}
  };

  return {
    async start(id) {
      this.cancel(id);
      ensureDirs(flavor, id, runEnv);
      stopConnection(flavor, id); // a running agent would not see the new sign-in
      // The flavor's own login, else the terminal method the agent advertises at initialize (ACP «terminal» auth:
      // its command, or the agent's own program with its args).
      let login = flavor.login;
      let runBin = bin();
      let runArgs = login ? flavor.args(login.args || ["--login"]) : null;
      if (!login) {
        const c = connectionFor(flavor, id, { bin: bin(), egress: egressOf(id), spawnImpl, env: runEnv });
        await c.ensure();
        const m = c.authMethods.find((x) => x.type === "terminal");
        if (!m) throw new Error(`${flavor.label} ورود ترمینالی ندارد؛ یا قبلاً وارد شده یا با کلید (env) کار می‌کند.`);
        login = { linkRe: /https?:\/\/\S+/ };
        if (m.command) {
          runBin = m.command;
          runArgs = Array.isArray(m.args) ? m.args : [];
        } else runArgs = flavor.args(Array.isArray(m.args) ? m.args : []);
      }
      const proc = spawnImpl(runBin, runArgs, { env: acpEnv(flavor, id, egressOf(id), runEnv), stdio: ["pipe", "pipe", "pipe"] });
      const flow = { plan: flavor.plan, status: "pending", url: "", error: "", proc, expiresAt: now() + 15 * 60_000 };
      flows.set(id, flow);
      let out = "";
      let errText = "";
      const waitUrl = new Promise((resolve, reject) => {
        const look = (chunk) => {
          out += String(chunk || "");
          flow.output = out.slice(-600);
          const m = login.linkRe.exec(out);
          if (m && !flow.url) {
            flow.url = m[0].replace(/[)\].,]+$/, "");
            resolve();
          }
        };
        proc.stdout?.on("data", look);
        proc.stderr?.on("data", (c) => {
          errText += String(c || "");
          look(c);
        });
        proc.once("error", (e) => reject(e?.code === "ENOENT" ? new Error(missing) : e));
        // A program that is already signed in prints «Logged in to …» and exits 0 without a link (Kimi Code):
        // that is the sign-in, not a failure.
        proc.once("close", (code) => (code === 0 && !flow.url ? resolve() : reject(new Error(errText.trim().slice(-200) || `${flavor.key} لینک ورود نداد`))));
        setTimeout(() => reject(new Error(`${flavor.key} تا ۳۰ ثانیه لینک ورود نداد`)), 30_000).unref?.();
      });
      proc.once("close", (code) => {
        if (flows.get(id) !== flow || flow.status !== "pending") return;
        if (code === 0) {
          stopConnection(flavor, id);
          const extra = readExtra(id);
          if (extra) signedIn.set(id, { value: { email: extra.email || null, plan: extra.plan || null, method: flavor.mode }, at: 0 });
          else signedIn.delete(id);
          flow.status = "ready";
          // A probe made while the person was still signing in left an agent running that never saw the new
          // login (it answered «not signed in»): start a fresh one so the check and the first turn see it.
          probe(id).finally(() => {
            try { onConnected(id); } catch {}
          });
        } else {
          flow.status = "failed";
          flow.error = (errText.trim().split("\n").pop() || `ورود انجام نشد (${code})`).slice(0, 300);
        }
      });
      try {
        await waitUrl;
      } catch (e) {
        end(flow, { status: "failed", error: String(e?.message || e) });
        throw e;
      }
      return this.status(id);
    },
    // The pasted code, or the full address of the page the sign-in lands on: the program accepts either.
    async submit(id, input) {
      const flow = flows.get(id);
      if (!flow || flow.status !== "pending") throw new Error(`ورودی در جریان نیست؛ «ورود» ${flavor.label} را دوباره بزنید.`);
      if (now() >= flow.expiresAt) {
        end(flow, { status: "failed", error: "مهلت ورود تمام شد؛ دوباره شروع کنید." });
        throw new Error(flow.error);
      }
      const text = String(input || "").trim();
      if (!text) throw new Error("کد یا آدرس صفحهٔ بعد از ورود را بگذارید.");
      flow.proc.stdin.write(`${text}\n`);
      for (let i = 0; i < 150 && flow.status === "pending"; i++) await new Promise((r) => setTimeout(r, 100));
      if (flow.status === "failed") throw new Error(flow.error);
      return this.status(id);
    },
    status(id) {
      const flow = flows.get(id);
      if (!flow) return { status: "idle" };
      if (flow.status === "pending" && now() >= flow.expiresAt) end(flow, { status: "failed", error: "مهلت ورود تمام شد؛ دوباره شروع کنید." });
      return { plan: flavor.plan, status: flow.status, ...(flow.url ? { url: flow.url } : {}), ...(flow.output && !flow.url ? { output: flow.output } : {}), ...(flow.error ? { error: flow.error } : {}), expiresAt: flow.expiresAt };
    },
    identity(id) {
      if (!signedIn.has(id) && (memory?.get(id) || readExtra(id))) {
        const extra = readExtra(id);
        signedIn.set(id, { value: { email: extra?.email || null, plan: extra?.plan || null, method: flavor.mode }, at: 0 });
      }
      const cur = signedIn.get(id);
      if (!cur || now() - cur.at > (cur.value ? 10 * 60_000 : 60_000)) {
        signedIn.set(id, { value: cur?.value || null, at: now() });
        probe(id);
      }
      if (cur?.value && !cur.value.email) {
        const extra = readExtra(id);
        if (extra?.email) return { ...cur.value, email: extra.email };
      }
      return cur?.value || null;
    },
    probe,
    cancel(id) {
      const flow = flows.get(id);
      flows.delete(id);
      if (flow) end(flow, {});
    },
    async logout(id) {
      await connectionFor(flavor, id, { bin: bin(), egress: egressOf(id), spawnImpl, env: runEnv }).request("logout", {}).catch(() => {});
      await flavor.clearLogin?.(id, runEnv);
      stopConnection(flavor, id);
      signedIn.delete(id);
      memory?.set(id, false);
    },
    remove(id) {
      flows.delete(id);
      signedIn.delete(id);
      memory?.set(id, false);
      removeAcpState(flavor, id, runEnv);
    },
  };
}

// ------------------------------------------------------------ the provider

// ACP agents name a bridged tool "mcp__<server>__<tool>" (Kimi Code: mcp__griffin__http_check). The server is
// always ours, so the chat shows the plain tool name every other engine shows.
const plainToolName = (name) =>
  String(name || "tool")
    .replace(/^(?:Run |Call )?mcp__[A-Za-z0-9_-]+__/, "")
    .replace(/^(?:Run |Call )?mcp_griffin_[0-9a-f]{4,}_/i, "") || "tool";
const mcpTool = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: plainToolName(name), args: args && typeof args === "object" ? args : {} } });

// What the chat shows for an agent's tool call, in the names every other engine shows (owner 2026-12-07:
// Antigravity's rows read «Run mcp_griffin_85c278e9_tool_call» and «File ../workspace/…»). agy runs a
// bridged Griffin tool through its tool_call proxy ({ name, arguments }): the row is that real tool. The
// agent's own tools (kind read / edit / execute / search / fetch) get Claude's names and argument names.
const PROXY_CALL = /^(?:(?:Run|Call) )?(?:mcp__[A-Za-z0-9_-]+__|mcp_griffin_[0-9a-f]{4,}_)?tool_call$/i;
const PROXY_SEARCH = /^(?:(?:Run|Call) )?(?:mcp__[A-Za-z0-9_-]+__|mcp_griffin_[0-9a-f]{4,}_)?tool_search$/i;
const strip = (title, prefix) => String(title || "").replace(new RegExp(`^${prefix}\\s+`, "i"), "").trim();
const TURN_BUSY = /another turn is already in progress|turn (?:is )?already (?:running|in progress)/i;
export function toolView(u = {}, prev = null) {
  const title = String(u.title || prev?.title || "").trim();
  const kind = String(u.kind || prev?.kind || "");
  const raw = u.rawInput && typeof u.rawInput === "object" ? u.rawInput : prev?.raw && typeof prev.raw === "object" ? prev.raw : {};
  const loc = (Array.isArray(u.locations) ? u.locations : prev?.locations)?.[0]?.path;
  const base = { title, kind, raw, locations: u.locations || prev?.locations };
  if (PROXY_CALL.test(title) && typeof raw.name === "string" && raw.name) {
    const inner = raw.arguments ?? raw.args ?? raw.input;
    return { ...base, name: raw.name, args: inner && typeof inner === "object" ? inner : {} };
  }
  if (PROXY_SEARCH.test(title)) return { ...base, name: "tool_search", args: raw };
  if (/mcp_griffin_|mcp__/i.test(title) || kind === "mcp") return { ...base, name: plainToolName(title || kind), args: raw };
  const path = raw.path || raw.file_path || raw.filePath || loc || strip(title, "(?:File|Read|Edit|Write)");
  switch (kind) {
    case "execute":
      return { ...base, name: "Bash", args: { command: String(raw.command || raw.cmd || strip(title, "Run")), ...(raw.description ? { description: raw.description } : {}) } };
    case "read":
      return { ...base, name: "Read", args: { file_path: String(path) } };
    case "edit":
    case "delete":
    case "move":
      return { ...base, name: kind === "edit" ? "Edit" : kind === "delete" ? "Delete" : "Move", args: { ...raw, file_path: String(path) } };
    case "search":
      return { ...base, name: "Grep", args: { pattern: String(raw.pattern || raw.query || strip(title, "(?:Search|Grep)")), ...(raw.path ? { path: raw.path } : {}) } };
    case "fetch":
      return { ...base, name: "WebFetch", args: { url: String(raw.url || strip(title, "(?:Fetch|Get)")) } };
    default:
      return { ...base, name: plainToolName(title || kind), args: raw };
  }
}
const contentText = (content) =>
  maskText(
    (Array.isArray(content) ? content : [])
      .map((c) => (c?.content?.text ?? c?.text ?? (c?.type === "diff" ? `diff ${c.path || ""}` : "")) || "")
      .join("\n"),
  );
const toolResult = (u) => ({ status: u.status === "failed" ? "error" : "success", value: { content: [{ type: "text", text: contentText(u.content) }] } });

export function createAcpProvider(flavor, { id, defaultModel = flavor.defaultModel, binary = "", dataDir = "", egress = null, securityProfile = SECURITY_TRUSTED, spawnImpl, env = process.env, settle: settleOverride = {} } = {}) {
  const settleCfg = { ...ACP_SETTLE, ...settleOverride };
  const runEnv = { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) };
  const trusted = securityProfile === SECURITY_TRUSTED;
  const limitText = flavor.limitText || DEFAULT_LIMIT_TEXT;
  const authText = flavor.authText || DEFAULT_AUTH_TEXT;
  const usageOf = flavor.usage || promptUsage;
  const conn = () => connectionFor(flavor, id, { bin: resolveAcpBinary(flavor, { customBin: binary, env }), egress, spawnImpl, env: runEnv, trusted });

  async function signedIn() {
    try {
      const c = conn();
      await c.ensure();
      const methodId = authMethodOf(flavor, c);
      if (methodId) await c.request("authenticate", { methodId });
      return true;
    } catch (error) {
      const detail = String(error?.message || "");
      if (authText.test(detail) && !flavor.licenseText?.test(detail)) return false;
      throw error;
    }
  }

  // What the agent itself offered in its last session/new (Kimi Code lists its models as configOptions with
  // category «model»; the registry flavor has no static list). The static flavor.models still wins when set.
  let sessionModels = [];
  let sessionModel = "";
  const listModels = async () => {
    const staticModels = flavor.models || [];
    if (flavor.liveModels || (!staticModels.length && !sessionModels.length)) await readSessionModels();
    const listed = sessionModels.length && flavor.liveModels ? sessionModels : staticModels.length ? staticModels : sessionModels;
    return listed.map((m) => ({ ...m, provider: PROVIDER_OPENAI }));
  };
  /** Open a throwaway session once and keep what the agent offers in it (the model list). */
  async function readSessionModels() {
    try {
      const c = conn();
      await c.ensure();
      const made = await c.request("session/new", { cwd: os.tmpdir(), mcpServers: [] });
      rememberSessionModels(made);
      if (made?.sessionId) c.request("session/close", { sessionId: made.sessionId }).catch(() => {});
    } catch (error) {
      if (flavor.liveModels) throw error;
    }
  }
  function rememberSessionModels(made) {
    const option = (Array.isArray(made?.configOptions) ? made.configOptions : []).find((o) => o?.category === "model" || o?.id === "model");
    const choices = option?.options ?? made?.models?.availableModels;
    if (Array.isArray(choices)) {
      sessionModels = choices.flatMap((o) => Array.isArray(o?.options) ? o.options : [o])
        .map((o) => ({ id: String(o?.value ?? o?.modelId ?? o?.id ?? ""), name: String(o?.name ?? o?.label ?? o?.value ?? o?.modelId ?? "") }))
        .filter((m) => m.id);
      sessionModel = String(option?.currentValue ?? option?.current_value ?? made?.models?.currentModelId ?? "");
    }
    return option;
  }

  async function health() {
    try {
      return (await signedIn()) ? { ok: true, status: 200, mode: flavor.mode } : { ok: false, status: 401, error: "not_signed_in", mode: flavor.mode };
    } catch (error) {
      const detail = String(error?.message || error);
      return { ok: false, error: detail, mode: flavor.mode, ...(flavor.licenseText?.test(detail) ? { status: 401 } : {}) };
    }
  }

  const turnGate = createTurnGate(maxTurnsFromEnv(env));
  function makeAgent(initialSessionId, options = {}) {
    let sessionId = initialSessionId ? String(initialSessionId) : null;
    const fallbackId = sessionId || randomUUID();
    return {
      get agentId() {
        return sessionId || fallbackId;
      },
      async send(message, sendOptions = {}) {
        let settle;
        let settled = false;
        const done = new Promise((resolve) => (settle = resolve));
        const finish = (result) => {
          if (settled) return;
          settled = true;
          settle(result);
        };
        let cancelled = false;
        let mcp = null;
        const run = {
          id: randomUUID(),
          supports: (cap) => cap === "cancel",
          async cancel() {
            cancelled = true;
            mcp?.close().catch(() => {});
            if (sessionId) conn().notify("session/cancel", { sessionId });
            else finish({ status: "cancelled" });
          },
          wait: () => done,
        };
        const emit = (update) => sendOptions.onDelta?.({ update });

        (async () => {
          let off = () => {};
          const calls = new Map();
          let sawThought = false;
          let pendingReply = "";
          let replyFlushed = typeof flavor.replyError !== "function";
          const flushPendingReply = () => {
            if (replyFlushed) return;
            replyFlushed = true;
            if (pendingReply) {
              emit({ type: "text-delta", text: pendingReply });
              pendingReply = "";
            }
          };
          const takeReplyError = (result = null) => {
            if (replyFlushed || !pendingReply) return null;
            const err = flavor.replyError(pendingReply, { sawThought, toolCalls: calls.size, result });
            if (!err) return null;
            pendingReply = "";
            replyFlushed = true;
            return err;
          };
          try {
            const c = conn();
            await c.ensure();
            if (!(await signedIn())) throw authError(flavor);
            // An isolated engine gets the isolated tool set (secrets, other systems and people withheld, results masked).
            const tools = trusted ? options.customTools || {} : applyIsolatedToolPolicy(options.customTools || {}, { mask: maskText });
            // Some agents expose a small core plus deferred tool_search / tool_call.
            const proxy = flavor.proxyMinTools != null && Object.keys(tools).length > flavor.proxyMinTools;
            mcp = await openMcpTurn({
              root: acpDirs(flavor, id, runEnv).root,
              chatId: options.chatId,
              sessionId,
              tools,
              proxy: proxy ? {} : null,
              restartLegacy: flavor.restartLegacyMcp === true,
            });
            if (cancelled) return finish({ status: "cancelled" });
            const mcpServers = mcp.command ? [{ name: "griffin", command: mcp.command[0], args: mcp.command.slice(1), env: [] }] : [];
            const rules = options.rules ? String(options.rules).trim() : "";
            const meta = rules && flavor.sessionMeta ? flavor.sessionMeta(rules, c.agentInfo) : null;
            const sessionParams = { cwd: options.cwd || process.cwd(), mcpServers, ...(meta ? { _meta: meta } : {}) };
            const resuming = Boolean(sessionId) && !mcp.newSession;
            const made = resuming
              ? await c.request("session/resume", { sessionId, ...sessionParams }).catch((resumeError) =>
                  c.request("session/load", { sessionId, ...sessionParams }).catch((loadError) => {
                    // Some agents implement resume only. Keep its real error if load is unsupported.
                    throw loadError.rpc?.code === -32601 ? resumeError : loadError;
                  }))
              : await c.request("session/new", sessionParams);
            if (!resuming) sessionId = String(made?.sessionId || "");
            if (!sessionId) throw new Error(`${flavor.key} session did not start`);
            const modelOption = rememberSessionModels(made);
            mcp.remember(sessionId);
            sendOptions.onSessionId?.(sessionId);
            if (cancelled) return finish({ status: "cancelled" });
            const model = String(sendOptions.model?.id || options.model?.id || options.model || defaultModel || "");
            const applyModel = async () => {
              if (model && model !== "auto") {
                if (flavor.liveModels && modelOption?.id) {
                  if (model !== sessionModel) await c.request("session/set_config_option", { sessionId, configId: modelOption.id, value: model });
                } else {
                  await c.request("session/set_model", { sessionId, modelId: model }).catch(() => {});
                }
              }
            };
            await applyModel();

            const watch = newSettleWatch(settleCfg.now);
            // Silence watchdog state: when the agent last said anything, and the tools it started and has not finished.
            let lastSeenAt = Date.now();
            const openTools = new Set();
            const outcome = flavor.watchPromptOutcome ? await flavor.watchPromptOutcome({ sessionId, env: runEnv, id }) : null;
            off = c.onNotification((m) => {
              if (m.method !== "session/update" || m.params?.sessionId !== sessionId) return;
              const u = flavor.normalizeUpdate ? flavor.normalizeUpdate(m.params.update || {}) : m.params.update || {};
              watch.seen(u);
              lastSeenAt = Date.now();
              switch (u.sessionUpdate) {
                case "agent_message_chunk":
                  if (u.content?.type === "text") {
                    const chunk = String(u.content.text || "");
                    if (replyFlushed) emit({ type: "text-delta", text: chunk });
                    else {
                      pendingReply += chunk;
                      if (sawThought || calls.size > 0 || pendingReply.length > 500) flushPendingReply();
                    }
                  }
                  break;
                case "agent_thought_chunk":
                  if (u.content?.type === "text") {
                    const chunk = String(u.content.text || "");
                    if (chunk.trim()) {
                      sawThought = true;
                      flushPendingReply();
                    }
                    emit({ type: "thinking-delta", text: chunk });
                  }
                  break;
                case "tool_call": {
                  flushPendingReply();
                  const view = toolView(u);
                  calls.set(u.toolCallId, view);
                  if (u.status !== "completed" && u.status !== "failed") openTools.add(u.toolCallId);
                  emit({ type: "tool-call-started", callId: u.toolCallId, toolCall: mcpTool(view.name, view.args) });
                  if (u.status === "completed" || u.status === "failed") emit({ type: "tool-call-completed", callId: u.toolCallId, toolCall: { ...mcpTool(view.name, view.args), result: toolResult(u) } });
                  break;
                }
                case "tool_call_update":
                  if (u.status === "completed" || u.status === "failed") openTools.delete(u.toolCallId);
                  if ((u.status === "completed" || u.status === "failed") && calls.has(u.toolCallId)) {
                    // The update may carry what the first message lacked (the real input, the title).
                    const view = toolView(u, calls.get(u.toolCallId));
                    emit({ type: "tool-call-completed", callId: u.toolCallId, toolCall: { ...mcpTool(view.name, view.args), result: toolResult(u) } });
                  }
                  break;
              }
            });

            let text = typeof message === "string" ? message : String(message?.text || "");
            // A fresh session (account moved, session lost, rewind) knows nothing of the chat: seed it
            // with the earlier turns, as the Claude and OpenAI providers do (2026-12-08: moving to the
            // next Antigravity account lost the whole history).
            if (!resuming) text = acpSeedPrompt(options.seedMessages, text);
            // An agent that still holds the previous turn (Kimi Code: «Invalid request: another turn is already
            // in progress», 2026-12-08, the chat died) is asked to cancel it and the message goes again, twice at most.
            let result;
            // A stalled turn (Kimi 2026-12-12, again and again: the model stream through the proxy is cut half-way, the agent
            // waits for ever, no error, no cancel gets through): after STALL silent seconds with no tool running the agent
            // process is closed, the session resumed and told to carry on. Twice at most, then the turn ends with an error.
            const stallMs = settleCfg.stallMs ?? 180_000;
            const guarded = (request) =>
              stallMs <= 0
                ? request
                : new Promise((resolve, reject) => {
                    const tick = setInterval(() => {
                      if (!cancelled && openTools.size === 0 && Date.now() - lastSeenAt > stallMs) {
                        clearInterval(tick);
                        reject(Object.assign(new Error(`${flavor.key} went silent for ${Math.round(stallMs / 1000)} s`), { stalled: true }));
                      }
                    }, settleCfg.stallCheckMs ?? 5_000);
                    request.then((v) => (clearInterval(tick), resolve(v)), (e) => (clearInterval(tick), reject(e)));
                  });
            let stalls = 0;
            let promptText = text;
            for (let attempt = 0; ; attempt += 1) {
              try {
                result = await guarded(c.request("session/prompt", { sessionId, prompt: [{ type: "text", text: promptText }] }, 0));
                break;
              } catch (promptError) {
                if (promptError?.stalled && !cancelled && stalls < 2) {
                  stalls += 1;
                  attempt -= 1;
                  try { c.notify("session/cancel", { sessionId }); } catch {}
                  c.stop();
                  await c.ensure();
                  await c.request("session/resume", { sessionId, ...sessionParams }).catch(() => c.request("session/load", { sessionId, ...sessionParams }));
                  mcp.remember(sessionId);
                  await applyModel();
                  promptText = "(سیستم) اتصال مدل وسط کار قطع شد و ساکت ماند. همان کار را از همان‌جا ادامه بده؛ کارهایی را که انجام شده تکرار نکن.";
                  lastSeenAt = Date.now();
                  continue;
                }
                if (attempt >= 2 || cancelled || !TURN_BUSY.test(String(promptError?.message || promptError))) throw promptError;
                conn().notify("session/cancel", { sessionId });
                await new Promise((resolve) => setTimeout(resolve, settleCfg.busyRetryMs ?? 2000 * (attempt + 1)));
              }
            }
            const stop = String(result?.stopReason || "end_turn");
            if (stop === "cancelled" || cancelled) return finish({ status: "cancelled" });
            if (stop === "end_turn" || stop === "max_turn_requests") {
              const earlyErr = takeReplyError(result);
              if (earlyErr) return finish({ status: "error", error: earlyErr });
              if (pendingReply) flushPendingReply();
              if (flavor.settle !== false) await watch.settled({ ...settleCfg, ...(flavor.settle || {}), cancelled: () => cancelled });
              const lateErr = takeReplyError(result);
              if (lateErr) return finish({ status: "error", error: lateErr });
              flushPendingReply();
              // An agent that reports a failed turn as end_turn: its own log says what happened.
              const failure = outcome ? await outcome(result) : undefined;
              if (failure) return finish({ status: "error", error: failure });
              const usage = usageOf(result?.usage);
              if (usage) emit({ type: "turn-ended", usage });
              return finish(cancelled ? { status: "cancelled" } : { status: "finished" });
            }
            const stopErr = takeReplyError(result);
            if (stopErr) return finish({ status: "error", error: stopErr });
            flushPendingReply();
            return finish({ status: "error", error: { message: `${flavor.key} stopped: ${stop}` } });
          } catch (error) {
            const bufferedErr = takeReplyError();
            if (bufferedErr) {
              return finish({ status: cancelled ? "cancelled" : "error", error: bufferedErr });
            }
            if (!cancelled) flushPendingReply();
            const msg = String(error?.message || error);
            const sessionGone = sessionId && /^session not found(?:\s*:|\s*$)/i.test(msg.trim());
            const code = error?.code || (sessionGone ? "agent_not_found"
              : flavor.licenseText?.test(msg) ? "license_required"
              : limitText.test(msg) ? "plan_limit"
              : authText.test(msg) ? "auth" : null);
            finish({
              status: cancelled ? "cancelled" : "error",
              error: { message: msg, ...(code ? { code } : {}) },
            });
          } finally {
            off();
            if (mcp) await mcp.close().catch(() => {});
          }
        })();
        return run;
      },
    };
  }

  return {
    kind: PROVIDER_OPENAI,
    // The vendor's own program runs the turn: the OpenAI HTTP loop that nudges a promise never runs, so the runner must (follow-through.mjs).
    cli: true,
    securityProfile,
    mode: flavor.mode,
    refreshToolsPerTurn: true,
    plan: flavor.plan,
    defaultModel,
    listModels,
    health,
    create: (options = {}) => gateAgent(makeAgent(options.agentId || null, options), turnGate),
    resume: (agentId, options = {}) => gateAgent(makeAgent(agentId, options), turnGate),
    resetSession: () => {},
  };
}
