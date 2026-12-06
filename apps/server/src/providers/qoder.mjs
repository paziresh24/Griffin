import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { query, tool, createSdkMcpServer, forkSession as sdkForkSession, accessToken, startDaemon, hasResolvableQoderWorkerRuntime } from "@qoder-ai/qoder-agent-sdk";
import { makeAgent } from "./claude.mjs";
import { PROVIDER_QODER } from "./ids.mjs";
import { genv } from "../env.mjs";
import { hardenedEnv } from "../claude-safety.mjs";
import { accountEgressEnv } from "../account-egress.mjs";

export { PROVIDER_QODER };

// Qoder's model tiers (the SDK's `model` option); the account's live catalog (daemon.getModels)
// adds the backend models behind them, like Claude's aliases + CLI list.
export const QODER_MODELS = [
  { id: "auto", name: "Qoder Auto", label: "Auto" },
  { id: "ultimate", name: "Qoder Ultimate", label: "Ultimate" },
  { id: "performance", name: "Qoder Performance", label: "Performance" },
  { id: "efficient", name: "Qoder Efficient", label: "Efficient" },
  { id: "lite", name: "Qoder Lite", label: "Lite" },
];

// The tiers first, then every enabled backend model the catalog names (glm51, …). They are real
// models of the account, not older ones: they belong in the picker's main list (owner 2026-11-30:
// the backend models were looked for there and the tiers were all he saw).
export function withQoderModels(base, list) {
  const ids = new Set(base.map((m) => m.id));
  const extra = [];
  for (const m of Array.isArray(list) ? list : []) {
    const id = typeof m?.value === "string" ? m.value.trim() : "";
    if (!id || id === "default" || id.length > 100 || ids.has(id) || m.isEnabled === false) continue;
    ids.add(id);
    const name = String(m.displayName || id).slice(0, 80);
    extra.push({ id, name, label: name, ...(m.description ? { description: String(m.description).slice(0, 120) } : {}) });
  }
  return [...base, ...extra];
}

// A catalog that is only the five tiers is the daemon's own fallback, not this account's live answer.
const tierIds = new Set(QODER_MODELS.map((m) => m.id));
const onlyTiers = (list) => Array.isArray(list) && list.length > 0 && list.every((m) => tierIds.has(String(m?.value || m?.id || "")));
// A real live catalog holds for an hour; the tiers-only / cached answer is asked for again a minute later.
const LIVE_CACHE_MS = 60 * 60_000;
const WEAK_CACHE_MS = 60_000;

/** Where account `id` keeps its Qoder state (sessions, settings): <data>/qoder-accounts/<id>. */
export const qoderConfigDir = (id, env = process.env) => path.join(genv("DATA", "/data", env), "qoder-accounts", String(id));

// The env of the account's daemon: its own config folder, its pinned exit and clock, telemetry off.
// The PAT itself never goes in env — startDaemon gets it as an auth payload (a 0600 temp file).
export function qoderDaemonEnv(id, egress = null, env = process.env) {
  const out = { ...env, QODER_CONFIG_DIR: qoderConfigDir(id, env) };
  delete out.QODER_PERSONAL_ACCESS_TOKEN;
  return hardenedEnv(accountEgressEnv(out, egress), { telemetry: false });
}

// ---- one daemon per account ----
// The SDK's daemon holds ONE credential for every session it carries, so each account gets its own
// (a shared default daemon would run the second account's chats on the first account's PAT). The
// registry is module-level: reconfigureProviders() replaces provider objects without closing them.
const daemons = new Map(); // id -> { fingerprint, promise }
const keyHash = (key) => crypto.createHash("sha256").update(String(key || "")).digest("hex").slice(0, 16);
const fingerprintOf = (id, apiKey, egress, bin) => JSON.stringify([keyHash(apiKey), qoderConfigDir(id), egress?.proxyUrl || "", egress?.timezone || "", bin || ""]);

export async function ensureQoderDaemon(id, { apiKey, egress = null, startDaemonImpl = startDaemon, env = process.env }) {
  if (!apiKey) throw Object.assign(new Error("این حساب هنوز وارد نشده؛ در «موتورها» توکن Qoder را بگذارید."), { code: "auth" });
  const bin = genv("QODER_BIN", "", env);
  const fingerprint = fingerprintOf(id, apiKey, egress, bin);
  const cur = daemons.get(id);
  if (cur && cur.fingerprint === fingerprint) return cur.promise;
  if (cur) {
    daemons.delete(id);
    cur.promise.then((d) => d.stop()).catch(() => {});
  }
  const configDir = qoderConfigDir(id, env);
  fs.mkdirSync(configDir, { recursive: true });
  const promise = startDaemonImpl({
    auth: accessToken(apiKey),
    env: qoderDaemonEnv(id, egress, env),
    launchMode: hasResolvableQoderWorkerRuntime() ? "worker" : "process",
    ...(bin ? { pathToQoderCLIExecutable: bin } : {}),
  }).catch((error) => {
    if (daemons.get(id)?.promise === promise) daemons.delete(id);
    throw error;
  });
  daemons.set(id, { fingerprint, promise });
  return promise;
}

/** Stop one account's daemon (account removed) or every one of them (shutdown). */
export function stopQoderDaemon(id) {
  const cur = daemons.get(id);
  if (!cur) return;
  daemons.delete(id);
  cur.promise.then((d) => d.stop()).catch(() => {});
}
export function stopAllQoderDaemons() {
  for (const id of [...daemons.keys()]) stopQoderDaemon(id);
}

// The driver makeAgent runs with: the Qoder SDK's own MCP helpers, its preset, no Claude-only extras.
// prepareOptions turns the Claude-shaped options into a daemon-bound query: process-level fields
// (env, executable, spawner) belong to startDaemon, not to a daemon-bound Query.
function qoderDriver({ id, apiKey, egress, startDaemonImpl }) {
  return {
    // A chat pins «<account>:<model>» (ids.mjs splitModel); the CLI wants the bare model id — sending
    // «qoder-2:auto» made it answer «Model "qoder-2:auto" is not in the listed models; falling back to auto».
    resolveModel: (modelId) => {
      const raw = String(modelId || "");
      const m = /^qoder(?:-[a-z0-9]{1,24})?:(.+)$/.exec(raw);
      return m ? m[1] : raw;
    },
    noExtras: true,
    noToolSearch: true, // the Qoder CLI has no ToolSearch; every built-in definition loads as is
    noSettings: true,
    preset: "qodercli",
    bypassNeedsFlag: true,
    compactWindow: 0,
    missingKey: "توکن Qoder وارد نشده؛ در تنظیمات ← موتورها وارد شوید",
    mcpSdk: { tool, createSdkMcpServer },
    runEnv: (key, _endpoint, _modelId) => qoderDaemonEnv(id, egress),
    async prepareOptions(opts) {
      // Process-level fields belong to startDaemon; a daemon-bound Query may not carry them.
      // The daemon's env (qoderDaemonEnv) never holds a chat's git identity: the daemon is shared
      // by every chat of the account, and v1 has no Bash — commits go through the app's own tools.
      const { env, pathToClaudeCodeExecutable, spawnClaudeCodeProcess, ...rest } = opts;
      const daemon = await ensureQoderDaemon(id, { apiKey, egress, startDaemonImpl });
      return { ...rest, daemon };
    },
  };
}

const str = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null);
const withinTime = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref?.())]);

// queryImpl / startDaemonImpl / forkImpl: injected so a test runs the whole provider without a CLI.
export function createQoderProvider({ id = PROVIDER_QODER, apiKey, defaultModel = "auto", egress = null, queryImpl = query, startDaemonImpl = startDaemon, forkImpl = sdkForkSession } = {}) {
  const live = { models: null, modelsAt: 0, modelsTtl: 0, modelsAsk: null, account: undefined, accountAt: 0 };
  // What the picker shows, remembered with its own lifetime: a real live catalog for an hour, a weak
  // answer (the five tiers, or the daemon's cache) only until it is asked again — a weak answer kept
  // for the hour is how the backend models stayed hidden (owner 2026-11-30).
  const stamp = (list, wasLive) => {
    if (!Array.isArray(list) || !list.length) return;
    const strong = Boolean(wasLive) && !onlyTiers(list);
    if (!strong && live.models && Date.now() - live.modelsAt < live.modelsTtl) return;
    live.models = list;
    live.modelsTtl = strong ? LIVE_CACHE_MS : WEAK_CACHE_MS;
    live.modelsAt = Date.now();
    console.log(`[qoder:${id}] catalog ${wasLive ? "live" : "cached"} ${list.length} model(s): ${list.slice(0, 8).map((m) => m?.value || m?.id).join(",")}`);
  };
  const daemon = () => ensureQoderDaemon(id, { apiKey, egress, startDaemonImpl });
  const drv = qoderDriver({ id, apiKey, egress, startDaemonImpl });
  return {
    id: PROVIDER_QODER,
    defaultModel,
    async listModels({ waitMs = 6_000 } = {}) {
      const withProvider = (list) => list.map((m) => ({ ...m, provider: id }));
      if (!apiKey) return withProvider(QODER_MODELS);
      if (!live.models || Date.now() - live.modelsAt > live.modelsTtl) {
        live.modelsAsk ??= daemon()
          .then(async (d) => {
            // The daemon accepts the PAT at start but lands it on demand; a get_models before that first
            // landing answers AUTH_REQUIRED, which read as "no backend models" and left the picker on the
            // tiers. Land it here (auth() is fast once landed) and only then ask the live catalog.
            await withinTime(d.auth(), 30_000).catch(() => {});
            // Without fetchStrategy "live" the daemon answers from its catalog cache, which on a fresh
            // account folder holds only the five tiers — the backend models (glm51, …) never showed.
            // The live answer is kept whenever it lands, not only within this call's wait: the first auth
            // landing and the daemon start can take longer than a request waits, and dropping the late
            // answer left the picker on the tiers for the whole cache window.
            const fresh = d
              .getModels({ fetchStrategy: "live" })
              .then((list) => {
                stamp(list, true);
                return list;
              })
              .catch((error) => console.log(`[qoder:${id}] live catalog failed: ${String(error?.message || error).slice(0, 160)}`));
            const now = await withinTime(fresh, 60_000).catch(() => null);
            if (now) return;
            if (!live.models) {
              const cached = await withinTime(d.getModels(), 15_000).catch(() => null);
              stamp(cached, false);
            }
          })
          .catch(() => {})
          .finally(() => {
            live.modelsAsk = null;
          });
        await Promise.race([live.modelsAsk, new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
      }
      const ready = Boolean(live.models) && live.modelsTtl === LIVE_CACHE_MS;
      const list = withProvider(live.models ? withQoderModels(QODER_MODELS, live.models) : QODER_MODELS);
      // The route caches this answer for ten minutes; while it is only the tiers it must not sit there
      // that long, or a slow first catalog keeps the picker on five models after every restart.
      return ready ? list : Object.defineProperty(list, "provisional", { value: true, enumerable: false });
    },
    // Who this account is signed in as ({ email, name, plan, method }), or null.
    async account() {
      if (!apiKey) return null;
      if (live.account !== undefined && Date.now() - live.accountAt < 10 * 60_000) return live.account;
      try {
        const info = await withinTime(daemon().then((d) => d.accountInfo()), 15_000);
        live.account = info ? { email: str(info.email), name: str(info.name), plan: str(info.subscriptionType), method: "qoder" } : null;
      } catch {
        live.account = null;
      }
      live.accountAt = Date.now();
      return live.account;
    },
    async health() {
      if (!apiKey) return { ok: false, error: "no qoder access token" };
      const started = Date.now();
      try {
        // auth() lands the PAT (the first call is as slow as a login) and says whether it stands.
        const ok = await withinTime(daemon().then((d) => d.auth()), 20_000);
        return ok ? { ok: true, status: 200, ms: Date.now() - started } : { ok: false, status: 401, error: "توکن Qoder پذیرفته نشد", ms: Date.now() - started };
      } catch (error) {
        return { ok: false, error: String(error?.message || error).slice(0, 160), ms: Date.now() - started };
      }
    },
    // No probe that spends a real message: the account's own runs are the health signal.
    async probe() {
      return null;
    },
    lastWindows: () => null,
    lastWindowsAt: () => 0,
    async usage() {
      return null;
    },
    async planUsage() {
      return null;
    },
    create(options) {
      return makeAgent(null, options, { apiKey, defaultModel, queryImpl, egress, drv });
    },
    resume(sessionId, options) {
      return makeAgent(sessionId, options, { apiKey, defaultModel, queryImpl, egress, drv });
    },
    // A copy of a conversation up to one entry (SDK forkSession). The SDK finds the session under
    // QODER_CONFIG_DIR of the calling process, so the account's folder is set for the call (forks
    // are serialized: the env is the whole process's).
    async forkSession(sessionId, { upToMessageId = null, cwd = null } = {}) {
      const run = forkChain.then(async () => {
        const prev = process.env.QODER_CONFIG_DIR;
        process.env.QODER_CONFIG_DIR = qoderConfigDir(id);
        try {
          const result = await forkImpl(sessionId, { ...(upToMessageId ? { upToMessageId } : {}), ...(cwd ? { dir: cwd } : {}) });
          if (!result?.sessionId) throw new Error("fork returned no session");
          return result.sessionId;
        } finally {
          if (prev === undefined) delete process.env.QODER_CONFIG_DIR;
          else process.env.QODER_CONFIG_DIR = prev;
        }
      });
      forkChain = run.catch(() => {});
      return run;
    },
    // Files back to their state before the owner message with this id (Query.rewindFiles): a short
    // daemon-bound query resumes the session in its folder, rewinds and exits; nothing is sent.
    async rewindFiles(sessionId, userMessageId, { cwd, dryRun = false, timeoutMs = 30_000 } = {}) {
      for (let tries = 0; ; tries += 1) {
        const abort = new AbortController();
        const d = await daemon();
        const q = queryImpl({
          prompt: (async function* () {
            await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
          })(),
          options: { abortController: abort, cwd, resume: sessionId, enableFileCheckpointing: true, settingSources: [], daemon: d },
        });
        try {
          const rewind = async () => {
            const preview = await q.rewindFiles(userMessageId, { dryRun: true });
            if (!preview?.canRewind || dryRun) return preview;
            const done = await q.rewindFiles(userMessageId);
            return done?.canRewind && !done.filesChanged?.length ? { ...done, filesChanged: preview.filesChanged || [] } : done;
          };
          return await Promise.race([rewind(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs).unref?.())]);
        } catch (error) {
          if (tries || !/already in use/i.test(String(error?.message || error))) throw error;
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        } finally {
          abort.abort();
        }
      }
    },
  };
}

let forkChain = Promise.resolve();
