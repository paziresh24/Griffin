// A member's own Telegram account (integrations/member-account.mjs): its people, inbox and «answer for
// me» chats are that member's alone — the owner and other members neither list nor use them — and
// what it starts runs as that member, inside their limits.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createAsks } from "../src/asks.mjs";
import { openStore } from "../src/db.mjs";
import { createIntegrations, integrationRoutes } from "../src/integrations/manager.mjs";
import { memberSource, ownerPerson } from "../src/integrations/member-account.mjs";
import { createRunner } from "../src/runner.mjs";
import { gateRunner, openTeam } from "../src/team.mjs";
import { memberApiGuard, publicAppUser } from "../src/users.mjs";

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timeout");
};

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-mtga-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const holder = { current: null };
  const asks = createAsks({ store, onSettled: (chatId, info) => holder.current?.clearQuestion(chatId, info) });
  const seen = [];
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send(message, sendOptions) {
          seen.push(typeof message === "string" ? message : message.text);
          return { id: "r", supports: () => true, async cancel() {}, async wait() {
            await sendOptions.onDelta({ update: { type: "text-delta", text: "جواب دستیار مریم" } });
            return { status: "finished" };
          } };
        },
      };
    },
  };
  const runner = createRunner({ store, sdk, log: {}, onCancel: (c) => asks.cancel(c), agentOptions: () => ({}) });
  gateRunner(runner, openTeam(store));
  // A Telegram account channel that only records what it is asked to send.
  const channels = [];
  const channelFactories = {
    telegram_account: (integration, bridge) => {
      const ch = { kind: "telegram_account", status: { state: "polling" }, client: { fake: true }, integration, bridge, delivered: [], start() {}, stop() {}, async deliver(chat, m) { ch.delivered.push({ chat: String(chat), ...m }); return { id: ch.delivered.length }; } };
      channels.push(ch);
      return ch;
    },
  };
  let nextMe = "7001";
  const login = {
    start: async () => ({ loginId: `L${Math.random().toString(36).slice(2)}`, viaApp: true }),
    code: async () => ({ secret: JSON.stringify({ session: "s", apiId: 1, apiHash: "h" }), me: { id: nextMe, name: "TG", username: null } }),
    password: async () => ({ needPassword: false }),
  };
  const integrations = createIntegrations({ store, runner, asks, channelFactories, login, log: {} });
  holder.current = integrations;
  const maryam = store.createAppUser({ username: "maryam", displayName: "مریم", tokenHash: "x", role: "member" });
  const sara = store.createAppUser({ username: "sara", displayName: "سارا", tokenHash: "y", role: "member" });
  // Who is calling: x-user names an app user; none = the owner.
  const app = new Hono();
  app.use("*", async (c, next) => {
    const id = c.req.header("x-user");
    if (id) c.set("authUser", publicAppUser(store.getAppUser(id)));
    await next();
  });
  app.use("/api/*", memberApiGuard());
  integrationRoutes(app, integrations);
  const call = (who, method, url, body) => app.request(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...(who ? { "x-user": who.id } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const cleanup = async () => {
    integrations.stopAll();
    await new Promise((r) => setTimeout(r, 50));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { store, integrations, channels, maryam, sara, seen, call, setMe: (id) => { nextMe = id; }, cleanup };
}

async function connect(ctx, who) {
  const started = await ctx.call(who, "POST", "/api/me/telegram-account/login", { phone: "+989121234567", apiId: "12345", apiHash: "a".repeat(32) });
  assert.equal(started.status, 200, await started.clone().text());
  const { loginId } = await started.json();
  const done = await ctx.call(who, "POST", `/api/me/telegram-account/login/${loginId}`, { code: "11111" });
  return { status: done.status, body: await done.json(), loginId };
}

test("a member connects their own account; nobody else lists, changes or finishes it", async () => {
  const ctx = setup();
  try {
    const none = await ctx.call(ctx.maryam, "POST", "/api/me/telegram-account/login", { phone: "+989121234567" });
    assert.equal(none.status, 400);
    assert.equal((await none.json()).needApp, true, "no install app: the page says an admin sets it");

    // Sara cannot finish Maryam's login.
    const started = await (await ctx.call(ctx.maryam, "POST", "/api/me/telegram-account/login", { phone: "+989121234567", apiId: "12345", apiHash: "a".repeat(32) })).json();
    assert.equal((await ctx.call(ctx.sara, "POST", `/api/me/telegram-account/login/${started.loginId}`, { code: "1" })).status, 404);
    const done = await (await ctx.call(ctx.maryam, "POST", `/api/me/telegram-account/login/${started.loginId}`, { code: "1" })).json();
    assert.equal(done.integration.ownerUserId, ctx.maryam.id);
    const id = done.integration.id;

    // The owner's page never shows it, and his routes cannot change or remove it.
    assert.deepEqual((await (await ctx.call(null, "GET", "/api/integrations")).json()).integrations, []);
    assert.equal((await ctx.call(null, "PATCH", `/api/integrations/${id}`, { enabled: false })).status, 404);
    assert.equal((await ctx.call(null, "DELETE", `/api/integrations/${id}`)).status, 404);
    // Members never reach the owner's integrations at all; Sara has no account; the owner has none here.
    assert.equal((await ctx.call(ctx.sara, "GET", "/api/integrations")).status, 403);
    assert.equal((await (await ctx.call(ctx.sara, "GET", "/api/me/telegram-account")).json()).account, null);
    assert.equal((await ctx.call(null, "GET", "/api/me/telegram-account")).status, 400);
    // The owner's account tools never use it.
    assert.equal(ctx.integrations.accountClient(), null);

    // One Telegram account answers for one person: the owner's own account cannot be taken by Sara.
    ctx.integrations.add("telegram_account", { name: "owner", secret: JSON.stringify({ session: "o" }), settings: { me: { id: "9000" } } });
    ctx.setMe("9000");
    const taken = await connect(ctx, ctx.sara);
    assert.equal(taken.status, 409);
  } finally {
    await ctx.cleanup();
  }
});

test("its people and conversations are the member's alone; «answer for me» runs as them, within their limits", async () => {
  const ctx = setup();
  try {
    const { body } = await connect(ctx, ctx.maryam);
    const integ = ctx.store.getIntegration(body.integration.id);
    const ch = ctx.channels.find((c) => c.integration.id === integ.id);
    const bridge = ch.bridge;
    assert.notEqual(bridge, ctx.integrations.bridge, "a bridge of its own, not the owner's");

    // A person on her account is stored under her own source.
    const reza = await bridge.upsertPerson(integ.id, "555", { name: "Reza", data: { platform: "telegram" } });
    assert.equal(reza.source, memberSource(ctx.maryam.id));
    bridge.addPersonMessage(reza.id, { externalMessageId: 1, direction: "in", text: "سلام مریم", data: { chatId: "555" } });
    // The owner's people, his desk and his lookups never see Reza.
    assert.equal(ctx.store.listPersons().some((p) => p.id === reza.id), false);
    assert.equal(ctx.store.findPerson("555"), null);
    assert.equal(ctx.integrations.bridge.personByExternal("555"), null);
    // Sara sees nothing of Maryam's, and cannot touch Reza.
    assert.deepEqual((await (await ctx.call(ctx.sara, "GET", "/api/me/telegram-account")).json()).people, []);
    assert.equal((await ctx.call(ctx.sara, "PATCH", `/api/me/telegram-account/people/${reza.id}`, { watch: true })).status, 404);
    assert.equal((await ctx.call(ctx.sara, "GET", `/api/me/telegram-account/people/${reza.id}/messages`)).status, 404);
    // Maryam does.
    const mine = await (await ctx.call(ctx.maryam, "GET", "/api/me/telegram-account")).json();
    assert.deepEqual(mine.people.map((p) => p.name), ["Reza"]);
    assert.equal((await (await ctx.call(ctx.maryam, "GET", `/api/me/telegram-account/people/${reza.id}/messages`)).json()).messages[0].text, "سلام مریم");

    // Off by default: Reza's message starts nothing.
    assert.equal(await bridge.desk.colleague(integ.id, "555", { person: ctx.store.getPerson(reza.id), name: "Reza", text: "hi" }), null);
    assert.equal(ctx.store.listChats({ archived: false, userId: ctx.maryam.id }).length, 0);
  } finally {
    await ctx.cleanup();
  }
});

test("«answer for me»: the reply goes from her account to that person, the chat is hers, caps stop it", async () => {
  const ctx = setup();
  try {
    const { body } = await connect(ctx, ctx.maryam);
    const integ = ctx.store.getIntegration(body.integration.id);
    const ch = ctx.channels.find((c) => c.integration.id === integ.id);
    const reza = await ch.bridge.upsertPerson(integ.id, "555", { name: "Reza" });
    assert.equal((await ctx.call(ctx.maryam, "PATCH", `/api/me/telegram-account/people/${reza.id}`, { watch: true })).status, 200);
    assert.equal(ctx.store.getPerson(reza.id).access.watch, true);

    await ch.bridge.desk.colleague(integ.id, "555", { person: ctx.store.getPerson(reza.id), name: "Reza", text: "جلسه فردا؟" });
    await until(() => ch.delivered.some((d) => d.chat === "555" && /جواب دستیار مریم/.test(d.text || "")));
    const chats = ctx.store.listChats({ archived: false, userId: ctx.maryam.id });
    assert.equal(chats.length, 1);
    assert.equal(chats[0].caller, `user:${ctx.maryam.id}`);
    assert.equal(ctx.store.listChats({ archived: false }).filter((c) => (c.caller || "owner") === "owner").length, 0, "no owner chat");
    const user = ctx.store.allEvents(chats[0].id).find((e) => e.type === "user");
    assert.notEqual(user.data.ownerText, true);
    assert.equal(user.data.from?.name, "Reza", "someone else's words, marked as such");
    // The run counts as hers.
    const run = ctx.store.db.prepare("SELECT user_id FROM runs WHERE chat_id = ?").get(chats[0].id);
    assert.equal(run.user_id, ctx.maryam.id);

    // Over her daily limit: nothing more goes out, the chat says why.
    ctx.store.db.prepare("UPDATE runs SET tokens = 5000 WHERE chat_id = ?").run(chats[0].id);
    ctx.store.updateAppUser(ctx.maryam.id, { policy: { dailyTokens: 100 } });
    const before = ch.delivered.filter((d) => d.chat === "555" && d.text).length;
    await ch.bridge.desk.colleague(integ.id, "555", { person: ctx.store.getPerson(reza.id), name: "Reza", text: "هستی؟" });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(ch.delivered.filter((d) => d.chat === "555" && d.text).length, before);
    assert.ok(ctx.store.allEvents(chats[0].id).some((e) => e.type === "note" && /پاسخ داده نشد/.test(e.data.text || "")));

    // Her messengers section turned off: the account answers nobody and its routes close.
    ctx.store.updateAppUser(ctx.maryam.id, { policy: { sectionsOff: ["messengers"] } });
    assert.equal((await ctx.call(ctx.maryam, "GET", "/api/me/telegram-account")).status, 403);
    assert.equal(await ch.bridge.desk.colleague(integ.id, "555", { person: ctx.store.getPerson(reza.id), name: "Reza", text: "x" }), null);
    assert.equal(await ch.bridge.receive(integ.id, "me", { text: "hi" }), null);
  } finally {
    await ctx.cleanup();
  }
});

test("Saved Messages talk to her own assistant; disconnecting removes her Telegram people", async () => {
  const ctx = setup();
  try {
    const { body } = await connect(ctx, ctx.maryam);
    const integ = ctx.store.getIntegration(body.integration.id);
    const ch = ctx.channels.find((c) => c.integration.id === integ.id);
    await ch.bridge.receive(integ.id, "me", { text: "یادم بنداز" });
    await until(() => ch.delivered.some((d) => d.chat === "me" && /جواب دستیار مریم/.test(d.text || "")));
    const chat = ctx.store.listChats({ archived: false, userId: ctx.maryam.id })[0];
    assert.equal(chat.caller, `user:${ctx.maryam.id}`);
    assert.equal(ctx.store.allEvents(chat.id).find((e) => e.type === "user").data.from, undefined, "her own words");
    // Owner questions never answered from here.
    assert.equal(await ch.bridge.answerOwnerAsk(integ.id, 0, null, { senderId: "7001" }), false);

    await ch.bridge.upsertPerson(integ.id, "555", { name: "Reza" });
    assert.equal((await ctx.call(ctx.maryam, "DELETE", "/api/me/telegram-account")).status, 200);
    assert.equal(ctx.store.listPersonsLight({ source: memberSource(ctx.maryam.id) }).length, 0);
    assert.equal(ctx.store.getChat(chat.id).user_id, ctx.maryam.id, "her chats stay hers");
  } finally {
    await ctx.cleanup();
  }
});

test("by id too: the owner's person routes refuse a member's person, and a member's never return the owner's", async () => {
  const ctx = setup();
  try {
    const { body } = await connect(ctx, ctx.maryam);
    const integ = ctx.store.getIntegration(body.integration.id);
    const ch = ctx.channels.find((c) => c.integration.id === integ.id);
    const reza = await ch.bridge.upsertPerson(integ.id, "555", { name: "Reza" });
    const ownersContact = ctx.store.upsertPerson({ externalId: "777", name: "Owner contact", data: { platform: "telegram" } });

    for (const url of [`/api/telegram/persons/${reza.id}/messages`, `/api/telegram/persons/${reza.id}/chats`, `/api/telegram/persons/${reza.id}/threads`, `/api/telegram/persons/${reza.id}/photo`]) {
      assert.equal((await ctx.call(null, "GET", url)).status, 404, url);
    }
    assert.equal((await ctx.call(null, "PATCH", `/api/telegram/persons/${reza.id}`, { notes: "x" })).status, 404);
    assert.equal((await ctx.call(null, "POST", `/api/telegram/persons/${reza.id}/session-note`, { text: "x" })).status, 404);
    assert.equal((await ctx.call(null, "POST", "/api/telegram/threads/t1/join", { person: reza.id })).status, 404);
    assert.equal(ownerPerson(ctx.store, reza.id), null);
    assert.equal(ctx.integrations.bridge.getPerson(reza.id), null);
    // The owner's own contact still works for him.
    assert.equal((await ctx.call(null, "GET", `/api/telegram/persons/${ownersContact.id}/messages`)).status, 200);

    // The inverse: Maryam's routes and bridge never hand out the owner's contact.
    assert.equal((await ctx.call(ctx.maryam, "PATCH", `/api/me/telegram-account/people/${ownersContact.id}`, { watch: true })).status, 404);
    assert.equal((await ctx.call(ctx.maryam, "GET", `/api/me/telegram-account/people/${ownersContact.id}/messages`)).status, 404);
    assert.equal(ch.bridge.getPerson(ownersContact.id), null);
    assert.equal(ch.bridge.personByExternal("777"), null);
    assert.equal(ch.bridge.addPersonMessage(ownersContact.id, { direction: "in", text: "x" }), null);
  } finally {
    await ctx.cleanup();
  }
});

test("telegram_read gives up when Telegram never answers, instead of holding the turn", async () => {
  const { createAccountTools } = await import("../src/integrations/telegram-account.mjs");
  const never = new Promise(() => {});
  const client = { getEntity: () => never, getDialogs: () => never, getMessages: () => never };
  const tools = createAccountTools({ getClient: () => client, toolTimeoutMs: 50 });
  const read = await tools.telegram_read.execute({ chat: "-100123" });
  assert.equal(read.isError, true);
  assert.match(read.content[0].text, /did not answer in/);
  const dialogs = await tools.telegram_dialogs.execute({});
  assert.equal(dialogs.isError, true);
});
