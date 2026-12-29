import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createStoreApp } from "./server.mjs";
import { openStore } from "./store.mjs";

// The Griffin extension store (docs/plugins.md). One process, one SQLite file in STORE_DATA.
const DATA = process.env.STORE_DATA || "/data";
const PORT = Number(process.env.PORT || 3400);
const HOST = process.env.HOST || "0.0.0.0";

// The admin token: STORE_ADMIN_TOKEN, else <data>/admin.token (made once, 0600). Read it on the host.
function adminToken() {
  const fromEnv = String(process.env.STORE_ADMIN_TOKEN || "").trim();
  if (fromEnv.length >= 16) return fromEnv;
  const file = path.join(DATA, "admin.token");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(file, `stadm_${crypto.randomBytes(24).toString("base64url")}\n`, { mode: 0o600 });
  }
  return fs.readFileSync(file, "utf8").trim();
}

const store = openStore({ dbPath: path.join(DATA, "store.sqlite") });
const app = createStoreApp(store, { adminToken: adminToken(), registration: process.env.STORE_REGISTRATION === "admin" ? "admin" : "open" });
serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => console.log(`[griffin-store] listening on http://${HOST}:${PORT}`));
