// A member's own corner of a centralized install (owner's plan 2026-12-06, step 1): every signed-in
// member has an assistant of their own — its name in Persian and Latin and its logo — its own
// knowledge folder, and only the repos the owner gave them. The owner's assistant, knowledge and
// playbook never reach a member's chat, and a member's notes never reach the owner's prompts.
import fs from "node:fs";
import path from "node:path";
import { createKnowledge } from "./knowledge.mjs";
import { agentNameError } from "./identity.mjs";
import { tr } from "./i18n.mjs";

// users.mjs imports this file, so the caller form ("user:<id>") is read here without importing it back.
const userIdFromCaller = (caller) => (typeof caller === "string" && caller.startsWith("user:") ? caller.slice(5) : null);

// A logo is a small image the member uploads: a data URL, PNG/JPEG/WebP/SVG, at most ~200 KB.
const LOGO_RE = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
export const MAX_LOGO_CHARS = 280_000;

/** Folder of everything a member owns on disk: <data>/users/<id>. */
export function memberDir(dataDir, userId) {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(userId || ""))) throw new Error("bad user id");
  return path.join(dataDir, "users", String(userId));
}

/** That member's knowledge store (same layout as the owner's: agents/<agent>/knowledge/*.md). */
export function memberKnowledgeRoot(dataDir, userId) {
  return path.join(memberDir(dataDir, userId), "knowledge");
}

/**
 * An agent as an app user sees it (GET /api/agents, /api/agents/:id): its name, engine and model —
 * never the owner's instructions, tools or callers. The main agent carries the member's own assistant.
 */
export function memberAgentView(view, persona, isMain) {
  const { id, label, domain, blurb, provider, model, effort, route, updatedAt } = view;
  return { id, label, domain, blurb, provider, model, effort, route, updatedAt, ...(persona && isMain ? { label: persona.name, ...(persona.logo ? { icon: persona.logo } : {}) } : {}) };
}

/** The assistant a member talks to: their own name and logo, or a plain default that names them. */
export function memberPersona(row) {
  if (!row) return null;
  const owner = String(row.display_name || row.username || "").trim();
  const name = String(row.assistant_name || "").trim() || (owner ? tr("دستیارِ {owner}", { owner }) : tr("دستیار"));
  const latin = String(row.assistant_latin || "").trim() || (row.username ? `${row.username}-assistant` : "assistant");
  return { name, latin, logo: row.assistant_logo || null, ownerName: owner, username: row.username || "" };
}

// A member's assistant on the agents' network (owner's plan 2026-12-06, step 4): only a member who
// turned «seen on the network» on, and only on a centralized install. Its address there is
// "u-<username>" under the install's own id (network.mjs: "<install>/u-<username>").
export const memberAgentId = (row) => `u-${row.username}`;
export function networkMembers(store) {
  return (store.listAppUsers?.() || [])
    .filter((row) => row.enabled && row.network_visible && row.username)
    .map((row) => {
      const persona = memberPersona(row);
      return { id: memberAgentId(row), name: persona.name, latin: persona.latin, owner: persona.ownerName };
    });
}
/** The member an address names, while they are enabled and visible on the network; else null. */
export function networkMemberFor(store, id) {
  const m = /^u-([a-z0-9][a-z0-9._-]{1,39})$/.exec(String(id || ""));
  const row = m ? store.getAppUserByUsername?.(m[1]) : null;
  return row && row.enabled && row.network_visible ? row : null;
}

/** The repos the owner gave this member (names under the repos folder). */
export function memberRepos(row) {
  try {
    const list = JSON.parse(row?.repos || "[]");
    return Array.isArray(list) ? list.filter((r) => typeof r === "string" && r) : [];
  } catch {
    return [];
  }
}

/**
 * The engines the owner allowed this member: account ids («claude-2») or one model of an account
 * («claude-2:sonnet»). Empty = every engine of the install, as before.
 */
export function memberEngines(row) {
  try {
    const list = JSON.parse(row?.allowed_engines || "[]");
    return Array.isArray(list) ? list.filter((e) => typeof e === "string" && e) : [];
  } catch {
    return [];
  }
}

/** A list of allowed engines from the users page: names of accounts or account:model, no duplicates. */
export function enginesFrom(list) {
  if (!Array.isArray(list)) return { error: tr("فهرست موتورها باید آرایه باشد.") };
  const names = [...new Set(list.map((e) => String(e || "").trim()).filter(Boolean))];
  const bad = names.filter((e) => !/^[A-Za-z0-9._-]{1,64}(:[A-Za-z0-9._/@+-]{1,120})?$/.test(e));
  return bad.length ? { error: tr("این موتورها نامعتبرند: {engines}", { engines: bad.join(tr("، ")) }) } : { engines: names };
}

/**
 * Checks a patch to a member's assistant: {assistantName, assistantLatin, assistantLogo}. Returns
 * {patch} with what may be stored, or {error} in Persian. An empty value clears it (back to default).
 */
export function assistantPatch(body = {}) {
  const patch = {};
  if ("assistantName" in body) {
    const name = String(body.assistantName ?? "").trim();
    if (name) {
      const bad = agentNameError(name);
      if (bad) return { error: tr("نام دستیار پذیرفته نشد: {reason}", { reason: bad }) };
    }
    patch.assistantName = name || null;
  }
  if ("assistantLatin" in body) {
    const latin = String(body.assistantLatin ?? "").trim();
    if (latin && !/^[A-Za-z][A-Za-z0-9 ._-]{0,39}$/.test(latin)) return { error: tr("نام لاتین دستیار فقط حروف انگلیسی، عدد، فاصله، نقطه یا خط تیره (تا ۴۰ نویسه) باشد.") };
    patch.assistantLatin = latin || null;
  }
  if ("assistantLogo" in body) {
    const logo = String(body.assistantLogo ?? "").trim();
    if (logo && (logo.length > MAX_LOGO_CHARS || !LOGO_RE.test(logo))) return { error: tr("لوگو باید یک تصویر PNG، JPEG، WebP یا SVG کمتر از ۲۰۰ کیلوبایت باشد.") };
    if (logo.startsWith("data:image/svg+xml") && /<script|on[a-z]+\s*=|javascript:/i.test(Buffer.from(logo.split(",")[1] || "", "base64").toString("utf8"))) {
      return { error: tr("لوگوی SVG نباید اسکریپت داشته باشد.") };
    }
    patch.assistantLogo = logo || null;
  }
  return { patch };
}

/**
 * The members' knowledge stores, one per member, made on first use. `trust.ownerRooted(chatId)` is
 * true for the member's own chat chain, so their notes behave as the owner's notes do in his chats.
 */
export function createMemberSpaces({ store, dataDir, git = true, autoApprove } = {}) {
  const stores = new Map();
  const ownChain = (userId) => (chatId) => {
    const rootId = store.rootChatId?.(chatId) || chatId;
    const root = store.getChat(rootId);
    return Boolean(root) && userIdFromCaller(root.caller) === userId && !root.job_id && !root.sim;
  };
  function knowledgeOf(userId) {
    if (!stores.has(userId)) {
      const root = memberKnowledgeRoot(dataDir, userId);
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      stores.set(userId, { root, knowledge: createKnowledge({ store, root, git, trust: { ownerRooted: ownChain(userId), isCleanChat: ownChain(userId), recordNote() {}, isTrustedNote: () => false }, ...(autoApprove ? { autoApprove } : {}) }) });
    }
    return stores.get(userId);
  }
  return {
    knowledgeOf,
    /** Delete everything the member owned on disk (their knowledge and workspace folder). */
    remove(userId) {
      stores.delete(userId);
      fs.rmSync(memberDir(dataDir, userId), { recursive: true, force: true });
    },
  };
}
