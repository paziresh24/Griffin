import { tr } from "../i18n.mjs";
import { genv } from "../env.mjs";
import { ENGINE_UNAVAILABLE } from "../plan-fallback.mjs";
import { AGY_ACCESS_BLOCKED, AGY_LICENSE_TEXT, AGY_VERIFY_TEXT } from "../engine-state.mjs";
import { agyUsageError, agyUsageRows, agyUsageSeenAt, agyUsageWindows, forgetAgyUsage, parseAgyQuotaSummary, readAgyUsage } from "../agy-quota.mjs";
import { execFileSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  ACP_SETTLE,
  acpDirs,
  acpEnv,
  connectionFor as coreConnectionFor,
  createAcpAuth,
  createAcpConnection,
  createAcpProvider,
  newSettleWatch,
  permissionOutcome,
  promptUsage,
  removeAcpState,
  resolveAcpBinary,
  stopConnection as coreStopConnection,
  versionAtLeast as coreVersionAtLeast,
} from "./acp-core.mjs";

// A Google Antigravity subscription through Google's own CLI in Agent Client Protocol mode (`agy acp`)
// instead of Griffin calling Cloud Code with the app's OAuth client. The ACP machinery is acp-core.mjs;
// this file is the Antigravity flavor, ported from T3 Code's `isAntigravityCli` flavor:
//   sign-in   `agy acp --login`: prints a Google link, reads the pasted code or page address on stdin
//   a turn    agy settles session/prompt early (replies end with usage_update, tools may run on), so the
//             core holds the turn until quiet; it freezes its tool list per turn, so many tools go
//             through tool_search / tool_call; PromptResponse.usage has agy 1.5's meaning
// Needs agy >= 1.5.1 (older runtimes serve only allow-listed editors).

export const AGY_MIN_VERSION = [1, 5, 1];
export const DEFAULT_AGY_MODEL = "gemini-4-hydrogen";
export const AGY_MODELS = [{ id: DEFAULT_AGY_MODEL, name: "Gemini 4 Hydrogen", label: "Gemini 4 Hydrogen" }];
export const AGY_SETTLE = ACP_SETTLE;
export { AGY_ACCESS_BLOCKED };
const AGY_LIMIT_TEXT = /quota|rate.?limit|RESOURCE_EXHAUSTED|\b429\b|exhaust|usage limit|limit (?:reached|exceeded)|reached (?:your|the)[^.]{0,40}limit|resets? (?:in|at|after)|try again (?:in|later|after)|capacity/i;
const AGY_AUTH = new RegExp(`authentication required|not signed in|unauthenticated|verify your account|${AGY_VERIFY_TEXT.source}|\\b401\\b|${AGY_ACCESS_BLOCKED.source}|${AGY_LICENSE_TEXT.source}`, "i");

/** agy 1.5 emits account blocks (#3501, ToS disabled) as a normal agent_message_chunk and ends with end_turn. */
const ONLY_TOS_BANNER = /^⚠?\s*This service has been disabled in this account for violation of Terms of Service\.\s*Please submit an appeal to continue using this product\.?$/i;
// A ⚠ line held after the answer began (acp-core bannerStart) is a quota error only in agy's own words, never a
// model's «⚠ mind the rate limit» note.
// Google's content filter refused the model's answer for this request, four times («⚠ agent executor error: …
// A response attempt was blocked by content safety filters / Output retries exhausted after 4 attempts»). Its
// «exhausted» read as a spent plan: the account's Claude pool was marked spent for an hour and chats moved away
// while 91% of it was left (2026-12-30); after a thought the line even ended the turn «finished». The request is
// the problem, not the account: its own code, no limit mark, no move.
export const AGY_CONTENT_BLOCKED = /blocked by content safety|content safety filters?/i;
const AGY_BANNER_LIMIT = /quota reached|RESOURCE_EXHAUSTED|exhausted your|\bresets? (?:in|at|after) \d/i;
// One model request Google's side dropped («⚠ INVALID_ARGUMENT (code 400): …», 5xx): not the account, not a quota.
const AGY_UPSTREAM = /^⚠\s*[A-Z][A-Z_]{3,}\s*\(code (?:400|5\d\d)\):/;
// agy could not load its model plan, so the turn never started («⚠ failed to construct executor: plan model not
// specified; you must specify a valid model»). Seen 42 times on 2026-12-29/30 while the account's VPN exit was
// down: each turn ended «finished» with this line as the answer. It is the engine being unreachable, not an answer.
const AGY_NO_EXECUTOR = /^⚠\s*failed to construct executor\b/i;
export function agyReplyError(text, { sawThought = false, toolCalls = 0, banner = false } = {}) {
  const trimmed = String(text || "").trim();
  // The vendor sends this exact sentence with an end_turn; a thought before it does not make it an answer
  // (42 ops alarms ended «finished» on it). Longer text quoting it stays a legitimate explanation.
  if (ONLY_TOS_BANNER.test(trimmed.replace(/\s+/g, " "))) return { message: trimmed, code: "auth" };
  if (trimmed.startsWith("⚠") && trimmed.length <= 500 && AGY_CONTENT_BLOCKED.test(trimmed)) return { message: tr("فیلتر محتوای Google پاسخ این مدل را برای همین درخواست رد کرد؛ این سقف مصرف نیست. دوباره بفرستید یا مدل دیگری را انتخاب کنید."), code: "content_blocked" };
  if (sawThought || toolCalls > 0) return null;
  if (!trimmed || trimmed.length > 500) return null;
  if (AGY_NO_EXECUTOR.test(trimmed)) return { message: tr("Antigravity نتوانست مدل را آماده کند؛ معمولاً یعنی راه اینترنت این حساب قطع است. ({detail})", { detail: trimmed.replace(/^⚠\s*/, "") }), code: ENGINE_UNAVAILABLE };
  if (AGY_UPSTREAM.test(trimmed) && !AGY_BANNER_LIMIT.test(trimmed)) return { message: tr("سرور Google درخواست مدل را وسط کار رد کرد و دو بار ادامه دادن هم جواب نداد؛ «ادامه بده» بفرستید. ({detail})", { detail: trimmed.replace(/^⚠\s*/, "") }), code: "upstream" };
  if (AGY_LICENSE_TEXT.test(trimmed)) return { message: trimmed, code: "license_required" };
  if (AGY_ACCESS_BLOCKED.test(trimmed) && !sawThought && !toolCalls) return { message: trimmed, code: "auth" };
  if (AGY_VERIFY_TEXT.test(trimmed)) {
    const url = trimmed.match(/https?:\/\/\S+/)?.[0]?.replace(/[)\].,]+$/, "") || null;
    return { message: url && !trimmed.includes(url) ? `${trimmed}\n${url}` : trimmed, code: "auth", verifyUrl: url };
  }
  if (AGY_LIMIT_TEXT.test(trimmed) && (!banner || AGY_BANNER_LIMIT.test(trimmed)) && (trimmed.startsWith("⚠") || trimmed.length < 300)) return { message: trimmed, code: "plan_limit", ...(agyPoolOfBanner(trimmed) ? { pool: agyPoolOfBanner(trimmed) } : {}) };
  return null;
}
// The pool a quota banner names (recorded 2026-12-20/21): «⚠ Third-party quota reached. Please switch to Gemini models …»
// is the Claude and GPT pool, «⚠ Individual quota reached. …» the account's own (Gemini) one.
export const agyPoolOfBanner = (text) => (/third-party quota|switch to gemini/i.test(text) ? "claude" : /individual quota|switch to (?:claude|third-party)/i.test(text) ? "gemini" : null);

const AGY_TOKEN_REL = [".gemini", "antigravity-cli", "antigravity-oauth-token"];

/** Only the signed-in Google email is read from agy's local token file; tokens themselves never leave HOME. */
export function readAgyIdentity(id, env = process.env) {
  try {
    const raw = fsSync.readFileSync(path.join(acpDirs(AGY_FLAVOR, id, env).home, ...AGY_TOKEN_REL), "utf8");
    const parsed = JSON.parse(raw);
    const email = typeof parsed?.id_token_email === "string" ? parsed.id_token_email.trim() : "";
    return email ? { email } : null;
  } catch {
    return null;
  }
}

export function clearAgyLogin(id, env = process.env) {
  try {
    fsSync.rmSync(path.join(acpDirs(AGY_FLAVOR, id, env).home, ...AGY_TOKEN_REL), { force: true });
  } catch {}
}


const AGY_EFFORTS = new Set(["low", "medium", "high", "xhigh"]);
const labelCache = new Map(); // account id -> { at, labels: Map<variant id, label> }
/** `agy models` prints «<variant id>\t<label>» (gemini-4-neon-high → Gemini Neon (High)); cached ten minutes per account. */
export function agyModelLabels(id, { bin, env = process.env, run = execFileSync } = {}) {
  const hit = labelCache.get(id);
  if (hit && Date.now() - hit.at < 600_000) return hit.labels;
  const labels = new Map();
  try {
    const out = String(run(bin, ["models"], { env: agyEnv(id, null, env), timeout: 20_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    for (const line of out.split("\n")) {
      const [vid, label] = line.split("\t");
      if (vid && label && /^[a-z0-9][a-z0-9._-]*$/i.test(vid.trim())) labels.set(vid.trim().toLowerCase(), label.trim());
    }
  } catch {
    /* not signed in or no binary: the value then goes through as written */
  }
  labelCache.set(id, { at: Date.now(), labels });
  return labels;
}
/**
 * The «Orchestrator» models of agy plan with one model and hand the plan to another (Planner / Executor,
 * each with its own thinking effort). ACP offers no per-session option for that, only agy's `--settings`
 * key "orchestrator": a map of strings whose values are a model's display label WITH its effort, e.g.
 * {"planner":"Gemini Neon (High)","executor":"Gemini Helium (Medium)"} (measured 2026-12-19: a variant id
 * like gemini-4-neon-low selects the model but silently keeps High). The roles come from the install
 * settings (config.mjs AGY_ORCH_*: a model id such as gemini-4-neon, or the label itself, plus an effort);
 * `labels` (agyModelLabels) turns id+effort into that label. A role left empty keeps agy's own default.
 * Returns the argv to add, or [].
 */
export function agyOrchestratorArgs(env = process.env, labels = new Map()) {
  // The settings page overrides are visible only through process.env (env.mjs); a run's env is a copy.
  const get = (key) => String(genv(key, "", process.env) || genv(key, "", env) || "").trim();
  const role = (name) => {
    const model = get(`AGY_ORCH_${name}`);
    if (!model || !/^[a-z0-9][a-z0-9._ ()-]*$/i.test(model)) return "";
    const effort = get(`AGY_ORCH_${name}_EFFORT`).toLowerCase();
    const named = /-(?:low|medium|high|xhigh)$/i.test(model);
    const variant = (AGY_EFFORTS.has(effort) && !named ? `${model}-${effort}` : model).toLowerCase();
    return labels.get(variant) || model;
  };
  const planner = role("PLANNER");
  const executor = role("EXECUTOR");
  if (!planner && !executor) return [];
  return ["--settings", JSON.stringify({ orchestrator: { ...(planner ? { planner } : {}), ...(executor ? { executor } : {}) } })];
}

export const AGY_FLAVOR = {
  key: "agy",
  label: "Antigravity",
  plan: "antigravity",
  mode: "agy-acp",
  stateDir: "agy-accounts",
  binary: { env: "GRIFFIN_AGY_BIN", name: "agy", fallbacks: [path.join(os.homedir(), ".local", "bin", "agy")] },
  // i18n-dynamic-start: translated in acp-core.mjs
  installHint: "curl -fsSL https://antigravity.google/cli/install.sh | bash یا GRIFFIN_AGY_BIN.",
  // i18n-dynamic-end
  // agy keeps its state under HOME (--app-data-dir must be relative to it), so the per-account HOME is the isolation.
  // `--settings <json>` is a global flag of agy: it goes BEFORE the «acp» subcommand (`agy acp --settings` fails
  // with «flags provided but not defined»); everything else goes after it.
  args: (extra = []) => {
    const at = extra.indexOf("--settings");
    const global = at >= 0 ? extra.slice(at, at + 2) : [];
    const rest = at >= 0 ? [...extra.slice(0, at), ...extra.slice(at + 2)] : extra;
    return [...global, "acp", ...rest, "--disable-telemetry"];
  },
  // Extra argv for the long-lived server process only (not --login); a change restarts the connection.
  serverArgs: (env, { id, bin } = {}) => {
    const wanted = agyOrchestratorArgs(env);
    return wanted.length && id && bin ? agyOrchestratorArgs(env, agyModelLabels(id, { bin, env })) : wanted;
  },
  minVersion: AGY_MIN_VERSION,
  authMethodId: "oauth-personal",
  models: AGY_MODELS,
  liveModels: true,
  authText: AGY_AUTH,
  licenseText: AGY_LICENSE_TEXT,
  blockedText: AGY_CONTENT_BLOCKED,
  replyError: agyReplyError,
  // agy prints a quota or account banner as the turn's LAST message chunk, also after thoughts and tools
  // («…answer.\n\n⚠ Third-party quota reached … Resets in 142h6m47s.», owner 2026-12-21): from a line that opens
  // with ⚠ the core holds the text and asks replyError at the turn's end, so it becomes the error card.
  bannerStart: /(?:^|\n)[ \t]*⚠/,
  readIdentity: readAgyIdentity,
  clearLogin: clearAgyLogin,
  defaultModel: DEFAULT_AGY_MODEL,
  // i18n-dynamic-start: translated in acp-core.mjs
  notSignedIn: "این حساب هنوز وارد نشده؛ «ورود با Google» را بزنید.",
  // i18n-dynamic-end
  login: { args: ["--login"], linkRe: /https:\/\/accounts\.google\.com\/\S+/ },
  proxyMinTools: 12,
  // A session from before its tool binding existed remembers tool names hashed from an old argv: after a
  // restart every bridged call failed (36 errors in one chat). Such a session starts fresh, seeded.
  restartLegacyMcp: true,
  // agy's MCP client ends a tool call after 180 s («MCP tool call … timed out after»): 16 of the last 150
  // runs' calls, nearly all waiting for the owner or for another agent, whose answer was then lost (2026-12-23).
  mcpCallTimeoutMs: 180_000,
  // Gemini rejects `enum: [""]` and union schemas in function declarations (mcp-bridge.mjs geminiSafeSchema).
  mcpSchema: "gemini",
  // The agent appends our rules to its own system prompt when it says it can.
  sessionMeta: (rules, info) => (info ? { antigravity: { systemPrompt: { append: rules } } } : null),
};

export const agyDirs = (id, env = process.env) => acpDirs(AGY_FLAVOR, id, env);
export const resolveAgyBinary = (opts) => resolveAcpBinary(AGY_FLAVOR, opts);
export const agyEnv = (id, egress = null, env = process.env) => acpEnv(AGY_FLAVOR, id, egress, env);
export const agyArgs = (_id, extra = []) => AGY_FLAVOR.args(extra);
export const versionAtLeast = (version, min = AGY_MIN_VERSION) => coreVersionAtLeast(version, min);
export const connectionFor = (id, opts) => coreConnectionFor(AGY_FLAVOR, id, opts);
export const stopConnection = (id) => coreStopConnection(AGY_FLAVOR, id);
export const removeAgyState = (id, env = process.env) => removeAcpState(AGY_FLAVOR, id, env);
export const createAgyAuth = (opts) => createAcpAuth(AGY_FLAVOR, opts);
// The ACP server only logs a failed eligibility check and keeps serving. Its process runs agy's language server
// on 127.0.0.1, and RetrieveUserQuotaSummary there answers the two quota pools without a session or a model call
// (measured 2026-12-22, agy 1.5.21). The port is random; the server names it in its log.
const AGY_HTTP_PORT = /Language server listening on random port at (\d+) for HTTP[ \t\r]*$/m;
const AGY_QUOTA_PATH = "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary";

// Its own agent: the default one would send this through HTTP_PROXY (NODE_USE_ENV_PROXY).
const postLocal = (port, urlPath, timeoutMs) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: urlPath, method: "POST", agent: new http.Agent(), headers: { "content-type": "application/json", "connect-protocol-version": "1" }, signal: AbortSignal.timeout(timeoutMs) },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => (res.statusCode === 200 ? resolve(body) : reject(new Error(`agy quota: HTTP ${res.statusCode}`))));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end("{}");
  });

/** One account's pools through a short-lived `agy acp` of its own (never a chat's connection); null when unread. */
export async function readAgyUsageViaAcp({ bin, env, spawnImpl, timeoutMs = 30_000 }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "griffin-agy-usage-"));
  const log = path.join(dir, "acp.log");
  const conn = createAcpConnection({
    flavor: AGY_FLAVOR,
    bin,
    env,
    args: agyArgs(null, ["--log-file", log]),
    spawnImpl,
    requestTimeoutMs: timeoutMs,
    onRequest: () => ({ outcome: { outcome: "cancelled" } }),
  });
  try {
    await conn.ensure();
    await conn.request("authenticate", { methodId: AGY_FLAVOR.authMethodId });
    const port = AGY_HTTP_PORT.exec(await fs.readFile(log, "utf8"))?.[1];
    return port ? parseAgyQuotaSummary(await postLocal(Number(port), AGY_QUOTA_PATH, timeoutMs)) : null;
  } catch {
    return null;
  } finally {
    conn.stop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function createAgyAcpProvider(opts) {
  const provider = createAcpProvider(AGY_FLAVOR, opts);
  return {
    ...provider,
    async listModels() {
      const models = await provider.listModels();
      return models.map((m) => /^gemini-[0-3](?:\.|-|$)/i.test(m.id) ? { ...m, more: true } : m);
    },
    async usage({ fresh = false, peek = false } = {}) {
      // ACP token counts describe a turn or its context; the pools (Gemini / Claude and GPT, five-hour and weekly)
      // come from `agy -p "/usage"`, which answers without calling a model (agy-quota.mjs); when Google refuses that
      // one-shot as not eligible, from the ACP server's process (readAgyUsageViaAcp).
      const { id, dataDir, egress, binary, spawnImpl, env = process.env, runUsage } = opts;
      const runEnv = { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) };
      let bin;
      try {
        bin = resolveAgyBinary({ customBin: binary, env });
      } catch {
        return { quotaUnavailable: true, windows: [] };
      }
      // Keyed by the account AND the Google login it holds now: a card signed out, signed in as someone else, or
      // removed and made again under the same id never shows the reading of a login no longer there.
      const email = readAgyIdentity(id, runEnv)?.email;
      if (!email) return { quotaUnavailable: true, windows: [] };
      const key = `${dataDir || ""}:${id}:${email}`;
      const usageEnv = agyEnv(id, egress, runEnv);
      const fallback = () => readAgyUsageViaAcp({ bin, env: usageEnv, spawnImpl });
      const parsed = await readAgyUsage({ bin, env: usageEnv, cwd: os.tmpdir(), key, peek, fallback, ...(fresh ? { cacheMs: 0 } : {}), ...(runUsage ? { run: runUsage } : {}) });
      if (!parsed) return { quotaUnavailable: true, windows: [], error: agyUsageError(key) };
      const seenAt = new Date(agyUsageSeenAt(key) || Date.now()).toISOString();
      // `rows`/`updatedAt` are the Claude card's shape (Providers.jsx), `windows` the usage ring's.
      return { windows: agyUsageWindows(parsed), rows: agyUsageRows(parsed), pools: parsed, seenAt, updatedAt: seenAt };
    },
    forgetUsage() {
      forgetAgyUsage(`${opts.dataDir || ""}:${opts.id}`);
    },
    async probe({ timeoutMs = 30_000 } = {}) {
      const { id, dataDir, egress, binary, spawnImpl, env = process.env } = opts;
      const runEnv = { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) };
      const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "griffin-agy-check-"));
      const conn = createAcpConnection({
        flavor: AGY_FLAVOR,
        bin: resolveAgyBinary({ customBin: binary, env }),
        env: agyEnv(id, egress, runEnv),
        args: agyArgs(id),
        spawnImpl,
        requestTimeoutMs: timeoutMs,
        onRequest: () => ({ outcome: { outcome: "cancelled" } }),
      });
      const stopAt = Date.now() + timeoutMs;
      const timer = setTimeout(() => conn.stop(), timeoutMs);
      let sessionId;
      let replied = false;
      let replyText = "";
      let sawThought = false;
      let toolCalls = 0;
      const off = conn.onNotification(({ method, params }) => {
        if (method !== "session/update" || params?.sessionId !== sessionId) return;
        const u = params.update;
        if (u?.sessionUpdate === "agent_thought_chunk" && u.content?.text?.trim()) sawThought = true;
        else if (u?.sessionUpdate === "tool_call") toolCalls += 1;
        else if (u?.sessionUpdate === "agent_message_chunk" && u.content?.text) {
          const chunk = String(u.content.text);
          if (chunk.trim()) replied = true;
          replyText += chunk;
        }
      });
      try {
        await conn.ensure();
        await conn.request("authenticate", { methodId: AGY_FLAVOR.authMethodId });
        const made = await conn.request("session/new", { cwd, mcpServers: [] });
        sessionId = made?.sessionId;
        if (!sessionId) return { ok: false, detail: "agy session did not start" };
        const result = await conn.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with only the word OK. Do not use any tools." }] });
        // agy may send the text after resolving session/prompt.
        const replyDeadline = Math.min(stopAt, Date.now() + 3_000);
        while (!replied && result?.stopReason === "end_turn" && Date.now() < replyDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (replied && result?.stopReason === "end_turn") {
          const banner = agyReplyError(replyText, { sawThought, toolCalls });
          // Only a refused login is 401 (the key/login is wrong); an engine that could not start is no verdict on it.
          if (banner) return { ok: false, status: banner.code === "plan_limit" ? 429 : banner.code === ENGINE_UNAVAILABLE ? 503 : 401, detail: banner.message };
          return {
            ok: true, status: 200,
            model: made.models?.currentModelId ?? made.configOptions?.find((o) => o.category === "model")?.currentValue,
          };
        }
        return { ok: false, detail: "agy returned no reply" };
      } catch (error) {
        const detail = Date.now() >= stopAt ? "timeout" : String(error?.message || error);
        return { ok: false, status: AGY_AUTH.test(detail) ? 401 : 0, detail };
      } finally {
        clearTimeout(timer);
        off();
        conn.stop();
        await fs.rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

export { createAcpConnection, newSettleWatch, permissionOutcome, promptUsage };
