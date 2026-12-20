// A team member's own Telegram account (owner's decision 2026-12-20): the same account channel the
// owner's account runs on (telegram-account.mjs), handed a bridge of its own instead of the owner's.
// Its people live under their own source ("telegram:u:<userId>"), so the owner's desk, people list
// and watchers never see them; its Saved Messages talk to the member's own assistant; and a person the
// member turned «answer for me» on gets one chat of the member's (caller user:<id>), whose answer goes
// back from the member's account. Nothing here reaches the owner's mother chats, inbox or questions.
import { tr } from "../i18n.mjs";
import { policyOf } from "../team.mjs";
import { normalizePhone, validTelegramApp } from "./telegram-app.mjs";
import { userCaller } from "../users.mjs";

export const memberSource = (userId) => `telegram:u:${userId}`;
/** A person from some member's own account: never shown to or used by the owner's side. */
export const isMemberPerson = (person) => String(person?.source || "").startsWith("telegram:u:");
/** store.getPerson for the owner's routes and desk: null for a member's person, even by its id. */
export const ownerPerson = (store, id) => {
  const person = id ? store.getPerson(String(id)) : null;
  return person && !isMemberPerson(person) ? person : null;
};
const CHAT_KEY = "member-tg:chat:"; // member-tg:chat:<integrationId>:<peer> -> chatId
const BEHALF_KEY = "member-tg:behalf:"; // member-tg:behalf:<chatId> -> { integrationId, key, name, userId }
const DECISION_KEY = "member-tg:watch:"; // member-tg:watch:<personId> -> { on, msgId, at }

/** The on-behalf chat a run belongs to: where its answer goes, or null for any other chat. */
export const behalfOf = (store, chatId) => (chatId ? store.getKv(`${BEHALF_KEY}${chatId}`) || null : null);

/** That member's Telegram people, newest first, without their history. */
export function memberPeople(store, userId) {
  return store.listPersonsLight({ source: memberSource(userId) });
}

export function memberAccountBridge({ store, runner, integration, receive, log = console }) {
  const userId = integration.owner_user_id;
  const source = memberSource(userId);
  const own = (person) => Boolean(person) && person.source === source;
  // The member, while they exist, are enabled and still have their messengers section.
  const active = () => {
    const row = store.getAppUser?.(userId);
    if (!row || !row.enabled) return null;
    return policyOf(row).sectionsOff.includes("messengers") ? null : row;
  };

  // One chat of the member's per person they let their assistant answer.
  function behalfChat(key, name) {
    const linked = store.getKv(`${CHAT_KEY}${integration.id}:${key}`);
    const chat = linked ? store.getChat(linked) : null;
    if (chat && !chat.archived && chat.user_id === userId) return chat.id;
    const made = store.createChat({ title: tr("تلگرام: {name}", { name: String(name || key).slice(0, 60) }), mode: "agent", caller: userCaller(userId), userId });
    store.setKv(`${CHAT_KEY}${integration.id}:${key}`, made.id);
    store.setKv(`${BEHALF_KEY}${made.id}`, { integrationId: integration.id, key: String(key), name: String(name || key), userId });
    return made.id;
  }

  const desk = {
    watchDecision: (personId) => store.getKv(`${DECISION_KEY}${personId}`) || null,
    async setWatch(personId, on, { msgId = null } = {}) {
      const person = store.getPerson(personId);
      if (!own(person)) return null;
      store.setKv(`${DECISION_KEY}${personId}`, { on: Boolean(on), msgId, at: Date.now() });
      return store.updatePerson(personId, { access: { ...(person.access || {}), watch: Boolean(on) } });
    },
    // A message from someone the member lets their assistant answer: into the member's chat with them.
    async colleague(_id, key, { person, name, text, images = [] } = {}) {
      const member = active();
      const current = person?.id ? store.getPerson(person.id) : null;
      // Only someone she turned «answer for me» on for (telegram-account.mjs also asks watching()).
      if (!member || !own(current) || current.access?.watch !== true || !text) return null;
      const chatId = behalfChat(key, name || person.display_name);
      const who = name || person.display_name || String(key);
      // i18n-ignore-start: framing for the model
      const framed =
        `[پیام تلگرام از «${who}» به ${member.display_name}. جواب شما عیناً از اکانت ${member.display_name} برای «${who}» فرستاده می‌شود؛ ` +
        `اگر جوابی لازم نیست یا تصمیمش با خود ${member.display_name} است، فقط [NO_REPLY] بنویسید.]\n\n${text}`;
      // i18n-ignore-end
      try {
        return await runner.send(chatId, { text: framed, images, intent: runner.isActive(chatId) ? "queue" : "send", ownerText: false, from: { kind: "telegram", name: who } });
      } catch (error) {
        // Over a limit (team.mjs CapError) or anything else: the person gets nothing, the chat says why.
        store.appendEvent?.(chatId, null, "note", { text: tr("پاسخ داده نشد: {error}", { error: String(error?.message || error).slice(0, 300) }) });
        log.info?.(`[member-account] ${integration.id}: ${error?.message || error}`);
        return null;
      }
    },
    // The member wrote in that conversation themselves: they took it, the assistant stops.
    ownerLine(_id, key, { text } = {}) {
      const chatId = store.getKv(`${CHAT_KEY}${integration.id}:${key}`);
      if (!chatId || !store.getChat(chatId)) return;
      store.appendEvent?.(chatId, null, "note", { text: tr("خودتان نوشتید: {text}", { text: String(text || "").slice(0, 1500) }) });
      if (runner.isActive(chatId)) runner.cancel(chatId).catch(() => {});
    },
    async handOff(_id, key, { person } = {}) {
      if (own(person)) await desk.setWatch(person.id, true);
    },
    hasAskers: () => false,
    unwatched: () => {},
    catchUpStarted: () => {},
    caughtUp: () => {},
  };

  return {
    integration: (id) => store.getIntegration(id),
    shareSendIds: () => new Set(),
    inboxIncoming: () => false,
    inboxOutgoing: () => {},
    inboxEnabled: () => false,
    upsertPerson: (id, externalId, person = {}) => store.upsertPerson({ integrationId: id, externalId, ...person, data: { ...(person.data || {}), platform: source } }),
    listPersons: (options = {}) => store.listPersons({ ...options, source }),
    getPerson: (id) => {
      const person = store.getPerson(id);
      return own(person) ? person : null;
    },
    personByExternal: (key) => store.findPerson(key, source),
    personLight: (key) => store.db.prepare("SELECT id, display_name AS tg_name FROM persons WHERE source = ? AND external_id = ?").get(source, String(key)) || null,
    personPhotoVersion: (id) => store.personPhoto(id)?.photo_id ?? null,
    setPersonPhoto: (id, photoId, data) => store.setPersonPhoto(id, photoId, data),
    addPersonMessage: (personId, message) => (own(store.getPerson(personId)) ? store.addPersonMessage({ personId, ...message }) : null),
    desk,
    // Saved Messages: the member talking to their own assistant (manager.mjs receiveForMember).
    receive: (id, externalChat, opts = {}) => (active() ? receive(id, externalChat, { ...opts, senderId: externalChat === "me" && !opts.forwarded ? "me" : opts.senderId ?? null }) : null),
    // The owner's questions never come here.
    answer: async () => false,
    answerOwnerAsk: async () => false,
    ownerAskCountFor: () => 0,
  };
}

const MAX_PEOPLE = 300;

/**
 * /api/me/telegram-account*: a member's own Telegram account — log in (phone, code, two-step
 * password), switch it off and on, disconnect, and choose who their assistant answers. Only for an app
 * user, only their own; users.mjs closes these with the «messengers» section.
 */
export function memberAccountRoutes(app, integrations) {
  const { store } = integrations;
  const logins = new Map(); // loginId -> userId: a login is finished only by whoever started it
  const userOf = (c) => c.get?.("authUser") || null;
  const accountOf = (userId) => store.listIntegrations({ userId }).find((i) => i.kind === "telegram_account") || null;
  const view = (integ) => (integ ? integrations.list({ userId: integ.owner_user_id }).find((i) => i.id === integ.id) || null : null);
  const ownPerson = (c, user) => {
    const person = store.getPerson(c.req.param("personId"));
    return person && person.source === memberSource(user.id) ? person : null;
  };
  const noUser = (c) => c.json({ error: "only a team member has a Telegram account of their own here", errorEn: "only a team member has a Telegram account of their own here" }, 400);

  app.get("/api/me/telegram-account", (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const people = memberPeople(store, user.id).slice(0, MAX_PEOPLE).map((p) => ({ id: p.id, name: p.display_name, username: p.username || null, watch: p.access?.watch === true, lastSeenAt: p.last_seen_at || null, chatId: behalfChatOf(store, accountOf(user.id)?.id, p.external_id) }));
    return c.json({ preset: Boolean(integrations.telegramApp?.()), account: view(accountOf(user.id)), people });
  });
  app.post("/api/me/telegram-account/login", async (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const body = await c.req.json().catch(() => ({}));
    const typed = body.apiId || body.apiHash;
    const { apiId, apiHash } = typed ? body : integrations.telegramApp?.() || {};
    const phone = normalizePhone(body.phone);
    if (!/^\+?\d{8,15}$/.test(phone)) return c.json({ error: tr("شماره درست نیست؛ با کد کشور بنویسید، مثل ‎+98912…"), errorEn: "That number is not valid; include the country code, like +44…" }, 400);
    if (!validTelegramApp(apiId, apiHash)) return c.json({ error: tr("این نصب هنوز اپ تلگرام ندارد؛ مدیر تیم یک بار آن را در «تیم» تنظیم می‌کند، یا api_id و api_hash خودتان را بنویسید."), errorEn: "This install has no Telegram app yet: a team admin sets it once under Team, or enter your own api_id and api_hash.", needApp: true }, 400);
    try {
      const started = await integrations.login.start({ apiId: String(apiId), apiHash: String(apiHash), phone });
      logins.set(started.loginId, user.id);
      return c.json(started);
    } catch (error) {
      return c.json({ error: error.errorMessage || error.message }, 400);
    }
  });
  app.post("/api/me/telegram-account/login/:loginId", async (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const loginId = c.req.param("loginId");
    if (logins.get(loginId) !== user.id) return c.json({ error: "login expired; start again" }, 404);
    const body = await c.req.json().catch(() => ({}));
    try {
      const step = body.password !== undefined ? await integrations.login.password(loginId, body.password) : await integrations.login.code(loginId, body.code);
      if (step.needPassword) return c.json({ needPassword: true, hint: step.hint || null });
      logins.delete(loginId);
      // Their own account again (a revoked session): same integration, its people and chats stay.
      const old = integrations.accountFor(step.me.id, user.id);
      if (old) return c.json({ integration: integrations.relogin(old.id, { secret: step.secret, me: step.me }) }, 201);
      // One Telegram account answers for one person: never one the owner or a teammate already runs.
      if (integrations.accountTaken(step.me.id)) return c.json({ error: tr("این اکانت تلگرام همین حالا به کس دیگری در این نصب وصل است."), errorEn: "This Telegram account is already connected to someone else on this install." }, 409);
      const previous = accountOf(user.id);
      if (previous) integrations.remove(previous.id);
      const integration = integrations.add("telegram_account", {
        name: step.me.name || "Telegram",
        secret: step.secret,
        ownerUserId: user.id,
        settings: { me: step.me, username: step.me.username, pairedChats: ["me"], pairedNames: { me: "Saved Messages" } },
      });
      return c.json({ integration }, 201);
    } catch (error) {
      return c.json({ error: error.errorMessage || error.message }, 400);
    }
  });
  app.patch("/api/me/telegram-account", async (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const integ = accountOf(user.id);
    if (!integ) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.enabled !== "boolean") return c.json({ error: "enabled must be true or false" }, 400);
    return c.json({ integration: integrations.update(integ.id, { enabled: body.enabled }) });
  });
  // Disconnect: the session ends and their Telegram people go; their chats stay theirs.
  app.delete("/api/me/telegram-account", (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const integ = accountOf(user.id);
    if (!integ) return c.json({ error: "not found" }, 404);
    integrations.remove(integ.id);
    store.db.prepare("DELETE FROM persons WHERE source = ?").run(memberSource(user.id));
    return c.json({ ok: true });
  });
  // «Answer for me»: their assistant answers this person from their account.
  app.patch("/api/me/telegram-account/people/:personId", async (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const person = ownPerson(c, user);
    if (!person) return c.json({ error: "not found" }, 404);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.watch !== "boolean") return c.json({ error: "watch must be true or false" }, 400);
    const next = store.updatePerson(person.id, { access: { ...(person.access || {}), watch: body.watch } });
    store.setKv(`${DECISION_KEY}${person.id}`, { on: body.watch, msgId: null, at: Date.now() });
    return c.json({ person: { id: next.id, name: next.display_name, watch: next.access?.watch === true } });
  });
  app.get("/api/me/telegram-account/people/:personId/messages", (c) => {
    const user = userOf(c);
    if (!user) return noUser(c);
    const person = ownPerson(c, user);
    if (!person) return c.json({ error: "not found" }, 404);
    return c.json({ messages: store.listPersonMessages(person.id, 100) });
  });
}

const behalfChatOf = (store, integrationId, key) => (integrationId && key ? store.getKv(`${CHAT_KEY}${integrationId}:${key}`) || null : null);
