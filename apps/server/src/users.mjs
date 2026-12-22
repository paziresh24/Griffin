// Multi-user accounts on a single Griffin install: the owner remains the administrator, while
// invited team members sign in with their own personal access token, see only their own chats,
// folders and «بعداً» notes, and share the install's configured AI engines.
import { tr } from "./i18n.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { nameOf } from "./profile.mjs";
import { assistantPatch, enginesFrom, memberEngines, memberPersona, memberRepos } from "./member-space.mjs";
import { deleteNote, listAgentNotes } from "./knowledge.mjs";
import { ROLES, checkPolicy, openTeam, policyOf, roleOf } from "./team.mjs";
import { mintCode, pendingCode, revokeCodes } from "./one-time-codes.mjs";

export const USER_CALLER_PREFIX = "user:";
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,39}$/;

export const userCaller = (userId) => `${USER_CALLER_PREFIX}${userId}`;
export const isUserCaller = (caller) => typeof caller === "string" && caller.startsWith(USER_CALLER_PREFIX);
export const userIdFromCaller = (caller) => (isUserCaller(caller) ? caller.slice(USER_CALLER_PREFIX.length) : null);

export function hashUserToken(raw) {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "";
  return crypto.createHash("sha256").update(trimmed).digest("hex");
}

export function mintUserToken() {
  return `grf_u_${crypto.randomBytes(24).toString("base64url")}`;
}

export function normalizeUsername(raw, fallbackName = "") {
  const direct = String(raw || "").trim().toLowerCase();
  if (direct) return USERNAME_RE.test(direct) ? direct : null;
  const ascii = String(fallbackName || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (ascii.length >= 2 && USERNAME_RE.test(ascii)) return ascii;
  return `user-${crypto.randomBytes(3).toString("hex")}`;
}

export function publicAppUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: ROLES.includes(row.role) ? row.role : "member",
    enabled: Boolean(row.enabled),
    policy: policyOf(row),
    chatCount: Number(row.chat_count || 0),
    assistant: (({ name, latin, logo }) => ({ name, latin, logo, custom: Boolean(row.assistant_name) }))(memberPersona(row)),
    repos: memberRepos(row),
    allowedEngines: memberEngines(row),
    networkVisible: Boolean(row.network_visible),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Does `user` (a logged-in member) own `chatId`? Side chats inherit their parent's owner; sub-agent
 * child chats inherit their root chat's owner. Returns false for any unknown, owner, or peer chat.
 */
export function canUserAccessChat(store, user, chatId) {
  if (!user?.id || !chatId) return false;
  const direct = store.getChat(chatId);
  if (!direct) return false;
  if (direct.user_id === user.id) return true;
  if (direct.side_of) {
    const sideParent = store.getChat(direct.side_of);
    if (sideParent && sideParent.user_id === user.id) return true;
  }
  const rootId = store.rootChatId?.(direct.side_of || direct.id);
  if (rootId && rootId !== direct.id) {
    const root = store.getChat(rootId);
    if (root && root.user_id === user.id) return true;
  }
  return false;
}

// Strip sensitive account fields from GET /api/providers when read by a member user.
function sanitizeProvidersPayload(data) {
  if (!data || typeof data !== "object") return data;
  const cleanProvider = (p) => {
    if (!p || typeof p !== "object") return p;
    const { apiKey: _k, proxyUrl: _px, signedInAs: _sa, orgName: _org, email: _em, acpEnvKeys: _aek, ...rest } = p;
    return rest;
  };
  return {
    ...data,
    ...(Array.isArray(data.providers) ? { providers: data.providers.map(cleanProvider) } : {}),
    ...(Array.isArray(data.accounts) ? { accounts: data.accounts.map(cleanProvider) } : {}),
  };
}

// Module sections a member has of their own on a centralized install (owner's plan 2026-12-06).
const MEMBER_MODULES = ["jobs"];

// A section the owner or an admin turned off for one person (team.mjs SECTIONS) closes these routes.
const SECTION_ROUTES = {
  jobs: /^\/api\/jobs(\/|$)/,
  notes: /^\/api\/notes(\/|$)/,
  messengers: /^\/api\/me\/(messengers|telegram-account)(\/|$)/,
  knowledge: /^\/api\/me\/knowledge(\/|$)/,
  share: /^\/api\/(team\/chats\/[^/]+\/shares|chats\/[^/]+\/share)(\/|$)/,
};

// What a viewer may call: read their own settings and the chats shared with them (app.mjs checks
// each chat), nothing that starts or changes work.
function isViewerAllowedRoute(method, path) {
  if (method === "GET" && (
    ["/api/health", "/api/version", "/api/brand", "/api/public/brand/info", "/api/announcement", "/api/stream", "/api/models", "/api/providers", "/api/agents", "/api/commands", "/api/chats", "/api/chats/search", "/api/team/me", "/api/team/people", "/api/team/notices", "/api/me/assistant"].includes(path) ||
    path.startsWith("/api/chats/") ||
    /^\/api\/agents\/[^/]+$/.test(path) ||
    /^\/api\/(charts\/[^/]+|media\/[^/]+(\/page)?)$/.test(path)
  )) return true;
  if (["/api/profile", "/api/ui-prefs", "/api/list-prefs", "/api/seen", "/api/notices"].includes(path) && ["GET", "PUT"].includes(method)) return true;
  if (/^\/api\/notices\/(presence|[^/]+\/(dismiss|later))$/.test(path) && method === "POST") return true;
  if (path === "/api/ui-prefs" && method === "DELETE") return true;
  if ((path === "/api/client-error" || path === "/api/clicks") && method === "POST") return true;
  return false;
}

// Routes a signed-in member (`role: "member"`) is allowed to call. Everything else under `/api/*`
// is denied by default so new administrative endpoints stay owner-only without extra wiring.
function isMemberAllowedRoute(method, path) {
  if (path === "/api/auth/me" && method === "GET") return true;
  if (path === "/api/auth/logout" && method === "POST") return true;
  if (path === "/api/auth/my-token" && method === "POST") return true;
  // The member's own assistant (name, Latin name, logo): read and change their own, nobody else's.
  if (path === "/api/me/assistant" && (method === "GET" || method === "PUT")) return true;
  // Their own messenger bots (integrations/manager.mjs): list, add, change, remove only theirs.
  if (path === "/api/me/messengers" && (method === "GET" || method === "POST")) return true;
  if (/^\/api\/me\/messengers\/[^/]+$/.test(path) && (method === "PATCH" || method === "DELETE")) return true;
  // Their own Telegram account (integrations/member-account.mjs): log in, switch, disconnect, who it answers.
  if (path === "/api/me/telegram-account" && ["GET", "PATCH", "DELETE"].includes(method)) return true;
  if (/^\/api\/me\/telegram-account\/login(\/[^/]+)?$/.test(path) && method === "POST") return true;
  if (/^\/api\/me\/telegram-account\/people\/[^/]+$/.test(path) && method === "PATCH") return true;
  if (/^\/api\/me\/telegram-account\/people\/[^/]+\/messages$/.test(path) && method === "GET") return true;
  // Their assistant's notes: read and delete their own.
  if (path === "/api/me/knowledge" && method === "GET") return true;
  if (/^\/api\/me\/knowledge\/[^/]+$/.test(path) && method === "DELETE") return true;
  // Their own usage and limits, the team's names (to share with), and their chats' shares and
  // transfers (team.mjs; each handler checks the chat is theirs or shared with them).
  if (["/api/team/me", "/api/team/people", "/api/team/notices"].includes(path) && method === "GET") return true;
  if (/^\/api\/team\/chats\/[^/]+\/shares$/.test(path) && (method === "GET" || method === "POST")) return true;
  if (/^\/api\/team\/chats\/[^/]+\/shares\/[^/]+$/.test(path) && method === "DELETE") return true;
  if (/^\/api\/team\/chats\/[^/]+\/(transfer|continue)$/.test(path) && method === "POST") return true;
  if (method === "GET" && (
    path === "/api/health" ||
    path === "/api/version" ||
    path === "/api/brand" ||
    path === "/api/public/brand/info" ||
    path === "/api/announcement" ||
    path === "/api/models" ||
    path === "/api/providers" ||
    path === "/api/agents" ||
    /^\/api\/agents\/[^/]+$/.test(path) ||
    path === "/api/repos" ||
    path === "/api/commands" ||
    path === "/api/stt" ||
    path === "/api/stream"
  )) return true;
  if (path === "/api/transcribe" && method === "POST") return true;
  if (path === "/api/clicks" && method === "POST") return true;
  if (path === "/api/profile" && (method === "GET" || method === "PUT")) return true;
  if (path === "/api/ui-prefs" && (method === "GET" || method === "PUT" || method === "DELETE")) return true;
  if (path === "/api/list-prefs" && (method === "GET" || method === "PUT")) return true;
  if (path === "/api/seen" && (method === "GET" || method === "PUT")) return true;
  if (path === "/api/notices" && method === "GET") return true;
  if (/^\/api\/notices\/(presence|[^/]+\/(dismiss|later))$/.test(path) && method === "POST") return true;
  if (path === "/api/uploads" && method === "POST") return true;
  if (/^\/api\/uploads\/[^/]+$/.test(path) && (method === "PUT" || method === "DELETE")) return true;
  if (/^\/api\/(charts\/[^/]+|media\/[^/]+(\/page)?)$/.test(path) && method === "GET") return true;
  if (path === "/api/groups" && (method === "GET" || method === "POST")) return true;
  if (path === "/api/groups/order" && method === "PUT") return true;
  if (/^\/api\/groups\/[^/]+$/.test(path) && (method === "PATCH" || method === "DELETE")) return true;
  if (path === "/api/notes" && (method === "GET" || method === "POST")) return true;
  if (/^\/api\/notes\/[^/]+(\/run)?$/.test(path) && ["GET", "PATCH", "DELETE", "POST"].includes(method)) return true;
  // Their own jobs (jobs/routes.mjs scopes every one of these to the member).
  if (path === "/api/jobs" && (method === "GET" || method === "POST")) return true;
  if (/^\/api\/jobs\/[^/]+$/.test(path) && (method === "PATCH" || method === "DELETE")) return true;
  if (/^\/api\/jobs\/[^/]+\/runs$/.test(path) && method === "GET") return true;
  if (/^\/api\/jobs\/[^/]+\/run$/.test(path) && method === "POST") return true;
  if (path === "/api/client-error" && method === "POST") return true;
  if (path === "/api/chats" && (method === "GET" || method === "POST")) return true;
  if (path === "/api/chats/search" && method === "GET") return true;
  if (path === "/api/chats/delete-archived" && method === "POST") return true;
  if (path.startsWith("/api/chats/")) {
    // Interactive host/sandbox terminal and Telegram private-shares are owner-only.
    if (/^\/api\/chats\/[^/]+\/(terminal|private-shares)(\/|$)/.test(path)) return false;
    return true;
  }
  return false;
}

// An admin's extra routes: the team (users, their roles, limits and invites), everyone's usage and
// the audit log. The handlers (registerUserRoutes, team routes) keep the owner and other admins out of their reach.
function isAdminRoute(method, path) {
  if (path === "/api/users" && (method === "GET" || method === "POST")) return true;
  if (/^\/api\/users\/[^/]+$/.test(path) && (method === "PATCH" || method === "DELETE")) return true;
  if (/^\/api\/users\/[^/]+\/(reset-token|invite|transfer-chats)$/.test(path) && method === "POST") return true;
  if (["/api/team/usage", "/api/team/audit"].includes(path) && method === "GET") return true;
  if (path === "/api/team/defaults" && (method === "GET" || method === "PUT")) return true;
  return isInstallSettingsRoute(method, path);
}

// An admin also runs the install (owner 2026-12-20): engine accounts and their sign-ins, usage and
// quota, and the advanced configuration. Never a secret's value (scrubSecrets on every answer), never
// the owner-only switches below, never the secrets vault, the owner's Telegram or the team's admins.
function isInstallSettingsRoute(method, path) {
  if (/^\/api\/providers(\/|$)/.test(path)) return true;
  if (path === "/api/engine-switch" && method === "PUT") return true;
  if (/^\/api\/doctor\/engine\/[^/]+$/.test(path) && method === "GET") return true;
  if ((path === "/api/usage" || path === "/api/usage/tokens") && method === "GET") return true;
  if (path === "/api/config" && (method === "GET" || method === "PATCH")) return true;
  if (path === "/api/admin/restart" && method === "POST") return true;
  // The install's Telegram app for everyone's account login (write-only).
  if (path === "/api/integrations/telegram-account/app" && (method === "GET" || method === "PUT")) return true;
  return false;
}

// Switches that decide who gets in and what the owner's own chains may do: the owner's alone.
const OWNER_ONLY_CONFIG = new Set(["SETUP_ACCESS", "INSTALL_MODE", "REQUIRE_2FA", "PUBLIC_URL", "OWNER_INFISICAL_PROJECTS", "OWNER_CHAT_TOOLS", "PLAN_APPROVAL", "NETWORK", "NETWORK_ADMIT", "NETWORK_DOMAINS", "NETWORK_SEEDS", "PEER_SELF_SERVE", "KNOWLEDGE_AUTO_APPROVE", "TELEGRAM_DM_MODE", "MODULES"]);
export const ownerOnlyConfig = (key) => OWNER_ONLY_CONFIG.has(key) || /GUARD$/.test(key);

// Anything that could be a credential, taken out of an answer to an admin: key-like fields go, and a
// URL keeps its host but loses the user and password in it.
const SECRET_FIELD = /^(apiKey|apiKeys|token|accessToken|refreshToken|idToken|secret|password|credentials|cookie|acpEnvKeys|acpEnv|headers)$/i;
export function scrubSecrets(value) {
  if (typeof value === "string") return value.replace(/(\w+:\/\/)[^/@\s]+@/g, "$1***@");
  if (Array.isArray(value)) return value.map(scrubSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRET_FIELD.test(k)).map(([k, v]) => [k, scrubSecrets(v)]));
}

/** Is `method path` open to an app user of this role with these sections turned off? (Owner: everything.) */
export function isAllowedRoute(role, method, path, sectionsOff = []) {
  if (sectionsOff.some((s) => SECTION_ROUTES[s]?.test(path))) return false;
  if (role === "viewer") return isViewerAllowedRoute(method, path);
  if (role === "admin" && isAdminRoute(method, path)) return true;
  return isMemberAllowedRoute(method, path);
}

/**
 * Default-deny API boundary for non-owner users (`c.get("authUser")`). Also answers shell-wide
 * status polls (modules, inbox, setup, update, usage) with clean member-scoped empty payloads so
 * the chat UI loads cleanly with zero 403 noise or owner-data leakage.
 */
export function memberApiGuard() {
  return async (c, next) => {
    const user = c.get("authUser");
    if (!user) return next();
    const path = c.req.path;
    const method = c.req.method;
    if (!path.startsWith("/api/")) return next();
    const role = roleOf(user);
    const sectionsOff = user.policy?.sectionsOff || [];

    // Shell polls that belong to the owner's install: return harmless empty views for members.
    if (method === "GET") {
      // Only the sections a member has of their own (their jobs); the rest are the owner's.
      if (path === "/api/modules") {
        if (role === "viewer") return c.json({ modules: [] });
        await next();
        try {
          const body = await c.res.clone().json();
          const modules = (Array.isArray(body.modules) ? body.modules : []).filter((m) => MEMBER_MODULES.includes(m?.id) && !sectionsOff.includes(m.id));
          c.res = c.json({ modules });
        } catch {
          c.res = c.json({ modules: [] });
        }
        return;
      }
      if (path === "/api/modules/badges") return c.json({ badges: {} });
      if (path === "/api/inbox") return c.json({ items: [], counts: {} });
      if (path === "/api/inbox/status") return c.json({ mode: "off", count: 0 });
      if (path === "/api/suggestions") return c.json({ suggestions: [] });
      if (path === "/api/setup/status") return c.json({ complete: true, steps: [] });
      if (path === "/api/update") return c.json({ available: false, update: null });
      if (path === "/api/engines/alerts") return c.json({ alerts: [] });
      if (path === "/api/usage/limits") return c.json({ windows: [] });
      if (path === "/api/usage/resets") return c.json({ resets: [] });
    }
    if (method === "POST" && path === "/api/clicks") return c.json({ ok: true });

    if (!isAllowedRoute(role, method, path, sectionsOff)) {
      return c.json({ error: role === "viewer" ? tr("نقش «بیننده» فقط می‌خواند.") : tr("این بخش برای حساب شما باز نیست.") }, 403);
    }

    // An admin's configuration change: never one of the owner's own switches.
    if (role === "admin" && method === "PATCH" && path === "/api/config") {
      const body = await c.req.json().catch(() => ({}));
      const locked = Object.keys(body || {}).filter(ownerOnlyConfig);
      if (locked.length) return c.json({ error: tr("فقط مالک نصب این‌ها را تغییر می‌دهد: {keys}", { keys: locked.join(tr("، ")) }), errorEn: `Only the install owner changes: ${locked.join(", ")}` }, 403);
    }

    // A new engine an admin adds keeps its default profile: lifting a free/anonymous one to trusted is the owner's call.
    if (role === "admin" && method === "POST" && path === "/api/providers") {
      const body = await c.req.json().catch(() => ({}));
      if (body?.securityProfile === "trusted") return c.json({ error: tr("فقط مالک نصب سطح دسترسی موتور (معتمد / ایزوله) را تغییر می‌دهد."), errorEn: "Only the install owner changes an engine's security profile (trusted / isolated)." }, 403);
    }

    // Pointing an account's stored key at another address would hand that key to whoever runs it:
    // an admin moves an account only together with a key of their own.
    if (role === "admin" && method === "PATCH" && /^\/api\/providers\/[^/]+$/.test(path)) {
      const body = await c.req.json().catch(() => ({}));
      // معتمد / ایزوله is the owner's alone: a trusted engine reaches his terminal, server files and secrets.
      if (body && "securityProfile" in body) return c.json({ error: tr("فقط مالک نصب سطح دسترسی موتور (معتمد / ایزوله) را تغییر می‌دهد."), errorEn: "Only the install owner changes an engine's security profile (trusted / isolated)." }, 403);
      const moves = ["baseUrl", "endpoint", "proxyUrl", "preset", "fallbackEndpoints", "acpEnv", "acpEnvReplace", "codexCli"].filter((k) => body && k in body);
      if (moves.length && !(typeof body.apiKey === "string" && body.apiKey.trim())) return c.json({ error: tr("تغییر آدرس یا پراکسی یک حساب فقط همراه کلید تازه؛ کلید فعلی به آدرس دیگری نمی‌رود."), errorEn: "Change an account's address or proxy only together with a new key; the current key is never sent elsewhere." }, 403);
    }

    await next();

    if (role === "admin" && isInstallSettingsRoute(method, path) && c.res?.headers?.get("content-type")?.includes("application/json")) {
      try {
        const body = scrubSecrets(await c.res.clone().json());
        if (path === "/api/config" && Array.isArray(body.settings)) body.settings = body.settings.map((s) => (ownerOnlyConfig(s.key) ? { ...s, ownerOnly: true } : s));
        c.res = c.json(body, c.res.status);
      } catch {
        c.res = c.json({ error: "unreadable" }, 500);
      }
      return;
    }

    if (method === "GET" && path === "/api/providers" && c.res?.headers?.get("content-type")?.includes("application/json")) {
      try {
        const cloned = c.res.clone();
        const body = await cloned.json();
        c.res = c.json(sanitizeProvidersPayload(body), c.res.status);
      } catch {
        // keep original response if non-JSON
      }
    }
  };
}

const INVITE_TTL_MS = 72 * 3600_000;
const DEFAULTS_KEY = "team:defaults";

/**
 * Team users (`/api/users*`) for the owner and admins, and a member's own `/api/me/assistant`. An
 * admin manages members and viewers; only the owner makes, changes or removes an admin (the owner
 * is not a row here, so nobody can demote or delete them).
 */
export function registerUserRoutes(app, { store, readJson, memberSpaces = null, isValidRepo = () => true, security = null, isCentral = () => false, publicUrl = "" }) {
  const team = openTeam(store);
  // Each member's sign-in security on the owner's list: second step on, passkeys, still to set up.
  const withSecurity = (user) => (user && security ? { ...user, security: security(user.id) } : user);
  const withInvite = (user) => (user ? { ...user, invitePending: pendingCode(store, { purpose: "invite", subject: user.id })?.expiresAt || null } : user);
  const actorOf = (c) => c.get("authUser") || null;
  // null when the request may manage `target` (a row, or null for the team as a whole), else the 403.
  const denyManage = (c, target = null) => {
    const actor = actorOf(c);
    const role = roleOf(actor);
    if (role === "owner") return null;
    if (role !== "admin") return c.json({ error: "owner access required" }, 403);
    if (target && target.role === "admin") return c.json({ error: tr("فقط مالک نصب می‌تواند مدیرها را تغییر دهد.") }, 403);
    return null;
  };
  const inviteFor = (c, row) => {
    revokeCodes(store, { purpose: "invite", subject: row.id });
    const { code, expiresAt } = mintCode(store, { purpose: "invite", subject: row.id, ttlMs: INVITE_TTL_MS, by: actorOf(c)?.id || "owner" });
    const base = (publicUrl || new URL(c.req.url).origin).replace(/\/+$/, "");
    return { code, expiresAt, url: `${base}/#/invite/${code}` };
  };
  // The repos the owner gives a member: names that exist under the repos folder, no duplicates.
  const reposFrom = (list) => {
    if (!Array.isArray(list)) return { error: tr("فهرست ریپوها باید آرایه باشد.") };
    const names = [...new Set(list.map((r) => String(r || "").trim()).filter(Boolean))];
    const bad = names.filter((r) => !isValidRepo(r));
    return bad.length ? { error: tr("این ریپوها روی این نصب نیستند: {repos}", { repos: bad.join(tr("، ")) }) } : { repos: names };
  };
  const defaults = () => checkPolicy(store.getKv(DEFAULTS_KEY) || {}).policy || policyOf(null);
  // Moves every main chat of `fromId` to `toId` (a user id, or null for the owner): { moved } or { error }.
  const moveChats = (fromId, to) => {
    const toId = to === "owner" || to === null ? null : String(to || "");
    if (toId !== null) {
      const dest = store.getAppUser(toId);
      if (!dest || dest.id === fromId) return { error: tr("گیرندهٔ گفتگوها پیدا نشد.") };
      if (dest.role === "viewer") return { error: tr("گفتگو را نمی‌شود به «بیننده» داد؛ او کار شروع نمی‌کند.") };
    }
    const ids = team.rootChatsOf(fromId).filter((id) => team.transferable(store.getChat(id)));
    for (const id of ids) team.transfer(id, toId);
    return { moved: ids.length, to: toId };
  };

  app.get("/api/me/assistant", (c) => {
    const user = c.get("authUser");
    if (!user) return c.json({ error: "only a member has an assistant of their own here" }, 400);
    const row = store.getAppUser(user.id);
    return c.json({ assistant: publicAppUser(row)?.assistant || null, networkVisible: Boolean(row?.network_visible), central: Boolean(isCentral()) });
  });
  // The member's own notes (their assistant's knowledge, member-space.mjs); the owner's are never here.
  app.get("/api/me/knowledge", (c) => {
    const user = c.get("authUser");
    if (!user || !memberSpaces) return c.json({ error: "only a member has notes of their own here" }, 400);
    const { root } = memberSpaces.knowledgeOf(user.id);
    let agents = [];
    try {
      agents = fs.readdirSync(path.join(root, "agents"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      agents = [];
    }
    return c.json({ notes: agents.flatMap((agent) => listAgentNotes(root, agent).map((n) => ({ ...n, agent }))) });
  });
  app.delete("/api/me/knowledge/:file", (c) => {
    const user = c.get("authUser");
    if (!user || !memberSpaces) return c.json({ error: "only a member has notes of their own here" }, 400);
    const { root } = memberSpaces.knowledgeOf(user.id);
    const agent = String(c.req.query("agent") || "griffin");
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(agent)) return c.json({ error: "bad agent" }, 400);
    const result = deleteNote(root, agent, c.req.param("file"), { by: { kind: "member", user: user.id } });
    return result?.error ? c.json({ error: result.error }, 400) : c.json({ ok: true });
  });
  app.put("/api/me/assistant", async (c) => {
    const user = c.get("authUser");
    if (!user) return c.json({ error: "only a member has an assistant of their own here" }, 400);
    const body = await readJson(c);
    const checked = assistantPatch(body);
    if (checked.error) return c.json({ error: checked.error }, 400);
    // «Seen on the network»: the member's own choice (network.mjs card); off by default.
    const patch = typeof body?.networkVisible === "boolean" ? { ...checked.patch, networkVisible: body.networkVisible } : checked.patch;
    const updated = store.updateAppUser(user.id, patch);
    return c.json({ assistant: publicAppUser(updated)?.assistant || null, networkVisible: Boolean(updated?.network_visible) });
  });

  app.get("/api/users", (c) => {
    const denied = denyManage(c);
    if (denied) return denied;
    return c.json({ users: store.listAppUsers().map(publicAppUser).map(withSecurity).map(withInvite), you: roleOf(actorOf(c)) });
  });

  app.get("/api/team/defaults", (c) => denyManage(c) || c.json({ policy: defaults() }));
  app.put("/api/team/defaults", async (c) => {
    const denied = denyManage(c);
    if (denied) return denied;
    const checked = checkPolicy(await readJson(c), defaults());
    if (checked.error) return c.json({ error: checked.error }, 400);
    store.setKv(DEFAULTS_KEY, checked.policy);
    team.audit(actorOf(c), "defaults.update", null, { policy: checked.policy });
    return c.json({ policy: checked.policy });
  });

  app.post("/api/users", async (c) => {
    const denied = denyManage(c);
    if (denied) return denied;
    const body = await readJson(c);
    const displayName = nameOf(body?.displayName ?? body?.name);
    if (!displayName) return c.json({ error: tr("نام نمایشی کاربر الزامی است.") }, 400);
    const role = body?.role === undefined ? "member" : body.role;
    if (!ROLES.includes(role)) return c.json({ error: tr("نقش باید یکی از {roles} باشد.", { roles: ROLES.join(tr("، ")) }) }, 400);
    if (role === "admin" && roleOf(actorOf(c)) !== "owner") return c.json({ error: tr("فقط مالک نصب می‌تواند مدیر بسازد.") }, 403);
    const policy = checkPolicy(body?.policy || {}, defaults());
    if (policy.error) return c.json({ error: policy.error }, 400);
    let username = normalizeUsername(body?.username, displayName);
    if (!username) return c.json({ error: tr("نام کاربری باید ۲ تا ۴۰ نویسه از حروف انگلیسی کوچک، عدد، نقطه یا خط تیره باشد.") }, 400);
    if (!body?.username) {
      let attempt = username;
      let suffix = 2;
      while (store.getAppUserByUsername(attempt)) attempt = `${username.slice(0, 35)}-${suffix++}`;
      username = attempt;
    } else if (store.getAppUserByUsername(username)) {
      return c.json({ error: tr("این نام کاربری قبلاً ثبت شده است.") }, 409);
    }
    const checked = assistantPatch(body || {});
    if (checked.error) return c.json({ error: checked.error }, 400);
    const given = body?.repos === undefined ? { repos: [] } : reposFrom(body.repos);
    if (given.error) return c.json({ error: given.error }, 400);
    const engines = body?.allowedEngines === undefined ? { engines: [] } : enginesFrom(body.allowedEngines);
    if (engines.error) return c.json({ error: engines.error }, 400);
    const token = mintUserToken();
    const created = store.createAppUser({
      username,
      displayName,
      tokenHash: hashUserToken(token),
      role,
      assistantName: checked.patch.assistantName,
      assistantLatin: checked.patch.assistantLatin,
    });
    const extra = { repos: given.repos, allowedEngines: engines.engines, policy: policy.policy, ...(checked.patch.assistantLogo ? { assistantLogo: checked.patch.assistantLogo } : {}) };
    const user = publicAppUser(store.updateAppUser(created.id, extra));
    team.audit(actorOf(c), "user.create", created.id, { role, username });
    // The invite link is what to hand over; the token is for scripts (and stops working once the invite is used).
    return c.json({ user: withInvite(user), token, invite: inviteFor(c, created) }, 201);
  });

  app.patch("/api/users/:id", async (c) => {
    const existing = store.getAppUser(c.req.param("id"));
    if (!existing) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
    const denied = denyManage(c, existing);
    if (denied) return denied;
    const body = await readJson(c);
    const patch = {};
    if ("displayName" in body || "name" in body) {
      const displayName = nameOf(body.displayName ?? body.name);
      if (!displayName) return c.json({ error: tr("نام نمایشی نمی‌تواند خالی باشد.") }, 400);
      patch.displayName = displayName;
    }
    if ("username" in body) {
      const username = normalizeUsername(body.username);
      if (!username) return c.json({ error: tr("نام کاربری نامعتبر است.") }, 400);
      const conflict = store.getAppUserByUsername(username);
      if (conflict && conflict.id !== existing.id) return c.json({ error: tr("این نام کاربری قبلاً ثبت شده است.") }, 409);
      patch.username = username;
    }
    if ("role" in body && body.role !== existing.role) {
      if (!ROLES.includes(body.role)) return c.json({ error: tr("نقش باید یکی از {roles} باشد.", { roles: ROLES.join(tr("، ")) }) }, 400);
      if (body.role === "admin" && roleOf(actorOf(c)) !== "owner") return c.json({ error: tr("فقط مالک نصب می‌تواند مدیر بسازد.") }, 403);
      patch.role = body.role;
    }
    if ("policy" in body) {
      const checked = checkPolicy(body.policy, policyOf(existing));
      if (checked.error) return c.json({ error: checked.error }, 400);
      patch.policy = checked.policy;
    }
    const checked = assistantPatch(body);
    if (checked.error) return c.json({ error: checked.error }, 400);
    Object.assign(patch, checked.patch);
    if ("repos" in body) {
      const given = reposFrom(body.repos);
      if (given.error) return c.json({ error: given.error }, 400);
      patch.repos = given.repos;
    }
    if ("allowedEngines" in body) {
      const engines = enginesFrom(body.allowedEngines);
      if (engines.error) return c.json({ error: engines.error }, 400);
      patch.allowedEngines = engines.engines;
    }
    if (typeof body.enabled === "boolean") {
      patch.enabled = body.enabled;
      if (!body.enabled && existing.enabled) patch.bumpSessionVersion = true;
    }
    const updated = store.updateAppUser(existing.id, patch);
    const actor = actorOf(c);
    if (patch.role) team.audit(actor, "user.role", existing.id, { from: existing.role || "member", to: patch.role });
    if ("enabled" in patch && Boolean(existing.enabled) !== patch.enabled) team.audit(actor, patch.enabled ? "user.enable" : "user.disable", existing.id);
    if (patch.policy) team.audit(actor, "user.policy", existing.id, { policy: patch.policy });
    const rest = Object.keys(patch).filter((k) => !["role", "enabled", "policy", "bumpSessionVersion"].includes(k));
    if (rest.length) team.audit(actor, "user.update", existing.id, { fields: rest });
    return c.json({ user: withInvite(publicAppUser(updated)) });
  });

  app.post("/api/users/:id/reset-token", (c) => {
    const existing = store.getAppUser(c.req.param("id"));
    if (!existing) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
    const denied = denyManage(c, existing);
    if (denied) return denied;
    const token = mintUserToken();
    const updated = store.updateAppUser(existing.id, {
      tokenHash: hashUserToken(token),
      bumpSessionVersion: true,
    });
    team.audit(actorOf(c), "user.reset-token", existing.id);
    return c.json({ user: publicAppUser(updated), token });
  });

  // A fresh single-use link for this person (the older one stops working): a lost invite, or a new device.
  app.post("/api/users/:id/invite", (c) => {
    const existing = store.getAppUser(c.req.param("id"));
    if (!existing) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
    const denied = denyManage(c, existing);
    if (denied) return denied;
    const invite = inviteFor(c, existing);
    team.audit(actorOf(c), "user.invite", existing.id, { expiresAt: invite.expiresAt });
    return c.json({ invite });
  });

  // All of this person's main chats to someone else ({ to: <user id> | "owner" }), e.g. before they leave.
  app.post("/api/users/:id/transfer-chats", async (c) => {
    const existing = store.getAppUser(c.req.param("id"));
    if (!existing) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
    const denied = denyManage(c, existing);
    if (denied) return denied;
    const body = await readJson(c);
    if (body?.to === "owner" && roleOf(actorOf(c)) !== "owner") return c.json({ error: tr("فقط مالک نصب گفتگوها را به خودش منتقل می‌کند.") }, 403);
    const out = moveChats(existing.id, body?.to);
    if (out.error) return c.json({ error: out.error }, 400);
    team.audit(actorOf(c), "chats.transfer-all", existing.id, { to: out.to || "owner", count: out.moved });
    return c.json({ moved: out.moved });
  });

  // Delete: ?transferTo=<user id>|owner first moves their chats; else ?deleteChats=1 removes them, or they are kept unlisted.
  app.delete("/api/users/:id", (c) => {
    const existing = store.getAppUser(c.req.param("id"));
    if (!existing) return c.json({ error: tr("کاربر پیدا نشد.") }, 404);
    const denied = denyManage(c, existing);
    if (denied) return denied;
    const transferTo = c.req.query("transferTo");
    let moved = 0;
    if (transferTo) {
      if (transferTo === "owner" && roleOf(actorOf(c)) !== "owner") return c.json({ error: tr("فقط مالک نصب گفتگوها را به خودش منتقل می‌کند.") }, 403);
      const out = moveChats(existing.id, transferTo);
      if (out.error) return c.json({ error: out.error }, 400);
      moved = out.moved;
    }
    const deleteChats = !transferTo && (c.req.query("deleteChats") === "1" || c.req.query("deleteChats") === "true");
    revokeCodes(store, { purpose: "invite", subject: existing.id });
    team.audit(actorOf(c), "user.delete", existing.id, { username: existing.username, ...(transferTo ? { transferTo, moved } : { deleteChats }) });
    store.deleteAppUser(existing.id, { deleteChats });
    // Their knowledge goes with the chats; kept (with the chats) when the owner keeps the chats.
    if (deleteChats) memberSpaces?.remove(existing.id);
    return c.json({ ok: true, moved });
  });
}
