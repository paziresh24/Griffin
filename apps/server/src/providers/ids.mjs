// Provider ids + normalization, free of SDK imports so db/app layers can use them
// without pulling @cursor/sdk or the Claude Agent SDK into scope.
//
// An engine is an ACCOUNT of one KIND (cursor | claude | openai | qoder | opencode). The base accounts
// keep the kind as their id, so old rows ("claude", "openai") stay valid; more accounts of a kind get
// ids like "claude-2", "openai-openrouter" or "opencode-free" (owner 2026-10-12: a second Claude account).

export const PROVIDER_CURSOR = "cursor";
export const PROVIDER_CLAUDE = "claude";
export const PROVIDER_OPENAI = "openai";
export const PROVIDER_QODER = "qoder";
export const PROVIDER_OPENCODE = "opencode";

export const KINDS = [PROVIDER_CURSOR, PROVIDER_CLAUDE, PROVIDER_OPENAI, PROVIDER_QODER];
export const ACCOUNT_KINDS = [...KINDS, PROVIDER_OPENCODE];

export const SECURITY_TRUSTED = "trusted";
export const SECURITY_ISOLATED = "isolated";
export const SECURITY_PROFILES = [SECURITY_TRUSTED, SECURITY_ISOLATED];

export const ISOLATED_OPENAI_PRESETS = [
  "gemini-aistudio",
  "kilo-free",
  "nvidia-nim",
  "groq",
  "openrouter-free",
  "mistral-free",
  "github-models",
  "free-openai-pool",
];

// Live list of account ids; mutated in place by setAccounts so every importer sees the change.
export const PROVIDER_IDS = [...KINDS];
const KIND_OF = new Map(KINDS.map((k) => [k, k]));

export const ACCOUNT_ID = /^(cursor|claude|openai|qoder|opencode)(-[a-z0-9]{1,24})?$/;

export function setAccounts(accounts) {
  KIND_OF.clear();
  PROVIDER_IDS.length = 0;
  for (const kind of KINDS) {
    KIND_OF.set(kind, kind);
    PROVIDER_IDS.push(kind);
  }
  for (const a of accounts || []) {
    if (!ACCOUNT_ID.test(a?.id || "") || KIND_OF.has(a.id)) continue;
    const kind = a?.kind || a.id.split("-")[0];
    if (!ACCOUNT_KINDS.includes(kind)) continue;
    KIND_OF.set(a.id, kind);
    PROVIDER_IDS.push(a.id);
  }
}

/** The kind (cursor | claude | openai | qoder | opencode) of an account id, or null. */
export const kindOf = (id) => {
  const hit = KIND_OF.get(id);
  if (hit) return hit;
  if (id === PROVIDER_OPENCODE || String(id || "").startsWith(`${PROVIDER_OPENCODE}-`)) return PROVIDER_OPENCODE;
  return null;
};

export function securityProfileOf({ id = "", kind = "", preset = "", config = null } = {}) {
  const k = kind || kindOf(id) || "";
  // The owner's own choice on the card wins for every kind (owner 2026-12-22: «چرا یه سری پروایدرا رو این حالتن و نمیشه
  // تغییرشون داد ؟»); only an account nobody chose for gets the defaults below (free/anonymous gateways start isolated).
  if (SECURITY_PROFILES.includes(config?.securityProfile)) return config.securityProfile;
  if (config?.plan === "mimo" || config?.allowAnonymous) return SECURITY_ISOLATED;
  if (k === PROVIDER_OPENCODE || preset === PROVIDER_OPENCODE || String(id || "").startsWith(PROVIDER_OPENCODE)) {
    return SECURITY_ISOLATED;
  }
  const p = String(preset || config?.preset || "").toLowerCase();
  const baseId = String(id || "").toLowerCase();
  if (
    k === PROVIDER_OPENAI &&
    (ISOLATED_OPENAI_PRESETS.includes(p) ||
      ISOLATED_OPENAI_PRESETS.some((item) => baseId === item || baseId.startsWith(`${item}-`) || baseId === `openai-${item}` || baseId.startsWith(`openai-${item}-`)))
  ) {
    return SECURITY_ISOLATED;
  }
  return SECURITY_TRUSTED;
}

// A chat may pin a model of any account as "<account>:<model>" (UI model picker, 2026-10-08).
export function splitModel(id) {
  const m = String(id || "").match(/^((?:cursor|claude|openai|qoder|opencode)(?:-[a-z0-9]{1,24})?):(.+)$/);
  if (!m) return null;
  if (KIND_OF.has(m[1]) || m[1] === PROVIDER_OPENCODE || m[1].startsWith(`${PROVIDER_OPENCODE}-`)) {
    return { provider: m[1], model: m[2] };
  }
  return null;
}

// «account:model» for any account-shaped prefix, registered or not (a chat pinned to an engine that was
// since removed still names its model); null for a bare id.
export function accountModel(value) {
  const m = String(value || "").match(/^([a-z]+(?:-[a-z0-9]{1,24})?):(.+)$/);
  return splitModel(value) || (m && ACCOUNT_ID.test(m[1]) ? { provider: m[1], model: m[2] } : null);
}

// Reasoning effort a chat or agent may ask for; providers map it to what they support.
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const effortOf = (value) => (EFFORTS.includes(value) ? value : null);
// The level a model really takes for the one asked: the highest it has at or below it, else its lowest
// («max» on a model that stops at xhigh runs xhigh; «low» on one that starts at medium runs medium).
export function clampEffort(levels, effort) {
  const have = EFFORTS.filter((l) => levels?.includes(l));
  const want = EFFORTS.indexOf(effort);
  if (!have.length || want < 0) return null;
  return have.filter((l) => EFFORTS.indexOf(l) <= want).at(-1) || have[0];
}

export function normalizeProvider(value) {
  if (KIND_OF.has(value)) return value;
  if (ACCOUNT_ID.test(value || "") && (value === PROVIDER_OPENCODE || String(value).startsWith(`${PROVIDER_OPENCODE}-`))) {
    return value;
  }
  return PROVIDER_CURSOR;
}

// An isolated account is lifted only in the owner's own attended chat on «بدون پرسیدن» (owner
// 2026-12-07: the modes are the access), and only when it is the account he pinned: a reroute after a
// limit never lifts one he did not pick. A keyless public gateway, MiMo or an account with a fallback
// pool ships the run's context to endpoints nobody vetted, so it stays isolated everywhere.
export function interactiveProfile(base, { rootCaller, held, unattended, mode = "agent", picked = true, shared = false }) {
  if (base !== SECURITY_ISOLATED) return base;
  return rootCaller === "owner" && !held && !unattended && (mode || "agent") === "agent" && picked && !shared ? SECURITY_TRUSTED : base;
}
