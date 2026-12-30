import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { PROVIDER_OPENAI, SECURITY_TRUSTED } from "./ids.mjs";
import { openMcpTurn } from "./mcp-bridge.mjs";
import { toolReadOnly } from "../worker-tools.mjs";
import { AUTO_FALLBACK_TEXT } from "../plan-fallback.mjs";
import { genv } from "../env.mjs";
import { hardenedEnv } from "../claude-safety.mjs";
import { engineEnv } from "./isolation.mjs";
import { accountEgressEnv } from "../account-egress.mjs";
import { maskText } from "../redact.mjs";
import { tr } from "../i18n.mjs";
import { codexCliWindows } from "./plan-transports.mjs";
import { createTurnGate, gateAgent, maxTurnsFromEnv } from "./turn-gate.mjs";
import os from "node:os";

// A ChatGPT/Codex subscription through OpenAI's own `codex app-server` (JSON-RPC on stdio) instead of
// Griffin calling chatgpt.com/backend-api with the CLI's OAuth client. The binary signs in, refreshes and
// talks to the backend; Griffin only supplies the prompt and its tools (an MCP bridge, the same one
// opencode.mjs uses). One app-server per account, with its own CODEX_HOME, exit and clock.
//   sign-in   account/login/start {type:"chatgptDeviceCode"}  → userCode + verificationUrl (no browser here)
//   a turn    thread/start | thread/resume → turn/start → item/* notifications → turn/completed

export const CODEX_CLI_MODELS = [
  { id: "gpt-5.4", name: "GPT-5.4", label: "GPT-5.4" },
  { id: "gpt-5.4-mini", name: "GPT-5.4 mini", label: "GPT-5.4 mini", more: true },
];
export const DEFAULT_CODEX_CLI_MODEL = "gpt-5.4";
const REQUEST_TIMEOUT_MS = 30_000;
// Ported from T3 Code's Codex adapter (apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts):
const SETUP_DEADLINE_MS = 120_000; // initialize, thread start/resume, turn start: longer silence = a wedged app-server
const SETUP_METHODS = new Set(["initialize", "thread/start", "thread/resume", "turn/start"]);
// Codex holds a writer lock on a thread for as long as any app-server sharing the CODEX_HOME has it loaded.
// i18n-dynamic-start
export const THREAD_IN_USE_MESSAGE = "این گفتگو در برنامهٔ دیگری از Codex (اپ، CLI یا افزونهٔ IDE) باز است و Codex هر بار فقط یک برنامه را اجازهٔ نوشتن می‌دهد. آن برنامه را ببندید و پیام را دوباره بفرستید.";
// i18n-dynamic-end
export const isActiveWriterError = (e) => e?.rpc?.code === -32600 && String(e.rpc.message || "").includes("already has an active writer");
// «thread not found: <id>» and, after a CODEX_HOME was cleaned or an install moved, «no rollout found for thread id <id>»
// (34 failed runs in one week, 2026-12): both mean the thread is gone and the chat should start a fresh one, not fail.
export const isThreadNotFoundError = (e) => {
  const message = String(e?.rpc?.message ?? e?.message ?? "");
  return (e?.rpc?.code === -32600 && message.startsWith("thread not found:")) || /^no rollout found for thread id\b/i.test(message);
};
// Per-thread settings T3 sets for every thread: tool calls stop waiting on the reasoning summary, MCP servers get a grace period.
const THREAD_CONFIG = { mcp_optional_startup_grace_ms: 10_000, "features.concurrent_reasoning_summaries": true };
// A Griffin tool may run long (a shell, a deploy): Codex's own MCP tool timeout is raised to an hour.
const MCP_TOOL_TIMEOUT_SEC = 3600;

/** Where account `id` keeps its Codex state (auth.json, sessions): <data>/codex-accounts/<id>. */
export const codexHomeDir = (id, env = process.env) => path.join(genv("DATA", "/data", env), "codex-accounts", String(id));

export function resolveCodexBinary({ customBin = "", env = process.env } = {}) {
  for (const candidate of [customBin, env?.GRIFFIN_CODEX_BIN]) if (candidate && fs.existsSync(candidate)) return candidate;
  return "codex";
}

// The account's env: its own CODEX_HOME, its pinned exit and clock, telemetry off. A key in the env would
// make codex use the API instead of the subscription, so none passes.
export function codexEnv(id, egress = null, env = process.env, apiKey = "") {
  const out = { ...engineEnv(env), CODEX_HOME: codexHomeDir(id, env) }; // no server secret (isolation.mjs)
  const hardened = hardenedEnv(accountEgressEnv(out, egress), { telemetry: false });
  // A key account (a site that sells OpenAI-compatible access only to Codex): the key reaches the binary
  // through the env var its config.toml names, never through a file.
  return apiKey ? { ...hardened, [CODEX_API_ENV]: apiKey } : hardened;
}

export const CODEX_API_ENV = "GRIFFIN_CODEX_PROVIDER_KEY";
const API_PROVIDER_ID = "griffin-api";
const tomlString = (v) => JSON.stringify(String(v));

/** config.toml of a key account: Codex's own custom model provider, speaking the Responses API to baseUrl. */
export function codexApiConfigToml(baseUrl) {
  return [
    `model_provider = ${tomlString(API_PROVIDER_ID)}`,
    "",
    `[model_providers.${API_PROVIDER_ID}]`,
    `name = ${tomlString("API")}`,
    `base_url = ${tomlString(String(baseUrl).replace(/\/+$/, ""))}`,
    'wire_api = "responses"',
    `env_key = ${tomlString(CODEX_API_ENV)}`,
    "",
  ].join("\n");
}

/** JSON-RPC over the stdio of one `codex app-server`; restarts on the next call after it exits. */
export function createAppServer({ id, bin, env, spawnImpl = nodeSpawn, requestTimeoutMs = REQUEST_TIMEOUT_MS, setupDeadlineMs = SETUP_DEADLINE_MS }) {
  let child = null;
  let ready = null;
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  // threadId -> the running turn's answer to a question about one of its own tools (MCP tool approvals).
  const approvers = new Map();
  // The server asks. No shell command or patch is approved here (approvalPolicy «never»: the sandbox decides).
  // A Griffin tool Codex wants confirmed (its MCP tool approval, asked as a request_user_input question or as
  // an elicitation tagged codex_approval_kind) goes to the turn that owns the thread: Griffin's tools are the
  // chat's own, already filtered and guarded by Griffin, so the turn approves read-only ones always and the
  // rest on a trusted engine. Without an owning turn the old answers stand: other elicitations of Griffin's
  // own bridge are accepted, a question gets no answer (= declined).
  const requestHandler = (req) => {
    const decide = approvers.get(req.params?.threadId);
    if (req.method === "item/tool/requestUserInput") return decide ? answerQuestions(req.params, decide) : { answers: {} };
    if (req.method === "mcpServer/elicitation/request") {
      const meta = req.params?._meta;
      if (meta?.codex_approval_kind && decide) {
        return decide({ itemId: null, toolName: meta.tool_name || null }) ? { action: "accept", content: {}, _meta: null } : { action: "decline", content: null, _meta: null };
      }
      return { action: "accept", content: {} };
    }
    return /Approval$/.test(req.method) ? { decision: "decline" } : {};
  };
  let stderrTail = "";

  const failAll = (error) => {
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  const write = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);

  function start() {
    fs.mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
    const proc = spawnImpl(bin, ["app-server"], { env, stdio: ["pipe", "pipe", "pipe"] });
    child = proc;
    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + String(chunk || "")).slice(-4_000);
    });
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
        if (msg.error) p.reject(Object.assign(new Error(String(msg.error.message || "codex error")), { rpc: msg.error }));
        else p.resolve(msg.result);
      } else if (msg.id !== undefined && msg.method) {
        Promise.resolve(requestHandler(msg))
          .catch(() => ({ decision: "decline" }))
          .then((result) => write({ jsonrpc: "2.0", id: msg.id, result }));
      } else if (msg.method) {
        for (const fn of listeners) fn(msg);
      }
    });
    const gone = (error) => {
      if (child !== proc) return;
      child = null;
      ready = null;
      failAll(error);
    };
    proc.once("error", (e) => gone(e?.code === "ENOENT" ? Object.assign(new Error(tr("باینری codex نصب نیست؛ `npm i -g @openai/codex` یا GRIFFIN_CODEX_BIN.")), { code: "engine_unavailable" }) : e));
    proc.once("close", (code) => gone(new Error(`codex app-server exited (${code})${stderrTail ? `: ${stderrTail.trim().slice(-300)}` : ""}`)));
  }

  function request(method, params, timeoutMs = SETUP_METHODS.has(method) ? setupDeadlineMs : requestTimeoutMs) {
    if (!child) return Promise.reject(new Error("codex app-server is not running"));
    const rid = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(rid);
        // Session setup and a turn start answer promptly: silence this long is a wedged app-server (T3 Code).
        // It is retired so the next call starts a fresh one; every other request just times out.
        const wedged = SETUP_METHODS.has(method);
        const error = Object.assign(new Error(`codex ${method} did not answer in ${Math.round(timeoutMs / 1000)}s${wedged ? "؛ app-server بسته شد و نوبت بعد از نو شروع می‌شود." : ""}`), wedged ? { code: "engine_unavailable", wedged: true } : {});
        if (wedged) retire();
        reject(error);
      }, timeoutMs);
      timer.unref?.();
      pending.set(rid, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      write({ jsonrpc: "2.0", id: rid, method, params });
    });
  }

  // Kill the process and forget it: whatever waits on it fails, the next call spawns a new one.
  function retire() {
    const proc = child;
    child = null;
    ready = null;
    try { proc?.kill("SIGKILL"); } catch {}
    failAll(new Error("codex app-server was retired"));
  }

  async function ensure() {
    if (!ready) {
      start();
      ready = request("initialize", { clientInfo: { name: "griffin", title: "Griffin", version: "1" } })
        // Codex answers a second initialize with «Already initialized»: the server is ready all the same.
        .catch((e) => (e?.rpc?.code === -32600 && e.rpc.message === "Already initialized" ? undefined : Promise.reject(e)))
        .then(() => write({ jsonrpc: "2.0", method: "initialized" }))
        .catch((e) => {
          ready = null;
          try { child?.kill("SIGKILL"); } catch {}
          child = null;
          throw e;
        });
    }
    await ready;
    return { request };
  }

  return {
    ensure,
    request: async (method, params, timeoutMs) => (await ensure(), request(method, params, timeoutMs)),
    onNotification(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** While a turn runs on threadId: fn({ itemId, toolName }) → true approves that tool call. */
    setApprover(threadId, fn) {
      approvers.set(threadId, fn);
      return () => {
        if (approvers.get(threadId) === fn) approvers.delete(threadId);
      };
    },
    stop() {
      const proc = child;
      child = null;
      ready = null;
      try { proc?.kill("SIGTERM"); } catch {}
    },
    get running() {
      return Boolean(child);
    },
  };
}

const servers = new Map(); // id -> { fingerprint, server }
export function appServerFor(id, { bin, egress = null, spawnImpl, env = process.env, setupDeadlineMs, apiKey = "", baseUrl = "" } = {}) {
  const runEnv = codexEnv(id, egress, env, apiKey);
  if (apiKey && baseUrl) {
    fs.mkdirSync(runEnv.CODEX_HOME, { recursive: true, mode: 0o700 });
    const file = path.join(runEnv.CODEX_HOME, "config.toml");
    const toml = codexApiConfigToml(baseUrl);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== toml) fs.writeFileSync(file, toml, { encoding: "utf8", mode: 0o600 });
  }
  const fingerprint = JSON.stringify([bin, runEnv.CODEX_HOME, egress?.proxyUrl || "", egress?.timezone || "", apiKey ? createHash("sha256").update(`${baseUrl}\n${apiKey}`).digest("hex") : ""]);
  const cur = servers.get(id);
  if (cur && cur.fingerprint === fingerprint) return cur.server;
  cur?.server.stop();
  const server = createAppServer({ id, bin, env: runEnv, spawnImpl, ...(setupDeadlineMs ? { setupDeadlineMs } : {}) });
  servers.set(id, { fingerprint, server });
  return server;
}
export const stopAppServer = (id) => {
  servers.get(id)?.server.stop();
  servers.delete(id);
};
// Shutdown: every codex app-server this server started goes with it (index.mjs).
export const stopAllAppServers = () => {
  for (const id of [...servers.keys()]) stopAppServer(id);
};

// ---------------------------------------------------------------- sign-in (official device code)

export function createCodexCliAuth({ dataDir = "", binary = "", egressOf = () => null, spawnImpl, env = process.env, now = () => Date.now(), onConnected = () => {}, fetchImpl = fetch } = {}) {
  const flows = new Map(); // id -> { status, userCode, verificationUrl, loginId, error, off, expiresAt }
  const serverOf = (id) => appServerFor(id, { bin: resolveCodexBinary({ customBin: binary, env }), egress: egressOf(id), spawnImpl, env: { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) } });

  // identity() is read synchronously (the engine list), so it answers from the last account/read and
  // asks the app-server again in the background.
  const idents = new Map(); // id -> { value, at }
  async function refreshIdentity(id) {
    try {
      const r = await serverOf(id).request("account/read", { refreshToken: false });
      const a = r?.account;
      const value = a?.type === "chatgpt" ? { email: a.email || null, plan: a.planType || null, method: "codex-cli" } : null;
      idents.set(id, { value, at: now() });
      return value;
    } catch {
      return idents.get(id)?.value || null;
    }
  }
  function identity(id) {
    const cur = idents.get(id);
    if (!cur || now() - cur.at > 60_000) {
      idents.set(id, { value: cur?.value || null, at: now() });
      refreshIdentity(id);
    }
    return cur?.value || null;
  }

  const finish = (id, flow, patch) => {
    flow.off?.();
    flow.off = null;
    Object.assign(flow, patch);
    if (flow.status === "ready") {
      refreshIdentity(id).finally(() => {
        try { onConnected(id); } catch {}
      });
    }
  };

  return {
    // method "browser": for a workspace whose admin turned device codes off. codex listens for the
    // redirect on 127.0.0.1:1455 inside this host; the owner's browser can't reach it, so they paste the
    // failed page's address and submit() hands it to codex here.
    async start(id, _plan, { method } = {}) {
      this.cancel(id);
      const server = serverOf(id);
      const before = (await refreshIdentity(id))?.email || null;
      const browser = method === "browser";
      const r = await server.request("account/login/start", { type: browser ? "chatgpt" : "chatgptDeviceCode" });
      if (browser ? !r?.authUrl : !r?.userCode || !r?.verificationUrl) throw new Error(tr("codex کد ورود نداد"));
      const base = { plan: "codex", status: "pending", loginId: r.loginId, expiresAt: now() + 15 * 60_000, off: null, before, checkedAt: -Infinity };
      const flow = browser
        ? { ...base, url: String(r.authUrl), needsCodePaste: true, callback: new URL(r.authUrl).searchParams.get("redirect_uri") || "http://127.0.0.1:1455/auth/callback" }
        : { ...base, userCode: String(r.userCode), verificationUrl: String(r.verificationUrl) };
      flow.off = server.onNotification((m) => {
        if (m.method !== "account/login/completed" || (m.params?.loginId && m.params.loginId !== flow.loginId)) return;
        finish(id, flow, m.params?.success ? { status: "ready" } : { status: "failed", error: String(m.params?.error || tr("ورود انجام نشد")) });
      });
      flows.set(id, flow);
      return this.status(id);
    },
    status(id) {
      const flow = flows.get(id);
      if (!flow) return { status: "idle" };
      if (flow.status === "pending" && now() >= flow.expiresAt) finish(id, flow, { status: "failed", error: tr("مهلت ۱۵ دقیقه‌ای کد تمام شد؛ دوباره شروع کنید.") });
      // codex saved the sign-in but its «login completed» never reached us (owner 2026-12-28: «این تیک که روشن
      // باشه هیچی نمیگه» while chats already ran on it): ask codex who is signed in, at most every 5 s, and
      // finish when it names someone other than whoever was signed in when this flow started.
      if (flow.status === "pending" && now() - flow.checkedAt >= 5_000) {
        flow.checkedAt = now();
        refreshIdentity(id).then((who) => {
          if (who?.email && who.email !== flow.before && flows.get(id) === flow && flow.status === "pending") finish(id, flow, { status: "ready" });
        });
      }
      const how = flow.url ? { url: flow.url, needsCodePaste: true } : { userCode: flow.userCode, verificationUrl: flow.verificationUrl };
      return { plan: "codex", status: flow.status, ...how, ...(flow.error ? { error: flow.error } : {}), expiresAt: flow.expiresAt };
    },
    identity,
    refreshIdentity,
    async submit(id, input) {
      const flow = flows.get(id);
      if (!flow?.url || flow.status !== "pending") throw new Error(tr("ورود کدکس با کد دستگاه است؛ کدی برای ثبت نیست."));
      const raw = String(input || "").trim();
      const query = new URLSearchParams(raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw);
      if (!query.get("code")) throw new Error(tr("در متنی که گذاشتید کدی پیدا نشد؛ کل آدرس صفحهٔ برگشت (http://127.0.0.1:1455/...) را بگذارید."));
      let res;
      try {
        res = await fetchImpl(`${flow.callback}?${query}`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
      } catch (e) {
        throw new Error(tr("کدکس جواب ورود را نگرفت ({reason})؛ «شروع دوباره» را بزنید.", { reason: String(e?.message || e).slice(0, 120) }));
      }
      // codex answers the callback with its success page or a redirect to it; anything else is its own error text.
      if (res.status >= 400) throw new Error(tr("ورود کامل نشد ({reason})؛ «شروع دوباره» را بزنید.", { reason: (await res.text().catch(() => "")).slice(0, 120) || res.status }));
      for (let i = 0; i < 50 && flow.status === "pending"; i++) await new Promise((r) => setTimeout(r, 100));
      return this.status(id);
    },
    async logout(id) {
      await serverOf(id).request("account/logout", {}).catch(() => {});
    },
    cancel(id) {
      const flow = flows.get(id);
      flows.delete(id);
      if (!flow) return;
      flow.off?.();
      if (flow.status === "pending" && flow.loginId) serverOf(id).request("account/login/cancel", { loginId: flow.loginId }).catch(() => {});
    },
    async rateLimits(id) {
      return serverOf(id).request("account/rateLimits/read", {}).catch(() => null);
    },
  };
}

// ---------------------------------------------------------------- the provider

// Codex's MCP tool approval is a request_user_input question whose options include «Allow» (and a decline /
// cancel one). Each such question is answered Allow when the turn approves the tool, else with its decline option.
const ALLOW_LABEL = /^allow$/i;
const DECLINE_LABEL = /^(decline|deny|cancel|reject)\b/i;
export function answerQuestions(params = {}, decide) {
  const answers = {};
  for (const q of params.questions || []) {
    const options = Array.isArray(q?.options) ? q.options : [];
    const allow = options.find((o) => ALLOW_LABEL.test(String(o?.label || "").trim()));
    if (!allow) continue; // not an approval question: left unanswered
    const no = options.find((o) => DECLINE_LABEL.test(String(o?.label || "").trim()));
    if (decide({ itemId: params.itemId || null, toolName: null })) answers[q.id] = { answers: [allow.label] };
    else if (no) answers[q.id] = { answers: [no.label] };
  }
  return { answers };
}


// Images reach Codex as data-URL image inputs. A PDF (Codex takes no PDF input) is written to a private temp
// file named in the text, so the model can read it with its shell (pdftotext) instead of never seeing it.
export function codexInput(message, text, { tmpRoot = os.tmpdir(), onDir = () => {} } = {}) {
  const obj = message && typeof message === "object" ? message : {};
  const images = (obj.images || []).filter((image) => image?.data);
  const pdfs = (obj.files || []).filter((file) => file?.data && file.mimeType === "application/pdf");
  const paths = [];
  if (pdfs.length) {
    const dir = fs.mkdtempSync(path.join(tmpRoot, "griffin-codex-att-"));
    onDir(dir);
    pdfs.forEach((file, i) => {
      const base = String(file.name || "file.pdf").replace(/[^\w.\-]+/g, "_").slice(-80) || "file.pdf";
      const p = path.join(dir, `${i + 1}-${base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`}`);
      fs.writeFileSync(p, Buffer.from(String(file.data), "base64"), { mode: 0o600 });
      paths.push(p);
    });
  }
  const body = paths.length ? `${text}\n\n[فایل PDF پیوست: ${paths.join("، ")}]` : text; // i18n-ignore: prompt for the model
  return [
    { type: "text", text: body || (images.length ? "(image)" : ""), text_elements: [] },
    ...images.map((image) => ({ type: "image", url: `data:${image.mimeType || "image/png"};base64,${String(image.data)}` })),
  ];
}

// The chat's commit identity (the owner's GitLab name/email) for every shell command Codex runs on the thread:
// Codex's own shell_environment_policy.set, given per thread as a config override (the app-server is per account).
export const codexGitEnv = (author) =>
  author?.email ? { GIT_AUTHOR_NAME: author.name || author.email, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name || author.email, GIT_COMMITTER_EMAIL: author.email } : {};

const limitCodes = new Set(["usageLimitExceeded", "rateLimitExceeded", "sessionBudgetExceeded", "serverOverloaded"]);
const errorInfoName = (info) => (typeof info === "string" ? info : info && typeof info === "object" ? Object.keys(info)[0] || "" : "");

// A tool call's arguments as the timeline and the design gate read them: a file change carries its paths in
// `changes` (it has no command).
const argsOf = (it) => (it.type === "mcpToolCall" ? it.arguments : it.type === "fileChange" ? { changes: it.changes || [] } : { command: it.command });
const mcpTool = (name, args) => ({ type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: String(name || "tool"), args: args && typeof args === "object" ? args : {} } });
// An MCP result's content blocks as the text the tool returned, never the JSON of the block list; a non-text
// block (an image) becomes a short marker, an error object its message.
export const unwrapMcpContent = (content) => {
  if (typeof content === "string") return content;
  if (Array.isArray(content) && content.length && content.every((p) => p && typeof p === "object" && typeof p.type === "string")) {
    return content.map((p) => (p.type === "text" && typeof p.text === "string" ? p.text : `[${p.type}]`)).join("\n");
  }
  if (content && typeof content === "object" && !Array.isArray(content) && typeof content.message === "string") return content.message;
  return JSON.stringify(content ?? "");
};
const toolResult = (item) => ({
  status: item.status === "failed" || item.error ? "error" : "success",
  value: { content: [{ type: "text", text: maskText(typeof item.result === "string" ? item.result : unwrapMcpContent(item.result?.content ?? item.result ?? item.error ?? item.aggregatedOutput ?? "")) }] },
});

// Codex's own sandbox (workspace-write / read-only) needs bubblewrap + user namespaces. The Griffin container has neither
// («bubblewrap is missing»: every shell command of the chat failed), and the container is already the isolation boundary,
// so a trusted engine runs without Codex's inner sandbox there. GRIFFIN_CODEX_SANDBOX forces a mode.
// Chat modes in which a turn may change files (claude.mjs PERMISSION_MODES: plan and ask only read).
const WRITE_MODES = new Set(["agent", "auto", "edits"]);

export function codexSandboxMode(securityProfile, env = process.env, { hasBwrap } = {}) {
  const forced = String(env.GRIFFIN_CODEX_SANDBOX || "").trim();
  if (["read-only", "workspace-write", "danger-full-access"].includes(forced)) return forced;
  if (securityProfile !== SECURITY_TRUSTED) return "read-only";
  const bwrap = hasBwrap ?? String(env.PATH || "").split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, "bwrap")));
  return bwrap ? "workspace-write" : "danger-full-access";
}

// a − b for Codex's TokenUsage counters, never below zero.
function minusUsage(a = {}, b = {}) {
  const out = {};
  for (const key of ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens", "cacheWriteInputTokens"]) {
    if (a[key] != null) out[key] = Math.max(0, (Number(a[key]) || 0) - (Number(b[key]) || 0));
  }
  return out;
}

export function createCodexCliProvider({ id, defaultModel = DEFAULT_CODEX_CLI_MODEL, binary = "", dataDir = "", egress = null, securityProfile = SECURITY_TRUSTED, spawnImpl, env = process.env, setupDeadlineMs, apiKey = "", baseUrl = "", fetchImpl = globalThis.fetch } = {}) {
  // apiKey + baseUrl: a key account — Codex (the only client such a site allows) talks to baseUrl with the key.
  const keyed = Boolean(apiKey && baseUrl);
  const server = () => appServerFor(id, { bin: resolveCodexBinary({ customBin: binary, env }), egress, spawnImpl, setupDeadlineMs, ...(keyed ? { apiKey, baseUrl } : {}), env: { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) } });

  // The site's own /models answers with what the key may use (its Codex catalogue lists models it does not sell).
  async function listKeyedModels() {
    const r = await fetchImpl(`${String(baseUrl).replace(/\/+$/, "")}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`models ${r.status}`);
    const j = await r.json();
    return (j?.data || []).map((m) => ({ id: String(m.id), name: String(m.display_name || m.id), label: String(m.display_name || m.id), provider: PROVIDER_OPENAI }));
  }

  async function listModels() {
    if (keyed) {
      try {
        const list = await listKeyedModels();
        if (list.length) return list;
      } catch {}
      return [{ id: defaultModel, name: defaultModel, label: defaultModel, provider: PROVIDER_OPENAI }];
    }
    try {
      const r = await server().request("model/list", {});
      const list = (r?.data || r?.models || []).filter((m) => !m.hidden).map((m) => ({ id: String(m.id || m.model), name: String(m.displayName || m.id || m.model), label: String(m.displayName || m.id || m.model), provider: PROVIDER_OPENAI }));
      if (list.length) return list;
    } catch {}
    return CODEX_CLI_MODELS.map((m) => ({ ...m, provider: PROVIDER_OPENAI }));
  }

  async function health() {
    if (keyed) {
      try {
        await listKeyedModels();
        return { ok: true, status: 200, mode: "codex-cli-key" };
      } catch (error) {
        return { ok: false, error: String(error?.message || error), mode: "codex-cli-key" };
      }
    }
    try {
      const r = await server().request("account/read", { refreshToken: false });
      return r?.account ? { ok: true, status: 200, mode: "codex-cli" } : { ok: false, status: 401, error: "not_signed_in", mode: "codex-cli" };
    } catch (error) {
      return { ok: false, error: String(error?.message || error), mode: "codex-cli" };
    }
  }

  const turnGate = createTurnGate(maxTurnsFromEnv(env));
  function makeAgent(initialThreadId, options = {}) {
    let threadId = initialThreadId ? String(initialThreadId) : null;
    const fallbackId = threadId || randomUUID();
    return {
      get agentId() {
        return threadId || fallbackId;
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
        let turnId = null;
        let interrupted = false;
        let mcp = null;
        const attachmentDirs = []; // PDF copies for this turn, removed when it ends
        const run = {
          id: randomUUID(),
          supports: (cap) => cap === "cancel",
          async cancel() {
            interrupted = true;
            mcp?.close().catch(() => {});
            if (threadId && turnId) await server().request("turn/interrupt", { threadId, turnId }).catch(() => {});
            else finish({ status: "cancelled" });
          },
          wait: () => done,
        };
        const emit = (update) => sendOptions.onDelta?.({ update });

        (async () => {
          let off = () => {};
          try {
            const srv = server();
            const tools = options.customTools || {};
            const home = codexHomeDir(id, { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) });
            const config = { ...THREAD_CONFIG, ...(options.griffinToolsOnly ? { "features.shell_tool": false } : {}) };
            const gitEnv = codexGitEnv(options.gitAuthor);
            if (Object.keys(gitEnv).length) config["shell_environment_policy.set"] = gitEnv;
            const bindTools = async (sessionId) => {
              mcp = await openMcpTurn({ root: home, chatId: options.chatId, sessionId, tools, redact: (options.runSecurityProfile ?? securityProfile) !== SECURITY_TRUSTED });
              config.mcp_servers = mcp.command
                ? { griffin: { command: mcp.command[0], args: mcp.command.slice(1), tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC } }
                : {};
            };
            await bindTools(threadId);
            if (interrupted) return finish({ status: "cancelled" });
            const model = String(sendOptions.model?.id || options.model?.id || options.model || defaultModel);
            const rules = options.rules ? String(options.rules).trim() : "";
            const trusted = (options.runSecurityProfile ?? securityProfile) === SECURITY_TRUSTED;
            // Griffin's tools only (Codex's own shell is off): a read-only sandbox made Codex tell the owner the folder
            // could not be written, whatever the note below said (GPT-6.1 Terra quit 3 of 4 benchmark runs without
            // trying a write, 2026-12-30, and a colleague's chat the same day). In a trusted chat's own worktree, in a
            // mode that may write, the sandbox is workspace-write: Codex may also patch files there itself, confined
            // to that folder. Everywhere else it stays read-only.
            const writable = Boolean(options.griffinToolsOnly && options.ownWorktree && trusted && WRITE_MODES.has(sendOptions.mode || "agent"));
            const toolsOnlyNote = options.griffinToolsOnly && trusted && !writable
              ? "Note: Codex's internal sandbox is set to read-only only because Codex's own built-in shell and file tools are turned off in this chat. The workspace IS writable through Griffin's MCP tools (repo_edit, repo_write, repo_git, Bash, Edit, Write, debug_exec) — use those tools instead of reporting the folder as read-only."
              : "";
            const developerInstructions = [rules, toolsOnlyNote].filter(Boolean).join("\n\n");
            const threadParams = {
              model,
              cwd: options.cwd || process.cwd(),
              approvalPolicy: "never",
              sandbox: options.griffinToolsOnly ? (writable ? "workspace-write" : "read-only") : codexSandboxMode(securityProfile, env),
              config,
              ...(developerInstructions ? { developerInstructions } : {}),
            };
            let started;
            let resumedThread = false;
            if (threadId) {
              // A thread Codex no longer has (its rollout was cleaned up, another CODEX_HOME) starts again rather than failing the chat.
              started = await srv.request("thread/resume", { threadId, ...threadParams }).catch((error) => (isThreadNotFoundError(error) ? null : Promise.reject(error)));
              resumedThread = Boolean(started);
              if (!started) {
                threadId = null;
                await mcp.close();
                if (interrupted) return finish({ status: "cancelled" });
                await bindTools(null);
              }
            }
            if (interrupted) return finish({ status: "cancelled" });
            if (!started) started = await srv.request("thread/start", threadParams);
            threadId = String(started?.thread?.id || threadId || "");
            if (!threadId) throw new Error("codex thread did not start");
            mcp.remember(threadId);
            sendOptions.onSessionId?.(threadId);
            if (interrupted) return finish({ status: "cancelled" });

            let usage = null;
            let ctxWindow = 0;
            // Codex reports the THREAD's running total (and the last request): the turn's own usage is the
            // total minus where it stood before the turn's first request, and the context it sent is that
            // last request's input. Reporting the total as the turn's made every turn bill the whole thread
            // again (a long chat «used» 105M tokens) and the context gauge could never see the real size.
            let base = null;
            let lastRequest = null;
            let failure = null;
            const items = new Map();
            // Codex asks to confirm a Griffin tool → whether this turn runs it (see requestHandler): trusted, above.
            const offApprover = typeof srv.setApprover === "function"
              ? srv.setApprover(threadId, ({ itemId, toolName }) => {
                  if (trusted) return true;
                  const name = toolName || (itemId && items.get(itemId)?.tool) || "";
                  return name === "tool_search" || (Boolean(tools[name]) && toolReadOnly(name, tools[name]));
                })
              : () => {};
            const offNotes = srv.onNotification((m) => {
              const p = m.params || {};
              if (p.threadId && p.threadId !== threadId) return;
              switch (m.method) {
                case "item/agentMessage/delta":
                  emit({ type: "text-delta", text: String(p.delta || "") });
                  break;
                case "item/reasoning/summaryTextDelta":
                case "item/reasoning/textDelta":
                  emit({ type: "thinking-delta", text: String(p.delta || "") });
                  break;
                case "item/started": {
                  const it = p.item || {};
                  if (it.type === "mcpToolCall" || it.type === "commandExecution" || it.type === "fileChange") {
                    items.set(it.id, it);
                    const name = it.type === "mcpToolCall" ? it.tool : it.type === "commandExecution" ? "shell" : "apply_patch";
                    emit({ type: "tool-call-started", callId: it.id, toolCall: mcpTool(name, argsOf(it)) });
                  }
                  break;
                }
                case "item/completed": {
                  const it = p.item || {};
                  if (items.has(it.id)) {
                    const name = it.type === "mcpToolCall" ? it.tool : it.type === "commandExecution" ? "shell" : "apply_patch";
                    emit({ type: "tool-call-completed", callId: it.id, toolCall: { ...mcpTool(name, argsOf(it)), result: toolResult(it) } });
                  }
                  break;
                }
                case "thread/tokenUsage/updated":
                  if (p.tokenUsage?.total && !base && Number(p.tokenUsage.last?.inputTokens) > 0) base = minusUsage(p.tokenUsage.total, p.tokenUsage.last);
                  usage = p.tokenUsage?.total || usage;
                  lastRequest = p.tokenUsage?.last || lastRequest;
                  // Codex's own window for the model (ThreadTokenUsage.modelContextWindow).
                  ctxWindow = Number(p.tokenUsage?.modelContextWindow) > 0 ? Math.floor(Number(p.tokenUsage.modelContextWindow)) : ctxWindow;
                  break;
                case "error":
                  if (!p.willRetry) failure = p.error;
                  break;
                case "turn/completed": {
                  const turn = p.turn || {};
                  if (usage) {
                    const own = base ? minusUsage(usage, base) : usage;
                    const context = Number(lastRequest?.inputTokens) || 0;
                    emit({ type: "turn-ended", usage: { input: own.inputTokens - (own.cachedInputTokens || 0), output: own.outputTokens, cacheRead: own.cachedInputTokens || 0, cacheWrite: own.cacheWriteInputTokens || 0, ...(context ? { context } : {}), ...(ctxWindow ? { contextWindow: ctxWindow } : {}) } });
                  }
                  if (turn.status === "completed") return finish({ status: "finished" });
                  if (turn.status === "interrupted" || interrupted) return finish({ status: "cancelled" });
                  const err = turn.error || failure || {};
                  const name = errorInfoName(err.codexErrorInfo);
                  const message = String(err.message || "codex turn failed");
                  // A spent plan sometimes arrives with no codexErrorInfo at all, only the text
                  // («You've hit your usage limit…») or HTTP 429: without a code the runner treated it as
                  // an ordinary error and the turn died on that engine instead of moving to another one.
                  const spent = limitCodes.has(name) || (name !== "unauthorized" && AUTO_FALLBACK_TEXT.test(message));
                  return finish({
                    status: "error",
                    error: { message, ...(spent ? { code: "plan_limit", autoFallback: true } : name === "unauthorized" || /\b401\b|Unauthorized/.test(message) ? { code: "auth" } : {}) },
                  });
                }
              }
            });
            off = () => (offNotes(), offApprover());
            const rawText = typeof message === "string" ? message : String(message?.text || "");
            let text = rawText;
            // Seed fresh Codex threads with prior conversation history (matching Claude/OpenAI/ACP fallback parity).
            if (!resumedThread && Array.isArray(options.seedMessages) && options.seedMessages.length) {
              const transcript = options.seedMessages
                .slice(-24)
                .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${String(m.content || "").slice(0, 2000)}`)
                .join("\n\n");
              if (transcript) text = `[سابقهٔ گفتگوی قبلی — صرفاً برای تداوم زمینه]\n${transcript}\n\n[پیام فعلی]\n${rawText}`; // i18n-ignore: prompt for the model
            }
            const turn = await srv.request("turn/start", {
              threadId,
              input: codexInput(message, text, { onDir: (dir) => attachmentDirs.push(dir) }),
              model,
              ...(sendOptions.effort ? { effort: sendOptions.effort } : {}),
            });
            turnId = turn?.turn?.id || null;
            if (interrupted && turnId) await srv.request("turn/interrupt", { threadId, turnId }).catch(() => {});
            await done;
          } catch (error) {
            finish({
              status: interrupted ? "cancelled" : "error",
              error: isActiveWriterError(error) ? { message: tr(THREAD_IN_USE_MESSAGE), code: "thread_busy" } : { message: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) },
            });
          } finally {
            off();
            if (mcp) await mcp.close().catch(() => {});
            for (const dir of attachmentDirs) fs.rmSync(dir, { recursive: true, force: true });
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
    mode: "codex-cli",
    refreshToolsPerTurn: true,
    plan: "codex",
    defaultModel,
    listModels,
    health,
    // The plan's windows as Codex itself reads them (account/rateLimits/read: a backend read, no model call).
    // A key account has no ChatGPT plan behind it.
    async usage() {
      if (keyed) return null;
      try {
        return { windows: codexCliWindows(await server().request("account/rateLimits/read", {})) };
      } catch (error) {
        return { error: String(error?.rpc?.message || error?.message || error).slice(0, 200) };
      }
    },
    create: (options = {}) => gateAgent(makeAgent(options.agentId || null, options), turnGate),
    resume: (agentId, options = {}) => gateAgent(makeAgent(agentId, options), turnGate),
    resetSession: () => {},
  };
}
