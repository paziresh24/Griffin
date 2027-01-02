import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { EFFORTS, PROVIDER_OPENAI, SECURITY_TRUSTED, clampEffort } from "./ids.mjs";
import { openMcpTurn } from "./mcp-bridge.mjs";
import { applyIsolatedToolPolicy, engineEnv } from "./isolation.mjs";
import { genv } from "../env.mjs";
import { hardenedEnv } from "../claude-safety.mjs";
import { accountEgressEnv } from "../account-egress.mjs";
import { maskText } from "../redact.mjs";
import { tr } from "../i18n.mjs";
import { createTurnGate, gateAgent, maxTurnsFromEnv } from "./turn-gate.mjs";
import { resetFromText } from "../plan-fallback.mjs";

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
// «Free usage limit reached … subscribe to OpenCode Go» (opencode over ACP) is a spent plan too: it stopped two
// chats on 2027-01-02 that never moved to another engine.
const DEFAULT_LIMIT_TEXT = /quota|rate.?limit|RESOURCE_EXHAUSTED|\b429\b|exhausted|usage limit|limit reached|insufficient (?:balance|credits)/i;
const DEFAULT_AUTH_TEXT = /authentication required|not signed in|unauthenticated|\b401\b|login/i;

// A plan-limit error that names its own reset («resets in 25m», «resets at 2026-…», «resets 14:00 UTC»)
// carries that time to the router, so the account waits for the real window, not a flat hour.
export function limitErrorWithReset(err) {
  if (err?.code !== "plan_limit" || err.resetsAt) return err;
  const at = resetFromText(err.message);
  return at ? { ...err, resetsAt: at } : err;
}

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

// Per-account HOME, pinned exit and clock, telemetry off; no server secret (isolation.mjs engineEnv).
export function acpEnv(flavor, id, egress = null, env = process.env) {
  const d = acpDirs(flavor, id, env);
  return hardenedEnv(accountEgressEnv({ ...engineEnv(env), HOME: d.home, ...(flavor.env || {}) }, egress), { telemetry: false });
}

export const versionAtLeast = (version, min) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(version || ""));
  if (!m || !min) return true; // unknown: let the runtime answer
  for (let i = 0; i < 3; i++) if (Number(m[i + 1]) !== min[i]) return Number(m[i + 1]) > min[i];
  return true;
};

const notSignedIn = (flavor) => (flavor.notSignedIn ? tr(flavor.notSignedIn) : tr("این حساب هنوز وارد نشده؛ «ورود» {label} را بزنید.", { label: flavor.label }));
const authError = (flavor) => Object.assign(new Error(notSignedIn(flavor)), { code: "auth" });

/** JSON-RPC over the stdio of one ACP agent; restarts on the next call after it exits. */
export function createAcpConnection({ flavor, bin, env, args, prepare = () => {}, spawnImpl = nodeSpawn, requestTimeoutMs = REQUEST_TIMEOUT_MS, onRequest }) {
  let child = null;
  let ready = null;
  let nextId = 0;
  let agentInfo = null;
  let promptCapabilities = {};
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
    proc.once("error", (e) => gone(e?.code === "ENOENT" ? Object.assign(new Error(tr("باینری {name} نصب نیست؛ {hint}", { name: flavor.binary?.name || flavor.key, hint: tr(flavor.installHint || "آن را نصب کنید") })), { code: "engine_unavailable" }) : e));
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
          promptCapabilities = r?.agentCapabilities?.promptCapabilities || {};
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
    // What the agent takes in a prompt besides text ({image, audio, embeddedContext}), from initialize.
    get promptCapabilities() {
      return promptCapabilities;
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

// One authenticate at a time per agent process. agy cancels an earlier call when a second arrives (-32800
// «Sign-in was cancelled»): a chat that started while the background sign-in check ran failed with it. Callers
// at the same moment share one call, and a cancelled one is asked once more.
const authInFlight = new WeakMap();
export function authenticateOnce(conn, methodId) {
  const cur = authInFlight.get(conn);
  if (cur) return cur;
  const call = conn
    .request("authenticate", { methodId })
    .catch((error) => (error?.rpc?.code === -32800 ? conn.request("authenticate", { methodId }) : Promise.reject(error)))
    .finally(() => authInFlight.delete(conn));
  authInFlight.set(conn, call);
  return call;
}

// ------------------------------------------------------------ permissions

// An ACP permission request lists options ({optionId, kind: allow_once|allow_always|reject_once|reject_always}).
// A trusted engine may use the agent's own tools like Claude Code does; an isolated one only Griffin's bridge.
// Griffin's own bridge tools are MCP calls (kind "other"/none); the agent's native shell, file and
// fetch tools carry one of these kinds. «griffin» in a native call's title or input (cat
// /data/griffin.sqlite) used to count as ours and was allowed on an isolated engine (audit Critical-4).
// allowNative: true = all of the agent's own tools, "read" = only its reads (a read-only side chat),
// false = none (a chain with no file access: a colleague's, the desk, a chat holding others' words).
const NATIVE_KINDS = new Set(["execute", "edit", "delete", "move", "read", "fetch", "search", "think", "switch_mode"]);
const NATIVE_READ_KINDS = new Set(["read", "search", "fetch", "think"]);
export function permissionOutcome(req, { trusted, allowNative = true }) {
  const options = req?.params?.options || [];
  const call = req?.params?.toolCall || {};
  const ours = !NATIVE_KINDS.has(String(call.kind || "")) && /griffin/i.test(`${call.title || ""} ${call._meta ? JSON.stringify(call._meta).slice(0, 200) : ""}`);
  const native = allowNative === "read" ? NATIVE_READ_KINDS.has(String(call.kind || "")) : Boolean(allowNative);
  const wantAllow = ours || (trusted && native);
  const pick = (kinds) => options.find((o) => kinds.includes(o.kind));
  const chosen = wantAllow ? pick(["allow_once", "allow_always"]) : pick(["reject_once", "reject_always"]);
  return chosen ? { outcome: { outcome: "selected", optionId: chosen.optionId } } : { outcome: { outcome: "cancelled" } };
}

// sessionId -> allowNative, only while a turn of that session runs (set when the session is known,
// dropped when the turn ends), so the map cannot grow with every session ever opened.
const sessionNativeAccess = new Map();
export const nativeAccessSessions = () => sessionNativeAccess.size;
/**
 * What the agent's own tools may do in this run, from the run's fileAccess (index.mjs): an object = the
 * owner's attended chat (write: [] = read-only side), null/false = a chain without file access. A caller that
 * passes no fileAccess at all (tests, probes, direct use) keeps the engine's trusted default.
 */
export function nativeAccessOf(options = {}) {
  if (options?.griffinToolsOnly) return false;
  if (!options || !Object.prototype.hasOwnProperty.call(options, "fileAccess")) return true;
  const fa = options.fileAccess;
  if (!fa) return false;
  if (options.readOnly || (Array.isArray(fa.write) && fa.write.length === 0 && !fa.unrestricted)) return "read";
  return true;
}
const connections = new Map(); // "<flavor>/<id>" -> { fingerprint, conn }
// Shutdown: every ACP agent process this server started goes with it (index.mjs).
export function stopAllAcpConnections() {
  for (const { conn } of connections.values()) {
    try {
      conn.stop();
    } catch {
      /* already gone */
    }
  }
  connections.clear();
  sessionNativeAccess.clear();
}
export function connectionFor(flavor, id, { bin, egress = null, spawnImpl, env = process.env, trusted = true } = {}) {
  const key = `${flavor.key}/${id}`;
  const serverArgs = flavor.serverArgs ? flavor.serverArgs(env, { id, bin }) : [];
  const fingerprint = JSON.stringify([bin, acpDirs(flavor, id, env).root, egress?.proxyUrl || "", egress?.timezone || "", trusted, serverArgs]);
  const cur = connections.get(key);
  if (cur && cur.fingerprint === fingerprint) return cur.conn;
  cur?.conn.stop();
  const conn = createAcpConnection({
    flavor,
    bin,
    env: acpEnv(flavor, id, egress, env),
    args: flavor.args(serverArgs),
    prepare: () => ensureDirs(flavor, id, env),
    spawnImpl,
    onRequest: (req) => {
      if (req.method !== "session/request_permission") return {};
      const sid = req?.params?.sessionId;
      // A session with no turn running here (its turn ended, or never ours) gets no native tools: fail closed.
      const allowNative = sid && sessionNativeAccess.has(sid) ? sessionNativeAccess.get(sid) : false;
      return permissionOutcome(req, { trusted, allowNative });
    },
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
  const missing = tr("باینری {name} نصب نیست؛ {hint}", { name: flavor.binary?.name || flavor.key, hint: tr(flavor.installHint || "آن را نصب کنید") });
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
      if (methodId) await authenticateOnce(conn, methodId);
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
        if (!m) throw new Error(tr("{label} ورود ترمینالی ندارد؛ یا قبلاً وارد شده یا با کلید (env) کار می‌کند.", { label: flavor.label }));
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
        proc.once("close", (code) => (code === 0 && !flow.url ? resolve() : reject(new Error(errText.trim().slice(-200) || tr("{key} لینک ورود نداد", { key: flavor.key })))));
        setTimeout(() => reject(new Error(tr("{key} تا ۳۰ ثانیه لینک ورود نداد", { key: flavor.key }))), 30_000).unref?.();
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
          flow.error = (errText.trim().split("\n").pop() || tr("ورود انجام نشد ({code})", { code })).slice(0, 300);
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
      if (!flow || flow.status !== "pending") throw new Error(tr("ورودی در جریان نیست؛ «ورود» {label} را دوباره بزنید.", { label: flavor.label }));
      if (now() >= flow.expiresAt) {
        end(flow, { status: "failed", error: tr("مهلت ورود تمام شد؛ دوباره شروع کنید.") });
        throw new Error(flow.error);
      }
      const text = String(input || "").trim();
      if (!text) throw new Error(tr("کد یا آدرس صفحهٔ بعد از ورود را بگذارید."));
      flow.proc.stdin.write(`${text}\n`);
      for (let i = 0; i < 150 && flow.status === "pending"; i++) await new Promise((r) => setTimeout(r, 100));
      if (flow.status === "failed") throw new Error(flow.error);
      return this.status(id);
    },
    status(id) {
      const flow = flows.get(id);
      if (!flow) return { status: "idle" };
      if (flow.status === "pending" && now() >= flow.expiresAt) end(flow, { status: "failed", error: tr("مهلت ورود تمام شد؛ دوباره شروع کنید.") });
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
    .replace(/^(?:Run |Call )?mcp_griffin_(?:[0-9a-f]{4,}_)?/i, "") || "tool";
const mcpTool = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: plainToolName(name), args: args && typeof args === "object" ? args : {} } });

// What the chat shows for an agent's tool call, in the names every other engine shows (owner 2026-12-07:
// Antigravity's rows read «Run mcp_griffin_85c278e9_tool_call» and «File ../workspace/…»). agy runs a
// bridged Griffin tool through its tool_call proxy ({ name, arguments }): the row is that real tool. The
// agent's own tools (kind read / edit / execute / search / fetch) get Claude's names and argument names.
// The hash in agy's prefix is optional: 546 rows read «Run mcp_griffin_tool_call» (no hash) and stayed raw.
const PROXY_CALL = /^(?:(?:Run|Call) )?(?:mcp__[A-Za-z0-9_-]+__|mcp_griffin_(?:[0-9a-f]{4,}_)?)?tool_call$/i;
const PROXY_SEARCH = /^(?:(?:Run|Call) )?(?:mcp__[A-Za-z0-9_-]+__|mcp_griffin_(?:[0-9a-f]{4,}_)?)?tool_search$/i;
/** A tool_call proxy row whose real tool is not known yet (agy sends the arguments in a later update). */
export const bareProxyCall = (view) => PROXY_CALL.test(String(view?.title || "")) && !(typeof view?.raw?.name === "string" && view.raw.name);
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
const pdfNote = (pdfs) => `[${pdfs.length} PDF file(s) attached (${pdfs.map((f) => f.name || "file.pdf").join(", ")}) — this engine cannot read them. Say so, and ask the owner to paste the text or to switch the chat to a model that reads PDFs.]`;

/**
 * A session/prompt's content: the text, the owner's pictures as ACP image blocks when the agent takes
 * images (agy advertises promptCapabilities.image), and his PDFs as embedded resources when it takes
 * embedded context. Pictures go only with the owner's own words — never
 * with Griffin's «(سیستم) …» carry-on notes after a stall or a dropped request — and an agent that takes
 * no images is told one came, instead of answering «no picture was attached» (2026-12-29, Gemini on agy:
 * every picture was dropped and the chat insisted nothing was sent).
 */
export function promptBlocks(text, images = [], capabilities = {}, pdfs = []) {
  if (String(text).startsWith("(سیستم)")) return [{ type: "text", text }];
  const notes = [];
  if (images.length && !capabilities?.image) notes.push(`[${images.length} picture(s) attached — this engine cannot see pictures. Say so, and ask the owner to describe it or to switch the chat to a model that sees images.]`);
  if (pdfs.length && !capabilities?.embeddedContext) notes.push(pdfNote(pdfs));
  const blocks = [{ type: "text", text: notes.length ? `${text}\n\n${notes.join("\n")}` : text }];
  if (capabilities?.image) for (const image of images) blocks.push({ type: "image", mimeType: image.mimeType || "image/png", data: image.data });
  if (capabilities?.embeddedContext) {
    for (const file of pdfs) {
      const name = String(file.name || "file.pdf").replace(/[^\w.\-\u0600-\u06ff ]/g, "_");
      blocks.push({ type: "resource", resource: { uri: `file:///attachments/${encodeURIComponent(name)}`, mimeType: "application/pdf", blob: file.data } });
    }
  }
  return blocks;
}

// An MCP content array as this bridge hands it to the agent: [{type:"text", text}, {type:"image", …}].
const looksLikeMcpContent = (row) => row && typeof row === "object" && (row.type === "text" || row.type === "image" || row.type === "resource");
// Antigravity gives a tool's MCP result back as ONE text: the content array itself, JSON-stringified
// («[{"type":"text","text":"{\"media\":{…}}"}]»). Stored as-is, the card, Telegram and every JSON reader see
// raw text — show_media showed a wall of text instead of the file (owner, 2026-12-15). Flatten it into the
// parts the rest of the app already knows how to read.
export function acpContentParts(content) {
  const out = [];
  for (const block of Array.isArray(content) ? content : []) {
    const text = block?.content?.text ?? block?.text ?? (block?.type === "diff" ? `diff ${block.path || ""}` : "");
    if (typeof text !== "string" || !text.trim()) continue;
    let inner = null;
    try {
      inner = JSON.parse(text);
    } catch {
      inner = null;
    }
    if (Array.isArray(inner) && inner.length && inner.every(looksLikeMcpContent)) {
      for (const part of inner) if (typeof part?.text === "string" && part.text.trim()) out.push(maskText(part.text));
      continue;
    }
    out.push(maskText(text));
  }
  return out;
}
// One text part per real result, so result.js (and every tool view) parses the summary JSON it expects.
export const acpToolResult = (u) => ({ status: u.status === "failed" ? "error" : "success", value: { content: acpContentParts(u.content).map((text) => ({ type: "text", text })) } });
const toolResult = acpToolResult;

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
      if (methodId) await authenticateOnce(c, methodId);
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
  // agy offers families in its «model» option (gemini-4-neon) beside a «thought_level» option, and lists the
  // levels each family really has as variants in models.availableModels (gemini-4-neon-xhigh; Carbon stops at
  // high, Claude there at high, an orchestrator has none). Those variants are the model's efforts.
  let thoughtOption = null;
  function rememberSessionModels(made) {
    const options = Array.isArray(made?.configOptions) ? made.configOptions : [];
    const option = options.find((o) => o?.category === "model" || o?.id === "model");
    const thought = options.find((o) => o?.category === "thought_level");
    if (thought?.id) thoughtOption = { id: String(thought.id), current: String(thought.currentValue ?? ""), levels: (thought.options || []).map((o) => String(o?.value ?? "")).filter((l) => EFFORTS.includes(l)) };
    const choices = option?.options ?? made?.models?.availableModels;
    const variants = option?.options && Array.isArray(made?.models?.availableModels) ? new Set(made.models.availableModels.map((m) => String(m?.modelId ?? ""))) : null;
    if (Array.isArray(choices)) {
      sessionModels = choices.flatMap((o) => Array.isArray(o?.options) ? o.options : [o])
        .map((o) => ({ id: String(o?.value ?? o?.modelId ?? o?.id ?? ""), name: String(o?.name ?? o?.label ?? o?.value ?? o?.modelId ?? "") }))
        .filter((m) => m.id)
        .map((m) => {
          if (!thoughtOption || !variants?.size) return m;
          const efforts = thoughtOption.levels.filter((l) => variants.has(`${m.id}-${l}`));
          return { ...m, efforts, ...(efforts.includes(thoughtOption.current) ? { defaultEffort: thoughtOption.current } : {}) };
        });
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
        let wakeCancelled;
        const cancelledWait = new Promise((resolve) => (wakeCancelled = resolve));
        let mcp = null;
        const run = {
          id: randomUUID(),
          supports: (cap) => cap === "cancel",
          async cancel() {
            cancelled = true;
            wakeCancelled();
            mcp?.close().catch(() => {});
            if (!sessionId) return finish({ status: "cancelled" });
            const sid = sessionId;
            conn().notify("session/cancel", { sessionId: sid });
            // An agent that ignores session/cancel (Kimi kept its turn and the next message hit «another turn is
            // already in progress»): after a grace period the turn ends here and that session is closed, so the
            // stop is real and the next message opens a clean, seeded session.
            const graceMs = settleCfg.cancelGraceMs ?? 15_000;
            setTimeout(() => {
              if (settled) return;
              conn().request("session/close", { sessionId: sid }).catch(() => {});
              if (sessionId === sid) sessionId = null;
              finish({ status: "cancelled" });
            }, graceMs).unref?.();
          },
          wait: () => done,
        };
        const emit = (update) => sendOptions.onDelta?.({ update });

        (async () => {
          let off = () => {};
          let nativeSid = null;
          const calls = new Map();
          let sawThought = false;
          let pendingReply = "";
          let replyFlushed = typeof flavor.replyError !== "function";
          // A vendor banner (flavor.bannerStart, agy's «⚠ …») held after the reply had begun streaming: judged on its own,
          // as if it were the whole reply, when the turn ends; any thought, tool or longer text after it lets it through.
          let bannerHeld = false;
          const flushPendingReply = () => {
            bannerHeld = false;
            if (replyFlushed) return;
            replyFlushed = true;
            if (pendingReply) {
              emit({ type: "text-delta", text: pendingReply });
              pendingReply = "";
            }
          };
          const takeReplyError = (result = null) => {
            if (replyFlushed || !pendingReply) return null;
            const err = bannerHeld ? flavor.replyError(pendingReply, { sawThought: false, toolCalls: 0, result, banner: true }) : flavor.replyError(pendingReply, { sawThought, toolCalls: calls.size, result });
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
            const tools = (options.runSecurityProfile ?? securityProfile) === SECURITY_TRUSTED ? options.customTools || {} : applyIsolatedToolPolicy(options.customTools || {}, { mask: maskText });
            // Some agents expose a small core plus deferred tool_search / tool_call.
            const proxy = flavor.proxyMinTools != null && Object.keys(tools).length > flavor.proxyMinTools;
            mcp = await openMcpTurn({
              root: acpDirs(flavor, id, runEnv).root,
              chatId: options.chatId,
              sessionId,
              tools,
              proxy: proxy ? {} : null,
              restartLegacy: flavor.restartLegacyMcp === true,
              schema: flavor.mcpSchema || null,
              // Answer a person-waiting tool a little before the agent's own MCP client would cut it.
              waitLimitMs: flavor.mcpCallTimeoutMs ? Math.max(5_000, flavor.mcpCallTimeoutMs - 10_000) : 0,
              redact: (options.runSecurityProfile ?? securityProfile) !== SECURITY_TRUSTED,
            });
            if (cancelled) return finish({ status: "cancelled" });
            const mcpServers = mcp.command ? [{ name: "griffin", command: mcp.command[0], args: mcp.command.slice(1), env: [] }] : [];
            const nativeAccess = trusted ? nativeAccessOf(options) : false;
            // Said up front, so the agent does not try its own shell, get refused and try again (Kimi: 46/225 refusals).
            const nativeNote = !trusted || nativeAccess === true ? ""
              : nativeAccess === "read" ? "Your own built-in tools may only read in this chat; make no edits and run no commands."
              : "Your own built-in shell and file tools are turned off in this chat (calling them returns permission denied); use only Griffin's MCP tools (repo_list, repo_read, repo_search, repo_edit, repo_write, repo_git, tool_search/tool_call, debug_exec).";
            const rules = [options.rules ? String(options.rules).trim() : "", nativeNote].filter(Boolean).join("\n\n");
            const meta = rules && flavor.sessionMeta ? flavor.sessionMeta(rules, c.agentInfo) : null;
            const bindNative = (sid) => {
              if (nativeSid && nativeSid !== sid) sessionNativeAccess.delete(nativeSid);
              nativeSid = sid;
              if (sid) sessionNativeAccess.set(sid, nativeAccess);
            };
            if (sessionId) bindNative(sessionId);
            // An agent without a system channel gets the rules once, at the head of a fresh session's first message.
            const withRules = (body) => (rules && !meta ? `<system-rules>\n${rules}\n</system-rules>\n\n${body}` : body);
            const sessionParams = { cwd: options.cwd || process.cwd(), mcpServers, ...(meta ? { _meta: meta } : {}) };
            // A session from before tool bindings (restartLegacyMcp) cannot be resumed with working tools. It is
            // reported gone, so the runner opens a fresh session seeded with the chat; opening one here would
            // have started it blank (a resumed turn carries no seed).
            if (sessionId && mcp.newSession) throw Object.assign(new Error(`Session not found: ${sessionId} (tool binding from an older version)`), { code: "agent_not_found" });
            const resuming = Boolean(sessionId);
            const made = resuming
              ? await c.request("session/resume", { sessionId, ...sessionParams }).catch((resumeError) =>
                  c.request("session/load", { sessionId, ...sessionParams }).catch((loadError) => {
                    // Some agents implement resume only. Keep its real error if load is unsupported.
                    throw loadError.rpc?.code === -32601 ? resumeError : loadError;
                  }))
              : await c.request("session/new", sessionParams);
            if (!resuming) sessionId = String(made?.sessionId || "");
            if (!sessionId) throw new Error(`${flavor.key} session did not start`);
            bindNative(sessionId);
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
              // The chat's effort, as the level this model has (agy: «thought_level»; max → xhigh, xhigh on Carbon → high).
              const effort = sendOptions.effort || options.effort;
              if (effort && thoughtOption) {
                const row = sessionModels.find((m) => m.id === model);
                const level = clampEffort(row?.efforts || thoughtOption.levels, effort);
                if (level) await c.request("session/set_config_option", { sessionId, configId: thoughtOption.id, value: level }).catch(() => {});
              }
            };
            await applyModel();

            const watch = newSettleWatch(settleCfg.now);
            // Silence watchdog state: when the agent last said anything, and the tools it started and has not finished.
            let lastSeenAt = Date.now();
            // What the agent has said since its last tool or thought: a turn that goes silent right after a
            // whole reply has nothing left to do (see guarded below).
            let replySinceTool = "";
            let streamUsage = null;
            // The window the agent itself reports (ACP usage_update `size`): carried on the turn's usage, the
            // runner remembers it for the gauge and the Engines page (model-window.mjs rememberWindow).
            let reportedSize = 0;
            const openTools = new Set();
            const outcome = flavor.watchPromptOutcome ? await flavor.watchPromptOutcome({ sessionId, env: runEnv, id }) : null;
            off = c.onNotification((m) => {
              if (m.method !== "session/update" || m.params?.sessionId !== sessionId) return;
              const u = flavor.normalizeUpdate ? flavor.normalizeUpdate(m.params.update || {}) : m.params.update || {};
              watch.seen(u);
              lastSeenAt = Date.now();
              if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") replySinceTool += String(u.content.text || "");
              else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update" || (u.sessionUpdate === "agent_thought_chunk" && String(u.content?.text || "").trim())) replySinceTool = "";
              if (u.sessionUpdate === "usage_update") {
                const candidate = usageOf(u.usage || u);
                if (candidate) streamUsage = candidate;
                if (Number(u.size) > 0) reportedSize = Math.floor(Number(u.size));
              }
              switch (u.sessionUpdate) {
                case "agent_message_chunk":
                  if (u.content?.type === "text") {
                    const chunk = String(u.content.text || "");
                    const at = replyFlushed && flavor.bannerStart ? chunk.search(flavor.bannerStart) : -1;
                    if (at >= 0) {
                      if (at > 0) emit({ type: "text-delta", text: chunk.slice(0, at) });
                      replyFlushed = false;
                      bannerHeld = true;
                      pendingReply = chunk.slice(at);
                    } else if (replyFlushed) emit({ type: "text-delta", text: chunk });
                    else {
                      pendingReply += chunk;
                      if ((!bannerHeld && (sawThought || calls.size > 0)) || pendingReply.length > 500) flushPendingReply();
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
                  const ended = u.status === "completed" || u.status === "failed";
                  if (!ended) openTools.add(u.toolCallId);
                  // A bare «tool_call» proxy row is held until an update names the real tool: stored as it came, it
                  // was a raw «Run mcp_griffin_tool_call» row whose card never matched its result.
                  const hold = !ended && bareProxyCall(view);
                  calls.set(u.toolCallId, { ...view, started: !hold });
                  if (!hold) emit({ type: "tool-call-started", callId: u.toolCallId, toolCall: mcpTool(view.name, view.args) });
                  if (ended) emit({ type: "tool-call-completed", callId: u.toolCallId, toolCall: { ...mcpTool(view.name, view.args), result: toolResult(u) } });
                  break;
                }
                case "tool_call_update": {
                  const ended = u.status === "completed" || u.status === "failed";
                  if (ended) openTools.delete(u.toolCallId);
                  const prev = calls.get(u.toolCallId);
                  if (!prev) break;
                  // The update may carry what the first message lacked (the real input, the title).
                  const view = toolView(u, prev);
                  if (!prev.started && (ended || !bareProxyCall(view))) {
                    emit({ type: "tool-call-started", callId: u.toolCallId, toolCall: mcpTool(view.name, view.args) });
                  }
                  calls.set(u.toolCallId, { ...view, started: prev.started || ended || !bareProxyCall(view) });
                  if (ended) emit({ type: "tool-call-completed", callId: u.toolCallId, toolCall: { ...mcpTool(view.name, view.args), result: toolResult(u) } });
                  break;
                }
              }
            });

            let text = typeof message === "string" ? message : String(message?.text || "");
            const images = typeof message === "string" ? [] : (message?.images || []).filter((image) => image?.data);
            // PDFs (forEngine keeps them for these engines): an embedded resource when the agent takes one.
            let pdfs = typeof message === "string" ? [] : (message?.files || []).filter((file) => file?.data && /pdf/i.test(String(file.mimeType || "")));
            // A fresh session (account moved, session lost, rewind) knows nothing of the chat: seed it
            // with the earlier turns, as the Claude and OpenAI providers do. Also inject system rules
            // for ACP registry agents that lack flavor.sessionMeta (Kimi/Qwen/Gemini CLI).
            if (!resuming) text = withRules(acpSeedPrompt(options.seedMessages, text));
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
                        // agy wrote its whole answer (2026-12-28: «…منتظر تأیید شما هستم.» after ask_owner) and then never
                        // closed the turn: resuming and telling it to «carry on» twice, then failing with «went silent»,
                        // lost a finished turn and the owner's pending answer. A turn whose last words are a reply of
                        // its own ends as finished; the agent is told to drop the open turn.
                        if (replySinceTool.trim().length >= (settleCfg.replyDoneChars ?? 40)) {
                          try { c.notify("session/cancel", { sessionId }); } catch {}
                          console.warn(`[acp] ${flavor.key} silent ${Math.round(stallMs / 1000)} s after a full reply; turn ends as finished`);
                          return resolve({ stopReason: "end_turn", silentAfterReply: true });
                        }
                        reject(Object.assign(new Error(`${flavor.key} went silent for ${Math.round(stallMs / 1000)} s`), { stalled: true }));
                      }
                    }, settleCfg.stallCheckMs ?? 5_000);
                    request.then((v) => (clearInterval(tick), resolve(v)), (e) => (clearInterval(tick), reject(e)));
                  });
            let stalls = 0;
            let promptText = text;
            for (let attempt = 0; ; attempt += 1) {
              try {
                result = await guarded(c.request("session/prompt", { sessionId, prompt: promptBlocks(promptText, images, c.promptCapabilities, pdfs) }, 0));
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
                  promptText = "(سیستم) اتصال مدل وسط کار قطع شد و ساکت ماند. همان کار را از همان‌جا ادامه بده؛ کارهایی را که انجام شده تکرار نکن."; // i18n-ignore: prompt for the model
                  lastSeenAt = Date.now();
                  continue;
                }
                // An agent that refuses the embedded PDF (it advertised embeddedContext but takes no PDF blob): the
                // same words again once, the PDF replaced by a line saying one came — the turn is not lost.
                if (pdfs.length && c.promptCapabilities?.embeddedContext && !cancelled && !promptError?.stalled && !TURN_BUSY.test(String(promptError?.message || promptError))) {
                  console.warn(`[acp] ${flavor.key} refused an embedded PDF: ${String(promptError?.message || promptError).slice(0, 200)}`);
                  promptText = `${promptText}\n\n${pdfNote(pdfs)}`;
                  pdfs = [];
                  attempt -= 1;
                  continue;
                }
                if (attempt >= 2 || cancelled || !TURN_BUSY.test(String(promptError?.message || promptError))) throw promptError;
                conn().notify("session/cancel", { sessionId });
                await new Promise((resolve) => setTimeout(resolve, settleCfg.busyRetryMs ?? 2000 * (attempt + 1)));
                // A cancel that changes nothing means the session itself is wedged (Kimi Code keeps its turn after a
                // restart, 2026-12-16: the person's message never got an answer). Stop knocking on it: close it and
                // start a clean session, seeded with the chat, so the turn still runs.
                if (attempt >= 1) {
                  try {
                    await c.request("session/close", { sessionId }).catch(() => {});
                  } catch {}
                  const fresh = await c.request("session/new", sessionParams).catch(() => null);
                  if (!fresh?.sessionId) throw promptError;
                  sessionId = String(fresh.sessionId);
                  bindNative(sessionId);
                  rememberSessionModels(fresh);
                  mcp.remember(sessionId);
                  sendOptions.onSessionId?.(sessionId);
                  await applyModel();
                  // `text` already carries the seed and rules when this turn opened a fresh session.
                  promptText = resuming ? withRules(acpSeedPrompt(options.seedMessages, text)) : text;
                }
              }
            }
            // The vendor dropped one model request in the middle of a turn (replyError code «upstream», agy's
            // «⚠ INVALID_ARGUMENT (code 400): …» after 11 good tool calls, 2026-12-24): the session is intact and the
            // same history is accepted a moment later, so the agent is told to go on, twice at most.
            let upstreamTries = 0;
            const goOnAfter = async (err) => {
              if (err.code !== "upstream" || cancelled || upstreamTries >= 2) return false;
              upstreamTries += 1;
              bannerHeld = false;
              await Promise.race([new Promise((resolve) => setTimeout(resolve, settleCfg.upstreamRetryMs ?? 3_000 * upstreamTries)), cancelledWait]);
              if (cancelled) return false;
              result = await guarded(c.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "(سیستم) درخواست مدل وسط کار رد شد. همان کار را از همان‌جا ادامه بده؛ کارهایی را که انجام شده تکرار نکن." }] }, 0)); // i18n-ignore: prompt for the model
              return true;
            };
            for (;;) {
              // A person's answer to a question the agent's own MCP client could not wait for (Kimi cuts a call
              // at 60 s): wait for it here — the question stays open and the run blocked on it — and hand it to the
              // agent as its next prompt, instead of closing the question when the turn ends.
              for (let waits = mcp.takeWaits?.() || []; waits.length && !cancelled && String(result?.stopReason || "end_turn") === "end_turn"; waits = mcp.takeWaits?.() || []) {
                const answers = [];
                for (const w of waits) {
                  const value = await Promise.race([w.answer, cancelledWait]);
                  if (cancelled) break;
                  answers.push(`«${w.question}» → ${typeof value === "string" ? value : JSON.stringify(value)}`);
                }
                if (cancelled) break;
                flushPendingReply();
                const answerText = `(سیستم) جواب سؤالی که با ${waits[0].name} پرسیده بودی رسید:\n${answers.join("\n")}\nکار را با همین جواب ادامه بده.`; // i18n-ignore: prompt for the model
                result = await guarded(c.request("session/prompt", { sessionId, prompt: [{ type: "text", text: answerText }] }, 0));
              }
              const stop = String(result?.stopReason || "end_turn");
              if (stop === "cancelled" || cancelled) return finish({ status: "cancelled" });
              if (stop === "end_turn" || stop === "max_turn_requests") {
                const earlyErr = takeReplyError(result);
                if (earlyErr) {
                  if (await goOnAfter(earlyErr)) continue;
                  return finish(cancelled ? { status: "cancelled" } : { status: "error", error: limitErrorWithReset(earlyErr) });
                }
                if (pendingReply) flushPendingReply();
                if (flavor.settle !== false) await watch.settled({ ...settleCfg, ...(flavor.settle || {}), cancelled: () => cancelled });
                const lateErr = takeReplyError(result);
                if (lateErr) {
                  if (await goOnAfter(lateErr)) continue;
                  return finish(cancelled ? { status: "cancelled" } : { status: "error", error: limitErrorWithReset(lateErr) });
                }
                flushPendingReply();
                // An agent that reports a failed turn as end_turn: its own log says what happened.
                const failure = outcome ? await outcome(result) : undefined;
                if (failure) return finish({ status: "error", error: limitErrorWithReset(failure) });
                const usage = usageOf(result?.usage) || streamUsage;
                // The turn's total across all its requests (summed): never a context size (runner compactDue).
                if (usage) emit({ type: "turn-ended", usage: { ...usage, summed: true, ...(reportedSize && !usage.contextWindow ? { contextWindow: reportedSize } : {}) } });
                return finish(cancelled ? { status: "cancelled" } : { status: "finished" });
              }
              const stopErr = takeReplyError(result);
              if (stopErr) return finish({ status: "error", error: limitErrorWithReset(stopErr) });
              flushPendingReply();
              return finish({ status: "error", error: { message: `${flavor.key} stopped: ${stop}` } });
            }
          } catch (error) {
            const bufferedErr = takeReplyError();
            if (bufferedErr) {
              return finish({ status: cancelled ? "cancelled" : "error", error: limitErrorWithReset(bufferedErr) });
            }
            if (!cancelled) flushPendingReply();
            const msg = String(error?.message || error);
            const sessionGone = sessionId && /^session not found(?:\s*:|\s*$)/i.test(msg.trim());
            // A JSON-RPC error carries a number (-32603 «Internal error»): only our own string codes stand; a
            // number let a spent plan through unclassified, so the chat never moved on.
            const code = (typeof error?.code === "string" && error.code) || (sessionGone ? "agent_not_found"
              : flavor.licenseText?.test(msg) ? "license_required"
              // A content filter's refusal of this request («… retries exhausted») is no spent plan (agy-acp.mjs).
              : flavor.blockedText?.test(msg) ? "content_blocked"
              : limitText.test(msg) ? "plan_limit"
              : authText.test(msg) ? "auth" : null);
            const resetsAt = code === "plan_limit" ? (error?.resetsAt || resetFromText(msg)) : null;
            finish({
              status: cancelled ? "cancelled" : "error",
              error: { message: msg, ...(code ? { code } : {}), ...(resetsAt ? { resetsAt } : {}) },
            });
          } finally {
            off();
            if (nativeSid) sessionNativeAccess.delete(nativeSid);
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
