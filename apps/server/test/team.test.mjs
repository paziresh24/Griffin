// Team management in one install (team.mjs, users.mjs, one-time-codes.mjs): roles enforced per route,
// invites, caps, chat transfer and sharing, sections and tool classes per person.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.mjs";
import { createAuth } from "../src/auth.mjs";
import { openStore } from "../src/db.mjs";
import { consumeCode, mintCode } from "../src/one-time-codes.mjs";
import { gateRunner, narrowTools, openTeam } from "../src/team.mjs";
import { isAllowedRoute } from "../src/users.mjs";
import { memberAgentView } from "../src/member-space.mjs";

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-team-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  const ownerToken = "owner-secret-token-1234567890";
  fs.writeFileSync(path.join(dir, "owner.token"), ownerToken, { mode: 0o600 });
  const auth = createAuth({ dataDir: dir, store });
  const active = new Set();
  const sent = [];
  const runner = {
    activeCount: () => active.size,
    isActive: (id) => active.has(id),
    send: async (chatId, input) => {
      sent.push({ chatId, input });
      store.appendEvent(chatId, null, "user", { text: input.text });
      return { delivered: "run" };
    },
  };
  gateRunner(runner, openTeam(store));
  const app = createApp({
    store,
    runner,
    auth,
    extraRoutes: (api) => {
      api.get("/api/secrets", (c) => c.json({ secrets: ["top-secret"] }));
      api.get("/api/config", (c) => c.json({ settings: [{ key: "LIVE_BROWSER_PROXY", value: "http://bob:hunter2@proxy.example:8080" }, { key: "REQUIRE_2FA", value: "on" }, { key: "SIDE_CHAT", value: "on" }], apiKey: "sk-live-1" }));
      api.patch("/api/config", (c) => c.json({ restart: false }));
      api.get("/api/providers/claude/accounts", (c) => c.json({ accounts: [{ id: "claude", email: "a@example.com", apiKey: "sk-ant-1", token: "t", proxyUrl: "socks5://u:p@h:1" }] }));
      api.patch("/api/providers/:id", (c) => c.json({ ok: true }));
      api.post("/api/providers", (c) => c.json({ ok: true }));
      api.get("/api/integrations", (c) => c.json({ integrations: [{ kind: "telegram_account" }] }));
      api.get("/api/telegram/people", (c) => c.json({ people: [{ name: "a contact" }] }));
      api.get("/api/modules", (c) => c.json({ modules: [{ id: "telegram" }, { id: "jobs" }, { id: "incidents" }] }));
    },
  });
  return { dir, store, app, ownerToken, active, sent };
}

const cookieFrom = (res) => (res.headers.getSetCookie?.() || []).map((h) => h.split(";")[0]).filter((kv) => kv && !kv.endsWith("=")).join("; ");
const json = { "content-type": "application/json" };

function client(app, cookie) {
  const call = (method, url, body) => app.request(`http://localhost${url}`, { method, headers: { ...json, ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), patch: (u, b) => call("PATCH", u, b), put: (u, b) => call("PUT", u, b), del: (u) => call("DELETE", u) };
}

async function ownerClient(app, token) {
  const res = await app.request("http://localhost/api/auth/login", { method: "POST", headers: json, body: JSON.stringify({ token }) });
  assert.equal(res.status, 200);
  return client(app, cookieFrom(res));
}

// Creates a person and signs them in through their invite link, as the page does.
async function invited(app, by, body) {
  const made = await by.post("/api/users", body);
  assert.equal(made.status, 201, await made.clone().text());
  const { user, invite } = await made.json();
  assert.match(invite.url, /\/#\/invite\//);
  const res = await app.request("http://localhost/api/auth/invite", { method: "POST", headers: json, body: JSON.stringify({ code: invite.code }) });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.match(out.token, /^grf_u_/);
  return { user, invite, token: out.token, api: client(app, cookieFrom(res)) };
}

async function team() {
  const fx = makeFixture();
  const owner = await ownerClient(fx.app, fx.ownerToken);
  const admin = await invited(fx.app, owner, { displayName: "Admin", username: "admin", role: "admin" });
  const ali = await invited(fx.app, admin.api, { displayName: "Ali", username: "ali" });
  const sara = await invited(fx.app, admin.api, { displayName: "Sara", username: "sara" });
  const vic = await invited(fx.app, admin.api, { displayName: "Vic", username: "vic", role: "viewer" });
  return { ...fx, owner, admin, ali, sara, vic };
}

const newChat = async (api, text = "hello") => {
  const res = await api.post("/api/chats", { text });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).chat;
};

test("invite codes: hashed at rest, single use, expire, and a fresh one kills the old", async () => {
  const { store, app, ownerToken } = makeFixture();
  const owner = await ownerClient(app, ownerToken);
  const { code } = mintCode(store, { purpose: "invite", subject: "u1" });
  assert.equal(JSON.stringify(store.db.prepare("SELECT * FROM one_time_codes").all()).includes(code), false, "only the hash is stored");
  assert.equal(consumeCode(store, { purpose: "login", code }), null, "another purpose does not take it");
  assert.equal(consumeCode(store, { purpose: "invite", code }).subject, "u1");
  assert.equal(consumeCode(store, { purpose: "invite", code }), null, "used once");
  const old = mintCode(store, { purpose: "invite", subject: "u2", ttlMs: 1000, now: Date.now() - 5000 });
  assert.equal(consumeCode(store, { purpose: "invite", code: old.code }), null, "expired");

  const made = await (await owner.post("/api/users", { displayName: "Neda", username: "neda" })).json();
  const again = await (await owner.post(`/api/users/${made.user.id}/invite`)).json();
  const redeem = (c) => app.request("http://localhost/api/auth/invite", { method: "POST", headers: json, body: JSON.stringify({ code: c }) });
  assert.equal((await redeem(made.invite.code)).status, 410, "the re-issued invite replaced the first");
  const ok = await redeem(again.invite.code);
  assert.equal(ok.status, 200);
  assert.equal((await redeem(again.invite.code)).status, 410);
  // The token handed out at creation died when the invite was used.
  const login = await app.request("http://localhost/api/auth/login", { method: "POST", headers: json, body: JSON.stringify({ token: made.token }) });
  assert.equal(login.status, 401);
});

test("roles: each role against representative routes", async () => {
  const t = await team();
  const roleOf = async (api) => (await (await api.get("/api/auth/me")).json()).role;
  assert.equal(await roleOf(t.admin.api), "admin");
  assert.equal(await roleOf(t.ali.api), "member");
  assert.equal(await roleOf(t.vic.api), "viewer");

  const matrix = [
    // [path, owner, admin, member, viewer]
    ["/api/users", 200, 200, 403, 403],
    ["/api/team/usage", 200, 200, 403, 403],
    ["/api/team/audit", 200, 200, 403, 403],
    ["/api/team/me", 200, 200, 200, 200],
    ["/api/chats", 200, 200, 200, 200],
    ["/api/secrets", 200, 403, 403, 403],
    ["/api/config", 200, 200, 403, 403],
    ["/api/providers/claude/accounts", 200, 200, 403, 403],
    ["/api/integrations", 200, 403, 403, 403],
    ["/api/telegram/people", 200, 403, 403, 403],
    ["/api/jobs", null, null, null, 403],
  ];
  for (const [url, ...want] of matrix) {
    for (const [i, api] of [t.owner, t.admin.api, t.ali.api, t.vic.api].entries()) {
      if (want[i] === null) continue;
      assert.equal((await api.get(url)).status, want[i], `${["owner", "admin", "member", "viewer"][i]} GET ${url}`);
    }
  }
  // Only the owner's sections stay out of an app user's menu; a viewer has none.
  assert.deepEqual((await (await t.ali.api.get("/api/modules")).json()).modules.map((m) => m.id), ["jobs"]);
  assert.deepEqual((await (await t.vic.api.get("/api/modules")).json()).modules, []);

  // A viewer starts nothing.
  assert.equal((await t.vic.api.post("/api/chats", { text: "hi" })).status, 403);
  // An admin manages members, never admins, and makes no admin.
  assert.equal((await t.admin.api.post("/api/users", { displayName: "X", role: "admin" })).status, 403);
  assert.equal((await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { role: "admin" })).status, 403);
  assert.equal((await t.admin.api.patch(`/api/users/${t.admin.user.id}`, { displayName: "Me" })).status, 403);
  assert.equal((await t.admin.api.del(`/api/users/${t.admin.user.id}`)).status, 403);
  assert.equal((await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { role: "viewer" })).status, 200);
  assert.equal(await roleOf(t.ali.api), "viewer", "a role change applies to the open session at once");
  assert.equal((await t.owner.patch(`/api/users/${t.ali.user.id}`, { role: "admin" })).status, 200);
  assert.equal((await t.ali.api.get("/api/users")).status, 200);

  // An admin never reads another person's chat.
  const saraChat = await newChat(t.sara.api, "sara's private work");
  assert.equal((await t.admin.api.get(`/api/chats/${saraChat.id}/timeline`)).status, 404);
  assert.equal((await t.admin.api.get(`/api/chats/${saraChat.id}`)).status, 404);

  // Changes are on the audit log.
  const actions = (await (await t.owner.get("/api/team/audit")).json()).entries.map((e) => e.action);
  for (const a of ["user.create", "invite.accepted", "user.role"]) assert.ok(actions.includes(a), a);
});

test("sections and tool classes turned off for one person", async () => {
  const t = await team();
  assert.equal((await t.ali.api.get("/api/jobs")).status !== 403, true);
  const res = await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { sectionsOff: ["jobs", "share"], toolsOff: ["browser"] } });
  assert.equal(res.status, 200);
  assert.equal((await t.ali.api.get("/api/jobs")).status, 403);
  assert.deepEqual((await (await t.ali.api.get("/api/modules")).json()).modules, []);
  const chat = await newChat(t.ali.api);
  assert.equal((await t.ali.api.post(`/api/team/chats/${chat.id}/shares`, { grantee: "*" })).status, 403);
  assert.equal((await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { sectionsOff: ["nope"] } })).status, 400);

  const tools = { web_search: 1, browser_open: 1, knowledge_list: 1 };
  assert.deepEqual(Object.keys(narrowTools(tools, { toolsOff: ["browser"] })), ["web_search", "knowledge_list"]);
  assert.deepEqual(Object.keys(narrowTools(tools, { toolsOff: [] })), Object.keys(tools));
  // Guard-level: nothing of the owner's install opens to any app user, whatever the role.
  for (const role of ["admin", "member", "viewer"]) {
    for (const [m, p] of [["GET", "/api/secrets"], ["GET", "/api/integrations"], ["GET", "/api/telegram/people"], ["POST", "/api/telegram/send"], ["GET", "/api/peers"], ["GET", "/api/incidents"], ["PUT", "/api/config"]]) {
      assert.equal(isAllowedRoute(role, m, p), false, `${role} ${m} ${p}`);
    }
  }
  assert.equal(isAllowedRoute("viewer", "POST", "/api/me/messengers"), false);
  assert.equal(isAllowedRoute("member", "POST", "/api/me/messengers"), true);
  assert.equal(isAllowedRoute("member", "POST", "/api/me/messengers", ["messengers"]), false);
});

test("caps: daily and weekly tokens, concurrent runs, effort ceiling; an admin lifts them at once", async () => {
  const t = await team();
  const chat = await newChat(t.ali.api);
  // 150 tokens spent by Ali an hour ago.
  const runId = t.store.startRun(chat.id);
  t.store.db.prepare("UPDATE runs SET tokens = 150, started_at = ? WHERE id = ?").run(new Date(Date.now() - 3600_000).toISOString(), runId);
  assert.equal(t.store.db.prepare("SELECT user_id FROM runs WHERE id = ?").get(runId).user_id, t.ali.user.id, "the run is stamped with its person");

  await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { dailyTokens: 100 } });
  const refused = await t.ali.api.post(`/api/chats/${chat.id}/messages`, { text: "more" });
  assert.equal(refused.status, 429);
  const body = await refused.json();
  assert.equal(body.cap, "daily");
  assert.match(body.errorEn, /limit/);
  assert.equal((await t.ali.api.post("/api/chats", { text: "new" })).status, 429, "no empty chat is made either");

  await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { liftedUntil: new Date(Date.now() + 3600_000).toISOString() } });
  assert.equal((await t.ali.api.post(`/api/chats/${chat.id}/messages`, { text: "more" })).status, 202);
  await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { liftedUntil: null, dailyTokens: null, weeklyTokens: 120 } });
  assert.equal((await (await t.ali.api.post(`/api/chats/${chat.id}/messages`, { text: "x" })).json()).cap, "weekly");

  await t.admin.api.patch(`/api/users/${t.ali.user.id}`, { policy: { weeklyTokens: null, maxConcurrent: 1, maxEffort: "low" } });
  t.store.updateChat(chat.id, { effort: "max" });
  t.active.add(chat.id);
  assert.equal((await t.ali.api.post("/api/chats", { text: "second" })).status, 429, "one at a time");
  assert.equal((await t.ali.api.post(`/api/chats/${chat.id}/messages`, { text: "queue", intent: "queue" })).status, 202, "a busy chat's own queue is not a new run");
  assert.equal(t.store.getChat(chat.id).effort, "low", "lowered to the ceiling when sent");
  t.active.clear();
  assert.equal((await t.ali.api.post("/api/chats", { text: "second" })).status, 201);
  // The owner has no caps; their own and the team's usage are on the dashboard.
  assert.equal((await t.owner.post("/api/chats", { text: "owner" })).status, 201);
  const usage = await (await t.admin.api.get("/api/team/usage")).json();
  const aliRow = usage.people.find((p) => p.id === t.ali.user.id);
  assert.equal(aliRow.day.tokens, 150);
  assert.equal(aliRow.policy.maxConcurrent, 1);
  assert.equal((await (await t.ali.api.get("/api/team/me")).json()).usage.week.tokens, 150);
});

test("transfer: ownership moves, the old owner loses it, both hear of it; limits on who and to whom", async () => {
  const t = await team();
  const chat = await newChat(t.ali.api, "handover");
  assert.equal((await t.ali.api.post(`/api/team/chats/${chat.id}/transfer`, { to: t.vic.user.id })).status, 400, "never to a viewer");
  assert.equal((await t.ali.api.post(`/api/team/chats/${chat.id}/transfer`, { to: "owner" })).status, 403, "only the owner takes a chat into the owner's chain");
  assert.equal((await t.sara.api.post(`/api/team/chats/${chat.id}/transfer`, { to: t.sara.user.id })).status, 404, "not someone else's chat");
  const moved = await t.ali.api.post(`/api/team/chats/${chat.id}/transfer`, { to: t.sara.user.id });
  assert.equal(moved.status, 200);
  const row = t.store.getChat(chat.id);
  assert.equal(row.user_id, t.sara.user.id);
  assert.equal(row.caller, `user:${t.sara.user.id}`);
  assert.equal((await t.ali.api.get(`/api/chats/${chat.id}/timeline`)).status, 404);
  assert.ok((await (await t.sara.api.get("/api/chats")).json()).chats.some((c) => c.id === chat.id));
  assert.match((await (await t.sara.api.get("/api/team/notices")).json()).notices[0].text, /handover/);
  assert.equal((await (await t.ali.api.get("/api/team/notices")).json()).notices.length, 1);
  assert.equal((await (await t.ali.api.get("/api/team/notices")).json()).notices.length, 0, "read once");

  // An admin moves a member's chat, never the owner's; the owner moves any.
  assert.equal((await t.admin.api.post(`/api/team/chats/${chat.id}/transfer`, { to: t.ali.user.id })).status, 200);
  const ownerChat = await newChat(t.owner, "owner's");
  assert.equal((await t.admin.api.post(`/api/team/chats/${ownerChat.id}/transfer`, { to: t.admin.user.id })).status, 404);
  t.active.add(chat.id);
  assert.equal((await t.owner.post(`/api/team/chats/${chat.id}/transfer`, { to: "owner" })).status, 409, "not while it runs");
  t.active.clear();
  assert.equal((await t.owner.post(`/api/team/chats/${chat.id}/transfer`, { to: "owner" })).status, 200);
  assert.equal(t.store.getChat(chat.id).caller, "owner");

  // Deleting a person can hand their chats to someone first.
  const left = await newChat(t.sara.api, "sara's last");
  const del = await t.admin.api.del(`/api/users/${t.sara.user.id}?transferTo=${t.ali.user.id}`);
  assert.equal((await del.json()).moved, 1);
  assert.equal(t.store.getChat(left.id).user_id, t.ali.user.id);
  const actions = (await (await t.owner.get("/api/team/audit")).json()).entries.map((e) => e.action);
  for (const a of ["chat.transfer", "user.delete"]) assert.ok(actions.includes(a), a);
});

test("sharing: read-only for a viewer, the whole team, and «continue» into one's own chat", async () => {
  const t = await team();
  const chat = await newChat(t.ali.api, "design notes");
  t.store.appendEvent(chat.id, null, "text", { text: "an answer" });
  assert.equal((await t.vic.api.get(`/api/chats/${chat.id}/timeline`)).status, 404);
  assert.equal((await t.sara.api.post(`/api/team/chats/${chat.id}/shares`, { grantee: t.vic.user.id })).status, 404, "only its own person shares it");
  assert.equal((await t.ali.api.post(`/api/team/chats/${chat.id}/shares`, { grantee: t.vic.user.id, access: "read" })).status, 201);

  const listed = (await (await t.vic.api.get("/api/chats")).json()).chats.find((c) => c.id === chat.id);
  assert.equal(listed.shared.access, "read");
  assert.equal((await t.vic.api.get(`/api/chats/${chat.id}/timeline`)).status, 200);
  assert.equal((await t.vic.api.get(`/api/chats/${chat.id}`)).status, 200);
  assert.equal((await t.vic.api.get(`/api/chats/${chat.id}/folder`)).status, 404, "not its folder");
  assert.equal((await t.vic.api.post(`/api/chats/${chat.id}/messages`, { text: "hi" })).status, 403);
  assert.equal((await t.sara.api.get(`/api/chats/${chat.id}/timeline`)).status, 404, "nobody else");
  assert.equal((await t.sara.api.post(`/api/chats/${chat.id}/messages`, { text: "hi" })).status, 404);

  // The whole team, read-only: no writes, no «continue».
  await t.ali.api.post(`/api/team/chats/${chat.id}/shares`, { grantee: "*", access: "read" });
  assert.equal((await t.sara.api.get(`/api/chats/${chat.id}/timeline`)).status, 200);
  assert.equal((await t.sara.api.patch(`/api/chats/${chat.id}`, { title: "mine now" })).status, 404);
  assert.equal((await t.sara.api.post(`/api/team/chats/${chat.id}/continue`)).status, 404);

  // «continue»: Sara gets a chat of her own with the conversation; Ali's chat is untouched.
  await t.ali.api.post(`/api/team/chats/${chat.id}/shares`, { grantee: t.sara.user.id, access: "continue" });
  const cont = await t.sara.api.post(`/api/team/chats/${chat.id}/continue`);
  assert.equal(cont.status, 201);
  const mine = t.store.getChat((await cont.json()).chat.id);
  assert.equal(mine.user_id, t.sara.user.id);
  assert.equal(mine.worktree_path, null);
  assert.deepEqual(t.store.priorTurns(mine.id).map((x) => x.content), ["design notes", "an answer"]);
  assert.equal(t.store.getChat(chat.id).user_id, t.ali.user.id);
  assert.equal((await t.vic.api.post(`/api/team/chats/${chat.id}/continue`)).status, 403, "a viewer never runs");

  // Unshare closes it at once.
  assert.equal((await t.ali.api.del(`/api/team/chats/${chat.id}/shares/${t.vic.user.id}`)).status, 200);
  await t.ali.api.del(`/api/team/chats/${chat.id}/shares/*`);
  assert.equal((await t.vic.api.get(`/api/chats/${chat.id}/timeline`)).status, 404);
});

test("migration: runs.user_id is filled from the chat chain; a member stays a member", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-team-mig-"));
  const file = path.join(dir, "g.sqlite");
  const store = openStore(file);
  const u = store.createAppUser({ username: "m", displayName: "M", tokenHash: "h" });
  const root = store.createChat({ title: "r", userId: u.id, caller: `user:${u.id}` });
  const child = store.createChat({ title: "c", parentChatId: root.id, caller: "task" });
  const run = store.startRun(child.id);
  store.db.exec("DROP INDEX runs_user; ALTER TABLE runs DROP COLUMN user_id");
  store.close();
  const again = openStore(file);
  assert.equal(again.db.prepare("SELECT user_id FROM runs WHERE id = ?").get(run).user_id, u.id);
  assert.equal(again.getAppUser(u.id).role, "member");
  again.close();
});

test("admins run the install without ever seeing a secret, and sign members out", async () => {
  const t = await team();
  // Configuration: an admin reads it with credentials masked and the owner's switches marked.
  const config = await (await t.admin.api.get("/api/config")).json();
  assert.equal(JSON.stringify(config).includes("hunter2"), false);
  assert.equal(config.apiKey, undefined);
  assert.equal(config.settings.find((s) => s.key === "LIVE_BROWSER_PROXY").value, "http://***@proxy.example:8080");
  assert.equal(config.settings.find((s) => s.key === "REQUIRE_2FA").ownerOnly, true);
  assert.equal(config.settings.find((s) => s.key === "SIDE_CHAT").ownerOnly, undefined);
  // The owner still reads everything as it is.
  assert.equal((await (await t.owner.get("/api/config")).json()).apiKey, "sk-live-1");
  assert.equal((await t.admin.api.patch("/api/config", { SIDE_CHAT: "off" })).status, 200);
  assert.equal((await t.admin.api.patch("/api/config", { REQUIRE_2FA: "off" })).status, 403);
  assert.equal((await t.admin.api.patch("/api/config", { STATE_GUARD: "off" })).status, 403);
  assert.equal((await t.ali.api.patch("/api/config", { SIDE_CHAT: "off" })).status, 403);

  // Engine accounts: names and emails yes, keys and proxy passwords never.
  const accounts = await (await t.admin.api.get("/api/providers/claude/accounts")).json();
  assert.equal(accounts.accounts[0].email, "a@example.com");
  assert.equal(JSON.stringify(accounts).includes("sk-ant"), false);
  assert.equal(accounts.accounts[0].proxyUrl, "socks5://***@h:1", "a proxy keeps its host, never its password");
  // An account's stored key never goes to an address an admin chose; with a key of their own it may.
  assert.equal((await t.admin.api.patch("/api/providers/openai", { baseUrl: "https://elsewhere.example" })).status, 403);
  assert.equal((await t.admin.api.patch("/api/providers/openai", { baseUrl: "https://elsewhere.example", apiKey: "their-own-key" })).status, 200);
  assert.equal((await t.admin.api.patch("/api/providers/openai", { label: "Team" })).status, 200);
  // معتمد / ایزوله is the owner's alone, for every kind, even with a key of the admin's own; a member never reaches it.
  for (const id of ["openai", "claude", "opencode", "cursor"]) {
    for (const securityProfile of ["trusted", "isolated"]) {
      assert.equal((await t.admin.api.patch(`/api/providers/${id}`, { securityProfile, apiKey: "their-own-key" })).status, 403, `admin ${id} ${securityProfile}`);
      assert.equal((await t.ali.api.patch(`/api/providers/${id}`, { securityProfile })).status, 403, `member ${id} ${securityProfile}`);
      assert.equal((await t.owner.patch(`/api/providers/${id}`, { securityProfile })).status, 200, `owner ${id} ${securityProfile}`);
    }
  }
  // A new engine an admin adds keeps its default: no lifting a free one to trusted.
  assert.equal((await t.admin.api.post("/api/providers", { kind: "opencode", securityProfile: "trusted" })).status, 403);
  assert.equal((await t.admin.api.post("/api/providers", { kind: "opencode", securityProfile: "isolated" })).status, 200);
  assert.equal((await t.owner.post("/api/providers", { kind: "opencode", securityProfile: "trusted" })).status, 200);
  // Still owner-only: the secrets vault and the Telegram app is write-only.
  assert.equal((await t.admin.api.get("/api/secrets")).status, 403);

  // Sign-out everywhere and 2FA reset: members and viewers, never an admin or themselves.
  const other = await invited(t.app, t.owner, { displayName: "Admin Two", username: "admin2", role: "admin" });
  assert.equal((await t.admin.api.post(`/api/users/${t.ali.user.id}/sign-out`)).status, 200);
  assert.equal((await t.ali.api.get("/api/team/me")).status, 401, "the member's session ended");
  assert.equal((await t.admin.api.post(`/api/users/${t.vic.user.id}/2fa/reset`)).status, 200);
  assert.equal((await t.admin.api.post(`/api/users/${other.user.id}/sign-out`)).status, 403);
  assert.equal((await t.admin.api.post(`/api/users/${t.admin.user.id}/2fa/reset`)).status, 403);
  assert.equal((await t.sara.api.post(`/api/users/${t.vic.user.id}/sign-out`)).status, 403);
  assert.equal((await t.owner.post(`/api/users/${other.user.id}/sign-out`)).status, 200);
  const actions = (await (await t.owner.get("/api/team/audit")).json()).entries.map((e) => e.action);
  assert.ok(actions.includes("user.signout") && actions.includes("user.2fa_reset"));
});

test("window shares: a person's part of a subscription window from this install's runs", () => {
  const { store } = makeFixture();
  const teamApi = openTeam(store);
  const u = store.createAppUser({ username: "w", displayName: "W", tokenHash: "z", role: "member" });
  const now = Date.now();
  const chat = store.createChat({ title: "x", caller: `user:${u.id}`, userId: u.id });
  const add = (userId, tokens, provider = "claude") => store.db.prepare("INSERT INTO runs (id, chat_id, status, started_at, tokens, provider, user_id) VALUES (?, ?, 'finished', ?, ?, ?, ?)").run(String(Math.random()), chat.id, new Date(now - 3600_000).toISOString(), tokens, provider, userId);
  add(u.id, 300);
  add(null, 700);
  add(u.id, 999, "openai");
  const plans = [{ id: "claude", label: "Claude", windows: [{ label: "۵ ساعته", percentage: 40, resetAt: now + 3600_000 }, { label: "هفتگی", percentage: 10, resetAt: now - 1 }] }];
  const mine = teamApi.windowShares(u.id, plans, now);
  assert.equal(mine.length, 1, "a window already reset is skipped");
  assert.equal(mine[0].share, 12);
  assert.equal(teamApi.windowShares(null, plans, now)[0].share, 28);
});

test("app users read the agent they talk to, never the owner's instructions", () => {
  for (const role of ["admin", "member", "viewer"]) assert.equal(isAllowedRoute(role, "GET", "/api/agents/griffin"), true, role);
  assert.equal(isAllowedRoute("member", "PATCH", "/api/agents/griffin"), false);
  assert.equal(isAllowedRoute("member", "DELETE", "/api/agents/griffin"), false);
  const full = { id: "griffin", label: "Griffin", domain: "all", blurb: "", instructions: "owner's private playbook", provider: "claude", model: "sonnet", effort: "high", tools: ["ssh_exec"], callers: [{ id: "team" }], route: { provider: "claude", model: "sonnet" } };
  const view = memberAgentView(full, { name: "Sara's assistant", logo: null }, true);
  assert.equal(view.label, "Sara's assistant");
  assert.equal(view.model, "sonnet");
  for (const k of ["instructions", "tools", "callers"]) assert.equal(k in view, false, k);
  assert.equal(memberAgentView({ ...full, id: "coder", label: "Coder" }, { name: "Sara's assistant" }, false).label, "Coder");
});
