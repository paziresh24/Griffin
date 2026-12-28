import path from "node:path";
import { genv } from "../env.mjs";
import { tr } from "../i18n.mjs";
import { PROVIDER_OPENAI, SECURITY_TRUSTED } from "./ids.mjs";
import { acpDirs, createAcpAuth, createAcpProvider, removeAcpState } from "./acp-core.mjs";
import { installAgent, loadRegistry, pickDistribution } from "./acp-registry.mjs";
import { KIMI_QUIRKS } from "./kimi-acp.mjs";

// Any agent of the official ACP registry as a Griffin engine, the way T3 Code's «ACP Registry» provider
// runs one adapter for every agent id: the registry row says how to get it (acp-registry.mjs), acp-core.mjs
// runs it, and ACP_AGENT_QUIRKS holds what one agent does differently (T3's per-agent flavor hooks).
// An account names the agent in its settings: { acpAgent: "kimi-code" }.

/**
 * Per-agent flavor overrides, keyed by registry id. Each entry is only what that agent needs beyond the
 * defaults; an agent works without one until a live test shows a quirk (T3 has them for Kimi, Devin, Copilot,
 * Droid, GLM, Mistral Vibe, OpenCode, Claude and Antigravity).
 */
// Claude's ACP adapter takes an appended system prompt in session/new `_meta` (claude-code-acp
// `systemPrompt: { append }`), so its rules go there instead of riding in the first user message.
const CLAUDE_ACP_QUIRKS = { sessionMeta: (rules) => ({ systemPrompt: { append: rules } }) };
export const ACP_AGENT_QUIRKS = { "kimi-code": KIMI_QUIRKS, kimi: KIMI_QUIRKS, "claude-code-acp": CLAUDE_ACP_QUIRKS, "claude-acp": CLAUDE_ACP_QUIRKS };

export const registryRoot = (dataDir, env = process.env) => path.join(dataDir || genv("DATA", "/data", env), "acp-agents");

/** The flavor of one registry agent that has been installed (install = {command, args, env}). */
export function flavorFromInstall(agent, install, { quirks = ACP_AGENT_QUIRKS } = {}) {
  return {
    key: `acp-${agent.id}`,
    label: agent.name,
    plan: agent.id,
    mode: `acp-${agent.id}`,
    stateDir: path.join("acp-state", agent.id),
    binary: { name: path.basename(install.command), fallbacks: [install.command] },
    installHint: tr("{name} {version} ثبت‌شده در رجیستری ACP نصب نشد", { name: agent.name, version: agent.version }),
    args: (extra = []) => [...(install.args || []), ...extra],
    env: install.env || {},
    minVersion: null,
    models: [],
    defaultModel: "",
    ...(quirks[agent.id] || {}),
  };
}

/** Look the agent up, pick its distribution for this machine, install it, and make its flavor. */
export async function prepareFlavor(agentId, { dataDir = "", prefer = "auto", env = process.env, loadRegistryImpl = loadRegistry, installImpl = installAgent, fetchImpl } = {}) {
  const { agents } = await loadRegistryImpl({ dataDir: dataDir || genv("DATA", "/data", env), ...(fetchImpl ? { fetchImpl } : {}) });
  const agent = agents.find((a) => a.id === agentId);
  if (!agent) throw Object.assign(new Error(tr("ایجنت «{id}» در رجیستری ACP نیست.", { id: agentId })), { code: "engine_unavailable" });
  const dist = pickDistribution(agent, { prefer });
  if (!dist) throw Object.assign(new Error(tr("ایجنت «{id}» برای این سرور نسخهٔ اجرایی (binary یا npx) ندارد.", { id: agentId })), { code: "engine_unavailable" });
  const install = await installImpl(agent, dist, { root: registryRoot(dataDir, env), ...(fetchImpl ? { fetchImpl } : {}) });
  const installedAgent = install.version ? { ...agent, version: install.version } : agent;
  return { agent: installedAgent, flavor: flavorFromInstall(installedAgent, install), retryAt: install.retryAt };
}

// Names an account may pass to the agent (an API key for an «env_var» sign-in, a proxy…): plain env names only.
export const cleanEnv = (extra) => Object.fromEntries(Object.entries(extra && typeof extra === "object" ? extra : {}).filter(([k, v]) => /^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === "string"));

/**
 * An engine for the registry agent `agentId`: it is looked up, picked for this machine and installed on first
 * use (not at construction, so building the provider list stays instant and offline-safe), then runs on the core.
 */
export function createAcpRegistryProvider({
  id,
  agentId,
  dataDir = "",
  prefer = "auto",
  defaultModel = "",
  binary = "",
  egress = null,
  extraEnv = {},
  securityProfile = SECURITY_TRUSTED,
  spawnImpl,
  env = process.env,
  settle,
  loadRegistryImpl = loadRegistry,
  installImpl = installAgent,
  fetchImpl,
} = {}) {
  let inner = null;
  let preparing = null;
  let retryAt = 0;
  let installedVersion;
  const prepare = () => {
    if (inner && (!retryAt || Date.now() < retryAt)) return Promise.resolve(inner);
    const start = () => (preparing ||= (async () => {
      const { agent, flavor, retryAt: nextRetry } = await prepareFlavor(agentId, { dataDir, prefer, env, loadRegistryImpl, installImpl, fetchImpl });
      retryAt = nextRetry || 0;
      if (inner && installedVersion === agent.version) return inner;
      installedVersion = agent.version;
      // The account's own names ride on the flavor: acpEnv keeps only the machine's part of `env`.
      inner = createAcpProvider({ ...flavor, env: { ...cleanEnv(extraEnv), ...flavor.env } }, { id, defaultModel: defaultModel || flavor.defaultModel, binary, dataDir, egress, securityProfile, spawnImpl, env, ...(settle ? { settle } : {}) });
      return inner;
    })().finally(() => {
      preparing = null;
    }));
    // A retry of a failed install (npm can hang for its 20-minute timeout) runs in the background while the
    // version already installed keeps serving: before, every turn on the account waited for it.
    if (inner) {
      start().catch(() => {});
      return Promise.resolve(inner);
    }
    return start();
  };

  const lazyAgent = (initialId, options) => {
    let agent = null;
    const fallbackId = initialId || `${agentId}-${Math.random().toString(36).slice(2, 10)}`;
    return {
      get agentId() {
        return agent?.agentId || fallbackId;
      },
      async send(message, sendOptions) {
        if (!agent) {
          let p;
          try {
            p = await prepare();
          } catch (error) {
            // Like every engine: a failure is the run's answer, not a throw.
            return { id: `failed-${fallbackId}`, supports: () => false, cancel: async () => {}, wait: async () => ({ status: "error", error: { message: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) } }) };
          }
          agent = initialId ? p.resume(initialId, options) : p.create(options);
        }
        return agent.send(message, sendOptions);
      },
    };
  };

  return {
    kind: PROVIDER_OPENAI,
    cli: true,
    securityProfile,
    mode: "acp-registry",
    refreshToolsPerTurn: true,
    plan: agentId,
    defaultModel,
    listModels: async () => (await prepare()).listModels(),
    health: async () => {
      try {
        return await (await prepare()).health();
      } catch (error) {
        return { ok: false, error: String(error?.message || error), mode: "acp-registry" };
      }
    },
    create: (options = {}) => lazyAgent(options.agentId || null, options),
    resume: (agentId_, options = {}) => lazyAgent(agentId_, options),
    resetSession: () => {},
    // An agent whose plan quota can be read without a model call (Kimi: readKimiUsage) answers usage(); the rest have none.
    ...(ACP_AGENT_QUIRKS[agentId]?.readUsage
      ? { usage: () => ACP_AGENT_QUIRKS[agentId].readUsage({ home: acpDirs({ stateDir: path.join("acp-state", agentId) }, id, dataDir ? { ...env, GRIFFIN_DATA: dataDir } : env).home, ...(fetchImpl ? { fetchImpl } : {}) }) }
      : {}),
    get flavorReady() {
      return Boolean(inner);
    },
  };
}

/**
 * Sign-in for accounts of registry agents: the agent's terminal login (the link it prints, the code pasted
 * back), through the same core as Antigravity. agentOf(id) is the account's agent; the agent is installed on
 * the first call that needs it.
 */
export function createAcpRegistryAuth({ agentOf, dataDir = "", prefer = "auto", egressOf = () => null, spawnImpl, env = process.env, onConnected, memory, loadRegistryImpl, installImpl, fetchImpl } = {}) {
  const auths = new Map(); // agent id -> auth built on its flavor
  const forAgent = async (agentId) => {
    let a = auths.get(agentId);
    if (!a) {
      const { flavor } = await prepareFlavor(agentId, { dataDir, prefer, env, loadRegistryImpl, installImpl, fetchImpl });
      a = createAcpAuth(flavor, { dataDir, binary: "", egressOf, spawnImpl, env, onConnected, memory });
      auths.set(agentId, a);
    }
    return a;
  };
  const known = (id) => auths.get(agentOf(id));
  return {
    async start(id) {
      return (await forAgent(agentOf(id))).start(id);
    },
    status: (id) => known(id)?.status(id) || { status: "idle" },
    identity(id) {
      const a = known(id);
      if (a) return a.identity(id);
      forAgent(agentOf(id)).catch(() => {}); // warm: the next listing has the answer
      // Until the agent is prepared, the last known answer (a restart is not a sign-out).
      return memory?.get(id) ? { email: null, plan: null, method: "acp" } : null;
    },
    async probe(id) {
      return (await forAgent(agentOf(id))).probe(id);
    },
    async submit(id, code) {
      return (await forAgent(agentOf(id))).submit(id, code);
    },
    cancel: (id) => known(id)?.cancel(id),
    async logout(id) {
      return (await forAgent(agentOf(id))).logout(id);
    },
    /**
     * Removing an engine drops the account's state folder too: it holds the agent's sign-in, and an account
     * made again under the same id would silently inherit it (owner 2026-12-03).
     */
    async remove(id) {
      const agentId = agentOf(id);
      if (!agentId) return;
      try {
        const { flavor } = await prepareFlavor(agentId, { dataDir, prefer, env, loadRegistryImpl, installImpl, fetchImpl });
        removeAcpState(flavor, id, { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) });
      } catch {
        // The registry or the agent is gone: nothing to clean up.
      }
    },
  };
}
