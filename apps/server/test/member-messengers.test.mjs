// Each member's own Telegram/Bale bot (owner's plan 2026-12-06, step 3): it talks to that member's
// assistant only, and nothing of the owner's (his chats, questions, notices, job deliveries) goes through it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createAsks } from "../src/asks.mjs";
import { openStore } from "../src/db.mjs";
import { createIntegrations, integrationRoutes } from "../src/integrations/manager.mjs";
import { createRunner } from "../src/runner.mjs";
import { memberApiGuard } from "../src/users.mjs";

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timeout");
};

// One in-memory Bot API per token, so the owner's bot and the member's bot are told apart.
function fakeBots() {
  const bots = new Map();
  const of = (token) => {
    if (!bots.has(token)) bots.set(token, { calls: [], queue: [], waiter: null, id: 0 });
    return bots.get(token);
  };
  const fetchImpl = async (url, init) => {
    const [, token, method] = String(url).match(/\/bot([^/]+)\/(\w+)$/) || [];
    const bot = of(token);
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body || "{}");
    if (method === "getUpdates") {
      if (!bot.queue.length) await new Promise((resolve) => { bot.waiter = resolve; init.signal?.addEventListener("abort", resolve); });
      return Response.json({ ok: true, result: bot.queue.splice(0) });
    }
    bot.calls.push({ method, body });
    if (method === "getMe") return Response.json({ ok: true, result: { username: `bot_${token.split(":")[0]}`, first_name: "Bot" } });
    return Response.json({ ok: true, result: { message_id: bot.calls.length } });
  };
  const push = (token, update) => {
    const bot = of(token);
    bot.queue.push({ update_id: ++bot.id, ...update });
    bot.waiter?.();
    bot.waiter = null;
  };
  const sent = (token) => of(token).calls.filter((c) => /^send/.test(c.method));
  return { fetchImpl, push, sent };
}

const OWNER_BOT = "111:OWNEROWNEROWNEROWNEROWNER";
const MEMBER_BOT = "222:MEMBERMEMBERMEMBERMEMBER";
const msg = (chatId, text) => ({ message: { message_id: 1, chat: { id: chatId, first_name: "مریم" }, from: { id: chatId, language_code: "fa" }, text } });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-mmsg-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  const holder = { current: null };
  const asks = createAsks({ store, onSettled: (chatId, info) => holder.current?.clearQuestion(chatId, info) });
  const bots = fakeBots();
  const seen = [];
  const sdk = {
    async create() {
      return {
        agentId: "a1",
        async send(message, sendOptions) {
          seen.push(typeof message === "string" ? message : message.text);
          return { id: "r", supports: () => true, async cancel() {}, async wait() {
            await sendOptions.onDelta({ update: { type: "text-delta", text: "سلام از دستیار مریم" } });
            return { status: "finished" };
          } };
        },
      };
    },
  };
  const runner = createRunner({ store, sdk, log: {}, onCancel: (c) => asks.cancel(c), agentOptions: () => ({}) });
  const integrations = createIntegrations({ store, runner, asks, fetchImpl: bots.fetchImpl, log: {} });
  holder.current = integrations;
  const maryam = store.createAppUser({ username: "maryam", displayName: "مریم", tokenHash: "x", role: "member" });
  const sara = store.createAppUser({ username: "sara", displayName: "سارا", tokenHash: "y", role: "member" });
  const cleanup = async () => {
    integrations.stopAll();
    await new Promise((r) => setTimeout(r, 50));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { store, bots, integrations, runner, maryam, sara, seen, cleanup };
}

async function pairedMemberBot({ store, bots, integrations, maryam }) {
  const added = await integrations.addBot({ kind: "telegram_bot", token: MEMBER_BOT, ownerUserId: maryam.id });
  bots.push(MEMBER_BOT, msg(900, `/start ${added.pairingCode}`));
  await until(() => bots.sent(MEMBER_BOT).some((c) => /وصل شد/.test(c.body.text || "")));
  return store.getIntegration(added.id);
}

test("a member's bot opens that member's own chat, run as their assistant without the owner's trust", async () => {
  const ctx = setup();
  try {
    const integ = await pairedMemberBot(ctx);
    assert.equal(integ.owner_user_id, ctx.maryam.id);
    ctx.bots.push(MEMBER_BOT, msg(900, "سلام"));
    await until(() => ctx.bots.sent(MEMBER_BOT).some((c) => /دستیار مریم/.test(c.body.text || "")));
    const chats = ctx.store.listChats({ archived: false, userId: ctx.maryam.id });
    assert.equal(chats.length, 1);
    assert.equal(chats[0].caller, `user:${ctx.maryam.id}`);
    assert.equal(ctx.store.listChats({ archived: false }).filter((c) => (c.caller || "owner") === "owner").length, 0, "no owner chat was made");
    const user = ctx.store.allEvents(chats[0].id).find((e) => e.type === "user");
    assert.notEqual(user.data.ownerText, true, "the member's words never carry the owner's trust");
    assert.equal(user.data.from, undefined, "their own private chat is their own words");

    // The lists are per side.
    assert.deepEqual(ctx.integrations.list({ userId: ctx.maryam.id }).map((i) => i.id), [integ.id]);
    assert.deepEqual(ctx.integrations.list({ userId: ctx.sara.id }), []);
    assert.deepEqual(ctx.integrations.list({ userId: null }), []);
    assert.equal(ctx.integrations.list()[0].ownerUserId, ctx.maryam.id);
    assert.deepEqual(ctx.integrations.targets().map((t) => t.integrationId), [], "the owner's job targets skip a member's bot");
    assert.deepEqual(ctx.integrations.targets({ userId: ctx.maryam.id }).map((t) => t.chat), ["900"]);

    // The same bot cannot be connected twice.
    await assert.rejects(ctx.integrations.addBot({ kind: "telegram_bot", token: MEMBER_BOT }), /وصل است/);
  } finally {
    await ctx.cleanup();
  }
});

test("the owner's questions and notices never go to a member's bot; /chats there lists only the member's chats", async () => {
  const ctx = setup();
  try {
    await pairedMemberBot(ctx);
    // The owner has only the member's bot: his web chat's question must not reach Maryam.
    const ownerChat = ctx.store.createChat({ title: "سری مالک", mode: "agent", caller: "owner", agent: "griffin" });
    ctx.store.appendEvent(ownerChat.id, "r", "ask.pending", { question: "PVC را حذف کنم؟", options: [{ label: "بله" }, { label: "خیر" }] });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ctx.bots.sent(MEMBER_BOT).some((c) => /PVC/.test(c.body.text || "")), false);

    // Her own chats only, never the owner's «سری مالک».
    ctx.bots.push(MEMBER_BOT, msg(900, "سلام"));
    await until(() => ctx.bots.sent(MEMBER_BOT).some((c) => /دستیار مریم/.test(c.body.text || "")));
    ctx.bots.push(MEMBER_BOT, msg(900, "/chats"));
    await until(() => ctx.bots.sent(MEMBER_BOT).some((c) => /گفتگوهای اخیر/.test(c.body.text || "")));
    const menu = ctx.bots.sent(MEMBER_BOT).find((c) => /گفتگوهای اخیر/.test(c.body.text || ""));
    assert.equal(JSON.stringify(menu.body).includes("سری مالک"), false);

    // The owner's own bot still gets his questions.
    const own = await ctx.integrations.addBot({ kind: "telegram_bot", token: OWNER_BOT });
    ctx.store.updateIntegration(own.id, { settings: { pairedChats: ["777"], pairedNames: { 777: "Owner" } } });
    ctx.store.appendEvent(ownerChat.id, "r2", "ask.pending", { question: "نود را ریستارت کنم؟", options: [{ label: "بله" }, { label: "خیر" }] });
    await until(() => ctx.bots.sent(OWNER_BOT).some((c) => /ریستارت/.test(c.body.text || "")));
    assert.equal(ctx.bots.sent(MEMBER_BOT).some((c) => /ریستارت/.test(c.body.text || "")), false);
  } finally {
    await ctx.cleanup();
  }
});

test("a job delivers only to its own side's bots; a removed member's bots go with them", async () => {
  const ctx = setup();
  try {
    const integ = await pairedMemberBot(ctx);
    const chat = ctx.store.createChat({ title: "job", mode: "agent", caller: "scheduler", agent: "griffin" });
    const target = [{ integrationId: integ.id, chat: "900" }];
    assert.deepEqual(await ctx.integrations.deliverChat(chat.id, target, { job: { name: "x" } }), [], "an owner job cannot post to a member's bot");
    ctx.store.deleteAppUser(ctx.maryam.id);
    assert.equal(ctx.store.getIntegration(integ.id), null);
  } finally {
    await ctx.cleanup();
  }
});

test("routes: a member lists, adds, changes and removes only their own bots", async () => {
  const ctx = setup();
  try {
    const app = new Hono();
    let who = ctx.maryam;
    app.use("/api/*", async (c, next) => {
      c.set("authUser", who);
      return next();
    });
    app.use("/api/*", memberApiGuard());
    integrationRoutes(app, ctx.integrations);
    const call = (method, url, body) => app.request(url, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

    const owners = await ctx.integrations.addBot({ kind: "telegram_bot", token: OWNER_BOT });
    assert.equal((await call("GET", "/api/integrations")).status, 403, "the owner's page stays his");
    const made = await call("POST", "/api/me/messengers", { kind: "telegram_bot", token: MEMBER_BOT });
    assert.equal(made.status, 201);
    const mine = (await made.json()).integration;
    assert.equal(mine.ownerUserId, ctx.maryam.id);
    const listed = await (await call("GET", "/api/me/messengers")).json();
    assert.deepEqual(listed.integrations.map((i) => i.id), [mine.id]);
    assert.equal(JSON.stringify(listed).includes("MEMBERMEMBER"), false, "the token is never listed");

    assert.equal((await call("PATCH", `/api/me/messengers/${owners.id}`, { enabled: false })).status, 404, "not the owner's bot");
    assert.equal((await call("DELETE", `/api/me/messengers/${owners.id}`)).status, 404);
    assert.equal(ctx.store.getIntegration(owners.id).enabled, true);

    who = ctx.sara;
    assert.equal((await call("DELETE", `/api/me/messengers/${mine.id}`)).status, 404, "nor another member's");
    assert.deepEqual((await (await call("GET", "/api/me/messengers")).json()).integrations, []);

    who = ctx.maryam;
    const renamed = await (await call("PATCH", `/api/me/messengers/${mine.id}`, { name: "ربات من", newPairingCode: true })).json();
    assert.equal(renamed.integration.name, "ربات من");
    assert.equal((await call("DELETE", `/api/me/messengers/${mine.id}`)).status, 200);
    assert.equal(ctx.store.getIntegration(mine.id), null);
  } finally {
    await ctx.cleanup();
  }
});
