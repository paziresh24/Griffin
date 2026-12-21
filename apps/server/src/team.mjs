// Team management inside one Griffin install (docs/team.md): roles, per-user limits and usage, chat
// transfer and sharing between the people of this install, and the audit log of who changed what.
// The owner is not a row: the install's owner token / login cookie. Every app user (app_users) has a
// role — admin, member or viewer — and a policy (sections and tool classes turned off, caps).
import { tr } from "./i18n.mjs";
import { BROWSER_TOOL_NAMES } from "./browser-names.mjs";
import { TEAM_TOOL_NAMES } from "./agents/profiles.mjs";
import { EFFORTS } from "./providers/ids.mjs";
import { DEFAULT_EFFORT } from "./model-policy.mjs";
import { addTurn } from "./fork.mjs";

export const ROLES = ["admin", "member", "viewer"];
/** "owner" for the install's owner (no app user on the request), else the user's role. */
export const roleOf = (authUser) => (!authUser ? "owner" : ROLES.includes(authUser.role) ? authUser.role : "member");

// What a member has of their own that the owner or an admin may switch off for one person.
export const SECTIONS = ["jobs", "notes", "messengers", "knowledge", "share"];
// The tool classes a member's assistant has (agents/profiles.mjs MEMBER_TOOL_NAMES). Shell, ssh,
// secrets, databases and deploy tools never reach a non-owner chain at all: there is nothing to turn on.
export const TOOL_CLASSES = {
  web: ["web_search", "web_fetch", "dns_lookup", "tls_check"],
  browser: [...BROWSER_TOOL_NAMES],
  team: [...TEAM_TOOL_NAMES],
  delegate: ["ask_agent", "delegate", "subtasks"],
  knowledge: ["knowledge_write", "knowledge_list", "knowledge_edit", "knowledge_delete"],
  docs: ["business_docs_search", "business_docs_read"],
};

const EMPTY_POLICY = Object.freeze({ sectionsOff: [], toolsOff: [], maxEffort: null, dailyTokens: null, weeklyTokens: null, maxConcurrent: null, liftedUntil: null });
const CAP_KEYS = ["dailyTokens", "weeklyTokens", "maxConcurrent"];

/** A user's stored policy with every field present. */
export function policyOf(row) {
  let raw = null;
  try {
    raw = row?.policy ? JSON.parse(row.policy) : null;
  } catch {
    raw = null;
  }
  return { ...EMPTY_POLICY, ...(raw && typeof raw === "object" ? raw : {}) };
}

/** A policy patch checked: { policy } merged over `base`, or { error }. Unknown keys are ignored. */
export function checkPolicy(patch, base = EMPTY_POLICY) {
  if (!patch || typeof patch !== "object") return { error: "policy must be an object" };
  const next = { ...EMPTY_POLICY, ...base };
  for (const [key, allowed] of [["sectionsOff", SECTIONS], ["toolsOff", Object.keys(TOOL_CLASSES)]]) {
    if (!(key in patch)) continue;
    if (!Array.isArray(patch[key]) || patch[key].some((v) => !allowed.includes(v))) return { error: `${key}: one of ${allowed.join(", ")}` };
    next[key] = [...new Set(patch[key])];
  }
  for (const key of CAP_KEYS) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v === null || v === "") next[key] = null;
    else if (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 1e12) next[key] = Number(v);
    else return { error: `${key}: a whole number ≥ 0, or null for no limit` };
  }
  if ("maxEffort" in patch) {
    if (patch.maxEffort !== null && !EFFORTS.includes(patch.maxEffort)) return { error: `maxEffort: one of ${EFFORTS.join(", ")} or null` };
    next.maxEffort = patch.maxEffort;
  }
  if ("liftedUntil" in patch) {
    if (patch.liftedUntil !== null && !Number.isFinite(Date.parse(patch.liftedUntil))) return { error: "liftedUntil: an ISO time or null" };
    next.liftedUntil = patch.liftedUntil ? new Date(patch.liftedUntil).toISOString() : null;
  }
  return { policy: next };
}

/** The member's tools minus the classes their policy turned off. */
export function narrowTools(toolMap, policy) {
  const off = new Set((policy?.toolsOff || []).flatMap((c) => TOOL_CLASSES[c] || []));
  if (!off.size) return toolMap;
  return Object.fromEntries(Object.entries(toolMap).filter(([name]) => !off.has(name)));
}

/** A run refused by the person's limits (caps, a viewer, a disabled account). HTTP 429. */
export class CapError extends Error {
  constructor(kind, fa, en) {
    super(fa);
    this.name = "CapError";
    this.code = "team_cap";
    this.kind = kind;
    this.en = en;
  }
}

const tables = new WeakMap();
/** The team's tables on this store (created once): shares between users and the audit log. */
export function openTeam(store) {
  if (tables.has(store)) return tables.get(store);
  // A test's stand-in store without SQLite: no team, nothing shared, no limits.
  if (!store?.db) return new Proxy({ sharedWith: () => [], listAudit: () => [], sharesOf: () => [], rootChatsOf: () => [], admitUser: () => policyOf(null) }, { get: (t, k) => t[k] || (() => null) });
  const db = store.db;
  db.exec(`CREATE TABLE IF NOT EXISTS team_shares (
    chat_id TEXT NOT NULL,
    grantee TEXT NOT NULL,
    access TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, grantee)
  );
  CREATE INDEX IF NOT EXISTS team_shares_grantee ON team_shares(grantee);
  CREATE TABLE IF NOT EXISTS team_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS runs_started ON runs(started_at);`);
  const team = createTeam(store);
  tables.set(store, team);
  return team;
}

const nameOfUser = (store, id) => (id ? store.getAppUser(id)?.display_name || id : "owner");
const sinceIso = (ms, now = Date.now()) => new Date(now - ms).toISOString();
const DAY = 86_400_000;

function createTeam(store) {
  const db = store.db;
  const team = {
    store,
    // --- Audit log: who (owner / a user id) did what to whom; names are kept as they were then.
    audit(actor, action, target = null, detail = {}) {
      const actorId = actor?.id || null;
      const full = { ...detail, actorName: nameOfUser(store, actorId), ...(target && typeof target === "string" && store.getAppUser(target) ? { targetName: nameOfUser(store, target) } : {}) };
      db.prepare("INSERT INTO team_audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)").run(new Date().toISOString(), actorId || "owner", action, target, JSON.stringify(full));
    },
    listAudit({ limit = 200 } = {}) {
      return db.prepare("SELECT * FROM team_audit ORDER BY id DESC LIMIT ?").all(Math.min(1000, Math.max(1, limit))).map((r) => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, target: r.target, detail: JSON.parse(r.detail || "{}") }));
    },

    // --- Usage, from runs (tokens, model, provider, user_id stamped at startRun).
    usageRows({ userId, since, owner = false }) {
      const where = owner ? "user_id IS NULL" : userId ? "user_id = ?" : "1 = 1";
      const args = owner || !userId ? [since] : [userId, since];
      return db
        .prepare(`SELECT user_id AS userId, provider, model, COUNT(*) AS runs, COALESCE(SUM(tokens), 0) AS tokens, MAX(started_at) AS lastAt FROM runs WHERE ${where} AND started_at >= ? GROUP BY user_id, provider, model`)
        .all(...args)
        .map((r) => ({ ...r, runs: Number(r.runs), tokens: Number(r.tokens) }));
    },
    tokensSince(userId, ms, now = Date.now()) {
      return Number(db.prepare("SELECT COALESCE(SUM(tokens), 0) AS t FROM runs WHERE user_id = ? AND started_at >= ?").get(userId, sinceIso(ms, now)).t);
    },
    /** One person's summary: tokens and runs over 24h / 7d / 30d, top models, last run. userId null = the owner. */
    summary(userId, now = Date.now()) {
      const rows = team.usageRows({ userId, owner: !userId, since: sinceIso(30 * DAY, now) });
      const windows = {};
      for (const [key, ms] of [["day", DAY], ["week", 7 * DAY]]) {
        const r = db.prepare(`SELECT COALESCE(SUM(tokens), 0) AS t, COUNT(*) AS n FROM runs WHERE ${userId ? "user_id = ?" : "user_id IS NULL"} AND started_at >= ?`).get(...(userId ? [userId] : []), sinceIso(ms, now));
        windows[key] = { tokens: Number(r.t), runs: Number(r.n) };
      }
      windows.month = { tokens: rows.reduce((s, r) => s + r.tokens, 0), runs: rows.reduce((s, r) => s + r.runs, 0) };
      const byModel = new Map();
      for (const r of rows) {
        const key = `${r.provider || "?"}:${r.model || "auto"}`;
        const cur = byModel.get(key) || { provider: r.provider, model: r.model, tokens: 0, runs: 0 };
        cur.tokens += r.tokens;
        cur.runs += r.runs;
        byModel.set(key, cur);
      }
      const lastAt = rows.reduce((m, r) => (r.lastAt && (!m || r.lastAt > m) ? r.lastAt : m), null);
      return { ...windows, topModels: [...byModel.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 5), lastRunAt: lastAt };
    },
    /**
     * A person's part of each subscription window (Claude 5-hour and weekly): the window's use times
     * their share of this install's tokens on that account since the window opened. userId null = the owner.
     * ponytail: counts only this install's runs; an account shared with other installs reads high.
     */
    windowShares(userId, plans = [], now = Date.now()) {
      const out = [];
      for (const plan of plans) {
        for (const w of plan?.windows || []) {
          const percentage = Number(w?.percentage);
          const resetAt = Number(w?.resetAt);
          if (!Number.isFinite(percentage) || !Number.isFinite(resetAt) || resetAt <= now) continue;
          const span = /۵|5/.test(String(w.label || "")) ? 5 * 3600_000 : 7 * DAY;
          const since = new Date(resetAt - span).toISOString();
          const all = Number(db.prepare("SELECT COALESCE(SUM(tokens), 0) AS t FROM runs WHERE provider = ? AND started_at >= ?").get(plan.id, since).t);
          const mine = Number(db.prepare(`SELECT COALESCE(SUM(tokens), 0) AS t FROM runs WHERE provider = ? AND started_at >= ? AND ${userId ? "user_id = ?" : "user_id IS NULL"}`).get(plan.id, since, ...(userId ? [userId] : [])).t);
          out.push({ account: plan.id, label: plan.label || plan.id, window: w.label, percentage, resetAt, share: all ? Math.round((percentage * mine) / all * 10) / 10 : 0 });
        }
      }
      return out;
    },
    /** Every token of the install in a window (owner + users): the share a person took of it. */
    installTokens(ms, now = Date.now()) {
      return Number(db.prepare("SELECT COALESCE(SUM(tokens), 0) AS t FROM runs WHERE started_at >= ?").get(sinceIso(ms, now)).t);
    },
    rootChatsOf(userId) {
      return db.prepare("SELECT id FROM chats WHERE user_id = ? AND parent_chat_id IS NULL").all(userId).map((r) => r.id);
    },

    /**
     * May this chat start (or queue) work now? Throws CapError when its person is over a cap; lowers
     * the chat's effort to their ceiling. Owner chats and sub-agent children (inside a turn already
     * admitted) pass. ponytail: checked when a message is sent, so one admitted turn may overshoot a cap.
     */
    admit(chat, { isActive = () => false, now = Date.now() } = {}) {
      if (!chat || chat.parent_chat_id) return;
      const userId = store.chatUserId(chat.id);
      if (!userId) return;
      const policy = team.admitUser(userId, { chatId: chat.id, isActive, now });
      if (policy.maxEffort) {
        const rank = (e) => EFFORTS.indexOf(e || DEFAULT_EFFORT);
        if (rank(chat.effort) > rank(policy.maxEffort)) store.updateChat(chat.id, { effort: policy.maxEffort });
      }
    },
    /** The caps of one person, before any chat exists (a new chat): throws CapError, else returns their policy. */
    admitUser(userId, { chatId = null, isActive = () => false, now = Date.now() } = {}) {
      const row = store.getAppUser(userId);
      if (!row || !row.enabled) throw new CapError("disabled", tr("این حساب غیرفعال است."), "This account is disabled.");
      if (row.role === "viewer") throw new CapError("viewer", tr("نقش «بیننده» فقط می‌خواند و کار تازه شروع نمی‌کند."), "Viewers can read but not start runs.");
      const policy = policyOf(row);
      if (policy.liftedUntil && Date.parse(policy.liftedUntil) > now) return policy;
      const over = (cap, ms) => cap != null && team.tokensSince(userId, ms, now) >= cap;
      if (over(policy.dailyTokens, DAY)) throw new CapError("daily", tr("سقف مصرف ۲۴ ساعت گذشتهٔ شما پر شده است. مدیر تیم می‌تواند همین حالا سقف را بردارد یا بالا ببرد."), "You reached your token limit for the last 24 hours. A team admin can lift or raise it right away.");
      if (over(policy.weeklyTokens, 7 * DAY)) throw new CapError("weekly", tr("سقف مصرف هفتهٔ گذشتهٔ شما پر شده است. مدیر تیم می‌تواند همین حالا سقف را بردارد یا بالا ببرد."), "You reached your token limit for the last 7 days. A team admin can lift or raise it right away.");
      if (policy.maxConcurrent != null && !(chatId && isActive(chatId))) {
        const running = team.rootChatsOf(userId).filter((id) => isActive(id)).length;
        if (running >= policy.maxConcurrent) throw new CapError("concurrent", tr("حداکثر {max} کار هم‌زمان برای شما باز است؛ صبر کنید یکی تمام شود.", { max: policy.maxConcurrent }), `You can run at most ${policy.maxConcurrent} chats at once; wait for one to finish.`);
      }
      return policy;
    },

    // --- Sharing between the people of this install. grantee: a user id, or "*" for the whole team.
    sharesOf(chatId) {
      return db.prepare("SELECT grantee, access, created_by AS createdBy, created_at AS createdAt FROM team_shares WHERE chat_id = ? ORDER BY created_at").all(chatId).map((r) => ({ ...r }));
    },
    share(chatId, grantee, access, by) {
      db.prepare("INSERT INTO team_shares (chat_id, grantee, access, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id, grantee) DO UPDATE SET access = excluded.access").run(chatId, grantee, access, by || "owner", new Date().toISOString());
      store.bus?.emit?.("chats", { type: "updated", chatId });
    },
    unshare(chatId, grantee) {
      const gone = db.prepare("DELETE FROM team_shares WHERE chat_id = ? AND grantee = ?").run(chatId, grantee).changes;
      if (gone) store.bus?.emit?.("chats", { type: "updated", chatId });
      return gone > 0;
    },
    /** "continue" | "read" | null: what a share gives this user on a chat (its side chats and sub-agents follow the main chat). */
    shareAccess(userId, chatId) {
      const chat = chatId ? store.getChat(chatId) : null;
      if (!userId || !chat) return null;
      const ids = [...new Set([chat.id, chat.side_of, store.rootChatId?.(chat.id)].filter(Boolean))];
      const rows = db.prepare(`SELECT access FROM team_shares WHERE chat_id IN (${ids.map(() => "?").join(",")}) AND grantee IN (?, '*')`).all(...ids, userId);
      if (!rows.length) return null;
      return rows.some((r) => r.access === "continue") ? "continue" : "read";
    },
    /** Chats others shared with this user (never their own), newest first. */
    sharedWith(userId) {
      return db
        .prepare(`SELECT c.*, s.access AS share_access, s.created_by AS shared_by FROM team_shares s JOIN chats c ON c.id = s.chat_id
                  WHERE (s.grantee = ? OR s.grantee = '*') AND c.archived = 0 AND COALESCE(c.user_id, '') != ? ORDER BY c.updated_at DESC`)
        .all(userId, userId)
        .reduce((out, r) => (out.some((x) => x.id === r.id) ? out : [...out, { ...r }]), []);
    },

    // --- Transfer: the chat (and its side chats) become `toUserId`'s (null = the owner's). Files and
    // the worktree stay where they are; its folder group and its shares are dropped (the new owner
    // decides those). The past runs stay counted for whoever ran them.
    transfer(chatId, toUserId) {
      const caller = toUserId ? `user:${toUserId}` : "owner";
      db.prepare("UPDATE chats SET user_id = ?, caller = CASE WHEN caller = 'owner' OR caller LIKE 'user:%' THEN ? ELSE caller END, group_id = NULL WHERE id = ? OR side_of = ?").run(toUserId, caller, chatId, chatId);
      db.prepare("DELETE FROM team_shares WHERE chat_id = ?").run(chatId);
      store.bus?.emit?.("chats", { type: "updated", chatId });
    },
    /** A chat that can be transferred: a main chat of the owner or a user — not a job run, a sub-agent or a side chat. */
    transferable(chat) {
      return Boolean(chat) && !chat.parent_chat_id && !chat.side_of && !chat.job_id && (chat.caller === "owner" || String(chat.caller).startsWith("user:"));
    },

    /**
     * «Continue» on a chat shared with "continue": a new chat of the recipient's own, seeded with the
     * conversation's text. Never in the sharer's folder or engine session — the sharer's chat is not
     * touched, and nothing the recipient runs reads the sharer's files.
     */
    continueShared(parent, userId) {
      const chat = store.createChat({ title: tr("ادامهٔ «{title}»", { title: String(parent.title || "").slice(0, 100) }), model: parent.model || null, mode: parent.mode === "plan" ? "plan" : "auto", agent: parent.agent, provider: parent.provider, caller: `user:${userId}`, userId });
      for (const turn of store.priorTurns(parent.id, { withData: true })) {
        if (turn.role === "user") store.appendEvent(chat.id, null, "user", { text: turn.content, images: 0 });
        else addTurn(store, chat.id, null, turn.content);
      }
      store.setKv(`shared-from:${chat.id}`, parent.id);
      return store.getChat(chat.id);
    },
  };
  return team;
}

/** Every send to a chat goes through the person's limits (team.admit): the HTTP routes, their bots, jobs and notes alike. */
export function gateRunner(runner, team) {
  if (runner.send.gated) return runner;
  const send = runner.send.bind(runner);
  const store = team.store;
  const gated = async (chatId, input) => {
    team.admit(store?.getChat(chatId), { isActive: (id) => Boolean(runner.isActive?.(id)) });
    return send(chatId, input);
  };
  gated.gated = true;
  runner.send = gated;
  return runner;
}

// Notices for one person (a chat moved to or away from them): kept until they read them once.
const noticeKey = (userId) => `team:notices:${userId || "owner"}`;
function notify(store, userId, text, chatId = null) {
  const list = store.getKv(noticeKey(userId)) || [];
  store.setKv(noticeKey(userId), [...list, { at: new Date().toISOString(), text, ...(chatId ? { chatId } : {}) }].slice(-50));
}

/**
 * /api/team/*: one's own usage and limits, the team's usage and the audit log (owner and admins), and
 * a chat's shares, transfer and «continue». users.mjs's guard decides which roles reach which route;
 * each handler still checks the chat or person it touches.
 */
export function registerTeamRoutes(app, { store, readJson, isActive = () => false, publicChat = (_s, chat) => chat, usage = null }) {
  const team = openTeam(store);
  // The install's subscription accounts with their windows (index.mjs usage), read at most once a minute.
  let plansAt = 0;
  let plansCache = [];
  const plans = async () => {
    if (!usage || Date.now() - plansAt < 60_000) return plansCache;
    plansAt = Date.now();
    try {
      const report = await Promise.race([usage(), new Promise((resolve) => setTimeout(() => resolve(null), 4000).unref?.())]);
      if (report) plansCache = (report.providers || []).filter((p) => p?.windows?.length).map((p) => ({ id: p.id, label: p.label, windows: p.windows }));
    } catch {
      /* the last reading stands */
    }
    return plansCache;
  };
  const actorOf = (c) => c.get?.("authUser") || null;
  const manager = (c) => ["owner", "admin"].includes(roleOf(actorOf(c)));
  const person = (row) => ({ id: row.id, displayName: row.display_name, username: row.username, role: ROLES.includes(row.role) ? row.role : "member", enabled: Boolean(row.enabled) });
  const activeOf = (userId) => team.rootChatsOf(userId).filter((id) => isActive(id)).length;

  app.get("/api/team/me", async (c) => {
    const actor = actorOf(c);
    const row = actor ? store.getAppUser(actor.id) : null;
    return c.json({
      role: roleOf(actor),
      policy: row ? policyOf(row) : null,
      usage: team.summary(actor?.id || null),
      windows: team.windowShares(actor?.id || null, await plans()),
      active: actor ? activeOf(actor.id) : null,
      install: { day: team.installTokens(DAY), week: team.installTokens(7 * DAY) },
    });
  });
  // Read once: the toasts the page shows on load (App.jsx).
  app.get("/api/team/notices", (c) => {
    const key = noticeKey(actorOf(c)?.id || null);
    const list = store.getKv(key) || [];
    if (list.length) store.deleteKv(key);
    return c.json({ notices: list });
  });
  // Names to share with or transfer to: everyone enabled on this install, the owner first.
  app.get("/api/team/people", (c) => c.json({ people: [{ id: "owner", displayName: tr("مالک نصب"), role: "owner", enabled: true }, ...store.listAppUsers().filter((r) => r.enabled).map(person)] }));

  app.get("/api/team/usage", async (c) => {
    if (!manager(c)) return c.json({ error: "owner or admin access required" }, 403);
    const known = await plans();
    const people = [
      { id: null, displayName: tr("مالک نصب"), role: "owner", enabled: true, ...team.summary(null), windows: team.windowShares(null, known), active: null, policy: null },
      ...store.listAppUsers().map((row) => ({ ...person(row), lastLoginAt: row.last_login_at || null, policy: policyOf(row), ...team.summary(row.id), windows: team.windowShares(row.id, known), active: activeOf(row.id) })),
    ];
    return c.json({ people, install: { day: team.installTokens(DAY), week: team.installTokens(7 * DAY), month: team.installTokens(30 * DAY) } });
  });
  app.get("/api/team/audit", (c) => {
    if (!manager(c)) return c.json({ error: "owner or admin access required" }, 403);
    return c.json({ entries: team.listAudit({ limit: Number(c.req.query("limit")) || 200 }) });
  });

  // The chat's own person (null = the owner) is the only one who shares it.
  const ownChat = (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat || !team.transferable(chat)) return { response: c.json({ error: "chat not found" }, 404) };
    const actorId = actorOf(c)?.id || null;
    if ((store.chatUserId(chat.id) || null) !== actorId) return { response: c.json({ error: "chat not found" }, 404) };
    return { chat };
  };
  app.get("/api/team/chats/:id/shares", (c) => {
    const { chat, response } = ownChat(c);
    return response || c.json({ shares: team.sharesOf(chat.id) });
  });
  app.post("/api/team/chats/:id/shares", async (c) => {
    const { chat, response } = ownChat(c);
    if (response) return response;
    const body = await readJson(c);
    const access = body?.access === "continue" ? "continue" : body?.access === "read" || body?.access === undefined ? "read" : null;
    if (!access) return c.json({ error: "access: read or continue" }, 400);
    const grantee = String(body?.grantee || "");
    const target = grantee === "*" ? null : store.getAppUser(grantee);
    if (grantee !== "*" && (!target || target.id === chat.user_id)) return c.json({ error: "unknown person" }, 400);
    team.share(chat.id, grantee, access, actorOf(c)?.id || "owner");
    team.audit(actorOf(c), "chat.share", grantee === "*" ? "*" : target.id, { chatId: chat.id, access });
    if (target) notify(store, target.id, tr("گفتگوی «{title}» با شما به اشتراک گذاشته شد.", { title: chat.title }), chat.id);
    return c.json({ shares: team.sharesOf(chat.id) }, 201);
  });
  app.delete("/api/team/chats/:id/shares/:grantee", (c) => {
    const { chat, response } = ownChat(c);
    if (response) return response;
    if (!team.unshare(chat.id, c.req.param("grantee"))) return c.json({ error: "not shared" }, 404);
    team.audit(actorOf(c), "chat.unshare", c.req.param("grantee"), { chatId: chat.id });
    return c.json({ shares: team.sharesOf(chat.id) });
  });

  // Transfer: the chat's person, an admin (not an admin's or the owner's chat) or the owner (any).
  // { to: <user id> | "owner" }; only the owner takes a chat into the owner's own chain.
  app.post("/api/team/chats/:id/transfer", async (c) => {
    const chat = store.getChat(c.req.param("id"));
    if (!chat || !team.transferable(chat)) return c.json({ error: "chat not found" }, 404);
    const actor = actorOf(c);
    const role = roleOf(actor);
    const fromId = store.chatUserId(chat.id) || null;
    const fromRow = fromId ? store.getAppUser(fromId) : null;
    const allowed = role === "owner" || (actor && fromId === actor.id && role !== "viewer") || (role === "admin" && fromRow && fromRow.role !== "admin");
    if (!allowed) return c.json({ error: "chat not found" }, 404);
    if (isActive(chat.id)) return c.json({ error: tr("این گفتگو در حال کار است؛ بعد از تمام شدن منتقل کنید.") }, 409);
    const body = await readJson(c);
    const to = String(body?.to || "");
    let toId = null;
    if (to === "owner") {
      if (role !== "owner") return c.json({ error: tr("فقط مالک نصب گفتگو را به خودش منتقل می‌کند.") }, 403);
    } else {
      const dest = store.getAppUser(to);
      if (!dest || !dest.enabled) return c.json({ error: "unknown person" }, 400);
      if (dest.role === "viewer") return c.json({ error: tr("گفتگو را نمی‌شود به «بیننده» داد؛ او کار شروع نمی‌کند.") }, 400);
      toId = dest.id;
    }
    if (toId === fromId) return c.json({ error: "already theirs" }, 400);
    team.transfer(chat.id, toId);
    const fromName = fromRow?.display_name || tr("مالک نصب");
    const toName = toId ? store.getAppUser(toId).display_name : tr("مالک نصب");
    store.appendEvent(chat.id, null, "note", { text: tr("این گفتگو از {from} به {to} منتقل شد.", { from: fromName, to: toName }) });
    team.audit(actor, "chat.transfer", toId || "owner", { chatId: chat.id, from: fromId || "owner", title: String(chat.title || "").slice(0, 80) });
    notify(store, toId, tr("گفتگوی «{title}» به شما منتقل شد.", { title: chat.title }), chat.id);
    notify(store, fromId, tr("گفتگوی «{title}» به {to} منتقل شد.", { title: chat.title, to: toName }));
    return c.json({ chat: publicChat(store, store.getChat(chat.id)) });
  });

  // «ادامه» on a chat shared with "continue": a new chat of one's own with its conversation (team.continueShared).
  app.post("/api/team/chats/:id/continue", (c) => {
    const actor = actorOf(c);
    const chat = store.getChat(c.req.param("id"));
    if (!actor || roleOf(actor) === "viewer" || !chat || team.shareAccess(actor.id, chat.id) !== "continue") return c.json({ error: "chat not found" }, 404);
    const mine = team.continueShared(chat, actor.id);
    team.audit(actor, "chat.continue", null, { from: chat.id, chatId: mine.id });
    return c.json({ chat: publicChat(store, mine) }, 201);
  });
}
