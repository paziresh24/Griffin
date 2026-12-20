import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { agentId, allowedOrigin, cleanMembers, createNetwork, ownDomain, splitAgent } from "../src/network.mjs";

const DOMAINS = ["example.com", "example.org"];

test("only https addresses on the company's domains may join", () => {
  assert.equal(allowedOrigin("https://team-a.example.com/", DOMAINS), "https://team-a.example.com");
  assert.equal(allowedOrigin("http://team-a.example.com", DOMAINS), null);
  assert.equal(allowedOrigin("https://evil.example.net", DOMAINS), null);
  assert.equal(allowedOrigin("https://example.com.evil.net", DOMAINS), null);
  assert.equal(allowedOrigin("https://user:pw@a.example.com", DOMAINS), null);
  assert.equal(agentId("team-a.example.com"), "team-a-example-com");
});

// Three installs on one fake internet: A knows B, B knows C; A meets B and so meets C at once.
function install(host, net, extra = {}) {
  const kv = new Map();
  const users = new Map();
  const clients = [];
  const store = {
    getKv: (k) => kv.get(k) ?? null,
    setKv: (k, v) => kv.set(k, v),
    deleteKv: (k) => kv.delete(k),
    ...(extra.chats ? { getChat: (id) => (extra.chats.includes(id) ? { id } : null) } : {}),
    getPeerUser: (id) => users.get(id) || null,
    listPeerUsers: () => [...users.values()],
    listPeerClients: (u) => clients.filter((c) => c.user === u).map((c) => ({ id: c.id, revoked_at: c.revoked ? 1 : null })),
    revokePeerClient: (u, id) => { const c = clients.find((x) => x.id === id); if (c) c.revoked = true; },
    setPeerUserEnabled: (id, on) => { const u = users.get(id); if (u) u.enabled = on; },
  };
  const peerAuth = {
    createUser: ({ id, label }) => users.set(id, { id, label, enabled: true }),
    issueClient: (user) => { const token = `grf_${host.replace(/\W/g, "")}_${clients.length}_xxxxxxxxxxxxxxxxxxxxxxxxx`; const id = String(clients.length); clients.push({ id, user, token }); return { id, token }; },
    authenticate: (header) => {
      const token = String(header || "").replace(/^Bearer /, "");
      const c = clients.find((x) => x.token === token && !x.revoked);
      return c ? { userId: c.user, clientId: c.id } : { error: "invalid token", status: 401 };
    },
  };
  const box = new Map();
  const secrets = { get: (n) => box.get(n) || null, set: (n, v) => box.set(n, v), delete: (n) => box.delete(n) };
  const app = new Hono();
  const n = createNetwork({ store, peerAuth, secrets, env: { GRIFFIN_NETWORK_DOMAINS: DOMAINS.join(","), GRIFFIN_NETWORK_SEEDS: "" }, publicUrl: () => `https://${host}`, fetchFn: (url, init) => net(url, init), log: { log() {}, error() {} }, ...(extra.runner ? { runner: extra.runner } : {}), ...(extra.presence ? { presence: extra.presence } : {}), ...(extra.admit ? { admit: () => extra.admit } : {}), pollGapMs: 1, retryMs: 1, ...(extra.inboxDir ? { inboxDir: extra.inboxDir } : {}), ...(extra.sendRoots ? { sendRoots: extra.sendRoots } : {}), ...(extra.members ? { members: extra.members } : {}) });
  n.routes(app);
  // The peer MCP: a valid, unrevoked token opens tools/list; griffin_send answers at once.
  app.post("/mcp", async (c) => {
    const t = (c.req.header("authorization") || "").replace(/^Bearer /, "");
    const cl = clients.find((x) => x.token === t && !x.revoked);
    if (!cl) return c.json({ error: "no" }, 401);
    const body = await c.req.json();
    if (body.method === "tools/list") return c.json({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
    const answer = { taskId: "t1", contextId: "c1", state: "completed", answer: `${host} got: ${body.params.arguments.message} from ${cl.user}${body.params.arguments.member ? ` for ${body.params.arguments.member}` : ""}` };
    return c.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } });
  });
  return { host, app, n, users, clients, secrets: box, kv };
}

test("NETWORK_ADMIT=owner: a new member is made disabled with a card for the owner; a known one is untouched", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  const b = (hosts["b.example.com"] = install("b.example.com", net, { admit: "owner" }));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  assert.equal(b.users.get("net-a-example-com")?.enabled, false, "B holds A until its owner turns it on");
  const tasks = b.kv.get("ownertasks") || [];
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].title, /a\.example\.com/);
  // The owner turns it on; a later hello from A does not turn it off again or add a second card.
  b.users.get("net-a-example-com").enabled = true;
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  assert.equal(b.users.get("net-a-example-com").enabled, true);
  assert.equal((b.kv.get("ownertasks") || []).length, 1);
  // Default (auto) keeps today's behaviour.
  assert.equal(a.users.get("net-b-example-com")?.enabled, true);
});

test("NETWORK_ADMIT=owner: a held member gets no token (no mint-and-revoke churn); a known member under a new name is not held again", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const b = (hosts["b.example.com"] = install("b.example.com", net, { admit: "owner" }));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  // An admitted colleague, and her old address redirects to the new name (app.mjs OLD_HOSTS).
  b.users.set("net-old-example-com", { id: "net-old-example-com", label: "old", enabled: true });
  const old = new Hono();
  old.get("/api/public/network/card", (c) => c.redirect("https://new.example.com/api/public/network/card", 301));
  hosts["old.example.com"] = { app: old };
  const fresh = (hosts["new.example.com"] = install("new.example.com", net));
  const stranger = (hosts["stranger.example.com"] = install("stranger.example.com", net));
  await fresh.n.hello("https://b.example.com");
  await stranger.n.hello("https://b.example.com");
  for (let i = 0; i < 12; i++) await settle();
  assert.equal(b.users.get("net-new-example-com")?.enabled, true, "the renamed colleague keeps her approval");
  assert.ok(fresh.secrets.has("network/b-example-com"), "and gets a working token");
  assert.equal(b.users.get("net-stranger-example-com")?.enabled, false, "a real stranger still waits");
  assert.equal(b.clients.filter((c) => c.user === "net-stranger-example-com").length, 0, "no token minted for a held member");
  assert.ok(!stranger.secrets.has("network/b-example-com"));
  await stranger.n.hello("https://b.example.com");
  await stranger.n.hello("https://b.example.com");
  for (let i = 0; i < 12; i++) await settle();
  assert.equal(b.clients.filter((c) => c.user === "net-stranger-example-com").length, 0, "hello again: still none");
  assert.equal((b.kv.get("ownertasks") || []).length, 1, "one card, for the stranger only");
});

test("a new agent that meets one member meets the whole network, and they all meet it", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  const b = (hosts["b.example.com"] = install("b.example.com", net));
  const c = (hosts["c.example.com"] = install("c.example.com", net));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await b.n.hello("https://c.example.com");
  for (let i = 0; i < 10; i++) await settle();
  assert.deepEqual(b.n.connected().map((x) => x.url), ["https://c.example.com"]);
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 20; i++) await settle();
  assert.deepEqual(a.n.connected().map((x) => x.url).sort(), ["https://b.example.com", "https://c.example.com"]);
  assert.ok(c.n.connected().some((x) => x.url === "https://a.example.com"), "C knows the newcomer");
  assert.ok(c.users.has("net-a-example-com"), "C made a peer user for A");
  const r = await a.n.ask("c-example-com", "سلام");
  assert.equal(r.state, "completed");
  assert.match(r.answer, /c\.example\.com got: سلام from net-a-example-com/);
});

test("a token is taken only from an address we said hello to", async () => {
  const net = () => { throw new Error("offline"); };
  const x = install("x.example.com", net);
  const res = await x.app.request("/api/public/network/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "https://y.example.com", token: "grf_aaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) });
  assert.equal(res.status, 400);
  assert.equal(x.n.connected().length, 0);
});

test("a hello sent in someone else's name does not cut their working link", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  const b = (hosts["b.example.com"] = install("b.example.com", net));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  // A third party asks B to say hello to "A": B mints a token, A refuses it (no hello pending).
  await b.app.request("/api/public/network/hello", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://a.example.com" }) });
  for (let i = 0; i < 10; i++) await settle();
  const r = await a.n.ask("b-example-com", "هنوز وصلیم؟");
  assert.equal(r.state, "completed");
});

test("an install with the network off has no card, refuses hello and token, and asks nothing", async () => {
  let on = false;
  const calls = [];
  const kv = new Map();
  const store = { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k), getPeerUser: () => null, listPeerClients: () => [], revokePeerClient() {} };
  const peerAuth = { createUser() { calls.push("user"); }, issueClient() { calls.push("client"); return { id: "1", token: "grf_x" }; } };
  const box = new Map([["network/b-example-com", "grf_tokenforbxxxxxxxxxxxxxxxx"]]);
  const secrets = { get: (n) => box.get(n) || null, set: (n, v) => box.set(n, v), delete: (n) => box.delete(n) };
  kv.set("network:agents", { "b-example-com": { id: "b-example-com", url: "https://b.example.com" } });
  const app = new Hono();
  const n = createNetwork({ store, peerAuth, secrets, env: { GRIFFIN_NETWORK_DOMAINS: DOMAINS.join(","), GRIFFIN_NETWORK_SEEDS: "https://b.example.com" }, publicUrl: () => "https://a.example.com", enabled: () => on, fetchFn: async (url) => { calls.push(String(url)); throw new Error("no net"); }, log: { log() {}, error() {} } });
  n.routes(app);
  n.ownerRoutes(app);
  assert.equal((await app.request("/api/public/network/card")).status, 404);
  await app.request("/api/public/network/hello", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: "https://b.example.com" }) });
  const tok = await app.request("/api/public/network/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "https://b.example.com", token: "grf_abcdefghijklmnopqrstuvwxyz" }) });
  assert.equal(tok.status, 400);
  await n.refresh();
  await assert.rejects(n.ask("b-example-com", "hi"), /off/);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, []);
  assert.equal((await (await app.request("/api/network")).json()).off, true);
  on = true;
  assert.equal((await app.request("/api/public/network/card")).status, 200);
});

// 2026-10-19: a colleague's agent asked, got «auth-required», ended its turn and never heard the answer.
test("an answer that outlives network_ask wakes the chat that asked", async () => {
  const kv = new Map([["network:agents", { "b-example-com": { id: "b-example-com", url: "https://b.example.com", name: "نیلا", owner: "صاحب‌کار" } }]]);
  const store = { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k), getChat: (id) => (id === "chat-1" ? { id } : null) };
  const secrets = { get: () => "grf_tokenforbxxxxxxxxxxxxxxxx", set() {} };
  let polls = 0;
  const reply = (r) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(r) }] } }), { headers: { "content-type": "application/json" } });
  const fetchFn = async (url, init) => {
    const { params } = JSON.parse(init.body);
    if (params.name === "griffin_send") return reply({ taskId: "t9", contextId: "c9", state: "auth-required", seq: 3 });
    polls += 1;
    return reply(polls < 3 ? { taskId: "t9", state: "auth-required", seq: 3 + polls } : { taskId: "t9", state: "completed", seq: 9, answer: "دسترسی خواندنی داده شد" });
  };
  const sent = [];
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, text: msg.text }) };
  const n = createNetwork({ store, peerAuth: {}, secrets, runner, env: { GRIFFIN_NETWORK_DOMAINS: DOMAINS.join(","), GRIFFIN_NETWORK_SEEDS: "" }, publicUrl: () => "https://a.example.com", fetchFn, log: { log() {}, error() {} }, pollGapMs: 1, retryMs: 1 });
  const r = await n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "دسترسی می‌خواهم" });
  assert.equal(r.state, "auth-required");
  assert.match(r.note, /comes back to THIS chat by itself/);
  assert.equal(n.pending("chat-1"), 1);
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise((res) => setTimeout(res, 5));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "chat-1");
  assert.ok(sent[0].text.startsWith("[گزارش خودکار زیرکارها"), "treated like a delegate report");
  assert.match(sent[0].text, /دسترسی خواندنی داده شد/);
  assert.equal(n.pending("chat-1"), 0);
  // The owner's API path (no chat) keeps the old behaviour: nothing is followed.
  const plain = await n.ask("b-example-com", "x", { fresh: true });
  assert.equal(plain.state, "auth-required");
  assert.equal(n.pending("chat-1"), 0);
});

test("a token the other install no longer knows (set up again) is replaced by a new handshake, and the ask goes through", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  const b = (hosts["b.example.com"] = install("b.example.com", net));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  const before = a.secrets.get("network__b-example-com") ?? [...a.secrets.values()][0];
  assert.ok(before, "A holds a token for B");
  // B's data reset: every token it ever gave is gone.
  for (const c of b.clients) c.revoked = true;
  const r = await a.n.ask("b-example-com", "هنوز وصلیم؟");
  assert.equal(r.state, "completed");
  assert.match(r.answer, /from net-a-example-com/);
  assert.ok(b.clients.some((c) => !c.revoked), "B issued a fresh token");
});

// 2026-10-20: a colleague renamed her agent; colleagues kept the old name, and saw no logo or colour.
test("a member's rename, colour and logo are read again from its card, not only when we connected", async () => {
  const kv = new Map([["network:agents", { "b-example-com": { id: "b-example-com", url: "https://b.example.com", name: "قدیمی", owner: "همکار ب" } }]]);
  // 2026-10-24: Barghi renamed «مانا»; his chats on other installs stayed under the old peer label.
  const users = new Map([["net-b-example-com", { id: "net-b-example-com", label: "قدیمی (همکار ب)" }]]);
  const store = { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k), getPeerUser: (id) => users.get(id) || null, setPeerUserLabel: (id, label) => (users.get(id).label = label) };
  const secrets = { get: () => "grf_tokenforbxxxxxxxxxxxxxxxx", set() {}, delete() {} };
  const svg = '<svg viewBox="0 0 64 64"><rect width="64" height="64" fill="#0f766e"/><script>alert(1)</script></svg>';
  const card = { url: "https://b.example.com", name: "نو", latin: "Nou", owner: "همکار ب", product: "Griffin", color: "#0f766e" };
  const fetchFn = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/api/public/network/card") return new Response(JSON.stringify(card), { headers: { "content-type": "application/json" } });
    if (path === "/icon.svg") return new Response(svg, { headers: { "content-type": "image/svg+xml" } });
    return new Response(JSON.stringify({ agents: [] }), { headers: { "content-type": "application/json" } });
  };
  const app = new Hono();
  const n = createNetwork({ store, peerAuth: {}, secrets, env: { GRIFFIN_NETWORK_DOMAINS: DOMAINS.join(","), GRIFFIN_NETWORK_SEEDS: "" }, publicUrl: () => "https://a.example.com", fetchFn, log: { log() {}, error() {} } });
  n.ownerRoutes(app);
  await n.refresh();
  const [b] = n.list();
  assert.equal(b.name, "نو");
  assert.equal(users.get("net-b-example-com").label, "نو (همکار ب)", "its chats are headed with the new name");
  assert.equal(b.color, "#0f766e");
  assert.match(b.icon, /^\/api\/network\/b-example-com\/icon\.svg\?v=[0-9a-f]{8}$/);
  const res = await app.request(b.icon);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/svg+xml");
  const body = await res.text();
  assert.match(body, /<rect/);
  assert.doesNotMatch(body, /script/, "an uploaded logo is rebuilt from an allowlist");
  // Renamed again, colour dropped: the next refresh follows.
  card.name = "نام تازه";
  delete card.color;
  await n.refresh();
  assert.equal(n.list()[0].name, "نام تازه");
  assert.equal(n.list()[0].color, null);
  assert.equal((await app.request("/api/network/nobody/icon.svg")).status, 404);
});

// 2026-10-24: a colleague renamed «مانا» to «جرقه»; the other installs kept «مانا (سارا رضایی)» on what its
// agent asked them — the peer user made at hello was never renamed, and the list waited for a refresh.
test("a member's rename reaches its peer user and the list at the next presence probe", async () => {
  const kv = new Map([["network:agents", { "b-example-com": { id: "b-example-com", url: "https://b.example.com", name: "مانا", latin: "Mana", owner: "سارا رضایی" } }]]);
  const users = new Map([["net-b-example-com", { id: "net-b-example-com", label: "مانا (سارا رضایی)", enabled: 1 }]]);
  const store = {
    getKv: (k) => kv.get(k) ?? null,
    setKv: (k, v) => kv.set(k, v),
    deleteKv: (k) => kv.delete(k),
    getPeerUser: (id) => users.get(id) || null,
    setPeerUserLabel: (id, label) => users.set(id, { ...users.get(id), label }),
  };
  const secrets = { get: () => "grf_tokenforbxxxxxxxxxxxxxxxx", set() {}, delete() {} };
  const card = { url: "https://b.example.com", name: "جرقه", latin: "Jaraghe", owner: "سارا رضایی", product: "Griffin", presence: { state: "ready" } };
  const fetchFn = async () => new Response(JSON.stringify(card), { headers: { "content-type": "application/json" } });
  const n = createNetwork({ store, peerAuth: {}, secrets, env: { GRIFFIN_NETWORK_SEEDS: "", GRIFFIN_NETWORK_DOMAINS: "example.com" }, publicUrl: () => "https://a.example.com", fetchFn, log: { log() {}, error() {} } });
  await n.probeAll();
  assert.equal(n.list()[0].name, "جرقه");
  assert.equal(n.list()[0].latin, "Jaraghe");
  assert.equal(users.get("net-b-example-com").label, "جرقه (سارا رضایی)");
  // A card that claims another address renames nothing.
  card.url = "https://evil.example.com";
  card.name = "دیگری";
  await n.probeAll();
  assert.equal(n.list()[0].name, "جرقه");
  assert.equal(users.get("net-b-example-com").label, "جرقه (سارا رضایی)");
});

// Owner 2026-10-20: agents did not know another agent was updating, and went to Telegram at once.
function pair(extraB = {}) {
  const hosts = {};
  const sent = [];
  const net = (url, init = {}) => {
    const u = new URL(url);
    if (hosts[u.host].down) throw new TypeError("fetch failed");
    return hosts[u.host].app.request(u.pathname, init);
  };
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, text: msg.text }) };
  const a = (hosts["a.example.com"] = install("a.example.com", net, { chats: ["chat-1"], runner }));
  const b = (hosts["b.example.com"] = install("b.example.com", net, extraB));
  return { a, b, sent };
}
const connectPair = async (a) => {
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 30));
};
const waitFor = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((r) => setTimeout(r, 5));
};

test("a member that is stopping for an update says so; a message to it waits and goes when it is back", async () => {
  const { a, b, sent } = pair({ presence: () => ({ commit: "abc123456789", activeRuns: 2 }) });
  await connectPair(a);
  const card = await (await b.app.request("/api/public/network/card")).json();
  assert.equal(card.presence.state, "ready");
  assert.equal(card.presence.commit, "abc123456789");

  await b.n.leave(); // B's SIGTERM: it tells A first
  assert.equal(a.n.statusOf("b-example-com").state, "updating");
  assert.equal((await (await b.app.request("/api/public/network/card")).json()).presence.state, "updating");
  b.down = true;

  const r = await a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "سلام" });
  assert.equal(r.state, "queued");
  assert.equal(r.agentStatus, "updating");
  assert.match(r.note, /Telegram/);
  assert.equal(a.n.pending("chat-1"), 1);
  assert.equal(a.n.list().find((x) => x.id === "b-example-com").status.state, "updating");
  assert.equal(a.n.list().find((x) => x.id === "b-example-com").queued, 1);
  assert.equal(sent.length, 0);

  b.down = false;
  await b.n.arrive(); // back up: «ready» reaches A, which sends what waited
  await waitFor(() => sent.length);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "chat-1");
  assert.ok(sent[0].text.startsWith("[گزارش خودکار زیرکارها"));
  assert.match(sent[0].text, /در صف ماند/);
  assert.match(sent[0].text, /b\.example\.com got: سلام from net-a-example-com/);
  assert.equal(a.n.pending("chat-1"), 0);
  assert.equal(a.n.statusOf("b-example-com").state, "ready");
});

test("an outage nobody announced is seen by the probe (unreachable, then down); asking meanwhile queues instead of losing the message", async () => {
  const { a, b, sent } = pair();
  await connectPair(a);
  b.down = true;
  await a.n.probeAll();
  assert.equal(a.n.statusOf("b-example-com").state, "unreachable");
  const r = await a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "وضعیت؟" });
  assert.equal(r.state, "queued");
  await a.n.probeAll();
  await a.n.probeAll();
  assert.equal(a.n.statusOf("b-example-com").state, "down");
  assert.equal(sent.length, 0);
  b.down = false;
  await a.n.probeAll(); // the card answers again: ready, and the queue is sent
  await waitFor(() => sent.length);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /b\.example\.com got: وضعیت؟/);
});

// 2026-10-21: four installs with no engine at all held colleagues' requests for days.
test("a member with no engine set up says so, and asking it fails at once instead of waiting there", async () => {
  const { a, sent } = pair({ presence: () => ({ canThink: false, noEngine: true }) });
  await connectPair(a);
  await a.n.probeAll();
  assert.equal(a.n.statusOf("b-example-com").noEngine, true);
  await assert.rejects(a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "سلام" }), /no AI engine/);
  assert.equal(sent.length, 0);
});

test("without a chat to wake, asking an updating member fails with the reason instead of queueing", async () => {
  const { a, b } = pair();
  await connectPair(a);
  await b.n.leave();
  b.down = true;
  await assert.rejects(a.n.ask("b-example-com", "x"), /updating/);
  assert.equal(a.n.pending("chat-1"), 0);
});

test("only the member itself may announce its state, and only by the token it was given", async () => {
  const { a, b } = pair();
  await connectPair(a);
  const post = (body, token) => a.app.request("/api/public/network/status", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const tokenOfB = b.secrets.get("network/a-example-com");
  assert.equal((await post({ from: "https://b.example.com", state: "updating" }, "grf_nope_nope_nope_nope_nope_nope")).status, 401);
  assert.equal((await post({ from: "https://c.example.com", state: "updating" }, tokenOfB)).status, 403, "B cannot speak for C");
  assert.equal((await post({ from: "https://b.example.com", state: "gone" }, tokenOfB)).status, 400);
  assert.equal((await post({ from: "https://b.example.com", state: "updating" }, tokenOfB)).status, 200);
  assert.equal(a.n.statusOf("b-example-com").state, "updating");
});

test("the follow of a task keeps waiting while its member restarts, instead of giving up", async () => {
  const kv = new Map([["network:agents", { "b-example-com": { id: "b-example-com", url: "https://b.example.com", name: "نیلا" } }]]);
  const store = { getKv: (k) => kv.get(k) ?? null, setKv: (k, v) => kv.set(k, v), deleteKv: (k) => kv.delete(k), getChat: () => ({ id: "chat-1" }) };
  const secrets = { get: () => "grf_tokenforbxxxxxxxxxxxxxxxx", set() {} };
  let phase = 0;
  const reply = (r) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(r) }] } }), { headers: { "content-type": "application/json" } });
  const fetchFn = async (url, init) => {
    if (String(url).endsWith("/card")) {
      if (phase < 40) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ presence: { state: "ready" } }), { headers: { "content-type": "application/json" } });
    }
    const { params } = JSON.parse(init.body);
    if (params.name === "griffin_send") return reply({ taskId: "t1", contextId: "c1", state: "working", seq: 1 });
    phase += 1;
    if (phase < 30) throw new TypeError("fetch failed"); // 30 failed polls: far past the 20-error limit
    return reply({ taskId: "t1", state: "completed", seq: 5, answer: "تمام شد" });
  };
  const sent = [];
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, text: msg.text }) };
  const n = createNetwork({ store, peerAuth: {}, secrets, runner, env: { GRIFFIN_NETWORK_DOMAINS: DOMAINS.join(","), GRIFFIN_NETWORK_SEEDS: "" }, publicUrl: () => "https://a.example.com", fetchFn, log: { log() {}, error() {} }, pollGapMs: 1, retryMs: 1 });
  const r = await n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "کار طولانی" });
  assert.notEqual(r.state, "completed");
  assert.equal(r.state, "working", "the task was sent; the member went away while it worked");
  kv.set("network:status", { "b-example-com": { state: "unreachable", failures: 1 } }); // what the minute probe records
  await waitFor(() => sent.length, 4000);
  assert.equal(sent.length, 1, "the result came after the restart");
  assert.match(sent[0].text, /تمام شد/);
});

test("a member whose public name moved is followed to the new name, token and all", async () => {
  const hosts = {};
  const moved = new Set();
  const net = (url, init = {}) => {
    const u = new URL(url);
    // The old name redirects browser-style GETs to the new one, as app.mjs does for OLD_HOSTS.
    if (moved.has(u.host) && (init.method || "GET") === "GET") return new Response(null, { status: 301, headers: { location: `https://new-b.example.com${u.pathname}` } });
    const h = moved.has(u.host) ? "new-b.example.com" : u.host;
    return hosts[h].app.request(u.pathname, init);
  };
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  let bName = "old-b.example.com";
  const b = install("old-b.example.com", net);
  hosts["old-b.example.com"] = b;
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await a.n.hello("https://old-b.example.com");
  for (let i = 0; i < 20; i++) await settle();
  assert.deepEqual(a.n.connected().map((x) => x.url), ["https://old-b.example.com"]);
  const token = a.secrets.get(`network/${agentId("old-b.example.com")}`) || [...a.secrets.values()][0];
  assert.ok(token);

  // B is renamed: same install, new public name; the old name now redirects.
  const b2 = install("new-b.example.com", net);
  b2.clients.push(...b.clients);
  hosts["new-b.example.com"] = b2;
  moved.add("old-b.example.com");
  bName = "new-b.example.com";
  // What B sends from its new name still carries the token A made for its old one: A knows it is B
  // (the old name redirects there), and only for that name.
  const oldUser = `net-${agentId("old-b.example.com")}`;
  assert.equal(await a.n.memberIs(oldUser, "new-b.example.com"), true);
  assert.equal(await a.n.memberIs(oldUser, "c.example.com"), false);
  assert.equal(await a.n.memberIs(`net-${agentId("c.example.com")}`, "new-b.example.com"), false);
  await a.n.refresh();
  for (let i = 0; i < 10; i++) await settle();
  const urls = a.n.connected().map((x) => x.url);
  assert.deepEqual(urls, ["https://new-b.example.com"], "one entry, at the new name");
  assert.equal([...a.secrets.values()].includes(token), true, "the token we held came along");
  const r = await a.n.ask(agentId(bName), "سلام");
  assert.equal(r.state, "completed");
});

test("a file goes from one member to another's inbox; outside the workspace, a stranger, or too large is refused", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "net-file-"));
  const work = path.join(tmp, "work");
  const inbox = path.join(tmp, "inbox");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "فیش.pdf"), "%PDF-1.4 slip");
  fs.writeFileSync(path.join(tmp, "outside.txt"), "secret");
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const a = (hosts["a.example.com"] = install("a.example.com", net, { sendRoots: [work] }));
  const b = (hosts["b.example.com"] = install("b.example.com", net, { inboxDir: inbox }));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  const r = await a.n.sendFile("b-example-com", path.join(work, "فیش.pdf"));
  assert.equal(r.ok, true);
  assert.ok(r.remotePath.startsWith(path.join(inbox, "a-example-com")));
  assert.equal(fs.readFileSync(r.remotePath, "utf8"), "%PDF-1.4 slip");
  assert.match(path.basename(r.remotePath), /فیش\.pdf$/);
  await assert.rejects(a.n.sendFile("b-example-com", path.join(tmp, "outside.txt")), /inside this install's workspace/);
  await assert.rejects(a.n.sendFile("b-example-com", path.join(work, "..", "work", "..", "outside.txt")), /inside this install's workspace/);
  // A stranger without a member token gets nothing.
  const bad = await b.app.request("/api/public/network/file", { method: "POST", headers: { authorization: "Bearer nope", "x-network-from": "https://a.example.com" }, body: "x" });
  assert.equal(bad.status, 401);
  // An install with no inbox takes no files.
  const c = install("c.example.com", net);
  assert.equal((await c.app.request("/api/public/network/file", { method: "POST", body: "x" })).status, 404);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("card skills and peers list require a valid member token (invalid Bearer token must not leak skills or peers)", async () => {
  const { a, b } = pair();
  await connectPair(a);
  const anonCard = await (await a.app.request("/api/public/network/card")).json();
  assert.equal(anonCard.skills, undefined);
  const badTokenCard = await (await a.app.request("/api/public/network/card", { headers: { authorization: "Bearer invalid-token" } })).json();
  assert.equal(badTokenCard.skills, undefined, "invalid token object must not coerce to truthy withSkills");
  assert.equal((await a.app.request("/api/public/network/peers")).status, 401);
  assert.equal((await a.app.request("/api/public/network/peers", { headers: { authorization: "Bearer invalid-token" } })).status, 401);
  const tokenForB = b.secrets.get("network/a-example-com");
  const authedPeers = await a.app.request("/api/public/network/peers", { headers: { authorization: `Bearer ${tokenForB}` } });
  assert.equal(authedPeers.status, 200);
});

test("invalid token on /card never leaks skills and /peers requires a valid member token", async () => {
  const hosts = {};
  const net = (url, init) => {
    const u = new URL(url);
    return hosts[u.host].fetch(new Request(u, init));
  };
  const a = install("a.example.com", net);
  const b = install("b.example.com", net);
  hosts[a.host] = a.app;
  hosts[b.host] = b.app;
  await a.n.hello("https://b.example.com");
  await b.n.hello("https://a.example.com");

  const cardUnauth = await a.app.request("https://a.example.com/api/public/network/card");
  assert.equal(cardUnauth.status, 200);
  assert.equal((await cardUnauth.json()).skills, undefined);

  const cardFake = await a.app.request("https://a.example.com/api/public/network/card", {
    headers: { authorization: "Bearer totally-fake-token" },
  });
  assert.equal(cardFake.status, 200);
  assert.equal((await cardFake.json()).skills, undefined);

  const peersUnauth = await a.app.request("https://a.example.com/api/public/network/peers");
  assert.equal(peersUnauth.status, 401);

  const peersFake = await a.app.request("https://a.example.com/api/public/network/peers", {
    headers: { authorization: "Bearer totally-fake-token" },
  });
  assert.equal(peersFake.status, 401);

  const validToken = a.clients[0]?.token;
  assert.ok(validToken);
  const peersValid = await a.app.request("https://a.example.com/api/public/network/peers", {
    headers: { authorization: `Bearer ${validToken}` },
  });
  assert.equal(peersValid.status, 200);
  const body = await peersValid.json();
  assert.equal(body.agents.length, 1);
});

// A centralized install introduces its members' own assistants on its card (owner's plan 2026-12-06, step 4):
// each is listed as "<install>/u-<name>" and a network_ask to it reaches that member's assistant.
test("a centralized install's card lists its members' assistants; asking one names that member", async () => {
  const hosts = {};
  const net = (url, init = {}) => { const u = new URL(url); return hosts[u.host].app.request(u.pathname, init); };
  const team = [{ id: "u-maryam", name: "آوا", latin: "Ava", owner: "مریم" }, { id: "bad id", name: "x" }];
  const a = (hosts["a.example.com"] = install("a.example.com", net));
  const b = (hosts["b.example.com"] = install("b.example.com", net, { members: () => team }));
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const card = await (await b.app.request("/api/public/network/card")).json();
  assert.deepEqual(card.agents, [{ id: "u-maryam", name: "آوا", latin: "Ava", owner: "مریم" }], "only well-formed members, bounded");
  assert.equal((await (await a.app.request("/api/public/network/card")).json()).agents, undefined, "a personal install shows itself only");

  await a.n.hello("https://b.example.com");
  for (let i = 0; i < 10; i++) await settle();
  const listed = a.n.list().find((x) => x.id === "b-example-com");
  assert.deepEqual(listed.members.map((m) => m.id), ["b-example-com/u-maryam"]);

  const tools = a.n.tools(null);
  const toMember = await tools.network_ask.execute({ agent: "b-example-com/u-maryam", message: "سلام" });
  assert.match(toMember.answer, /for u-maryam$/);
  const toOwner = await tools.network_ask.execute({ agent: "b-example-com", message: "سلام" });
  assert.doesNotMatch(toOwner.answer, /for u-/, "the install itself is still its owner's assistant");
});

test("member addresses: only u-<name> under an install, and card entries stay bounded strings", () => {
  assert.deepEqual(splitAgent("b-example-com/u-maryam"), { id: "b-example-com", member: "u-maryam" });
  assert.deepEqual(splitAgent("b-example-com/../x"), { id: "b-example-com", member: null });
  assert.deepEqual(splitAgent("b-example-com"), { id: "b-example-com", member: null });
  assert.equal(cleanMembers([{ id: "u-ab", name: "x".repeat(500) }])[0].name.length, 60);
  assert.deepEqual(cleanMembers("nope"), []);
});

// 2026-12 audit: a member up but out of engine (canThink false) was sent requests that sat there until
// they expired; and a queued message whose answer was lost went again and again (7 times in 36 h).
test("a member that cannot think right now gets nothing: the message waits, then goes once, with an idempotency key", async () => {
  const hosts = {};
  const sent = [];
  const calls = [];
  const net = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === "/mcp" && init.body) {
      const body = JSON.parse(init.body);
      if (body.method === "tools/call") calls.push(body.params);
    }
    return hosts[u.host].app.request(u.pathname, init);
  };
  let thinking = false;
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, text: msg.text }) };
  const a = (hosts["a.example.com"] = install("a.example.com", net, { chats: ["chat-1"], runner }));
  hosts["b.example.com"] = install("b.example.com", net, { presence: () => ({ canThink: thinking }) });
  await connectPair(a);
  await a.n.probeAll();
  const r = await a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "صف پیامک" });
  assert.equal(r.state, "queued");
  assert.match(r.note, /plan limit/);
  assert.equal(calls.filter((c) => c.name === "griffin_send").length, 0, "nothing sent while it cannot think");
  thinking = true;
  await a.n.probeAll();
  await waitFor(() => sent.length);
  const sends = calls.filter((c) => c.name === "griffin_send");
  assert.equal(sends.length, 1);
  assert.match(sends[0].arguments.messageId, /^outbox-/, "a resend of the same queued message is the same task on the member");
  assert.match(sent[0].text, /got: صف پیامک/);
});

test("three failed requests to one member stop a chat's automatic re-asking until someone writes there", async () => {
  const hosts = {};
  const sent = [];
  const net = (url, init = {}) => hosts[new URL(url).host].app.request(new URL(url).pathname, init);
  const runner = { isActive: () => false, send: async (chatId, msg) => sent.push({ chatId, text: msg.text }) };
  const a = (hosts["a.example.com"] = install("a.example.com", net, { chats: ["chat-1"], runner }));
  hosts["b.example.com"] = install("b.example.com", net);
  await connectPair(a);
  const t = Date.now();
  a.kv.set("netfail:chat-1:b-example-com", [t - 3000, t - 2000, t - 1000]);
  await assert.rejects(a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "دوباره" }), /do not retry automatically/);
  a.kv.set("netfail:chat-1:b-example-com", [t - 3000, t - 2000]);
  const ok = await a.n.tools("chat-1").network_ask.execute({ agent: "b-example-com", message: "دوباره" });
  assert.equal(ok.state, "completed");
});

test("ownDomain: the network's default domain comes from the public address", () => {
  assert.deepEqual(ownDomain("https://team.example.com"), ["example.com"]);
  assert.deepEqual(ownDomain("https://example.com/"), ["example.com"]);
  assert.deepEqual(ownDomain("https://a.b.example.co.uk"), ["example.co.uk"]);
  assert.deepEqual(ownDomain("http://team.example.com"), [], "plain http joins nothing");
  assert.deepEqual(ownDomain("https://10.0.0.5:3100"), [], "an IP joins nothing");
  assert.deepEqual(ownDomain("https://localhost"), []);
  assert.deepEqual(ownDomain(""), []);
});
