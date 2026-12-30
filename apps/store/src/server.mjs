import crypto from "node:crypto";
import { Hono } from "hono";
import { hashToken } from "./store.mjs";

// The store's HTTP API. Installs call it (Griffin's server, never a browser holding a key):
//   Authorization: Bearer <install key>   an install (from POST /api/installs)
//   Authorization: Bearer <admin token>   the store admin (data/admin.token or STORE_ADMIN_TOKEN)
// Anonymous callers see the public listing only.

const same = (a, b) => {
  const x = Buffer.from(hashToken(a));
  const y = Buffer.from(hashToken(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function createStoreApp(store, { adminToken, registration = "open" }) {
  const app = new Hono();
  const bearer = (c) => (/^Bearer\s+(.+)$/i.exec(c.req.header("authorization") || "") || [])[1]?.trim() || "";
  const callerOf = (c) => {
    const token = bearer(c);
    if (token && adminToken && same(token, adminToken)) return { admin: true };
    const install = store.installByToken(token);
    return install ? { install } : {};
  };
  const answer = async (c, fn, ok = 200) => {
    try {
      const value = await fn();
      return value == null ? c.json({ error: "not found" }, 404) : c.json(value, ok);
    } catch (error) {
      const status = { auth: 401, forbidden: 403, invalid: 400 }[error.code] || 500;
      if (status === 500) console.error("[store]", error);
      return c.json({ error: status === 500 ? "store error" : error.message }, status);
    }
  };
  const body = async (c) => (await c.req.json().catch(() => null)) || {};
  const adminOnly = (c) => (callerOf(c).admin ? null : c.json({ error: "admin only" }, 403));

  app.get("/healthz", (c) => c.json({ ok: true }));

  // An install signs up (open by default; "admin" = only the admin may create install keys).
  app.post("/api/installs", async (c) => {
    if (registration === "admin" && !callerOf(c).admin) return c.json({ error: "registration is closed" }, 403);
    const { name } = await body(c);
    return answer(c, () => store.register(name), 201);
  });

  app.get("/api/catalog", (c) => answer(c, () => ({ extensions: store.catalog(callerOf(c), { q: c.req.query("q") || "" }) })));
  app.get("/api/extensions/:id", (c) => answer(c, () => store.get(c.req.param("id"), callerOf(c), c.req.query("link") || "")));
  app.get("/api/link/:token", (c) => answer(c, () => store.byLink(c.req.param("token"), callerOf(c))));
  app.post("/api/extensions/:id/install", (c) => answer(c, () => store.installSource(c.req.param("id"), callerOf(c), c.req.query("link") || "")));

  app.post("/api/submissions", async (c) => {
    const input = await body(c);
    return answer(c, () => store.submit(callerOf(c).install, input), 201);
  });
  app.get("/api/mine", (c) => {
    const { install } = callerOf(c);
    return install ? c.json({ extensions: store.mine(install) }) : c.json({ error: "an install key is required" }, 401);
  });

  app.get("/api/admin/queue", (c) => adminOnly(c) || c.json({ versions: store.queue() }));
  app.post("/api/admin/versions/:id", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const { decision, reason } = await body(c);
    if (!["approve", "reject"].includes(decision)) return c.json({ error: "decision must be approve or reject" }, 400);
    return answer(c, () => store.review(c.req.param("id"), { approve: decision === "approve", reason }));
  });
  app.get("/api/admin/installs", (c) => adminOnly(c) || c.json({ installs: store.installs() }));
  app.post("/api/admin/installs/:id", async (c) => {
    const denied = adminOnly(c);
    if (denied) return denied;
    const { member } = await body(c);
    return store.setMember(c.req.param("id"), member === true) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  return app;
}
