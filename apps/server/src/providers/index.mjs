import { createClaudeProvider, PROVIDER_CLAUDE, CLAUDE_MODELS, claudeModelList } from "./claude.mjs";
import { createAcpRegistryProvider } from "./acp-agents.mjs";
import { createAgyAcpProvider } from "./agy-acp.mjs";
import { createCodexCliProvider } from "./codex-cli.mjs";
import { createCursorProvider, PROVIDER_CURSOR } from "./cursor.mjs";
import { createOpenAIProvider, PROVIDER_OPENAI } from "./openai.mjs";
import { createOpenCodeProvider, PROVIDER_OPENCODE } from "./opencode.mjs";
import { DEFAULT_GOOGLE_ULTRA_MODEL, GOOGLE_ULTRA_PLAN, googleUltraFlavor } from "./opencode-google.mjs";
import { createQoderProvider, PROVIDER_QODER } from "./qoder.mjs";
import {
  PROVIDER_IDS,
  normalizeProvider,
  kindOf,
  KINDS,
  ACCOUNT_KINDS,
  setAccounts,
  SECURITY_TRUSTED,
  SECURITY_ISOLATED,
  SECURITY_PROFILES,
  securityProfileOf,
} from "./ids.mjs";

export {
  PROVIDER_CLAUDE,
  PROVIDER_CURSOR,
  PROVIDER_OPENAI,
  PROVIDER_OPENCODE,
  PROVIDER_QODER,
  CLAUDE_MODELS,
  normalizeProvider,
  PROVIDER_IDS,
  kindOf,
  KINDS,
  ACCOUNT_KINDS,
  setAccounts,
  SECURITY_TRUSTED,
  SECURITY_ISOLATED,
  SECURITY_PROFILES,
  securityProfileOf,
};

// Every engine account id (live: setAccounts adds a second Claude account, an OpenRouter one, …).
export const PROVIDERS = PROVIDER_IDS;
export const DEFAULT_PROVIDER = PROVIDER_CURSOR;

const FACTORY = {
  [PROVIDER_CURSOR]: (a, builtinTools) => createCursorProvider({ apiKey: a.apiKey, defaultModel: a.model || "auto", builtinTools }),
  // a.endpoint (claude-endpoint.mjs): Claude Code against another vendor's Anthropic-compatible endpoint.
  [PROVIDER_CLAUDE]: (a) => createClaudeProvider({ apiKey: a.apiKey, defaultModel: a.model || (a.endpoint ? a.endpoint.defaultModel : "sonnet"), endpoint: a.endpoint || null, egress: a.egress || null, safety: a.safety || null, windowOf: a.windowOf || null }),
  // a.plan (subscription-auth.mjs): a ChatGPT/Codex or Antigravity sign-in instead of a key.
  // a.transport "cli": the vendor's own binary does the sign-in and the calls — `codex app-server` (codex-cli.mjs), `agy acp` (agy-acp.mjs).
  [PROVIDER_OPENAI]: (a, _builtinTools, ctx) =>
    a.acpAgent
      ? createAcpRegistryProvider({ id: a.id, agentId: a.acpAgent, defaultModel: a.model || "", dataDir: ctx?.dataDir || "", egress: a.egress || null, extraEnv: a.acpEnv || {}, securityProfile: a.securityProfile || SECURITY_TRUSTED })
      : a.plan === GOOGLE_ULTRA_PLAN
      ? createOpenCodeProvider({
        id: a.id,
        defaultModel: a.model || DEFAULT_GOOGLE_ULTRA_MODEL,
        reasoningEffort: a.reasoningEffort || "",
        dataDir: ctx?.dataDir || "",
        flavor: googleUltraFlavor({ id: a.id, egress: a.egress || null, signedIn: a.signedIn || (() => true) }),
        // Trusted like the other subscription cards (owner 2026-12-17: «از حالت ایزوله درش بیار»); «ایزوله» on the card still works.
        securityProfile: a.securityProfile || SECURITY_TRUSTED,
      })
      : a.plan === "antigravity"
      ? createAgyAcpProvider({ id: a.id, defaultModel: a.model || undefined, dataDir: ctx?.dataDir || "", egress: a.egress || null, securityProfile: a.securityProfile || SECURITY_TRUSTED })
      : a.codexCli
      ? createCodexCliProvider({ id: a.id, defaultModel: a.model || undefined, apiKey: a.apiKey, baseUrl: a.baseUrl, dataDir: ctx?.dataDir || "", egress: a.egress || null, securityProfile: a.securityProfile || SECURITY_TRUSTED })
      : a.plan === "codex" && a.transport === "cli"
      ? createCodexCliProvider({ id: a.id, defaultModel: a.model || undefined, dataDir: ctx?.dataDir || "", egress: a.egress || null, securityProfile: a.securityProfile || SECURITY_TRUSTED })
      : createOpenAIProvider({
      apiKey: a.apiKey,
      apiKeys: a.apiKeys,
      baseUrl: a.baseUrl,
      defaultModel: a.model || "gpt-4o-mini",
      reasoningEffort: a.reasoningEffort || "",
      plan: a.plan || null,
      credentials: a.credentials || null,
      securityProfile: a.securityProfile || SECURITY_TRUSTED,
      allowAnonymous: Boolean(a.allowAnonymous),
      allowXhigh: Boolean(a.allowXhigh),
      curatedModels: a.curatedModels,
      freeOnlyModels: Boolean(a.freeOnlyModels),
      fallbackPool: a.fallbackPool,
      egress: a.egress || null,
      windowOf: a.windowOf || null,
      headers: a.headers,
      sessionHeader: a.sessionHeader,
    }),
  // A Qoder subscription PAT or Qoder OAuth grant (qoder.mjs): the official Qoder Agent SDK, one daemon per account.
  [PROVIDER_QODER]: (a) => createQoderProvider({ id: a.id, apiKey: a.apiKey, defaultModel: a.model || "auto", egress: a.egress || null, onGrantSave: a.onGrantSave || null }),
  [PROVIDER_OPENCODE]: (a, _builtinTools, ctx) =>
    createOpenCodeProvider({
      id: a.id,
      apiKey: a.apiKey,
      baseUrl: a.baseUrl,
      defaultModel: a.model || "big-pickle",
      reasoningEffort: a.reasoningEffort || "",
      dataDir: ctx?.dataDir || "",
      binary: a.binary || "",
    }),
};

/** One provider object per engine account: accounts = [{ id, apiKey, baseUrl, model, reasoningEffort, endpoint, securityProfile }]. */
export function createProviders({ accounts = [], builtinTools, demoSdk = null, dataDir = "" } = {}) {
  if (demoSdk) {
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return Object.fromEntries(PROVIDER_IDS.map((id) => [id, demoProvider(id, demoSdk, byId.get(id))]));
  }
  const ctx = { dataDir };
  return Object.fromEntries(
    accounts
      .filter((a) => kindOf(a.id))
      .map((a) => [a.id, { ...FACTORY[kindOf(a.id)](a, builtinTools, ctx), id: a.id, kind: kindOf(a.id) }]),
  );
}

function demoProvider(id, demoSdk, account = null) {
  const kind = kindOf(id);
  return {
    id,
    kind,
    securityProfile: securityProfileOf({ id, kind }),
    defaultModel: account?.model || (kind === PROVIDER_CLAUDE ? "sonnet" : kind === PROVIDER_OPENCODE ? "big-pickle" : "auto"),
    listModels: async () =>
      kind === PROVIDER_CLAUDE ? claudeModelList().map((m) => ({ ...m, provider: id })) : [{ id: "demo", name: "Demo", provider: id }],
    health: async () => ({ ok: true, status: 200, ms: 1 }),
    create: (o) => demoSdk.create(toDemoOptions(o)),
    resume: (agentId, o) => demoSdk.resume(agentId, toDemoOptions(o)),
  };
}

function toDemoOptions(options) {
  return {
    apiKey: "demo",
    model: options.model || { id: "demo" },
    tools: [],
    local: {
      cwd: options.cwd || "/tmp",
      settingSources: [],
      customTools: options.customTools,
    },
  };
}
