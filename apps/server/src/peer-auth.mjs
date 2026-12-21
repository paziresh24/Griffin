import crypto from "node:crypto";
import { WINDOWS, cloneDefaults, defaultPeerMessages, mergeLimits, peerSettings } from "./peer-limits.mjs";
import { currentLang, tr } from "./i18n.mjs";

// Identity for external agents (MCP now, A2A later). A peer user is a person (one id per human);
// each of their agents/devices is a client with its own Bearer token. Runs started by a peer use
// caller `peer:<user>`, whose tool quota lives in agent_profiles.meta.callers like every other
// caller (fail-closed when a row is missing).

const USER_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 120;

export const PEER_INVITE_TOOL = "peer_invite";
export const PEER_CONNECTION_TOOL = "peer_connection";
const STARTED_AT = new Date().toISOString();

export const peerCaller = (userId) => `peer:${userId}`;
export const isPeerCaller = (caller) => typeof caller === "string" && caller.startsWith("peer:");

export const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function pickupPage({ code = null, token = null, mcpUrl = "", gone = false }) {
  const body = gone
    ? `<p>${tr("این لینک قبلاً استفاده شده یا منقضی شده. از Owner لینک تازه بخواهید.")}</p>`
    : token
      ? `<p><b>${tr("توکن فقط همین یک‌بار نمایش داده می‌شود.")}</b> ${tr("آن را جای امنی (مثلاً Infisical) نگه دارید.")}</p>
<pre dir="ltr">${esc(token)}</pre>
<p>${tr("اتصال Claude Code:")}</p>
<pre dir="ltr">claude mcp add --transport http griffin ${esc(mcpUrl)} --header "Authorization: Bearer ${esc(token)}"</pre>`
      : `<p>${tr("با این دکمه یک توکن اتصال ایجنت (MCP) برای شما ساخته می‌شود. لینک یک‌بارمصرف است.")}</p>
<form method="post" action="/peer/pickup/${esc(code)}"><button type="submit">${tr("دریافت توکن")}</button></form>`;
  const lang = currentLang();
  return `<!doctype html><html lang="${lang}" dir="${lang === "fa" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${tr("اتصال ایجنت")}</title>
<style>body{font-family:Vazirmatn,system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.8;background:#fafafa;color:#1c1c1c}
pre{background:#fff;border:1px solid #ddd;border-radius:.5rem;padding:.75rem;white-space:pre-wrap;word-break:break-all}
button{font:inherit;background:#e8702a;color:#fff;border:0;border-radius:999px;padding:.6rem 1.4rem;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:#161616;color:#eee}pre{background:#222;border-color:#333}}</style></head>
<body><h1>${tr("اتصال ایجنت")}</h1>${body}</body></html>`;
}

export function createPeerAuth({ store, now = () => Date.now(), publicUrl = "" }) {
  const hits = new Map(); // clientId -> timestamps

  function rateLimited(clientId) {
    const cutoff = now() - RATE_WINDOW_MS;
    const recent = (hits.get(clientId) || []).filter((t) => t > cutoff);
    recent.push(now());
    hits.set(clientId, recent);
    return recent.length > RATE_MAX;
  }

  const api = {
    createUser({ id, label }) {
      const userId = String(id || "").trim().toLowerCase();
      if (!USER_ID.test(userId)) throw new Error("invalid user id (a-z, 0-9, -)");
      if (store.getPeerUser(userId)) throw new Error("user exists");
      const user = store.createPeerUser({ id: userId, label: String(label || userId).slice(0, 80) });
      return user;
    },

    // Returns the plain token once; only its hash is kept.
    issueClient(userId, { label, ttlDays = null } = {}) {
      if (!store.getPeerUser(userId)) throw new Error("unknown user");
      const token = `grf_${crypto.randomBytes(32).toString("base64url")}`;
      const id = crypto.randomUUID();
      const expiresAt = ttlDays ? new Date(now() + Number(ttlDays) * 86_400_000).toISOString() : null;
      store.addPeerClient({ id, userId, label: String(label || "client").slice(0, 80), tokenHash: hashToken(token), expiresAt });
      return { id, token, expiresAt };
    },

    // -> { userId, clientId, caller } | { error, status }
    authenticate(header) {
      const match = /^Bearer\s+(\S+)$/i.exec(String(header || "").trim());
      if (!match) return { error: "missing bearer token", status: 401 };
      const client = store.peerClientByHash(hashToken(match[1]));
      if (!client || client.revoked_at) return { error: "invalid token", status: 401 };
      if (client.expires_at && Date.parse(client.expires_at) <= now()) return { error: "token expired", status: 401 };
      const user = store.getPeerUser(client.user_id);
      if (!user?.enabled) return { error: "user disabled", status: 403 };
      if (rateLimited(client.id)) return { error: "rate limited", status: 429 };
      store.touchPeerClient(client.id);
      return { userId: user.id, clientId: client.id, caller: peerCaller(user.id), label: user.label };
    },

    // Invite link: whoever opens it (once, before it expires) gets a fresh client token. Only the
    // hash of the code is kept and the token is minted at pickup, so no token sits in storage.
    createPickup(userId, { label = "invite", ttlHours = 24 } = {}) {
      if (!store.getPeerUser(userId)) throw new Error("unknown user");
      const code = crypto.randomBytes(24).toString("base64url");
      const expiresAt = new Date(now() + Number(ttlHours) * 3_600_000).toISOString();
      store.setKv(`pickup:${hashToken(code)}`, { userId, label: String(label).slice(0, 80), expiresAt });
      return { code, expiresAt };
    },

    // Owner-driven onboarding in one step: register the peer (default quota), mint the MCP token
    // and store it in the peer's OWN Infisical project. The token travels app→broker on the unix
    // socket only — never through the model, never in a tool result, never in events. What comes
    // back is where the secret lives, so the owner's standing rule (secrets move only through the
    // secret manager) holds by construction.
    inviteTool({ callBroker, key = "GRIFFIN_MCP_TOKEN", environment = "prod", secretPath = "/" } = {}) {
      if (typeof callBroker !== "function") throw new Error("inviteTool needs callBroker");
      return {
        name: PEER_INVITE_TOOL,
        description:
          "Invite a colleague as a peer agent (owner asks only): register them with the default read-only quota, mint their MCP token and store it in their own Infisical project. The token itself never appears anywhere — the result says the project/path/key to tell them, plus how to connect. Prefer their existing Infisical project name as id.",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string", description: "identity slug (a-z, 0-9, -) — usually their secret-manager project name, e.g. sara-karimi" },
            label: { type: "string", description: "Persian display name, e.g. آقای رضایی" }, // i18n-ignore: tool schema for the model
            projectId: { type: "string", description: "Infisical project id; omit to resolve by project name = id" },
          },
          required: ["id", "label"],
          additionalProperties: false,
        },
        async execute(args) {
          const userId = String(args?.id || "").trim().toLowerCase();
          if (!USER_ID.test(userId)) return { isError: true, content: [{ type: "text", text: "invalid id: a-z, 0-9, - (2+ chars)" }] };
          const label = String(args?.label || "").trim().slice(0, 80) || userId;

          let projectId = String(args?.projectId || "").trim() || null;
          if (!projectId) {
            const projects = await callBroker("infisical_projects", {});
            const match = (projects?.projects || []).find((p) => String(p.name) === userId);
            if (!match) {
              return {
                isError: true,
                content: [{ type: "text", text: `no Infisical project named "${userId}" — pass projectId, or create their project first. Visible projects: ${(projects?.projects || []).map((p) => p.name).join(", ")}` }],
              };
            }
            projectId = match.id;
          }

          const created = !store.getPeerUser(userId);
          if (created) api.createUser({ id: userId, label });
          const client = api.issueClient(userId, { label: "griffin MCP (via Infisical)" });
          try {
            await callBroker("infisical_upsert", {
              name: key,
              value: client.token,
              projectId,
              environment,
              path: secretPath,
              comment: `MCP bearer token for ${userId} (peer_invite)`,
            });
          } catch (error) {
            return { isError: true, content: [{ type: "text", text: `peer registered and token minted, but the Infisical write failed: ${error.message} — re-run peer_invite` }] };
          }

          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                peer: userId,
                label,
                created,
                clientId: client.id,
                secret: { manager: "infisical", projectId, environment, path: secretPath, key },
                howToTellThem: `توکن MCP در Infisical پروژهٔ خودت (${projectId}، ${environment}، مسیر ${secretPath}، کلید ${key}) است؛ اتصال: POST https://<host>/mcp با هدر Authorization: Bearer <همان توکن>. سهمیه فعلی فقط خواندنی/تشخیصی است.`, // i18n-ignore: tool result for the model
              }),
            }],
          };
        },
      };
    },

    // -> { token, label } once; null when unknown, used or expired.
    redeemPickup(code) {
      const key = `pickup:${hashToken(code)}`;
      const entry = store.getKv(key);
      if (!entry) return null;
      store.deleteKv(key);
      if (Date.parse(entry.expiresAt) <= now() || !store.getPeerUser(entry.userId)?.enabled) return null;
      const { token } = api.issueClient(entry.userId, { label: `${entry.label} (invite)` });
      return { token, label: entry.label, userId: entry.userId };
    },

    // Hono middleware: sets c.var.peer, answers 401/403/429 otherwise.
    middleware() {
      return async (c, next) => {
        const result = api.authenticate(c.req.header("authorization"));
        if (result.error) {
          if (result.status === 401) c.header("WWW-Authenticate", 'Bearer realm="griffin"');
          return c.json({ error: result.error }, result.status);
        }
        c.set("peer", result);
        return next();
      };
    },

    // Owner-only admin API (mounted under /api, behind the owner cookie).
    routes(app, { selfMgmtTools = [] } = {}) {
      const quotasOf = (userId) => {
        const caller = peerCaller(userId);
        const since = (ms) => new Date(Date.now() - ms).toISOString();
        return store.listAgentProfiles().map((p) => {
          const entry = p.meta?.callers?.[caller] || null;
          const effective = peerSettings(p, caller);
          return {
            agent: p.id,
            label: p.label,
            model: effective?.model ?? null,
            models: effective?.models || [],
            budget: effective?.budget || { hourly: null, daily: null },
            messages: { overBudget: entry?.messages?.overBudget || "", unavailable: entry?.messages?.unavailable || "" },
            usage: Object.fromEntries(Object.entries(WINDOWS).map(([w, ms]) => [w, store.peerUsageSince(caller, p.id, since(ms)).tokens])),
          };
        });
      };
      app.get("/api/peers", (c) =>
        c.json({
          defaultMessages: defaultPeerMessages(),
          users: store.listPeerUsers().map((u) => ({
            ...u,
            enabled: Boolean(u.enabled),
            caller: peerCaller(u.id),
            clients: store.listPeerClients(u.id),
            quotas: quotasOf(u.id),
          })),
        }),
      );
      // What this peer's client actually sent us — the only record of a call that failed before a
      // task existed (bad tool name, malformed arguments, a client that only ever handshakes).
      app.get("/api/peers/:id/calls", (c) => {
        const userId = c.req.param("id");
        if (!store.getPeerUser(userId)) return c.json({ error: "not found" }, 404);
        return c.json({ calls: store.listPeerCalls(userId, { limit: Number(c.req.query("limit")) || 50 }) });
      });
      app.get("/api/peers/:id/tasks", (c) => {
        const userId = c.req.param("id");
        if (!store.getPeerUser(userId)) return c.json({ error: "not found" }, 404);
        const rows = store.listTasks(userId, { limit: 50 });
        const byChatCount = new Map();
        for (const t of rows) byChatCount.set(t.chat_id, (byChatCount.get(t.chat_id) || 0) + 1);
        const tasks = rows.map((t) => {
          let title = store.getChat(t.chat_id)?.title || null;
          // Historical merged chats hold multiple tasks: pull each task's own opening user line after start_event_id.
          if ((byChatCount.get(t.chat_id) || 0) > 1 && t.start_event_id != null && store.eventsAfter) {
            const firstEv = store.eventsAfter(t.chat_id, t.start_event_id, 6).find((e) => e.type === "user" && e.data?.text);
            if (firstEv?.data?.text) {
              const raw = String(firstEv.data.text);
              const open = raw.lastIndexOf("<peer_request>\n");
              const close = raw.lastIndexOf("</peer_request>");
              const body = open >= 0 && close > open ? raw.slice(open + 15, close).trim() : raw;
              const line = body.split("\n").map((s) => s.trim()).find(Boolean) || "";
              if (line) title = line.length > 64 ? `${line.slice(0, 64).replace(/\s+\S*$/, "")}…` : line;
            }
          }
          return {
            id: t.id,
            chatId: t.chat_id,
            clientId: t.client_id,
            state: t.state,
            reason: t.state_reason,
            title,
            createdAt: t.created_at,
            updatedAt: t.updated_at,
          };
        });
        return c.json({ tasks });
      });
      // One agent's limits for this peer: default/allowed models, token caps, texts. Only the
      // fields sent change.
      app.put("/api/peers/:id/quota", async (c) => {
        const userId = c.req.param("id");
        if (!store.getPeerUser(userId)) return c.json({ error: "not found" }, 404);
        const body = await c.req.json().catch(() => ({}));
        const profile = store.getAgentProfile(String(body.agent || ""));
        if (!profile) return c.json({ error: "unknown agent" }, 400);
        const caller = peerCaller(userId);
        const callers = { ...(profile.meta?.callers || {}) };
        // Tools are no longer granted per colleague (profiles.mjs PEER_NEVER_TOOLS); a row only
        // carries the optional model/cap settings.
        const entry = { ...cloneDefaults(), ...(callers[caller] || {}) };
        delete entry.tools;
        const merged = mergeLimits(entry, body);
        if (merged.error) return c.json({ error: merged.error }, 400);
        callers[caller] = merged.entry;
        store.updateAgentProfile(profile.id, { meta: { callers } });
        return c.json({ quotas: quotasOf(userId) });
      });
      app.post("/api/peers", async (c) => {
        const body = await c.req.json().catch(() => ({}));
        try {
          return c.json({ user: api.createUser(body) }, 201);
        } catch (error) {
          return c.json({ error: error.message }, 400);
        }
      });
      app.patch("/api/peers/:id", async (c) => {
        const body = await c.req.json().catch(() => ({}));
        if (!store.getPeerUser(c.req.param("id"))) return c.json({ error: "not found" }, 404);
        if (body.enabled !== undefined) store.setPeerUserEnabled(c.req.param("id"), Boolean(body.enabled));
        if (body.trustInPod !== undefined) store.setKv(`peertrust:${c.req.param("id")}`, { inPod: Boolean(body.trustInPod) });
        return c.json({ user: store.getPeerUser(c.req.param("id")) });
      });
      app.post("/api/peers/:id/clients", async (c) => {
        const body = await c.req.json().catch(() => ({}));
        try {
          return c.json(api.issueClient(c.req.param("id"), body), 201);
        } catch (error) {
          return c.json({ error: error.message }, 400);
        }
      });
      app.post("/api/peers/:id/pickups", async (c) => {
        const body = await c.req.json().catch(() => ({}));
        try {
          const { code, expiresAt } = api.createPickup(c.req.param("id"), body);
          return c.json({ url: `${publicUrl}/peer/pickup/${code}`, expiresAt }, 201);
        } catch (error) {
          return c.json({ error: error.message }, 400);
        }
      });
      // Public: GET only shows a button (link previews must not consume it); POST redeems once.
      app.get("/peer/pickup/:code", (c) => {
        c.header("Cache-Control", "no-store");
        return c.html(pickupPage({ code: c.req.param("code") }));
      });
      app.post("/peer/pickup/:code", (c) => {
        c.header("Cache-Control", "no-store");
        const got = api.redeemPickup(c.req.param("code"));
        return c.html(pickupPage(got ? { token: got.token, mcpUrl: `${publicUrl}/mcp` } : { gone: true }), got ? 200 : 410);
      });
      app.delete("/api/peers/:id/clients/:clientId", (c) =>
        store.revokePeerClient(c.req.param("id"), c.req.param("clientId"))
          ? c.json({ ok: true })
          : c.json({ error: "not found" }, 404),
      );
    },
  };
  return api;
}

/**
 * A colleague's agent connection to Griffin over MCP, from Griffin's own log: when it last called,
 * what failed, and when this server last restarted (a restart drops open sessions). Read-only; no
 * message text is kept. 2026-09-26: asked «Griffin dropped mid-work — server or my session?», the
 * agent could only ask back, though the answer was in its own log.
 */
export function peerConnectionTool({ store, defaultUser = null }) {
  return {
    description:
      "How a colleague's agent (Claude Code/Cursor over MCP) is connected to this app: recent MCP calls with outcome, recent tasks with state, and when this server last started (a restart drops open sessions; the client must reconnect). Use it first when someone says their connection to Griffin dropped or its tools disappeared.",
    inputSchema: {
      type: "object",
      properties: { user: { type: "string", description: "peer user id (e.g. the colleague's id); defaults to the colleague of this thread" }, limit: { type: "number" } },
      additionalProperties: false,
    },
    async execute(args) {
      const user = String(args?.user || defaultUser || "").trim();
      if (!user) throw new Error("user is required (peer user id)");
      if (!store.getPeerUser?.(user)) throw new Error(`no peer user ${user}`);
      const limit = Math.min(Number(args?.limit) || 25, 100);
      const calls = store.listPeerCalls(user, { limit }).map((c) => ({ at: c.at, method: c.method, tool: c.tool, outcome: c.outcome, detail: c.detail, ms: c.ms }));
      const tasks = store.listTasks(user, { limit: 8 }).map((t) => ({ id: t.id, state: t.state, reason: t.state_reason, created: t.created_at, updated: t.updated_at }));
      const result = { user, serverStartedAt: STARTED_AT, now: new Date().toISOString(), calls, tasks };
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
  };
}
